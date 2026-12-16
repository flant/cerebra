package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/flant/cerebra/internal/authn"
	"github.com/flant/cerebra/internal/config"
	"github.com/flant/cerebra/internal/elastic"
	"github.com/flant/cerebra/internal/models"
)

func testRegistry(t *testing.T, handler http.Handler) *elastic.Registry {
	t.Helper()
	upstream := httptest.NewServer(handler)
	t.Cleanup(upstream.Close)
	reg, err := elastic.NewRegistry([]config.Host{{Name: "test", URL: upstream.URL}})
	if err != nil {
		t.Fatalf("NewRegistry: %v", err)
	}
	return reg
}

type stubResponse struct {
	status int
	body   string
}

type stubRoutes map[string]stubResponse

func stubRegistry(t *testing.T, routes stubRoutes) *elastic.Registry {
	t.Helper()
	return testRegistry(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		key := r.Method + " " + r.URL.Path
		route, ok := routes[key]
		if !ok {
			t.Errorf("unexpected request: %s", key)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(route.status)
		_, _ = w.Write([]byte(route.body))
	}))
}

func newTestServer(reg *elastic.Registry) *Server {
	s := &Server{registry: reg, logger: discardLogger(), audit: discardLogger()}
	if reg == nil {
		return s
	}
	// Handler tests stub the lease documents, keeping upstream fixtures focused
	// on the target API. Compose tests use a private real storage alias.
	for _, host := range reg.Hosts() {
		client, _ := reg.Get(host.Name)
		s.writesFor(client).store = stubLease{}
	}
	return s
}

func adminRequest(method, path, body string, pathValues map[string]string) *http.Request {
	var r *http.Request
	if body != "" {
		r = httptest.NewRequest(method, path, strings.NewReader(body))
	} else {
		r = httptest.NewRequest(method, path, nil)
	}
	r.SetPathValue("host", "test")
	for k, v := range pathValues {
		r.SetPathValue(k, v)
	}
	roles, _ := config.BuildRoles(nil)
	p := authn.NewPrincipal("tester", config.RoleAdmin, roles)
	return r.WithContext(authn.WithPrincipal(r.Context(), p))
}

func adminCall(t *testing.T, h http.Handler, method, path, body string, want int) []byte {
	t.Helper()
	w := httptest.NewRecorder()
	h.ServeHTTP(w, adminRequest(method, "/api/test/"+path, body, nil))
	if w.Code != want {
		t.Fatalf("%s %s: got %d want %d: %.300s", method, path, w.Code, want, w.Body.String())
	}
	return w.Body.Bytes()
}

func TestValidateSingleIndexName(t *testing.T) {
	valid := []string{
		"test-index-1",
		"orders",
		"logs-2026.11.17",
		".kibana_1",
	}
	for _, index := range valid {
		if err := validateSingleIndexName(index); err != nil {
			t.Errorf("validateSingleIndexName(%q) = %v, want nil", index, err)
		}
	}

	// Each of these must be rejected: ServeMux matches any of them as a
	// single {index} path segment, but Elasticsearch/OpenSearch interprets
	// them as "every index" or a wildcard/list rather than one literal name.
	invalid := []string{
		"",
		"_all",
		"_any",
		"_cat",
		"*",
		"test-*",
		"test-index-1,test-index-2",
		"test/index",
		"test\\index",
		"test<index",
		"test index",
		// Decoded once more by the backend: "%2A" is "*", "%2C" is ",".
		"%2A",
		"a%2Cb",
		// "#" cuts the backend URL short: "idx#" + "/_settings" is sent as "/idx".
		"idx#",
		"remote:idx",
		".",
		"..",
		"a\tb",
	}
	for _, index := range invalid {
		if err := validateSingleIndexName(index); err == nil {
			t.Errorf("validateSingleIndexName(%q) = nil, want an error", index)
		}
	}
}

func TestHandleMeReportsIdentityAndPolling(t *testing.T) {
	polling := models.PollingConfig{SnapshotProgressSeconds: 15, SnapshotListSeconds: 300, RestoreProgressLimit: 32}
	s := &Server{logger: discardLogger(), audit: discardLogger(), polling: polling, version: "1.2.3"}
	r := adminRequest(http.MethodGet, "/api/me", "", nil)
	w := httptest.NewRecorder()
	s.handleMe(w, r)
	var got models.Me
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &got) != nil {
		t.Fatalf("GET /api/me = %d %s", w.Code, w.Body.String())
	}
	if want := (models.Me{Username: "tester", Polling: polling, Version: "1.2.3"}); got != want {
		t.Fatalf("GET /api/me = %+v, want %+v", got, want)
	}
}

func TestHandleHostsListsConfiguredClusters(t *testing.T) {
	reg, err := elastic.NewRegistry([]config.Host{
		{Name: "primary", URL: "https://primary.example.invalid:9200"},
		{Name: "secondary", URL: "https://secondary.example.invalid:9200"},
	})
	if err != nil {
		t.Fatalf("NewRegistry: %v", err)
	}
	s := newTestServer(reg)

	r := adminRequest(http.MethodGet, "/api/hosts", "", nil)
	p, _ := authn.FromContext(r.Context())
	permissions := permissionNames(p)
	w := httptest.NewRecorder()
	s.handleHosts(w, r)

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}
	var got []models.HostInfo
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	want := []models.HostInfo{
		{Name: "primary", URL: "https://primary.example.invalid:9200", Role: config.RoleAdmin, Permissions: permissions},
		{Name: "secondary", URL: "https://secondary.example.invalid:9200", Role: config.RoleAdmin, Permissions: permissions},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("hosts = %+v, want %+v", got, want)
	}
}

func TestPathRepoSnapshot(t *testing.T) {
	cases := []struct {
		repo, snapshot string
		ok             bool
	}{
		{"s3-backup", "snapshot-2026.12.02", true},
		{"s3-backup", "nightly-2026-12-02t02:30:00", true},
		{"s3-backup", "*", false},
		{"s3-backup", "a,b", false},
		{"s3-backup", "%2A", false},
		{"s3-backup", "_all", false},
		{"s3-backup", "", false},
		{"s3-backup", "+snap", false},
		{"s3-backup", "-snap", false},
		{"_all", "snap", false},
		{"+repo", "snap", false},
		{"s3/backup", "snap", false},
	}
	for _, tc := range cases {
		r := httptest.NewRequest(http.MethodDelete, "/", nil)
		r.SetPathValue("repo", tc.repo)
		r.SetPathValue("snapshot", tc.snapshot)
		w := httptest.NewRecorder()
		_, _, ok := pathRepoSnapshot(w, r)
		if ok != tc.ok {
			t.Errorf("pathRepoSnapshot(%q, %q) ok = %v, want %v", tc.repo, tc.snapshot, ok, tc.ok)
		}
		if !ok && w.Code != http.StatusBadRequest {
			t.Errorf("pathRepoSnapshot(%q, %q) status = %d, want 400", tc.repo, tc.snapshot, w.Code)
		}
	}
}

// overviewRoutes answers every endpoint Overview() fans out to, best-effort
// ones included, so an unexpected request means a hard-fail call moved.
func overviewRoutes() stubRoutes {
	return stubRoutes{
		"GET /_cluster/health": {200, `{"cluster_name":"demo","status":"green","number_of_nodes":2,
			"number_of_data_nodes":2,"active_primary_shards":1,"active_shards":2,
			"active_shards_percent_as_number":100}`},
		"GET /_cat/indices": {200, `[{"health":"green","status":"open","index":"orders","pri":"1","rep":"1",
			"docs.count":"42","docs.deleted":"0","store.size":"2048"}]`},
		"GET /_alias": {200, `{"orders":{"aliases":{"orders-read":{}}}}`},
		"GET /_cat/nodes": {200, `[
			{"id":"n1","name":"node-a","ip":"10.0.0.1","node.role":"dm","master":"*","heap.percent":"40",
			 "heap.current":"1024","heap.max":"2048","ram.percent":"50","cpu":"10","load_1m":"1.5",
			 "disk.used_percent":"60","disk.avail":"1000","disk.total":"2000","uptime":"3d","version":"2.11.0"},
			{"id":"n2","name":"node-b","ip":"10.0.0.2","node.role":"d","master":"-","heap.percent":"30",
			 "heap.current":"512","heap.max":"2048","ram.percent":"45","cpu":"5","load_1m":"0.5",
			 "disk.used_percent":"20","disk.avail":"1600","disk.total":"2000","uptime":"3d","version":"2.11.0"}]`},
		"GET /_cat/shards": {200, `[{"index":"orders","shard":"0","prirep":"p","state":"STARTED","node":"node-a","store":"1024"},
			{"index":"orders","shard":"0","prirep":"r","state":"STARTED","node":"node-b","store":"1024"}]`},
		"GET /_nodes/os":       {200, `{"nodes":{"n1":{"name":"node-a","os":{"available_processors":8,"allocated_processors":4}}}}`},
		"GET /_nodes/stats/os": {200, `{"nodes":{"n1":{"name":"node-a","os":{"mem":{"total_in_bytes":16384}}}}}`},
		"GET /_nodes":          {200, `{"nodes":{"n1":{"name":"node-a","attributes":{"zone":"a"}}}}`},
		"GET /_cluster/settings": {200, `{"persistent":{},"transient":{},
			"defaults":{"cluster.routing.allocation.disk.watermark.low":"85%","cluster.routing.allocation.disk.watermark.high":"90%"}}`},
		"GET /_snapshot": {200, `{}`},
	}
}

func TestHandleOverviewAssemblesOnePayload(t *testing.T) {
	reg := stubRegistry(t, overviewRoutes())
	thresholds := elastic.Thresholds{
		HeapWarnPercent: 70, HeapDangerPercent: 85,
		CPUWarnPercent: 71, CPUDangerPercent: 86,
		LoadWarnPercent: 72, LoadDangerPercent: 100,
	}
	s := &Server{registry: reg, logger: discardLogger(), audit: discardLogger(), thresholds: thresholds}

	r := adminRequest(http.MethodGet, "/api/test/overview", "", nil)
	w := httptest.NewRecorder()
	s.handleOverview(w, r)

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}
	var got models.Overview
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}

	if got.Health.ClusterName != "demo" || got.Health.Status != "green" {
		t.Errorf("health = %q/%q, want demo/green", got.Health.ClusterName, got.Health.Status)
	}
	// The thresholds ride the payload so one cluster's tuning reaches every view.
	if got.Health.HeapWarnPercent != 70 || got.Health.CPUDangerPercent != 86 || got.Health.LoadDangerPercent != 100 {
		t.Errorf("thresholds = %+v, want the configured ones", got.Health)
	}
	if got.Health.DiskWatermarkLowPercent != 85 || got.Health.DiskWatermarkHighPercent != 90 {
		t.Errorf("watermarks = %v/%v, want 85/90", got.Health.DiskWatermarkLowPercent, got.Health.DiskWatermarkHighPercent)
	}

	if len(got.Indices) != 1 || len(got.Nodes) != 2 || len(got.Shards) != 2 {
		t.Fatalf("payload = %d indices, %d nodes, %d shards; want 1/2/2", len(got.Indices), len(got.Nodes), len(got.Shards))
	}
	idx := got.Indices[0]
	if idx.Name != "orders" || idx.Health != "green" || idx.Status != "open" ||
		idx.Primary != 1 || idx.Replica != 1 || idx.DocsCount != 42 || idx.StoreSizeBytes != 2048 {
		t.Errorf("index = %+v, want the _cat/indices row carried through", idx)
	}
	if len(idx.Aliases) != 1 || idx.Aliases[0] != "orders-read" {
		t.Errorf("aliases = %v, want [orders-read]", idx.Aliases)
	}
	if idx.HasSnapshot {
		t.Error("hasSnapshot set with no repository registered")
	}

	node := got.Nodes[0]
	if node.Name != "node-a" || !node.Master || node.CPU != 10 || node.Load1m != 1.5 ||
		node.HeapPercent != 40 || node.DiskUsedPercent != 60 || node.Version != "2.11.0" {
		t.Errorf("node = %+v, want the _cat/nodes row carried through", node)
	}
	if node.CPUCores != 8 || node.AllocatedCPUs != 4 || node.RAMTotalBytes != 16384 {
		t.Errorf("node host stats = %d cores/%d allocated/%d ram, want 8/4/16384", node.CPUCores, node.AllocatedCPUs, node.RAMTotalBytes)
	}
	if node.Attributes["zone"] != "a" {
		t.Errorf("attributes = %v, want zone=a", node.Attributes)
	}
	// _cat/nodes has no reliable shards column, so it is cross-referenced.
	if node.Shards != 1 {
		t.Errorf("node shard count = %d, want 1", node.Shards)
	}
	if roles := node.Roles; len(roles) != 2 || roles[0] != "d" || roles[1] != "m" {
		t.Errorf("roles = %v, want [d m]", roles)
	}
}

func TestHandleOverviewAnswers502WithTheReason(t *testing.T) {
	cases := []struct {
		name  string
		route string
	}{
		{"cluster health unreachable", "GET /_cluster/health"},
		{"indices unreachable", "GET /_cat/indices"},
		{"nodes unreachable", "GET /_cat/nodes"},
		{"shards unreachable", "GET /_cat/shards"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			routes := overviewRoutes()
			// A non-JSON 500 body fails the parse, which is the path a browser
			// sees as "Failed to load overview".
			routes[tc.route] = stubResponse{500, `upstream exploded`}
			s := &Server{registry: stubRegistry(t, routes), logger: discardLogger(), audit: discardLogger()}

			r := adminRequest(http.MethodGet, "/api/test/overview", "", nil)
			w := httptest.NewRecorder()
			s.handleOverview(w, r)

			if w.Code != http.StatusBadGateway {
				t.Fatalf("status = %d, want 502 (body %s)", w.Code, w.Body.String())
			}
			if !strings.Contains(w.Body.String(), "error") {
				t.Errorf("body = %s, want the reason carried to the client", w.Body.String())
			}
		})
	}
}

func TestClusterReadRoutes(t *testing.T) {
	reg := stubRegistry(t, stubRoutes{
		"GET /_snapshot":        {200, `{}`},
		"GET /_cat/thread_pool": {200, `[]`},
		"GET /_nodes/stats/jvm,breaker": {200, `{"nodes":{"n1":{
			"name":"data-1",
			"jvm":{"mem":{"pools":{"old":{"used_in_bytes":10,"max_in_bytes":50,"peak_used_in_bytes":40,"last_gc_stats":{"usage_percent":20}}}}},
			"breakers":{"request":{"estimated_size_in_bytes":11,"limit_size_in_bytes":100,"tripped":2}}
		}}}`},
	})
	client, _ := reg.Get("test")
	client.StartSnapshotCache(t.Context(), elastic.SnapshotCacheConfig{Enabled: true}, discardLogger(), "test")
	h := newTestServer(reg).Routes()
	roles, err := config.BuildRoles(map[string][]config.Permission{
		"reader": {config.PermClusterRead}, "snapshots": {config.PermSnapshotRead},
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, route := range []struct{ method, path string }{
		{"GET", "nodes/thread-pools"},
		{"GET", "nodes/memory-stats"},
		{"POST", "snapshot-cache/refresh"},
	} {
		t.Run(route.path, func(t *testing.T) {
			request := func(role string, want int) []byte {
				t.Helper()
				r := httptest.NewRequest(route.method, "/api/test/"+route.path, nil)
				user := authn.NewPrincipal("tester", role, roles)
				w := httptest.NewRecorder()
				h.ServeHTTP(w, r.WithContext(authn.WithPrincipal(r.Context(), user)))
				if w.Code != want {
					t.Fatalf("%s: got %d want %d: %s", role, w.Code, want, w.Body)
				}
				return w.Body.Bytes()
			}
			request("snapshots", http.StatusForbidden)
			body := request("reader", http.StatusOK)
			switch route.path {
			case "nodes/memory-stats":
				var stats []models.NodeMemoryStat
				want := []models.NodeMemoryStat{{
					NodeName: "data-1",
					JVMPools: []models.JVMPoolStat{{Pool: "old", UsedBytes: 10, MaxBytes: 50, PeakUsed: 40, UsagePercent: 20}},
					Breakers: []models.CircuitBreakerStat{{Breaker: "request", EstimatedBytes: 11, LimitBytes: 100, Tripped: 2}},
				}}
				if err := json.Unmarshal(body, &stats); err != nil || !reflect.DeepEqual(stats, want) {
					t.Fatalf("unexpected memory stats: %s (%v)", body, err)
				}
			case "snapshot-cache/refresh":
				var status models.SnapshotCacheStatus
				if err := json.Unmarshal(body, &status); err != nil || status.RefreshedAt.IsZero() {
					t.Fatalf("missing refresh time: %s (%v)", body, err)
				}
			}
		})
	}
}

func TestProtectedServiceIndices(t *testing.T) {
	h := newTestServer(stubRegistry(t, nil)).Routes()
	for _, idx := range []string{".cerebra", ".cerebra-v1", ".cerebra-v22"} {
		adminCall(t, h, http.MethodPost, "indices/"+idx+"/close", "", http.StatusForbidden)
		adminCall(t, h, http.MethodDelete, "indices/"+idx+"?overrideMissingSnapshot=true", "", http.StatusForbidden)
		adminCall(t, h, http.MethodPut, "indices/"+idx+"/settings", `{}`, http.StatusForbidden)
		adminCall(t, h, http.MethodPost, "shards/relocate", fmt.Sprintf(`{"index":%q,"from":"a","to":"b"}`, idx), http.StatusForbidden)
	}
}

func TestProtectedSecurityIndicesAndPlusNamesRejected(t *testing.T) {
	h := newTestServer(stubRegistry(t, nil)).Routes()
	for _, idx := range []string{".opendistro_security", ".security", ".security-7"} {
		adminCall(t, h, http.MethodPost, "indices/"+idx+"/close", "", http.StatusForbidden)
		adminCall(t, h, http.MethodDelete, "indices/"+idx+"?overrideMissingSnapshot=true", "", http.StatusForbidden)
		adminCall(t, h, http.MethodPut, "indices/"+idx+"/settings", `{"index.blocks.read_only":true}`, http.StatusForbidden)
	}
	for _, bad := range []string{"+.cerebra-v1", "-logs", strings.Repeat("a", 256)} {
		if err := validateSingleIndexName(bad); err == nil {
			t.Errorf("validateSingleIndexName(%q) = nil, want error", bad)
		}
	}
}

func TestUpstreamErrorResponsesAreForwardedNotDecodedAs200(t *testing.T) {
	for _, status := range []int{http.StatusForbidden, http.StatusInternalServerError} {
		errBody := `{"error":{"type":"security_exception","reason":"no permissions"},"status":403}`
		reg := stubRegistry(t, stubRoutes{
			"GET /_nodes/stats/jvm,breaker": {status, errBody},
			"GET /_cat/thread_pool":         {status, errBody},
			"GET /_snapshot":                {status, errBody},
			"GET /_cluster/settings":        {status, errBody},
		})
		h := newTestServer(reg).Routes()
		for _, path := range []string{
			"nodes/memory-stats",
			"nodes/thread-pools",
			"snapshot-repositories",
			"snapshot-settings",
		} {
			adminCall(t, h, http.MethodGet, path, "", status)
		}
	}
}
