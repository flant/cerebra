package httpapi

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/flant/cerebra/internal/authn"
	"github.com/flant/cerebra/internal/config"
)

// Withhold exactly the required permission. This catches accidental changes
// to a different permission as well as an entirely missing gate.
func TestHostRoutePermissions(t *testing.T) {
	var calls atomic.Int32
	registry := testRegistry(t, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls.Add(1)
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	routes := newTestServer(registry).Routes()
	cases := map[config.Permission][]string{
		config.PermClusterRead: {
			"GET overview", "POST snapshot-cache/refresh", "GET indices/logs/snapshot-coverage",
			"GET indices/logs/unassigned-primaries", "GET indices/logs/settings",
			"GET indices/logs/shards/0", "POST indices/logs/shards/0/explain",
			"GET cluster/unassigned-primaries", "GET cluster/failed-allocations", "GET cluster/settings",
			"GET nodes/thread-pools", "GET nodes/memory-stats", "GET nodes/allocation-exclusions",
		},
		config.PermClusterSettingsWrite: {"PUT cluster/settings", "POST nodes/allocation-exclusions", "POST cluster/retry-failed-allocations"},
		config.PermIndexWrite:           {"POST indices/logs/close", "POST indices/logs/open", "POST indices/logs/refresh", "POST indices/logs/flush", "POST indices/logs/force-merge", "POST indices/logs/clear-cache"},
		config.PermIndexSettingsWrite:   {"PUT indices/logs/settings"},
		config.PermIndexRecover:         {"POST indices/logs/recover-unassigned", "POST cluster/recover-unassigned"},
		config.PermIndexDelete:          {"DELETE indices/logs", "POST indices/logs/cancel-restore"},
		config.PermShardRelocate:        {"POST shards/relocate", "POST indices/logs/shards/0/cancel"},
		config.PermIndexTemplateRead: {
			"GET index-templates", "GET index-templates/base", "POST index-templates/base/_simulate",
			"GET component-templates", "GET component-templates/base",
		},
		config.PermIndexTemplateWrite: {"PUT index-templates/base", "DELETE index-templates/base", "PUT component-templates/base", "DELETE component-templates/base"},
		config.PermSnapshotRead: {
			"GET snapshot-repositories", "GET snapshot-repositories/repo/snapshots",
			"GET snapshot-repositories/repo/snapshots/daily/status", "GET restore-progress",
			"GET active-snapshots", "GET snapshot-settings", "GET restored-indices", "GET active-restores",
			"POST indices/logs/cancel-restore",
		},
		config.PermSnapshotWrite: {
			"PUT snapshot-repositories/repo/snapshots/daily", "POST snapshot-repositories/repo/snapshots/daily/restore",
			"PUT snapshot-repositories/repo/settings", "PUT snapshot-settings",
		},
		config.PermSnapshotDelete: {"DELETE snapshot-repositories/repo/snapshots/daily"},
	}
	for withheld, paths := range cases {
		allowed := slices.DeleteFunc(slices.Clone(config.AllPermissions), func(p config.Permission) bool { return p == withheld })
		roles, err := config.BuildRoles(map[string][]config.Permission{"limited": allowed})
		if err != nil {
			t.Fatal(err)
		}
		principal := authn.NewPrincipal("tester", "limited", roles)
		for _, route := range paths {
			method, path, _ := strings.Cut(route, " ")
			req := httptest.NewRequest(method, "/api/test/"+path, nil)
			rec := httptest.NewRecorder()
			routes.ServeHTTP(rec, req.WithContext(authn.WithPrincipal(req.Context(), principal)))
			if rec.Code != 403 {
				t.Errorf("%s without %s: got HTTP %d", route, withheld, rec.Code)
			}
		}
	}
	if calls.Load() != 0 {
		t.Errorf("%d denied calls reached the backend", calls.Load())
	}
}

func TestFailedAllocationRoutes(t *testing.T) {
	var attempts atomic.Int32
	registry := testRegistry(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /_cat/shards":
			_, _ = io.WriteString(w, `[{"index":"logs","shard":"2","unassigned.reason":"ALLOCATION_FAILED"},{"index":"orders","shard":"3","unassigned.reason":"NODE_LEFT"}]`)
		case "POST /_cluster/reroute":
			if r.URL.RawQuery != "retry_failed=true" {
				t.Errorf("unexpected reroute: %s", r.URL)
			}
			if attempts.Add(1) == 1 {
				_, _ = io.WriteString(w, `{"acknowledged":true}`)
			} else {
				_, _ = io.WriteString(w, `{"acknowledged":false}`)
			}
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL)
		}
	}))
	routes := newTestServer(registry).Routes()
	var result recoverUnassignedResponse
	body := adminCall(t, routes, "GET", "cluster/failed-allocations", "", 200)
	if json.Unmarshal(body, &result) != nil || len(result.Shards) != 1 || result.Shards[0].Index != "logs" || result.Shards[0].Shard != 2 || attempts.Load() != 0 {
		t.Fatalf("unexpected allocation preview %s", body)
	}
	adminCall(t, routes, "POST", "cluster/retry-failed-allocations", "", 200)
	adminCall(t, routes, "POST", "cluster/retry-failed-allocations", "", 502)
	if attempts.Load() != 2 {
		t.Fatalf("got %d reroutes", attempts.Load())
	}
}
