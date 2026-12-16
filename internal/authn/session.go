package authn

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/flant/cerebra/internal/config"
)

const (
	sessionCookieName = "cerebra_session"
	bindingCookieName = "cerebra_binding"
)

type authMethod string

const (
	methodBasic    authMethod = "basic"
	methodDex      authMethod = "dex"
	methodKeycloak authMethod = "keycloak"
	methodGitLab   authMethod = "gitlab"
)

// sessionClaims holds the identity and groups verified at login.
type sessionClaims struct {
	Username string     `json:"u"`
	Method   authMethod `json:"m"`
	Issuer   string     `json:"iss,omitempty"`
	Groups   []string   `json:"g,omitempty"`
	// Only sign-in sets the binding cookie. A late refresh after logout
	// cannot recreate the pair, even when it comes from another replica.
	BindingHash string `json:"b"`
	// Aud is the Host the session was minted for: deployments that share a
	// secret would otherwise accept each other's cookies.
	Aud string `json:"aud"`
	// Iat caps sliding refresh, so a session can't be kept alive forever.
	Iat int64 `json:"iat"`
	Exp int64 `json:"exp"`
}

// sessionManager mints and verifies the signed session cookie.
type sessionManager struct {
	secret       []byte
	ttl          time.Duration
	maxLifetime  time.Duration
	cookieSecure bool
}

func newSessionManager(session config.SessionConfig) (*sessionManager, error) {
	if len(session.Secret) < 16 {
		return nil, errors.New("authn: session secret must be set and at least 16 bytes (config.Load should have caught this)")
	}
	secure := session.CookieSecure == nil || *session.CookieSecure
	ttl := time.Duration(session.TTLMinutes) * time.Minute
	if ttl <= 0 {
		ttl = time.Duration(config.DefaultSessionTTLMinutes) * time.Minute
	}
	maxLifetime := time.Duration(session.MaxLifetimeMinutes) * time.Minute
	if maxLifetime <= 0 {
		maxLifetime = time.Duration(config.DefaultSessionMaxLifetimeMinutes) * time.Minute
	}
	return &sessionManager{
		secret:       []byte(session.Secret),
		ttl:          ttl,
		maxLifetime:  max(maxLifetime, ttl),
		cookieSecure: secure,
	}, nil
}

func sessionAudience(r *http.Request) string {
	return strings.ToLower(r.Host)
}

func (sm *sessionManager) signature(encodedPayload string) string {
	mac := hmac.New(sha256.New, sm.secret)
	mac.Write([]byte(encodedPayload))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func (sm *sessionManager) sign(claims sessionClaims) (string, error) {
	payload, err := json.Marshal(claims)
	if err != nil {
		return "", err
	}
	encodedPayload := base64.RawURLEncoding.EncodeToString(payload)
	return encodedPayload + "." + sm.signature(encodedPayload), nil
}

// verify checks the signature, the audience and both expiries. Cookies minted
// before Aud/Iat existed fail here, which costs every user one re-login.
func (sm *sessionManager) verify(token, audience string) (sessionClaims, error) {
	encodedPayload, sig, ok := strings.Cut(token, ".")
	if !ok {
		return sessionClaims{}, errors.New("malformed session token")
	}

	wantSig := sm.signature(encodedPayload)
	if !hmac.Equal([]byte(sig), []byte(wantSig)) {
		return sessionClaims{}, errors.New("invalid session signature")
	}

	payload, err := base64.RawURLEncoding.DecodeString(encodedPayload)
	if err != nil {
		return sessionClaims{}, fmt.Errorf("decoding session payload: %w", err)
	}
	var claims sessionClaims
	if err := json.Unmarshal(payload, &claims); err != nil {
		return sessionClaims{}, fmt.Errorf("parsing session payload: %w", err)
	}
	if claims.Aud == "" || claims.Aud != audience {
		return sessionClaims{}, errors.New("session was issued for another host")
	}
	now := time.Now()
	if now.Unix() >= claims.Exp {
		return sessionClaims{}, errors.New("session expired")
	}
	if claims.Iat <= 0 || !now.Before(time.Unix(claims.Iat, 0).Add(sm.maxLifetime)) {
		return sessionClaims{}, errors.New("session exceeded its maximum lifetime")
	}
	return claims, nil
}

func bindingHash(binding string) string {
	sum := sha256.Sum256([]byte(binding))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func (sm *sessionManager) mint(w http.ResponseWriter, r *http.Request, claims sessionClaims) error {
	binding, err := randomToken(32)
	if err != nil {
		return fmt.Errorf("generating session binding: %w", err)
	}
	claims.BindingHash = bindingHash(binding)
	now := time.Now()
	claims.Aud = sessionAudience(r)
	claims.Iat = now.Unix()
	claims.Exp = now.Add(sm.ttl).Unix()
	token, err := sm.sign(claims)
	if err != nil {
		return err
	}
	sm.setCookie(w, sessionCookieName, token, sm.ttl)
	sm.setCookie(w, bindingCookieName, binding, sm.maxLifetime)
	return nil
}

// Active sessions can slide only up to the original login's lifetime limit.
func (sm *sessionManager) refreshIfNeeded(w http.ResponseWriter, claims sessionClaims) {
	remaining := time.Until(time.Unix(claims.Exp, 0))
	if remaining > sm.ttl/2 {
		return
	}
	exp := time.Now().Add(sm.ttl)
	if limit := time.Unix(claims.Iat, 0).Add(sm.maxLifetime); exp.After(limit) {
		exp = limit
	}
	if exp.Unix() <= claims.Exp {
		return
	}
	claims.Exp = exp.Unix()
	token, err := sm.sign(claims)
	if err != nil {
		return
	}
	sm.setCookie(w, sessionCookieName, token, time.Until(exp))
}

func (sm *sessionManager) setCookie(w http.ResponseWriter, name, value string, ttl time.Duration) {
	http.SetCookie(w, &http.Cookie{
		Name:     name,
		Value:    value,
		Path:     "/",
		MaxAge:   int(ttl.Seconds()),
		HttpOnly: true,
		Secure:   sm.cookieSecure,
		SameSite: http.SameSiteLaxMode,
	})
}

func (sm *sessionManager) clearCookie(w http.ResponseWriter, name string) {
	sm.setCookie(w, name, "", -time.Second)
}

func (sm *sessionManager) principalFromRequest(r *http.Request) (sessionClaims, bool) {
	cookie, err := r.Cookie(sessionCookieName)
	if err != nil {
		return sessionClaims{}, false
	}
	claims, err := sm.verify(cookie.Value, sessionAudience(r))
	if err != nil {
		return sessionClaims{}, false
	}
	binding, err := r.Cookie(bindingCookieName)
	if err != nil || binding.Value == "" || !hmac.Equal([]byte(claims.BindingHash), []byte(bindingHash(binding.Value))) {
		return sessionClaims{}, false
	}
	return claims, true
}
