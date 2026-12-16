package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestDeniedClusterSetting(t *testing.T) {
	cases := []struct {
		name   string
		body   string
		denied bool
	}{
		{"allocation flat", `{"persistent":{"cluster.routing.allocation.enable":"none"}}`, false},
		{"allocation nested", `{"transient":{"cluster":{"routing":{"allocation":{"enable":"all"}}}}}`, false},
		{"exclude node", `{"persistent":{"cluster.routing.allocation.exclude._name":"node-1"}}`, false},
		{"remote seeds flat", `{"persistent":{"cluster.remote.x.seeds":["10.0.0.1:9300"]}}`, true},
		{"remote seeds nested", `{"persistent":{"cluster":{"remote":{"x":{"seeds":["10.0.0.1:9300"]}}}}}`, true},
		{"remote reset", `{"persistent":{"cluster.remote":null}}`, true},
		{"legacy remote", `{"transient":{"search.remote.x.seeds":["10.0.0.1:9300"]}}`, true},
		{"security plugin", `{"persistent":{"plugins.security.audit.type":"noop"}}`, true},
		{"unscoped remote", `{"cluster.remote.x.seeds":["10.0.0.1:9300"]}`, true},
		{"similar prefix", `{"persistent":{"plugins.security_x.y":"z"}}`, false},
		{"wildcard reset all", `{"persistent":{"*":null}}`, true},
		{"wildcard prefix bypass", `{"persistent":{"plugins.securit*":null}}`, true},
		{"wildcard question mark", `{"transient":{"cluster.remot?":null}}`, true},
		{"xpack security", `{"persistent":{"xpack.security.audit.enabled":false}}`, true},
		{"ml commons private ip", `{"persistent":{"plugins.ml_commons.connector.private_ip_enabled":true}}`, true},
		{"notifications deny list", `{"persistent":{"opensearch.notifications.core.http.host_deny_list":[]}}`, true},
		{"alerting setting", `{"persistent":{"plugins.alerting.filter_by_backend_roles":false}}`, true},
		{"destructive requires name", `{"persistent":{"action.destructive_requires_name":false}}`, true},
		{"script setting", `{"persistent":{"script.painless.regex.enabled":"true"}}`, true},
		{"cluster blocks", `{"persistent":{"cluster.blocks.read_only":true}}`, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var body map[string]any
			if err := json.Unmarshal([]byte(tc.body), &body); err != nil {
				t.Fatalf("unmarshal: %v", err)
			}
			flat := map[string]any{}
			flattenSettings("", body, flat)
			if _, denied := deniedClusterSetting(flat); denied != tc.denied {
				t.Errorf("deniedClusterSetting(%s) = %v, want %v", tc.body, denied, tc.denied)
			}
		})
	}
}

func TestUpdateClusterSettingsRejectsDeniedKey(t *testing.T) {
	// No routes registered: any backend call fails the test.
	reg := stubRegistry(t, stubRoutes{})
	s := newTestServer(reg)

	r := adminRequest(http.MethodPut, "/api/test/cluster/settings",
		`{"persistent":{"cluster.remote.x.seeds":["10.0.0.1:9300"]}}`, nil)
	w := httptest.NewRecorder()
	s.handleUpdateClusterSettings(w, r)

	if w.Code != http.StatusBadRequest {
		t.Errorf("status = %d, want 400", w.Code)
	}
}

func TestUpdateClusterSettingsAllowsAllowedKey(t *testing.T) {
	reg := stubRegistry(t, stubRoutes{
		"PUT /_cluster/settings": {200, `{"acknowledged":true}`},
	})
	s := newTestServer(reg)

	r := adminRequest(http.MethodPut, "/api/test/cluster/settings",
		`{"persistent":{"cluster.routing.allocation.exclude._name":"node-1"}}`, nil)
	w := httptest.NewRecorder()
	s.handleUpdateClusterSettings(w, r)

	if w.Code != http.StatusOK {
		t.Errorf("status = %d, want 200, body = %s", w.Code, w.Body.String())
	}
}
