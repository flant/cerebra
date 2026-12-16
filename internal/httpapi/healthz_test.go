package httpapi

import (
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/flant/cerebra/internal/authn"
	"github.com/flant/cerebra/internal/config"
)

// The kubelet probe's exemption must not become a hole in the gate: /healthz
// lives on its own listener, so the main one answers it like any gated path.
func TestHealthzIsNotExemptOnTheMainListener(t *testing.T) {
	roles, err := config.BuildRoles(nil)
	if err != nil {
		t.Fatalf("BuildRoles: %v", err)
	}
	gate, err := authn.NewGate(config.AuthConfig{
		BasicUsers: []config.BasicUser{{Username: "test"}},
		Session:    config.SessionConfig{Secret: "test-secret-0123456789"},
		Roles:      roles,
	}, nil, slog.New(slog.NewTextHandler(io.Discard, nil)), "v")
	if err != nil {
		t.Fatalf("NewGate: %v", err)
	}

	appReached := false
	main := gate.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { appReached = true }))

	for _, path := range []string{"/healthz", "/metrics"} {
		rec := httptest.NewRecorder()
		main.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusUnauthorized || appReached {
			t.Errorf("GET %s on the main listener = %d, app reached %v", path, rec.Code, appReached)
		}
	}
}
