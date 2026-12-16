package authn

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"

	"github.com/flant/cerebra/internal/config"
)

const (
	oauthStateCookieName    = "cerebra_oauth_state"
	oauthNonceCookieName    = "cerebra_oauth_nonce"
	oauthVerifierCookieName = "cerebra_oauth_verifier"
	oauthCookieMaxAge       = 10 * time.Minute

	oidcHTTPTimeout = 15 * time.Second

	returnToCookieSeparator = "|"
	defaultReturnTo         = "/"
)

type oidcProvider struct {
	method       authMethod
	label        string
	callbackPath string
	config       *config.OIDCConfig
}

func configuredOIDCProviders(auth config.AuthConfig) []oidcProvider {
	var enabled []oidcProvider
	for _, provider := range []oidcProvider{
		{methodDex, "Dex", "/auth/callback", auth.Dex},
		{methodKeycloak, "Keycloak", "/auth/keycloak/callback", auth.Keycloak},
		{methodGitLab, "GitLab", "/auth/gitlab/callback", auth.GitLab},
	} {
		if provider.config.Enabled() {
			enabled = append(enabled, provider)
		}
	}
	return enabled
}

func (p oidcProvider) loginPath() string {
	return "/auth/" + string(p.method) + "/login"
}

// oidcAuthenticator manages discovery and sign-in for one issuer.
type oidcAuthenticator struct {
	provider     oidcProvider
	oauth2Config oauth2.Config
	policy       rolePolicy
	session      *sessionManager
	logger       Logger

	// httpClient for discovery and token exchange (redirected if DiscoveryHost set).
	httpClient *http.Client

	mu       sync.Mutex
	verifier *oidc.IDTokenVerifier
}

func newOIDCAuthenticator(provider oidcProvider, policy rolePolicy, sm *sessionManager, logger Logger) *oidcAuthenticator {
	cfg := provider.config
	scopes := cfg.Scopes
	if len(scopes) == 0 {
		scopes = []string{oidc.ScopeOpenID}
		if provider.method != methodGitLab {
			scopes = append(scopes, "profile", "email")
		}
		if provider.method == methodDex {
			scopes = append(scopes, "groups")
		}
	}

	httpClient := &http.Client{Timeout: oidcHTTPTimeout}
	if cfg.DiscoveryHost != "" {
		issuerURL, err := url.Parse(cfg.Issuer)
		if err == nil {
			httpClient.Transport = &hostRewriteTransport{
				fromHost: issuerURL.Host,
				toHost:   cfg.DiscoveryHost,
				base:     http.DefaultTransport,
			}
		}
	}

	return &oidcAuthenticator{
		provider: provider,
		oauth2Config: oauth2.Config{
			ClientID:     cfg.ClientID,
			ClientSecret: cfg.ClientSecret,
			RedirectURL:  cfg.RedirectURL,
			Scopes:       scopes,
		},
		policy:     policy,
		session:    sm,
		logger:     logger,
		httpClient: httpClient,
	}
}

// hostRewriteTransport redials fromHost requests against toHost — the dev-only
// DiscoveryHost escape hatch. The request's Host stays fromHost, so TLS SNI
// still targets the configured issuer name.
type hostRewriteTransport struct {
	fromHost string
	toHost   string
	base     http.RoundTripper
}

func (t *hostRewriteTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.URL.Host == t.fromHost {
		req = req.Clone(req.Context())
		req.URL.Host = t.toHost
	}
	return t.base.RoundTrip(req)
}

// ensureProvider discovers the issuer on first use so sign-in methods can fail independently.
func (a *oidcAuthenticator) ensureProvider(ctx context.Context) (*oidc.IDTokenVerifier, error) {
	a.mu.Lock()
	defer a.mu.Unlock()

	if a.verifier != nil {
		return a.verifier, nil
	}

	ctx = oidc.ClientContext(ctx, a.httpClient)
	provider, err := oidc.NewProvider(ctx, a.provider.config.Issuer)
	if err != nil {
		return nil, err
	}
	a.oauth2Config.Endpoint = provider.Endpoint()
	a.verifier = provider.Verifier(&oidc.Config{ClientID: a.oauth2Config.ClientID})
	return a.verifier, nil
}

// roleForGroups maps OIDC groups to a role. Several matches pick the one
// granting the most permissions, so an extra group never loses access; ties
// break on role name. No match denies access (fail closed), ok=false.
func roleForGroups(groups []string, groupRoles map[string]string, roles config.Roles) (role string, ok bool) {
	best := -1
	for _, g := range groups {
		candidate, matched := groupRoles[g]
		if !matched || !roles.Known(candidate) {
			continue
		}
		n := len(roles[candidate])
		if n > best || (n == best && candidate < role) {
			role, best, ok = candidate, n, true
		}
	}
	return role, ok
}

func randomToken(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

// sanitizeReturnTo allows only same-origin absolute paths (open redirect guard).
// Browsers read "\" as "/", so "/\evil.example" is protocol-relative too.
func sanitizeReturnTo(returnTo string) string {
	if !strings.HasPrefix(returnTo, "/") || strings.HasPrefix(returnTo, "//") {
		return defaultReturnTo
	}
	if strings.ContainsFunc(returnTo, func(c rune) bool { return c == '\\' || c < 0x20 || c == 0x7f }) {
		return defaultReturnTo
	}
	return returnTo
}

func (a *oidcAuthenticator) handleLogin(w http.ResponseWriter, r *http.Request, page loginPage) {
	returnTo := sanitizeReturnTo(r.URL.Query().Get("returnTo"))
	if _, err := a.ensureProvider(r.Context()); err != nil {
		a.logger.Error("oidc discovery failed", "provider", a.provider.method, "error", err)
		page.render(w, http.StatusBadGateway, returnTo, loginPageData{Error: a.provider.label + " authentication is temporarily unavailable."})
		return
	}

	state, err := randomToken(16)
	if err != nil {
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	nonce, err := randomToken(16)
	if err != nil {
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}

	verifier := oauth2.GenerateVerifier()

	setCookie := func(name, value string) {
		a.session.setCookie(w, oidcCookieName(name, a.provider.method), value, oauthCookieMaxAge)
	}
	setCookie(oauthStateCookieName, state+returnToCookieSeparator+returnTo)
	setCookie(oauthNonceCookieName, nonce)
	setCookie(oauthVerifierCookieName, verifier)

	http.Redirect(w, r, a.oauth2Config.AuthCodeURL(state, oidc.Nonce(nonce), oauth2.S256ChallengeOption(verifier)), http.StatusFound)
}

func (a *oidcAuthenticator) handleCallback(w http.ResponseWriter, r *http.Request) {
	method := a.provider.method
	stateCookie, stateErr := r.Cookie(oidcCookieName(oauthStateCookieName, method))
	nonceCookie, nonceErr := r.Cookie(oidcCookieName(oauthNonceCookieName, method))
	verifierCookie, verifierErr := r.Cookie(oidcCookieName(oauthVerifierCookieName, method))
	a.session.clearOIDCAttempt(w, r, method)
	if stateErr != nil || nonceErr != nil || verifierErr != nil || nonceCookie.Value == "" || verifierCookie.Value == "" {
		http.Error(w, "missing or expired login attempt, please try again", http.StatusBadRequest)
		return
	}

	wantState, returnTo, _ := strings.Cut(stateCookie.Value, returnToCookieSeparator)
	returnTo = sanitizeReturnTo(returnTo)
	if wantState == "" || r.URL.Query().Get("state") != wantState {
		http.Error(w, "state mismatch", http.StatusBadRequest)
		return
	}

	verifier, err := a.ensureProvider(r.Context())
	if err != nil {
		a.logger.Error("oidc discovery failed", "provider", method, "error", err)
		http.Error(w, "authentication is temporarily unavailable", http.StatusBadGateway)
		return
	}

	// Use a.httpClient for token exchange and JWKS fetch (DiscoveryHost support).
	ctx := oidc.ClientContext(r.Context(), a.httpClient)

	code := r.URL.Query().Get("code")
	token, err := a.oauth2Config.Exchange(ctx, code, oauth2.VerifierOption(verifierCookie.Value))
	if err != nil {
		a.logger.Error("oidc token exchange failed", "provider", method, "error", err)
		http.Error(w, "login failed", http.StatusBadGateway)
		return
	}

	rawIDToken, ok := token.Extra("id_token").(string)
	if !ok {
		http.Error(w, "login failed: no id_token in response", http.StatusBadGateway)
		return
	}
	idToken, err := verifier.Verify(ctx, rawIDToken)
	if err != nil {
		a.logger.Error("oidc id_token verification failed", "provider", method, "error", err)
		http.Error(w, "login failed", http.StatusBadGateway)
		return
	}
	if idToken.Nonce != nonceCookie.Value {
		http.Error(w, "nonce mismatch", http.StatusBadRequest)
		return
	}

	var claims struct {
		Email             string   `json:"email"`
		PreferredUsername string   `json:"preferred_username"`
		Groups            []string `json:"groups"`
		DirectGroups      []string `json:"groups_direct"`
	}
	if err := idToken.Claims(&claims); err != nil {
		a.logger.Error("oidc id_token claims decode failed", "provider", method, "error", err)
		http.Error(w, "login failed", http.StatusBadGateway)
		return
	}

	username := claims.Email
	if username == "" && method != methodDex {
		username = claims.PreferredUsername
	}
	if username == "" {
		username = idToken.Subject
	}
	groups := claims.Groups
	if method == methodGitLab {
		groups = claims.DirectGroups
	}
	session := sessionClaims{Username: username, Method: method, Issuer: idToken.Issuer, Groups: groups}
	principal, allowed := a.policy.resolve(session)
	if !allowed {
		a.logger.Warn("login denied: no matching group", "component", "audit", "provider", method, "issuer", idToken.Issuer, "subject", idToken.Subject, "email", claims.Email, "groups", groups, "remote", ClientIP(r))
		http.Error(w, "your groups are not authorized to access cerebra", http.StatusForbidden)
		return
	}

	if err := a.session.mint(w, r, session); err != nil {
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	a.logger.Info("login", "component", "audit", "provider", method, "issuer", idToken.Issuer, "subject", idToken.Subject, "user", username, "cluster_roles", principal.hostRoles, "remote", ClientIP(r))

	http.Redirect(w, r, returnTo, http.StatusFound)
}

func oidcCookieName(name string, method authMethod) string {
	if method == methodDex {
		return name
	}
	return name + "_" + string(method)
}

func (sm *sessionManager) clearOIDCAttempt(w http.ResponseWriter, r *http.Request, method authMethod) {
	for _, name := range []string{oauthStateCookieName, oauthNonceCookieName, oauthVerifierCookieName} {
		name := oidcCookieName(name, method)
		if _, err := r.Cookie(name); err == nil {
			sm.clearCookie(w, name)
		}
	}
}

// clearOIDCAttempts cancels pending flows on Basic sign-in or logout.
func (sm *sessionManager) clearOIDCAttempts(w http.ResponseWriter, r *http.Request) {
	for _, method := range []authMethod{methodDex, methodKeycloak, methodGitLab} {
		sm.clearOIDCAttempt(w, r, method)
	}
}
