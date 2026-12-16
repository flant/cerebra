package authn

import (
	"bytes"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/flant/cerebra/internal/config"
)

func TestRoleForGroups(t *testing.T) {
	roles := testRoles(t)
	roles["snapshot-reader"] = map[config.Permission]bool{config.PermSnapshotRead: true}
	roles["full-snapshot-operator"] = map[config.Permission]bool{
		config.PermClusterRead:       true,
		config.PermIndexTemplateRead: true,
		config.PermSnapshotRead:      true,
		config.PermSnapshotWrite:     true,
	}
	groupRoles := map[string]string{
		"ops-team":           config.RoleAdmin,
		"read-team":          config.RoleViewer,
		"snapshot-readers":   "snapshot-reader",
		"snapshot-team":      "snapshot-operator",
		"full-snapshot-team": "full-snapshot-operator",
	}

	cases := []struct {
		name     string
		groups   []string
		wantRole string
		wantOK   bool
	}{
		{"admin group", []string{"ops-team"}, config.RoleAdmin, true},
		{"viewer group", []string{"read-team"}, config.RoleViewer, true},
		{"custom role", []string{"snapshot-team"}, "snapshot-operator", true},
		{"no matching group", []string{"nobody-cares"}, "", false},
		{"empty groups", nil, "", false},
		{"widest role wins", []string{"read-team", "ops-team"}, config.RoleAdmin, true},
		{"viewer beats a narrower custom role", []string{"read-team", "snapshot-readers"}, config.RoleViewer, true},
		{"equal permission counts use role name", []string{"read-team", "snapshot-team"}, "snapshot-operator", true},
		{"wider custom role beats viewer", []string{"read-team", "full-snapshot-team"}, "full-snapshot-operator", true},
		{"viewer plus unknown group", []string{"read-team", "nobody-cares"}, config.RoleViewer, true},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			role, ok := roleForGroups(tc.groups, groupRoles, roles)
			if ok != tc.wantOK || role != tc.wantRole {
				t.Fatalf("roleForGroups(%v) = (%q, %v), want (%q, %v)", tc.groups, role, ok, tc.wantRole, tc.wantOK)
			}
		})
	}
}

// unreachableIssuer returns a well-formed URL nothing listens on, so
// discovery fails at once instead of waiting out the 15s timeout.
func unreachableIssuer(t *testing.T) string {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	issuer := srv.URL
	srv.Close()
	return issuer
}

func newTestDexAuthenticator(auth config.AuthConfig, hosts []config.Host, sm *sessionManager, logger Logger) *oidcAuthenticator {
	return newOIDCAuthenticator(configuredOIDCProviders(auth)[0], newRolePolicy(auth, hosts), sm, logger)
}

func newDownDex(t *testing.T, sm *sessionManager) *oidcAuthenticator {
	t.Helper()
	return newTestDexAuthenticator(config.AuthConfig{

		Dex: &config.OIDCConfig{
			Issuer: unreachableIssuer(t), ClientID: "cerebra", ClientSecret: "s",
			RedirectURL: "https://" + testAudience + "/auth/callback",
		},
		Roles: testRoles(t),
	}, []config.Host{{Name: "dev", RoleMapping: config.HostRoleMapping{DexGroups: map[string]string{"admins": "admin"}}}}, sm, testLogger())
}

// Discovery runs on first use, so an issuer that is down must not stop
// cerebra from starting or invalidate the sessions it already minted.
func TestDexOutageLeavesExistingSessionsWorking(t *testing.T) {
	sm := newTestSessionManager(t, 60)
	d := newDownDex(t, sm)
	if d.httpClient.Timeout != 15*time.Second {
		t.Errorf("OIDC HTTP timeout = %s, want 15s", d.httpClient.Timeout)
	}

	rec := httptest.NewRecorder()
	authRoutes(sm, loginPage{providers: []oidcProvider{d.provider}}, nil, d).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "https://"+testAudience+"/auth/dex/login", nil))
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("GET /auth/dex/login with Dex down = %d, want 502", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "temporarily unavailable") {
		t.Errorf("body = %q, want it to say authentication is temporarily unavailable", rec.Body.String())
	}

	var reached bool
	gated := sessionMiddleware(sm, d.policy)(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { reached = true }))
	claims := sessionClaims{Username: "alice", Method: methodDex, Issuer: d.provider.config.Issuer, Groups: []string{"admins"}}
	gated.ServeHTTP(httptest.NewRecorder(), sessionRequest(t, sm, claims, "/api/hosts"))
	if !reached {
		t.Error("a session minted before the outage stopped working while Dex was down")
	}
	claims.Issuer = ""
	missing := httptest.NewRecorder()
	gated.ServeHTTP(missing, sessionRequest(t, sm, claims, "/api/hosts"))
	if missing.Code != http.StatusUnauthorized {
		t.Error("a Dex session without an issuer must not authenticate")
	}
}

func TestDexCallbackAuditsLogins(t *testing.T) {
	const host = testAudience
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
	}, []config.Host{{Name: "dev", RoleMapping: config.HostRoleMapping{DexGroups: map[string]string{"admins": "admin"}}}}, sm, testLogger())
	routes := authRoutes(sm, loginPage{providers: []oidcProvider{d.provider}}, nil, d)

	callback := func(t *testing.T, groups []string) (*httptest.ResponseRecorder, string) {
		t.Helper()
		rec := httptest.NewRecorder()
		routes.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "https://"+host+"/auth/dex/login", nil))
		code, state := fake.authorize(t, rec.Header().Get("Location"), groups)

		var logs bytes.Buffer
		d.logger = slog.New(slog.NewTextHandler(&logs, nil))
		req := httptest.NewRequest(http.MethodGet, "https://"+host+"/auth/callback?code="+url.QueryEscape(code)+"&state="+url.QueryEscape(state), nil)
		req.Header.Set("X-Real-IP", "203.0.113.7")
		for _, c := range rec.Result().Cookies() {
			req.AddCookie(c)
		}
		out := httptest.NewRecorder()
		routes.ServeHTTP(out, req)
		return out, logs.String()
	}

	t.Run("mapped group", func(t *testing.T) {
		rec, logs := callback(t, []string{"admins"})
		if rec.Code != http.StatusFound {
			t.Fatalf("callback = %d, want 302 (body %q)", rec.Code, rec.Body.String())
		}
		for _, want := range []string{"component=audit", "provider=dex", "issuer=" + fake.srv.URL, "subject=user-1", "user=alice@example.com", "cluster_roles=map[dev:admin]", "remote=203.0.113.7"} {
			if !strings.Contains(logs, want) {
				t.Errorf("audit log = %q, want it to contain %q", logs, want)
			}
		}
	})

	t.Run("unmapped group names what was rejected", func(t *testing.T) {
		rec, logs := callback(t, []string{"developers"})
		if rec.Code != http.StatusForbidden {
			t.Fatalf("callback = %d, want 403 (body %q)", rec.Code, rec.Body.String())
		}
		for _, want := range []string{"login denied", "component=audit", "provider=dex", "issuer=" + fake.srv.URL, "subject=user-1", "email=alice@example.com", "developers", "remote=203.0.113.7"} {
			if !strings.Contains(logs, want) {
				t.Errorf("audit log = %q, want it to contain %q", logs, want)
			}
		}
	})
}

func TestSanitizeReturnTo(t *testing.T) {
	cases := map[string]string{
		"":                 defaultReturnTo,
		"/local/overview":  "/local/overview",
		"//evil.example/x": defaultReturnTo,
		"https://evil.com": defaultReturnTo,
		"relative/path":    defaultReturnTo,
		// Browsers read "\" as "/": both are protocol-relative.
		"/\\evil.example":           defaultReturnTo,
		"\\/evil.example":           defaultReturnTo,
		"/x\r\nSet-Cookie":          defaultReturnTo,
		"/local/overview?tab=nodes": "/local/overview?tab=nodes",
	}
	for in, want := range cases {
		if got := sanitizeReturnTo(in); got != want {
			t.Errorf("sanitizeReturnTo(%q) = %q, want %q", in, got, want)
		}
	}
}
