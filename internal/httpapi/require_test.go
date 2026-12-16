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

func TestRequire(t *testing.T) {
	roles, err := config.BuildRoles(map[string][]config.Permission{
		"snapshot-operator": {config.PermClusterRead, config.PermSnapshotRead, config.PermSnapshotWrite},
	})
	if err != nil {
		t.Fatalf("BuildRoles: %v", err)
	}

	cases := []struct {
		name       string
		role       string // empty means no principal in context at all
		perm       config.Permission
		wantStatus int
	}{
		{"no principal", "", config.PermIndexDelete, http.StatusForbidden},
		{"viewer denied a write", config.RoleViewer, config.PermIndexDelete, http.StatusForbidden},
		{"viewer allowed a read", config.RoleViewer, config.PermClusterRead, http.StatusOK},
		{"admin allowed anything", config.RoleAdmin, config.PermIndexDelete, http.StatusOK},
		{"custom role within scope", "snapshot-operator", config.PermSnapshotWrite, http.StatusOK},
		{"custom role out of scope", "snapshot-operator", config.PermSnapshotDelete, http.StatusForbidden},
		{"custom role denied index write", "snapshot-operator", config.PermIndexWrite, http.StatusForbidden},
		{"unknown role grants nothing", "typo-role", config.PermClusterRead, http.StatusForbidden},
	}

	s := &Server{logger: slog.New(slog.NewTextHandler(io.Discard, nil)), audit: slog.New(slog.NewTextHandler(io.Discard, nil))}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			called := false
			handler := s.require(tc.perm, func(w http.ResponseWriter, r *http.Request) {
				called = true
				w.WriteHeader(http.StatusOK)
			})

			r := httptest.NewRequest(http.MethodPost, "/api/local/whatever", nil)
			if tc.role != "" {
				p := authn.NewPrincipal("someone", tc.role, roles)
				r = r.WithContext(authn.WithPrincipal(r.Context(), p))
			}
			w := httptest.NewRecorder()
			handler(w, r)

			if w.Code != tc.wantStatus {
				t.Errorf("status = %d, want %d", w.Code, tc.wantStatus)
			}
			if wantCalled := tc.wantStatus == http.StatusOK; called != wantCalled {
				t.Errorf("handler called = %v, want %v", called, wantCalled)
			}
		})
	}
}
