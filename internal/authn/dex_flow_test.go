package authn

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/coreos/go-oidc/v3/oidc/oidctest"
	"golang.org/x/oauth2"

	"github.com/flant/cerebra/internal/config"
)

// fakeDex is an OIDC provider with discovery and keys from oidctest and a
// token endpoint that, like Dex, checks the PKCE verifier against the
// challenge the authorize request carried.
type fakeDex struct {
	priv       *rsa.PrivateKey
	srv        *httptest.Server
	clientID   string
	groupClaim string

	mu    sync.Mutex
	codes map[string]fakeGrant
}

type fakeGrant struct {
	challenge, nonce string
	groups           []string
}

func newFakeDex(t *testing.T, clientID string) *fakeDex {
	t.Helper()
	return newFakeOIDC(t, clientID, "groups")
}

func newFakeOIDC(t *testing.T, clientID, groupClaim string) *fakeDex {
	t.Helper()
	priv, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("GenerateKey: %v", err)
	}
	f := &fakeDex{priv: priv, clientID: clientID, groupClaim: groupClaim, codes: map[string]fakeGrant{}}
	discovery := &oidctest.Server{PublicKeys: []oidctest.PublicKey{{PublicKey: priv.Public(), KeyID: "k1", Algorithm: oidc.RS256}}}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /token", f.handleToken)
	mux.Handle("/", discovery)
	f.srv = httptest.NewServer(mux)
	t.Cleanup(f.srv.Close)
	discovery.SetIssuer(f.srv.URL)
	return f
}

// authorize stands in for Dex's login page: it takes the authorize URL
// cerebra redirected to and issues a code for a user in groups.
func (f *fakeDex) authorize(t *testing.T, location string, groups []string) (code, state string) {
	t.Helper()
	u, err := url.Parse(location)
	if err != nil {
		t.Fatalf("parse authorize URL: %v", err)
	}
	q := u.Query()
	if q.Get("code_challenge_method") != "S256" || q.Get("code_challenge") == "" {
		t.Fatalf("authorize URL carries no S256 PKCE challenge: %s", location)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	code = "code-" + strconv.Itoa(len(f.codes)+1) + "-" + q.Get("state")
	f.codes[code] = fakeGrant{challenge: q.Get("code_challenge"), nonce: q.Get("nonce"), groups: groups}
	return code, q.Get("state")
}

func (f *fakeDex) handleToken(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	code := r.PostForm.Get("code")
	f.mu.Lock()
	grant, ok := f.codes[code]
	delete(f.codes, code)
	f.mu.Unlock()

	sum := sha256.Sum256([]byte(r.PostForm.Get("code_verifier")))
	w.Header().Set("Content-Type", "application/json")
	if !ok || base64.RawURLEncoding.EncodeToString(sum[:]) != grant.challenge {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"error":"invalid_grant"}`))
		return
	}
	now := time.Now()
	claims, err := json.Marshal(map[string]any{
		"iss": f.srv.URL, "aud": f.clientID, "sub": "user-1",
		"iat": now.Unix(), "exp": now.Add(time.Hour).Unix(),
		"nonce": grant.nonce, "email": "alice@example.com", f.groupClaim: grant.groups,
	})
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	_ = json.NewEncoder(w).Encode(map[string]any{
		"access_token": "at", "token_type": "Bearer", "expires_in": 3600,
		"id_token": oidctest.SignIDToken(f.priv, "k1", oidc.RS256, string(claims)),
	})
}

func TestDexLoginFlow(t *testing.T) {
	const host = "cerebra.example.com"
	fake := newFakeDex(t, "cerebra")
	sm, err := newSessionManager(config.SessionConfig{Secret: "test-secret-0123456789"})
	if err != nil {
		t.Fatalf("newSessionManager: %v", err)
	}
	d := newTestDexAuthenticator(config.AuthConfig{

		Dex: &config.OIDCConfig{
			Issuer: fake.srv.URL, ClientID: "cerebra", ClientSecret: "s",
			RedirectURL: "https://" + host + "/auth/callback",
		},
		Roles: testRoles(t),
	}, []config.Host{
		{Name: "local"},
		{Name: "dev", RoleMapping: config.HostRoleMapping{DexGroups: map[string]string{"admins": "admin", "cluster-only": "viewer"}}},
		{Name: "prod", RoleMapping: config.HostRoleMapping{DexGroups: map[string]string{"admins": "viewer"}}},
		{Name: "locked", RoleMapping: config.HostRoleMapping{}},
	}, sm, testLogger())
	routes := authRoutes(sm, loginPage{providers: []oidcProvider{d.provider}}, nil, d)

	login := func(t *testing.T, groups []string) (code, state string, cookies []*http.Cookie) {
		t.Helper()
		rec := httptest.NewRecorder()
		routes.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "https://"+host+"/auth/dex/login?returnTo=/local/overview", nil))
		if rec.Code != http.StatusFound {
			t.Fatalf("GET /auth/dex/login = %d, want 302 (body %q)", rec.Code, rec.Body.String())
		}
		code, state = fake.authorize(t, rec.Header().Get("Location"), groups)
		return code, state, rec.Result().Cookies()
	}
	callback := func(code, state string, cookies []*http.Cookie) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, "https://"+host+"/auth/callback?code="+url.QueryEscape(code)+"&state="+url.QueryEscape(state), nil)
		for _, c := range cookies {
			req.AddCookie(c)
		}
		rec := httptest.NewRecorder()
		routes.ServeHTTP(rec, req)
		return rec
	}
	sessionCookie := func(rec *httptest.ResponseRecorder) *http.Cookie {
		for _, c := range rec.Result().Cookies() {
			if c.Name == sessionCookieName && c.MaxAge > 0 {
				return c
			}
		}
		return nil
	}

	t.Run("mapped group gets a session bound to the host", func(t *testing.T) {
		code, state, cookies := login(t, []string{"developers", "admins"})
		rec := callback(code, state, cookies)
		if rec.Code != http.StatusFound || rec.Header().Get("Location") != "/local/overview" {
			t.Fatalf("callback = %d to %q, want 302 to /local/overview (body %q)", rec.Code, rec.Header().Get("Location"), rec.Body.String())
		}
		c := sessionCookie(rec)
		if c == nil {
			t.Fatal("callback set no session cookie")
		}
		claims, err := sm.verify(c.Value, host)
		if err != nil {
			t.Fatalf("verify session: %v", err)
		}
		if claims.Username != "alice@example.com" || claims.Method != methodDex || !slices.Contains(claims.Groups, "admins") {
			t.Errorf("session claims = %+v", claims)
		}
		p, allowed := d.policy.resolve(claims)
		if !allowed || p.ForHost("local").HasRole() || !p.ForHost("dev").Can(config.PermIndexDelete) ||
			p.ForHost("prod").Role != config.RoleViewer || p.ForHost("prod").Can(config.PermIndexDelete) || p.ForHost("locked").HasRole() {
			t.Errorf("unexpected cluster grants for Dex login: %+v", p)
		}
		if _, err := sm.verify(c.Value, "cerebra.other.example.com"); err == nil {
			t.Error("session verified for another host")
		}
	})

	t.Run("a group assigned only on one cluster can sign in", func(t *testing.T) {
		code, state, cookies := login(t, []string{"cluster-only"})
		rec := callback(code, state, cookies)
		c := sessionCookie(rec)
		if rec.Code != http.StatusFound || c == nil {
			t.Fatalf("callback = %d, want a session for a scoped-only group", rec.Code)
		}
		claims, err := sm.verify(c.Value, host)
		if err != nil {
			t.Fatal(err)
		}
		p, allowed := d.policy.resolve(claims)
		if !allowed || p.ForHost("dev").Role != config.RoleViewer || p.ForHost("local").HasRole() || p.ForHost("prod").HasRole() {
			t.Errorf("unexpected roles for a scoped-only group: %+v", p)
		}
	})

	t.Run("code redeemed without the matching PKCE verifier is refused", func(t *testing.T) {
		code, state, cookies := login(t, []string{"admins"})
		for _, c := range cookies {
			if c.Name == oauthVerifierCookieName {
				c.Value = oauth2.GenerateVerifier()
			}
		}
		rec := callback(code, state, cookies)
		if rec.Code != http.StatusBadGateway || sessionCookie(rec) != nil {
			t.Errorf("callback with a foreign verifier = %d, session %v; want 502 and no session", rec.Code, sessionCookie(rec))
		}
	})

	t.Run("unmapped group is denied", func(t *testing.T) {
		code, state, cookies := login(t, []string{"developers"})
		rec := callback(code, state, cookies)
		if rec.Code != http.StatusForbidden || sessionCookie(rec) != nil {
			t.Errorf("callback for an unmapped group = %d, session %v; want 403 and no session", rec.Code, sessionCookie(rec))
		}
	})
}
