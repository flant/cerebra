package authn

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"

	"github.com/flant/cerebra/internal/config"
)

func TestOIDCProviderScopes(t *testing.T) {
	for _, tt := range []struct {
		method authMethod
		scopes []string
		want   []string
	}{
		{methodDex, nil, []string{"openid", "profile", "email", "groups"}},
		{methodKeycloak, nil, []string{"openid", "profile", "email"}},
		{methodKeycloak, []string{}, []string{"openid", "profile", "email"}},
		{methodGitLab, nil, []string{"openid"}},
		{methodKeycloak, []string{"openid", "operators"}, []string{"openid", "operators"}},
	} {
		provider := oidcProvider{method: tt.method, config: &config.OIDCConfig{Scopes: tt.scopes}}
		auth := newOIDCAuthenticator(provider, rolePolicy{}, nil, testLogger())
		if !slices.Equal(auth.oauth2Config.Scopes, tt.want) {
			t.Errorf("%s with scopes %v requests %v, want %v", tt.method, tt.scopes, auth.oauth2Config.Scopes, tt.want)
		}
	}
}

func TestSignInCookieAttributes(t *testing.T) {
	const origin = "https://" + testAudience
	fake := newFakeDex(t, "cerebra")
	hosts := []config.Host{{
		Name: "dev", RoleMapping: config.HostRoleMapping{DexGroups: map[string]string{"ops": config.RoleViewer}},
	}}
	for _, tc := range []struct {
		name       string
		configured *bool
		secure     bool
	}{
		{"default", nil, true},
		{"enabled", boolPtr(true), true},
		{"disabled", boolPtr(false), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			gate, err := NewGate(config.AuthConfig{
				Dex:     &config.OIDCConfig{Issuer: fake.srv.URL, ClientID: fake.clientID, ClientSecret: "fixture", RedirectURL: origin + "/auth/callback"},
				Session: config.SessionConfig{Secret: "test-secret-0123456789", TTLMinutes: 45, CookieSecure: tc.configured},
				Roles:   testRoles(t),
			}, hosts, testLogger(), "")
			if err != nil {
				t.Fatal(err)
			}
			request := func(path string, cookies []*http.Cookie) *http.Response {
				t.Helper()
				req := httptest.NewRequest(http.MethodGet, origin+path, nil)
				for _, c := range cookies {
					if c.MaxAge >= 0 {
						req.AddCookie(c)
					}
				}
				rec := httptest.NewRecorder()
				gate.Routes.ServeHTTP(rec, req)
				if rec.Code != http.StatusFound {
					t.Fatalf("%s returned %d, want 302", req.URL.Path, rec.Code)
				}
				return rec.Result()
			}
			check := func(cookies []*http.Cookie, wantAge map[string]int) {
				t.Helper()
				for _, c := range cookies {
					age, ok := wantAge[c.Name]
					if !ok {
						t.Fatalf("unexpected cookie %q", c.Name)
					}
					delete(wantAge, c.Name)
					if c.Path != "/" || c.Domain != "" || !c.HttpOnly || c.SameSite != http.SameSiteLaxMode || c.Secure != tc.secure {
						t.Errorf("%s: path=%q domain=%q HttpOnly=%t SameSite=%v Secure=%t", c.Name, c.Path, c.Domain, c.HttpOnly, c.SameSite, c.Secure)
					}
					if c.MaxAge != age || (c.Value == "") != (age < 0) {
						t.Errorf("%s: MaxAge=%d empty=%t, want MaxAge=%d", c.Name, c.MaxAge, c.Value == "", age)
					}
				}
				if len(wantAge) != 0 {
					t.Errorf("missing cookies and expected ages: %v", wantAge)
				}
			}

			login := request("/auth/dex/login", nil)
			attempt := login.Cookies()
			check(attempt, map[string]int{
				"cerebra_oauth_state": 600, "cerebra_oauth_nonce": 600, "cerebra_oauth_verifier": 600,
			})
			code, state := fake.authorize(t, login.Header.Get("Location"), []string{"ops"})
			query := url.Values{"code": {code}, "state": {state}}
			session := request("/auth/callback?"+query.Encode(), attempt).Cookies()
			check(session, map[string]int{
				"cerebra_oauth_state": -1, "cerebra_oauth_nonce": -1, "cerebra_oauth_verifier": -1,
				"cerebra_session": 45 * 60, "cerebra_binding": config.DefaultSessionMaxLifetimeMinutes * 60,
			})
			check(request("/auth/logout", session).Cookies(), map[string]int{"cerebra_session": -1, "cerebra_binding": -1})
		})
	}
}

func TestOIDCProvidersKeepAttemptsAndRolesSeparate(t *testing.T) {
	const origin = "https://" + testAudience
	const group = "platform/operators"
	keycloak := newFakeOIDC(t, "keycloak", "groups")
	gitlab := newFakeOIDC(t, "gitlab", "groups_direct")
	auth := config.AuthConfig{
		Keycloak: &config.OIDCConfig{Issuer: keycloak.srv.URL, ClientID: "keycloak", ClientSecret: "fixture", RedirectURL: origin + "/auth/keycloak/callback"},
		GitLab:   &config.OIDCConfig{Issuer: gitlab.srv.URL, ClientID: "gitlab", ClientSecret: "fixture", RedirectURL: origin + "/auth/gitlab/callback"},
		Session:  config.SessionConfig{Secret: "test-secret-0123456789"},
		Roles:    testRoles(t),
	}
	hosts := []config.Host{{
		Name: "dev",
		RoleMapping: config.HostRoleMapping{
			KeycloakGroups: map[string]string{group: config.RoleAdmin},
			GitLabGroups:   map[string]string{group: config.RoleViewer},
		},
	}}
	newReplica := func() http.Handler {
		gate, err := NewGate(auth, hosts, testLogger(), "")
		if err != nil {
			t.Fatal(err)
		}
		return gate.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			principal, _ := FromContext(r.Context())
			_, _ = w.Write([]byte(principal.ForHost("dev").Role))
		}))
	}
	login, callback := newReplica(), newReplica()
	request := func(path string, cookies ...*http.Cookie) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, origin+path, nil)
		for _, cookie := range cookies {
			r.AddCookie(cookie)
		}
		rec := httptest.NewRecorder()
		// Finish the flow on another replica, then use its session on the first.
		handler := login
		if strings.Contains(path, "/callback?") {
			handler = callback
		}
		handler.ServeHTTP(rec, r)
		return rec
	}
	start := func(method string, fake *fakeDex, groups []string) (url.Values, []*http.Cookie) {
		t.Helper()
		rec := request("/auth/" + method + "/login?returnTo=%2Fapi%2Fhosts")
		if rec.Code != http.StatusFound {
			t.Fatalf("%s login = %d, want 302: %s", method, rec.Code, rec.Body.String())
		}
		code, state := fake.authorize(t, rec.Header().Get("Location"), groups)
		return url.Values{"code": {code}, "state": {state}}, rec.Result().Cookies()
	}
	checkRole := func(path string, cookies []*http.Cookie, wantRole string) {
		t.Helper()
		callback := request(path, cookies...)
		if callback.Code != http.StatusFound || callback.Header().Get("Location") != "/api/hosts" {
			t.Fatalf("callback = %d to %q: %s", callback.Code, callback.Header().Get("Location"), callback.Body.String())
		}
		rec := request("/api/hosts", callback.Result().Cookies()...)
		if rec.Code != http.StatusOK || rec.Body.String() != wantRole {
			t.Errorf("session role = %q (HTTP %d), want %q", rec.Body.String(), rec.Code, wantRole)
		}
	}

	page := request("/auth/login")
	for _, name := range []string{"Keycloak", "GitLab"} {
		if !strings.Contains(page.Body.String(), "Sign in with "+name) {
			t.Errorf("login page omitted %s", name)
		}
	}
	if strings.Contains(page.Body.String(), "Sign in with Dex") {
		t.Error("login page offered unconfigured Dex")
	}

	keycloakQuery, keycloakCookies := start("keycloak", keycloak, []string{group})
	gitlabQuery, gitlabCookies := start("gitlab", gitlab, []string{group})
	allCookies := append(keycloakCookies, gitlabCookies...)
	if rec := request("/auth/gitlab/callback?"+keycloakQuery.Encode(), allCookies...); rec.Code != http.StatusBadRequest {
		t.Errorf("GitLab callback with Keycloak state = %d, want 400", rec.Code)
	}
	checkRole("/auth/keycloak/callback?"+keycloakQuery.Encode(), allCookies, config.RoleAdmin)
	checkRole("/auth/gitlab/callback?"+gitlabQuery.Encode(), allCookies, config.RoleViewer)

	noGroupQuery, noGroupCookies := start("gitlab", gitlab, nil)
	rec := request("/auth/gitlab/callback?"+noGroupQuery.Encode(), noGroupCookies...)
	if rec.Code != http.StatusForbidden {
		t.Errorf("GitLab callback with no direct membership = %d, want 403", rec.Code)
	}
	for _, cookie := range rec.Result().Cookies() {
		if cookie.Name == sessionCookieName {
			t.Error("GitLab login with no matching group created a session")
		}
	}

	nestedQuery, nestedCookies := start("keycloak", keycloak, []string{group + "/subgroup"})
	if rec := request("/auth/keycloak/callback?"+nestedQuery.Encode(), nestedCookies...); rec.Code != http.StatusForbidden {
		t.Errorf("Keycloak callback for only a subgroup = %d, want 403", rec.Code)
	}
}
