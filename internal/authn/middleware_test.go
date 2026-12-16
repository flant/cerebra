package authn

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/flant/cerebra/internal/config"
)

// The middleware once skipped any decoded path starting with /auth/, while
// the mux routed "/auth%2F..%2Findex.html" to the SPA: the shell was served
// without a session.
func TestGateWrapKeepsEncodedAuthPathsGated(t *testing.T) {
	sm, err := newSessionManager(config.SessionConfig{Secret: "test-secret-0123456789"})
	if err != nil {
		t.Fatalf("newSessionManager: %v", err)
	}
	page := loginPage{basic: true, version: "v"}
	g := &Gate{Middleware: sessionMiddleware(sm, rolePolicy{}), Routes: authRoutes(sm, page, nil)}

	var appReached bool
	h := g.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { appReached = true }))

	for _, target := range []string{"/auth%2F..%2Findex.html", "/auth%2Flogin", "/api/hosts", "/"} {
		appReached = false
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, target, nil))
		if appReached || rec.Code != http.StatusUnauthorized {
			t.Errorf("GET %s without a session = %d, app reached %v; want 401, not reached", target, rec.Code, appReached)
		}
	}

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/auth/login", nil))
	if rec.Code != http.StatusOK || appReached {
		t.Errorf("GET /auth/login without a session = %d, app reached %v; want 200 from the login page", rec.Code, appReached)
	}
}

// sessionRequest returns a request to target carrying a freshly minted
// session, bound to the audience the manager mints against.
func sessionRequest(t *testing.T, sm *sessionManager, claims sessionClaims, target string) *http.Request {
	t.Helper()
	rec := httptest.NewRecorder()
	mintReq := httptest.NewRequest(http.MethodGet, "https://"+testAudience+"/auth/callback", nil)
	if err := sm.mint(rec, mintReq, claims); err != nil {
		t.Fatalf("mint: %v", err)
	}
	r := httptest.NewRequest(http.MethodGet, "https://"+testAudience+target, nil)
	for _, c := range rec.Result().Cookies() {
		r.AddCookie(c)
	}
	return r
}

func testScopedPolicy(roles config.Roles, role string) rolePolicy {
	return newRolePolicy(config.AuthConfig{
		Roles: roles, BasicUsers: []config.BasicUser{{Username: "alice"}},
	}, []config.Host{{Name: "dev", RoleMapping: config.HostRoleMapping{BasicUsers: map[string]string{"alice": role}}}})
}

// Removing the only assignment revokes access at request time.
func TestSessionMiddlewareRejectsRemovedRole(t *testing.T) {
	sm := newTestSessionManager(t, 60)
	withOps, err := config.BuildRoles(map[string][]config.Permission{
		"ops": {config.PermClusterRead},
	})
	if err != nil {
		t.Fatalf("BuildRoles: %v", err)
	}
	if !withOps.Known("ops") {
		t.Fatal("ops should be known in the table the cookie was minted under")
	}

	withoutOps, err := config.BuildRoles(nil)
	if err != nil {
		t.Fatalf("BuildRoles: %v", err)
	}

	var appReached bool
	h := sessionMiddleware(sm, testScopedPolicy(withoutOps, "ops"))(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		appReached = true
	}))

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, sessionRequest(t, sm, sessionClaims{Username: "alice", Method: methodBasic}, "/api/hosts"))
	if rec.Code != http.StatusUnauthorized || appReached {
		t.Errorf("cookie naming a removed role = %d, app reached %v; want 401, not reached", rec.Code, appReached)
	}
}

// Editing what a role grants takes effect on restart for existing sessions.
func TestSessionMiddlewareResolvesRedefinedRole(t *testing.T) {
	sm := newTestSessionManager(t, 60)
	redefined, err := config.BuildRoles(map[string][]config.Permission{
		config.RoleViewer: {config.PermClusterRead, config.PermSnapshotWrite},
	})
	if err != nil {
		t.Fatalf("BuildRoles: %v", err)
	}

	var got Principal
	var appReached bool
	h := sessionMiddleware(sm, testScopedPolicy(redefined, config.RoleViewer))(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		appReached = true
		got, _ = FromContext(r.Context())
	}))

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, sessionRequest(t, sm, sessionClaims{Username: "alice", Method: methodBasic}, "/api/hosts"))
	if !appReached {
		t.Fatalf("viewer with a redefined role = %d, want the request to pass through", rec.Code)
	}
	if !got.ForHost("dev").Can(config.PermSnapshotWrite) {
		t.Error("principal lacks the newly granted snapshot:write, so grants came from somewhere other than the current table")
	}
}

func TestSessionWithoutAuthMethodIsRejected(t *testing.T) {
	sm := newTestSessionManager(t, 60)
	policy := newRolePolicy(config.AuthConfig{Dex: &config.OIDCConfig{Issuer: "https://dex.test"}, Roles: testRoles(t)}, []config.Host{
		{Name: "prod", RoleMapping: config.HostRoleMapping{DexGroups: map[string]string{"ops": "viewer"}}},
	})
	handler := sessionMiddleware(sm, policy)(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		t.Error("legacy session reached the gated handler")
	}))
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, sessionRequest(t, sm, sessionClaims{Username: "alice"}, "/api/hosts"))
	if rec.Code != http.StatusUnauthorized {
		t.Errorf("legacy session status = %d, want 401", rec.Code)
	}
}

func TestOIDCSessionRequiresConfiguredIssuer(t *testing.T) {
	const issuer = "https://sso.example.com/realms/cerebra"
	sm := newTestSessionManager(t, 60)
	policy := newRolePolicy(config.AuthConfig{
		Keycloak: &config.OIDCConfig{Issuer: issuer},
		Roles:    testRoles(t),
	}, []config.Host{{
		Name:        "dev",
		RoleMapping: config.HostRoleMapping{KeycloakGroups: map[string]string{"/operators": "viewer"}},
	}})
	h := sessionMiddleware(sm, policy)(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
	for _, tt := range []struct {
		name, issuer string
		wantStatus   int
	}{
		{"configured issuer", issuer, http.StatusNoContent},
		{"previous issuer", "https://old-sso.example.com/realms/cerebra", http.StatusUnauthorized},
		{"missing issuer", "", http.StatusUnauthorized},
	} {
		t.Run(tt.name, func(t *testing.T) {
			claims := sessionClaims{Username: "alice", Method: methodKeycloak, Issuer: tt.issuer, Groups: []string{"/operators"}}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, sessionRequest(t, sm, claims, "/api/hosts"))
			if rec.Code != tt.wantStatus {
				t.Errorf("session status = %d, want %d", rec.Code, tt.wantStatus)
			}
		})
	}
}

func TestLogoutClearsSessionAndOIDCAttempts(t *testing.T) {
	sm := newTestSessionManager(t, 60)
	h := authRoutes(sm, loginPage{}, nil)
	attemptCookies := []string{
		"cerebra_oauth_state", "cerebra_oauth_nonce", "cerebra_oauth_verifier",
		"cerebra_oauth_state_keycloak", "cerebra_oauth_nonce_keycloak", "cerebra_oauth_verifier_keycloak",
		"cerebra_oauth_state_gitlab", "cerebra_oauth_nonce_gitlab", "cerebra_oauth_verifier_gitlab",
	}

	rec := httptest.NewRecorder()
	req := sessionRequest(t, sm, sessionClaims{Username: "alice", Method: methodDex}, "/auth/logout")
	for _, name := range attemptCookies {
		req.AddCookie(&http.Cookie{Name: name, Value: "pending"})
	}
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusFound {
		t.Fatalf("GET /auth/logout = %d, want 302", rec.Code)
	}
	if loc := rec.Header().Get("Location"); loc != "/auth/login" {
		t.Errorf("Location = %q, want /auth/login", loc)
	}
	cleared := map[string]bool{}
	for _, c := range rec.Result().Cookies() {
		if c.Value == "" && c.MaxAge < 0 && c.Path == "/" && c.HttpOnly && c.Secure {
			cleared[c.Name] = true
		}
	}
	for _, name := range append(attemptCookies, sessionCookieName, bindingCookieName) {
		if !cleared[name] {
			t.Errorf("logout did not expire %s", name)
		}
	}
}
