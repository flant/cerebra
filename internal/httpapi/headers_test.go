package httpapi

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSecurityHeaders(t *testing.T) {
	h := SecurityHeaders(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/", nil))

	if csp := w.Header().Get("Content-Security-Policy"); !strings.Contains(csp, "frame-ancestors 'none'") || !strings.Contains(csp, "script-src 'self'") {
		t.Errorf("Content-Security-Policy = %q", csp)
	}
	for header, want := range map[string]string{
		"X-Frame-Options":        "DENY",
		"X-Content-Type-Options": "nosniff",
		"Referrer-Policy":        "same-origin",
	} {
		if got := w.Header().Get(header); got != want {
			t.Errorf("%s = %q, want %q", header, got, want)
		}
	}
}

func TestAPIMiddleware(t *testing.T) {
	var readErr error
	h := &apiMux{}
	h.HandleFunc("PUT /api/{host}/cluster/settings", func(w http.ResponseWriter, r *http.Request) {
		_, readErr = io.ReadAll(r.Body)
	})

	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPut, "/api/local/cluster/settings", strings.NewReader(`{}`)))
	if readErr != nil {
		t.Errorf("small body: read error %v", readErr)
	}
	if got := w.Header().Get("Cache-Control"); got != "no-store" {
		t.Errorf("Cache-Control = %q, want no-store", got)
	}

	big := strings.NewReader(strings.Repeat("x", (1<<20)+1))
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodPut, "/api/local/cluster/settings", big))
	if readErr == nil {
		t.Error("body over maxRequestBodyBytes: want a read error")
	}
}

// TestCrossOriginProtectionRejectsForeignOrigin: SameSite=Lax alone lets a
// sibling subdomain's page POST with the cookie attached.
func TestCrossOriginProtectionRejectsForeignOrigin(t *testing.T) {
	reached := false
	csrf := http.NewCrossOriginProtection()
	h := csrf.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { reached = true }))

	foreign := httptest.NewRequest(http.MethodPost, "/api/local/indices/logs", nil)
	foreign.Header.Set("Origin", "https://attacker.example")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, foreign)
	if w.Code == http.StatusOK || reached {
		t.Errorf("foreign Origin: handler ran (status %d), want rejected before it", w.Code)
	}

	reached = false
	sameOrigin := httptest.NewRequest(http.MethodPut, "/api/local/cluster/settings", nil)
	sameOrigin.Host = "cerebra.example.com"
	sameOrigin.Header.Set("Origin", "https://cerebra.example.com")
	h.ServeHTTP(httptest.NewRecorder(), sameOrigin)
	if !reached {
		t.Error("same-origin PUT: handler did not run")
	}

	reached = false
	authPath := httptest.NewRequest(http.MethodPost, "/auth/login", nil)
	authPath.Header.Set("Origin", "https://attacker.example")
	h.ServeHTTP(httptest.NewRecorder(), authPath)
	if reached {
		t.Error("foreign Origin on /auth/login: handler ran, want rejected")
	}

	reached = false
	safe := httptest.NewRequest(http.MethodGet, "/api/local/overview", nil)
	safe.Header.Set("Origin", "https://attacker.example")
	h.ServeHTTP(httptest.NewRecorder(), safe)
	if !reached {
		t.Error("GET with a foreign Origin: handler did not run, want allowed (safe method)")
	}
}
