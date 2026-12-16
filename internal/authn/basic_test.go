package authn

import (
	"bytes"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/bcrypt"

	"github.com/flant/cerebra/internal/config"
)

// testRoles builds the built-in role table (viewer/admin) plus a custom
// role used to check per-permission behavior.
func testRoles(t *testing.T) config.Roles {
	t.Helper()
	roles, err := config.BuildRoles(map[string][]config.Permission{
		"snapshot-operator": {config.PermClusterRead, config.PermSnapshotRead, config.PermSnapshotWrite},
	})
	if err != nil {
		t.Fatalf("BuildRoles: %v", err)
	}
	return roles
}

func TestBasicVerifier(t *testing.T) {
	hash, err := bcrypt.GenerateFromPassword([]byte("s3cret"), bcrypt.MinCost)
	if err != nil {
		t.Fatalf("GenerateFromPassword: %v", err)
	}
	v := newBasicVerifier([]config.BasicUser{
		{Username: "admin", PasswordHash: string(hash)},
	})

	if !v.verify("admin", "s3cret") {
		t.Fatal("configured credentials should authenticate")
	}
	if v.verify("admin", "wrong") {
		t.Error("verify(admin, wrong) should fail")
	}
	if v.verify("nobody", "s3cret") {
		t.Error("verify(nobody, ...) should fail")
	}
}

func newTestBasicAuthenticator(t *testing.T) *basicAuthenticator {
	t.Helper()
	hash, err := bcrypt.GenerateFromPassword([]byte("s3cret"), bcrypt.MinCost)
	if err != nil {
		t.Fatalf("GenerateFromPassword: %v", err)
	}
	sm, err := newSessionManager(config.SessionConfig{Secret: "0123456789abcdef", CookieSecure: boolPtr(false)})
	if err != nil {
		t.Fatalf("newSessionManager: %v", err)
	}
	auth := config.AuthConfig{
		BasicUsers: []config.BasicUser{{Username: "admin", PasswordHash: string(hash)}},
		Roles:      testRoles(t),
	}
	hosts := []config.Host{{Name: "dev", RoleMapping: config.HostRoleMapping{BasicUsers: map[string]string{"admin": "admin"}}}}
	return newBasicAuthenticator(auth.BasicUsers, newRolePolicy(auth, hosts), sm, testLogger(), loginPage{basic: true, version: "test-version"})
}

func boolPtr(b bool) *bool { return &b }

func testLogger() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

func TestBasicLoginPageAndLogout(t *testing.T) {
	a := newTestBasicAuthenticator(t)

	// GET renders the form without attempting authentication.
	getReq := httptest.NewRequest(http.MethodGet, "/auth/login", nil)
	getRec := httptest.NewRecorder()
	a.page.handleLogin(getRec, getReq)
	if getRec.Code != http.StatusOK || !strings.Contains(getRec.Body.String(), "<form") {
		t.Fatalf("GET /auth/login = %d, body %q; want 200 with a form", getRec.Code, getRec.Body.String())
	}

	// Wrong credentials: form re-rendered with an error, no cookie set.
	badForm := url.Values{"username": {"admin"}, "password": {"wrong"}}
	badReq := httptest.NewRequest(http.MethodPost, "/auth/login", strings.NewReader(badForm.Encode()))
	badReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	badRec := httptest.NewRecorder()
	a.handleLogin(badRec, badReq)
	if badRec.Code != http.StatusUnauthorized || len(badRec.Result().Cookies()) != 0 {
		t.Fatalf("bad login = %d, cookies %v; want 401 with no cookie", badRec.Code, badRec.Result().Cookies())
	}

	// Correct credentials: redirect plus a session cookie minted.
	goodForm := url.Values{"username": {"admin"}, "password": {"s3cret"}}
	goodReq := httptest.NewRequest(http.MethodPost, "/auth/login", strings.NewReader(goodForm.Encode()))
	goodReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	goodRec := httptest.NewRecorder()
	a.handleLogin(goodRec, goodReq)
	if goodRec.Code != http.StatusFound {
		t.Fatalf("good login = %d; want 302 redirect", goodRec.Code)
	}
	cookies := goodRec.Result().Cookies()
	if len(cookies) != 2 {
		t.Fatalf("good login set %d cookies, want session and binding", len(cookies))
	}

	// The minted cookie authenticates against the session middleware.
	mw := sessionMiddleware(a.session, a.policy)
	authedReq := httptest.NewRequest(http.MethodGet, "/api/me", nil)
	for _, cookie := range cookies {
		authedReq.AddCookie(cookie)
	}
	var sawPrincipal bool
	handler := mw(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, sawPrincipal = FromContext(r.Context())
	}))
	handler.ServeHTTP(httptest.NewRecorder(), authedReq)
	if !sawPrincipal {
		t.Error("request with the minted cookie should authenticate")
	}

	// Logout clears the cookie and sends the browser back to the login page.
	logoutRec := httptest.NewRecorder()
	authRoutes(a.session, a.page, a).ServeHTTP(logoutRec, httptest.NewRequest(http.MethodGet, "/auth/logout", nil))
	if logoutRec.Code != http.StatusFound || logoutRec.Header().Get("Location") != "/auth/login" {
		t.Fatalf("logout = %d, Location %q; want 302 to /auth/login", logoutRec.Code, logoutRec.Header().Get("Location"))
	}
	logoutCookies := logoutRec.Result().Cookies()
	if len(logoutCookies) != 2 || logoutCookies[0].MaxAge >= 0 || logoutCookies[1].MaxAge >= 0 {
		t.Fatalf("logout cookies = %v; want session and binding expired", logoutCookies)
	}

	// After logout, the same (now-cleared) cookie no longer authenticates a
	// browser navigation - it's redirected to the login page instead.
	postLogoutReq := httptest.NewRequest(http.MethodGet, "/overview", nil)
	postLogoutReq.Header.Set("Accept", "text/html")
	postLogoutRec := httptest.NewRecorder()
	handler.ServeHTTP(postLogoutRec, postLogoutReq)
	if postLogoutRec.Code != http.StatusFound || !strings.HasPrefix(postLogoutRec.Header().Get("Location"), "/auth/login") {
		t.Fatalf("post-logout request = %d, Location %q; want redirect to /auth/login", postLogoutRec.Code, postLogoutRec.Header().Get("Location"))
	}
}

// postLogin submits credentials and returns what the handler logged.
func postLogin(t *testing.T, a *basicAuthenticator, username, password, realIP string) (*httptest.ResponseRecorder, string) {
	t.Helper()
	var logs bytes.Buffer
	a.logger = slog.New(slog.NewTextHandler(&logs, nil))

	form := url.Values{"username": {username}, "password": {password}}
	r := httptest.NewRequest(http.MethodPost, "/auth/login", strings.NewReader(form.Encode()))
	r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if realIP != "" {
		r.Header.Set("X-Real-IP", realIP)
	}
	rec := httptest.NewRecorder()
	a.handleLogin(rec, r)
	return rec, logs.String()
}

func TestBasicLoginAuditsFailure(t *testing.T) {
	rec, logs := postLogin(t, newTestBasicAuthenticator(t), "admin", "hunter2", "203.0.113.7")

	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("bad login = %d, want 401", rec.Code)
	}
	for _, want := range []string{"login failed", "component=audit", "user=admin", "remote=203.0.113.7"} {
		if !strings.Contains(logs, want) {
			t.Errorf("audit log = %q, want it to contain %q", logs, want)
		}
	}
	// The whole point of echoing the username but not the password.
	if strings.Contains(logs, "hunter2") {
		t.Errorf("the submitted password reached the audit log: %q", logs)
	}
}

func TestBasicLoginAuditsSuccess(t *testing.T) {
	rec, logs := postLogin(t, newTestBasicAuthenticator(t), "admin", "s3cret", "203.0.113.7")

	if rec.Code != http.StatusFound {
		t.Fatalf("good login = %d, want 302", rec.Code)
	}
	for _, want := range []string{"component=audit", "user=admin", "cluster_roles=map[dev:admin]", "remote=203.0.113.7"} {
		if !strings.Contains(logs, want) {
			t.Errorf("audit log = %q, want it to contain %q", logs, want)
		}
	}
	if strings.Contains(logs, "s3cret") {
		t.Errorf("the submitted password reached the audit log: %q", logs)
	}
}

// Without X-Real-IP the peer address is the only caller identity there is.
func TestBasicLoginAuditFallsBackToPeerAddress(t *testing.T) {
	_, logs := postLogin(t, newTestBasicAuthenticator(t), "admin", "wrong", "")

	if !strings.Contains(logs, "remote=192.0.2.1") {
		t.Errorf("audit log = %q, want the peer address httptest assigns", logs)
	}
}

// Only a POST is a sign-in attempt: a HEAD from a monitor or a link preview
// used to land in the audit log as a failed login with an empty user.
func TestBasicLoginMethods(t *testing.T) {
	a := newTestBasicAuthenticator(t)
	var logs bytes.Buffer
	a.logger = slog.New(slog.NewTextHandler(&logs, nil))
	routes := authRoutes(a.session, a.page, a)

	head := httptest.NewRecorder()
	routes.ServeHTTP(head, httptest.NewRequest(http.MethodHead, "/auth/login", nil))
	if head.Code != http.StatusOK {
		t.Errorf("HEAD /auth/login = %d; want 200", head.Code)
	}
	put := httptest.NewRecorder()
	routes.ServeHTTP(put, httptest.NewRequest(http.MethodPut, "/auth/login", nil))
	if put.Code != http.StatusMethodNotAllowed {
		t.Errorf("PUT /auth/login = %d; want 405", put.Code)
	}
	if strings.Contains(logs.String(), "login failed") {
		t.Errorf("no credentials were posted, yet the audit log has: %s", logs.String())
	}
}

func TestBasicLoginThrottlesRepeatedAttempts(t *testing.T) {
	a := newTestBasicAuthenticator(t)
	for range loginUserAttempts {
		response, _ := postLogin(t, a, "admin", "incorrect", "203.0.113.7")
		if response.Code != http.StatusUnauthorized {
			t.Fatalf("first attempts: got %d, want 401", response.Code)
		}
	}
	response, _ := postLogin(t, a, "admin", "s3cret", "203.0.113.8")
	if response.Code != http.StatusTooManyRequests || response.Header().Get("Retry-After") == "" || len(response.Result().Cookies()) != 0 {
		t.Fatalf("throttled login: got status %d, headers %v", response.Code, response.Header())
	}
	response, _ = postLogin(t, a, "unknown", "incorrect", "203.0.113.7")
	if response.Code != http.StatusUnauthorized {
		t.Fatalf("other username: got %d, want 401", response.Code)
	}
}

func TestLoginLimits(t *testing.T) {
	now := time.Now()
	var limits loginLimits
	for range loginConcurrency {
		if limits.reserve("user", now) != 0 {
			t.Fatal("login was throttled before the concurrency limit")
		}
	}
	if limits.reserve("other", now) != time.Second {
		t.Fatal("concurrent bcrypt limit did not apply")
	}
	for range loginConcurrency {
		limits.release()
	}
	for attempt := loginConcurrency; attempt < loginAllAttempts; attempt++ {
		if limits.reserve(fmt.Sprintf("user-%d", attempt), now) != 0 {
			t.Fatal("login was throttled before the global limit")
		}
		limits.release()
	}
	if limits.reserve("other", now) != loginWindow {
		t.Fatal("global limit did not apply")
	}
	if limits.reserve("other", now.Add(loginWindow)) != 0 {
		t.Fatal("global budget did not reset after the window")
	}
}
