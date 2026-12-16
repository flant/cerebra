package httpapi

import (
	"bytes"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/flant/cerebra/internal/authn"
	"github.com/flant/cerebra/internal/config"
)

func TestRequireAudit(t *testing.T) {
	roles, err := config.BuildRoles(nil)
	if err != nil {
		t.Fatalf("BuildRoles: %v", err)
	}
	admin := authn.NewPrincipal("alice", config.RoleAdmin, roles)

	cases := []struct {
		name      string
		perm      config.Permission
		wantAudit bool
	}{
		{"read permission is not audited", config.PermClusterRead, false},
		{"template reads are not audited", config.PermIndexTemplateRead, false},
		{"mutating permission is audited", config.PermIndexDelete, true},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var buf bytes.Buffer
			logger := slog.New(slog.NewTextHandler(&buf, nil))
			s := &Server{logger: logger, audit: logger.With("component", "audit")}

			handler := s.require(tc.perm, func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(http.StatusOK)
			})

			r := httptest.NewRequest(http.MethodDelete, "/api/local/indices/orders", nil)
			r = r.WithContext(authn.WithPrincipal(r.Context(), admin))
			w := httptest.NewRecorder()
			handler(w, r)

			got := strings.Contains(buf.String(), `component=audit`) && strings.Contains(buf.String(), `user=alice`)
			if got != tc.wantAudit {
				t.Errorf("audit line present = %v, want %v (log: %q)", got, tc.wantAudit, buf.String())
			}
		})
	}
}

func TestAuditSettingsLogsKeysAndValues(t *testing.T) {
	cases := []struct {
		name        string
		body        string
		route       string
		path        string
		wantKey     string
		wantValue   string
		wantMessage string
	}{
		{
			name:        "cluster setting",
			body:        `{"persistent":{"cluster.routing.allocation.disk.watermark.low":"85%"}}`,
			route:       "PUT /_cluster/settings",
			path:        "cluster/settings",
			wantKey:     "cluster.routing.allocation.disk.watermark.low",
			wantValue:   "85%",
			wantMessage: "cluster settings",
		},
		{
			name:        "index setting",
			body:        `{"index.number_of_replicas":"2"}`,
			route:       "PUT /orders/_settings",
			path:        "indices/orders/settings",
			wantKey:     "index.number_of_replicas",
			wantValue:   "2",
			wantMessage: "index settings",
		},
		{
			name:        "index template",
			body:        `{"indexPatterns":["logs-*"],"template":{"settings":{"index.refresh_interval":"15s"}}}`,
			route:       "PUT /_index_template/logs",
			path:        "index-templates/logs",
			wantKey:     "template.settings.index.refresh_interval",
			wantValue:   "15s",
			wantMessage: "index template",
		},
		{
			name:        "component template",
			body:        `{"template":{"settings":{"index.refresh_interval":"20s"}}}`,
			route:       "PUT /_component_template/logs",
			path:        "component-templates/logs",
			wantKey:     "template.settings.index.refresh_interval",
			wantValue:   "20s",
			wantMessage: "component template",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			reg := stubRegistry(t, stubRoutes{
				tc.route: {200, `{"acknowledged":true}`},
			})

			var buf bytes.Buffer
			logger := slog.New(slog.NewTextHandler(&buf, nil))
			s := newTestServer(reg)
			s.logger, s.audit = logger, logger.With("component", "audit")

			path := tc.path
			if strings.Contains(path, "-templates/") {
				path += "?create=true"
			}
			adminCall(t, s.Routes(), http.MethodPut, path, tc.body, http.StatusOK)
			logged := buf.String()
			for _, want := range []string{"component=audit", tc.wantMessage, "user=tester", tc.path, tc.wantKey, tc.wantValue} {
				if !strings.Contains(logged, want) {
					t.Errorf("audit log = %q, want it to contain %q", logged, want)
				}
			}
		})
	}
}

func TestRequireAuditDenied(t *testing.T) {
	roles, err := config.BuildRoles(nil)
	if err != nil {
		t.Fatalf("BuildRoles: %v", err)
	}
	viewer := authn.NewPrincipal("bob", config.RoleViewer, roles)

	var buf bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&buf, nil))
	s := &Server{logger: logger, audit: logger.With("component", "audit")}

	handler := s.require(config.PermIndexDelete, func(w http.ResponseWriter, r *http.Request) {
		t.Fatal("handler should not run when permission is denied")
	})

	r := httptest.NewRequest(http.MethodDelete, "/api/local/indices/orders", nil)
	r = r.WithContext(authn.WithPrincipal(r.Context(), viewer))
	w := httptest.NewRecorder()
	handler(w, r)

	if w.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want %d", w.Code, http.StatusForbidden)
	}
	if !strings.Contains(buf.String(), "denied") || !strings.Contains(buf.String(), "user=bob") {
		t.Errorf("expected a denied audit line for bob, got: %q", buf.String())
	}
}

func TestAuditDetailsAndRedaction(t *testing.T) {
	s := newTestServer(stubRegistry(t, stubRoutes{
		"POST /_cluster/reroute":      {200, `{"acknowledged":true}`},
		"PUT /_index_template/orders": {200, `{"acknowledged":true}`},
	}))
	var log bytes.Buffer
	s.audit = slog.New(slog.NewJSONHandler(&log, nil))
	h := s.Routes()
	w := httptest.NewRecorder()
	r := adminRequest("POST", "/api/test/shards/relocate?token=secret", `{"index":"orders","shard":2,"from":"hot-a","to":"hot-b"}`, nil)
	r.Header.Set("X-Request-ID", "secret")
	h.ServeHTTP(w, r)
	id := w.Header().Get("X-Request-ID")
	if w.Code != 200 || id == "" || strings.Count(log.String(), id) != 2 {
		t.Fatalf("unlinked action: %d %q %s", w.Code, id, log.String())
	}
	for _, want := range []string{`"index":"orders"`, `"shard":2`, `"from":"hot-a"`, `"to":"hot-b"`} {
		if !strings.Contains(log.String(), want) {
			t.Errorf("missing %s in %s", want, log.String())
		}
	}
	adminCall(t, h, "PUT", "index-templates/orders?create=true", `{"indexPatterns":["orders-*"],"template":{"settings":{"plugin.token":"secret"},"mappings":{"_meta":{"owner":"secret"}}}}`, 200)
	if strings.Contains(log.String(), "secret") || !strings.Contains(log.String(), "[redacted]") {
		t.Fatalf("unsafe audit: %s", log.String())
	}
}
