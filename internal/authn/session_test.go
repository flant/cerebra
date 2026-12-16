package authn

import (
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"

	"github.com/flant/cerebra/internal/config"
)

const testAudience = "cerebra.example.com"

func newTestSessionManager(t *testing.T, ttlMinutes int) *sessionManager {
	t.Helper()
	sm, err := newSessionManager(config.SessionConfig{Secret: "test-secret-0123456789", TTLMinutes: ttlMinutes})
	if err != nil {
		t.Fatalf("newSessionManager: %v", err)
	}
	return sm
}

func testClaims(username string, mode authMethod, iat, exp time.Time) sessionClaims {
	return sessionClaims{Username: username, Method: mode, Aud: testAudience, Iat: iat.Unix(), Exp: exp.Unix()}
}

func TestSessionSignVerifyRoundTrip(t *testing.T) {
	sm := newTestSessionManager(t, 60)
	now := time.Now()
	want := testClaims("alice", methodDex, now, now.Add(time.Hour))

	token, err := sm.sign(want)
	if err != nil {
		t.Fatalf("sign: %v", err)
	}
	got, err := sm.verify(token, testAudience)
	if err != nil {
		t.Fatalf("verify: %v", err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("verify() = %+v, want %+v", got, want)
	}
}

func TestSessionVerifyRejectsTampering(t *testing.T) {
	sm := newTestSessionManager(t, 60)
	now := time.Now()
	token, err := sm.sign(testClaims("alice", methodBasic, now, now.Add(time.Hour)))
	if err != nil {
		t.Fatalf("sign: %v", err)
	}

	tampered := token[:len(token)-1] + "x"
	if _, err := sm.verify(tampered, testAudience); err == nil {
		t.Error("verify() of a tampered token should fail")
	}

	otherSM := newTestSessionManager(t, 60)
	otherSM.secret = []byte("a-completely-different-secret")
	if _, err := otherSM.verify(token, testAudience); err == nil {
		t.Error("verify() with the wrong secret should fail")
	}
}

func TestSessionVerifyRejectsExpired(t *testing.T) {
	sm := newTestSessionManager(t, 60)
	now := time.Now()
	token, err := sm.sign(testClaims("alice", methodBasic, now.Add(-time.Hour), now.Add(-time.Minute)))
	if err != nil {
		t.Fatalf("sign: %v", err)
	}
	if _, err := sm.verify(token, testAudience); err == nil {
		t.Error("verify() of an expired token should fail")
	}
}

// A deployment sharing the secret must not accept another one's cookie.
func TestSessionVerifyRejectsOtherAudience(t *testing.T) {
	sm := newTestSessionManager(t, 60)
	now := time.Now()
	token, err := sm.sign(testClaims("alice", methodDex, now, now.Add(time.Hour)))
	if err != nil {
		t.Fatalf("sign: %v", err)
	}
	if _, err := sm.verify(token, "cerebra.other.example.com"); err == nil {
		t.Error("verify() for another host should fail")
	}
}

// Cookies minted before aud/iat existed carry neither and must not verify.
func TestSessionVerifyRejectsLegacyClaims(t *testing.T) {
	sm := newTestSessionManager(t, 60)
	now := time.Now()
	for name, claims := range map[string]sessionClaims{
		"no aud": {Username: "alice", Method: methodDex, Iat: now.Unix(), Exp: now.Add(time.Hour).Unix()},
		"no iat": {Username: "alice", Method: methodDex, Aud: testAudience, Exp: now.Add(time.Hour).Unix()},
	} {
		token, err := sm.sign(claims)
		if err != nil {
			t.Fatalf("sign: %v", err)
		}
		if _, err := sm.verify(token, testAudience); err == nil {
			t.Errorf("verify() of a token with %s should fail", name)
		}
	}
}

func TestSessionVerifyRejectsPastMaxLifetime(t *testing.T) {
	sm := newTestSessionManager(t, 60)
	now := time.Now()
	iat := now.Add(-sm.maxLifetime - time.Minute)
	token, err := sm.sign(testClaims("alice", methodDex, iat, now.Add(30*time.Minute)))
	if err != nil {
		t.Fatalf("sign: %v", err)
	}
	if _, err := sm.verify(token, testAudience); err == nil {
		t.Error("verify() of a session older than maxLifetime should fail")
	}
}

func TestSessionMintAndReadFromRequest(t *testing.T) {
	sm := newTestSessionManager(t, 60)
	rec := httptest.NewRecorder()
	loginReq := httptest.NewRequest(http.MethodGet, "https://"+testAudience+"/auth/callback", nil)
	if err := sm.mint(rec, loginReq, sessionClaims{Username: "bob", Method: methodDex}); err != nil {
		t.Fatalf("mint: %v", err)
	}

	req := httptest.NewRequest(http.MethodGet, "https://"+testAudience+"/", nil)
	for _, c := range rec.Result().Cookies() {
		req.AddCookie(c)
	}
	claims, ok := sm.principalFromRequest(req)
	if !ok {
		t.Fatal("principalFromRequest() = false, want true")
	}
	if claims.Username != "bob" || claims.Method != methodDex || claims.Aud != testAudience {
		t.Errorf("principalFromRequest() = %+v", claims)
	}

	other := httptest.NewRequest(http.MethodGet, "https://cerebra.other.example.com/", nil)
	for _, c := range rec.Result().Cookies() {
		other.AddCookie(c)
	}
	if _, ok := sm.principalFromRequest(other); ok {
		t.Error("principalFromRequest() on another host = true, want false")
	}
}

func TestSessionRefreshIfNeeded(t *testing.T) {
	sm := newTestSessionManager(t, 60)
	now := time.Now()

	// Fresh session: well over half its TTL remains, so no refresh.
	fresh := testClaims("alice", methodBasic, now, now.Add(59*time.Minute))
	rec := httptest.NewRecorder()
	sm.refreshIfNeeded(rec, fresh)
	if len(rec.Result().Cookies()) != 0 {
		t.Error("refreshIfNeeded() should not re-mint a fresh session")
	}

	// Stale session: under half its TTL remains, so it should be re-minted.
	stale := testClaims("alice", methodBasic, now.Add(-59*time.Minute), now.Add(1*time.Minute))
	rec = httptest.NewRecorder()
	sm.refreshIfNeeded(rec, stale)
	cookies := rec.Result().Cookies()
	if len(cookies) != 1 {
		t.Fatalf("refreshIfNeeded() should re-mint a stale session, got %d cookies", len(cookies))
	}
	refreshed, err := sm.verify(cookies[0].Value, testAudience)
	if err != nil {
		t.Fatalf("verify refreshed cookie: %v", err)
	}
	if refreshed.Exp <= stale.Exp || refreshed.Iat != stale.Iat {
		t.Errorf("refreshed = %+v; want a later expiry and the original iat", refreshed)
	}
}

func TestLateRefreshCannotRestoreLoggedOutSession(t *testing.T) {
	a := newTestBasicAuthenticator(t)
	sm := a.session
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	const origin = "https://" + testAudience
	request := func(path string) *http.Request {
		req := httptest.NewRequest(http.MethodGet, origin+path, nil)
		for _, c := range jar.Cookies(req.URL) {
			req.AddCookie(c)
		}
		return req
	}
	gate := Gate{Middleware: sessionMiddleware(sm, a.policy), Routes: authRoutes(sm, a.page, a)}
	handler := gate.Wrap(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
	login := func() {
		t.Helper()
		rec := httptest.NewRecorder()
		req := request("/auth/login")
		if err := sm.mint(rec, req, sessionClaims{Username: "admin", Method: methodBasic}); err != nil {
			t.Fatal(err)
		}
		jar.SetCookies(req.URL, rec.Result().Cookies())
	}
	login()
	req := request("/api/me")
	claims, ok := sm.principalFromRequest(req)
	if !ok {
		t.Fatal("login failed")
	}
	claims.Exp = time.Now().Add(time.Minute).Unix()
	token, err := sm.sign(claims)
	if err != nil {
		t.Fatal(err)
	}
	jar.SetCookies(req.URL, []*http.Cookie{{Name: sessionCookieName, Value: token, Path: "/"}})

	// Deliver the first tab's response only after the second tab logs out.
	late := httptest.NewRecorder()
	handler.ServeHTTP(late, request("/api/me"))
	refreshed := late.Result().Cookies()
	if late.Code != http.StatusNoContent || len(refreshed) != 1 || refreshed[0].Name != sessionCookieName {
		t.Fatal("a sliding refresh must renew only the session cookie")
	}
	renewed, err := sm.verify(refreshed[0].Value, testAudience)
	if err != nil || renewed.BindingHash == "" || renewed.BindingHash != claims.BindingHash {
		t.Fatal("a sliding refresh must preserve the signed binding")
	}
	logout := httptest.NewRecorder()
	handler.ServeHTTP(logout, request("/auth/logout"))
	jar.SetCookies(req.URL, logout.Result().Cookies())

	checkRejected := func(state string) {
		t.Helper()
		jar.SetCookies(req.URL, refreshed)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, request("/api/me"))
		if rec.Code != http.StatusUnauthorized {
			t.Errorf("%s: late refresh restored access, got HTTP %d", state, rec.Code)
		}
	}
	checkRejected("logged out")
	login()
	checkRejected("another login")
}

// Sliding refresh stops at iat+maxLifetime instead of extending forever.
func TestSessionRefreshCappedByMaxLifetime(t *testing.T) {
	sm := newTestSessionManager(t, 60)
	now := time.Now()
	iat := now.Add(-sm.maxLifetime + 10*time.Minute)
	stale := testClaims("alice", methodBasic, iat, now.Add(5*time.Minute))

	rec := httptest.NewRecorder()
	sm.refreshIfNeeded(rec, stale)
	cookies := rec.Result().Cookies()
	if len(cookies) != 1 {
		t.Fatalf("refreshIfNeeded() got %d cookies, want 1", len(cookies))
	}
	refreshed, err := sm.verify(cookies[0].Value, testAudience)
	if err != nil {
		t.Fatalf("verify refreshed cookie: %v", err)
	}
	if limit := iat.Add(sm.maxLifetime).Unix(); refreshed.Exp != limit {
		t.Errorf("refreshed exp = %d, want the maxLifetime limit %d", refreshed.Exp, limit)
	}

	// At the limit already: nothing left to extend, so no new cookie.
	atLimit := testClaims("alice", methodBasic, iat, iat.Add(sm.maxLifetime))
	rec = httptest.NewRecorder()
	sm.refreshIfNeeded(rec, atLimit)
	if len(rec.Result().Cookies()) != 0 {
		t.Error("refreshIfNeeded() should not re-mint a session already at its maxLifetime")
	}
}
