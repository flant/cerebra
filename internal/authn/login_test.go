package authn

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"golang.org/x/crypto/bcrypt"

	"github.com/flant/cerebra/internal/config"
)

func TestLoginPageOnlyOffersConfiguredMethods(t *testing.T) {
	const secret = "test-secret-0123456789"
	for _, tt := range []struct {
		name                string
		basic, dex          bool
		disabledRoute       string
		disabledRouteMethod string
		disabledRouteStatus int
	}{
		{"Basic only", true, false, "/auth/dex/login", http.MethodGet, http.StatusNotFound},
		{"Dex only", false, true, "/auth/login", http.MethodPost, http.StatusMethodNotAllowed},
		{"both", true, true, "", "", 0},
	} {
		t.Run(tt.name, func(t *testing.T) {
			cfg := config.AuthConfig{Session: config.SessionConfig{Secret: secret}, Roles: testRoles(t)}
			if tt.basic {
				hash, err := bcrypt.GenerateFromPassword([]byte("fixture"), bcrypt.MinCost)
				if err != nil {
					t.Fatal(err)
				}
				cfg.BasicUsers = []config.BasicUser{{Username: "test", PasswordHash: string(hash)}}
			}
			if tt.dex {
				cfg.Dex = &config.OIDCConfig{Issuer: "https://dex.test", ClientID: "test", ClientSecret: "fixture",
					RedirectURL: "https://cerebra.test/auth/callback"}
			}
			gate, err := NewGate(cfg, nil, testLogger(), "test")
			if err != nil {
				t.Fatal(err)
			}
			rec := httptest.NewRecorder()
			gate.Routes.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/auth/login?returnTo=%2Fdev%2Foverview", nil))
			body := rec.Body.String()
			if rec.Code != http.StatusOK || strings.Contains(body, `action="/auth/login?returnTo=%2Fdev%2Foverview"`) != tt.basic ||
				strings.Contains(body, `href="/auth/dex/login?returnTo=%2Fdev%2Foverview"`) != tt.dex {
				t.Fatalf("login page did not offer the configured methods (status %d)", rec.Code)
			}
			if !strings.Contains(body, "color-scheme: dark;") {
				t.Error("login page must use the dark color scheme")
			}
			if rec.Header().Get("Cache-Control") != "no-store" {
				t.Error("login page must not be cached")
			}
			if tt.disabledRoute != "" {
				rec = httptest.NewRecorder()
				gate.Routes.ServeHTTP(rec, httptest.NewRequest(tt.disabledRouteMethod, tt.disabledRoute, nil))
				if rec.Code != tt.disabledRouteStatus {
					t.Errorf("disabled route status = %d, want %d", rec.Code, tt.disabledRouteStatus)
				}
			}
		})
	}
}

func TestLoginPageProviderLinks(t *testing.T) {
	cfg := config.AuthConfig{
		Dex:      &config.OIDCConfig{Issuer: "https://dex.test"},
		Keycloak: &config.OIDCConfig{Issuer: "https://keycloak.test"},
		GitLab:   &config.OIDCConfig{Issuer: "https://gitlab.test"},
	}
	page := loginPage{basic: true, providers: configuredOIDCProviders(cfg)}
	rec := httptest.NewRecorder()
	page.handleLogin(rec, httptest.NewRequest(http.MethodGet, "/auth/login?returnTo=%2Fdev%2Foverview", nil))

	body := rec.Body.String()
	for _, provider := range []struct{ method, label string }{
		{"dex", "Dex"},
		{"keycloak", "Keycloak"},
		{"gitlab", "GitLab"},
	} {
		href := "/auth/" + provider.method + "/login?returnTo=%2Fdev%2Foverview"
		want := `href="` + href + `">Sign in with ` + provider.label + `</a>`
		if !strings.Contains(body, want) {
			t.Errorf("missing text-only sign-in link for %s with the original return path", provider.label)
		}
	}
}

func TestCombinedLoginReplacesSessionWithoutCombiningRoles(t *testing.T) {
	const username = "alice@example.com"
	const secret = "test-secret-0123456789"
	fake := newFakeDex(t, "cerebra")
	hash, err := bcrypt.GenerateFromPassword([]byte("fixture-password"), bcrypt.MinCost)
	if err != nil {
		t.Fatal(err)
	}
	auth := config.AuthConfig{
		BasicUsers: []config.BasicUser{{Username: username, PasswordHash: string(hash)}},
		Dex: &config.OIDCConfig{
			Issuer: fake.srv.URL, ClientID: "cerebra", ClientSecret: "fixture",
			RedirectURL: "https://" + testAudience + "/auth/callback",
		},
		Session: config.SessionConfig{Secret: secret},
		Roles:   testRoles(t),
	}
	hosts := []config.Host{
		{Name: "dev", RoleMapping: config.HostRoleMapping{BasicUsers: map[string]string{username: "admin"}}},
		{Name: "prod", RoleMapping: config.HostRoleMapping{DexGroups: map[string]string{"operators": "viewer"}}},
	}
	gate, err := NewGate(auth, hosts, testLogger(), "test")
	if err != nil {
		t.Fatal(err)
	}
	handler := gate.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		principal, _ := FromContext(r.Context())
		_, _ = fmt.Fprintf(w, "%s:%s:%s", principal.Username, principal.ForHost("dev").Role, principal.ForHost("prod").Role)
	}))
	request := func(method, path, body string, cookies ...*http.Cookie) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "https://"+testAudience+path, strings.NewReader(body))
		if method == http.MethodPost {
			r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		}
		for _, cookie := range cookies {
			r.AddCookie(cookie)
		}
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, r)
		return rec
	}
	sessionCookies := func(rec *httptest.ResponseRecorder) []*http.Cookie {
		t.Helper()
		var cookies []*http.Cookie
		for _, cookie := range rec.Result().Cookies() {
			if (cookie.Name == sessionCookieName || cookie.Name == bindingCookieName) && cookie.MaxAge > 0 {
				cookies = append(cookies, cookie)
			}
		}
		if len(cookies) != 2 {
			t.Fatalf("no session issued, HTTP %d: %s", rec.Code, rec.Body.String())
		}
		return cookies
	}

	form := url.Values{"username": {username}, "password": {"fixture-password"}}
	basic := sessionCookies(request(http.MethodPost, "/auth/login", form.Encode()))
	if got := request(http.MethodGet, "/api/whoami", "", basic...).Body.String(); got != username+":admin:" {
		t.Fatalf("Basic session grants = %q", got)
	}

	start := request(http.MethodGet, "/auth/dex/login?returnTo=%2Fprod%2Foverview", "", basic...)
	if start.Code != http.StatusFound {
		t.Fatalf("Dex start = %d, want 302: %s", start.Code, start.Body.String())
	}
	code, state := fake.authorize(t, start.Header().Get("Location"), []string{"operators"})
	callback := "/auth/callback?" + url.Values{"code": {code}, "state": {state}}.Encode()
	rec := request(http.MethodGet, callback, "", append(start.Result().Cookies(), basic...)...)
	dex := sessionCookies(rec)
	if dex[0].Value == basic[0].Value || dex[1].Value == basic[1].Value || rec.Header().Get("Location") != "/prod/overview" {
		t.Fatal("Dex callback must mint a new session and redirect to the original page")
	}
	if got := request(http.MethodGet, "/api/whoami", "", dex...).Body.String(); got != username+"::viewer" {
		t.Fatalf("Dex session grants = %q", got)
	}

	basicAgain := request(http.MethodPost, "/auth/login", form.Encode(), append(start.Result().Cookies(), dex...)...)
	if got := request(http.MethodGet, "/api/whoami", "", sessionCookies(basicAgain)...).Body.String(); got != username+":admin:" {
		t.Fatalf("second Basic session grants = %q", got)
	}
	expired := 0
	for _, cookie := range basicAgain.Result().Cookies() {
		if cookie.Name != sessionCookieName && cookie.MaxAge < 0 {
			expired++
		}
	}
	if expired != 3 {
		t.Fatalf("Basic login cleared %d pending Dex cookies, want 3", expired)
	}
}
