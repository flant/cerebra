package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strconv"
	"testing"

	"github.com/flant/cerebra/internal/authn"
	"github.com/flant/cerebra/internal/config"
	"github.com/flant/cerebra/internal/elastic"
)

func TestEmptyPrimaryPlacementSupportsTierNodesAndExclusions(t *testing.T) {
	reg := testRegistry(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/_cat/shards", "/_cat/shards/logs":
			_, _ = w.Write([]byte(`[
				{"index":"logs","shard":"2","prirep":"p","state":"UNASSIGNED"},
				{"index":"logs","shard":"3","prirep":"p","state":"UNASSIGNED"},
				{"index":"logs","shard":"3","prirep":"r","state":"STARTED"}
			]`))
		case "/_nodes":
			_, _ = w.Write([]byte(`{"nodes":{
				"one":{"name":"hot-drain","roles":["data_hot"]},
				"two":{"name":"hot-ready","roles":["data_hot"]},
				"three":{"name":"warm-ready","roles":["data_warm"]},
				"four":{"name":"master","roles":["master"]}}}`))
		case "/_cluster/settings":
			_, _ = w.Write([]byte(`{"persistent":{},"transient":{"cluster.routing.allocation.exclude._name":"hot-dr*"}}`))
		case "/_all/_settings/" + elastic.IndexTierPreferenceSetting, "/logs/_settings/" + elastic.IndexTierPreferenceSetting:
			_, _ = w.Write([]byte(`{"logs":{"settings":{"index.routing.allocation.include._tier_preference":"data_hot,data_warm"}}}`))
		case "/_cluster/reroute":
			var body struct {
				Commands []map[string]elastic.EmptyPrimaryTarget `json:"commands"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil || len(body.Commands) != 1 {
				t.Errorf("invalid reroute request: %+v, %v", body, err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			want := elastic.EmptyPrimaryTarget{Index: "logs", Shard: 2, Node: "two"}
			if got := body.Commands[0]["allocate_empty_primary"]; got != want {
				t.Errorf("reroute target = %+v, want %+v", got, want)
			}
			w.WriteHeader(http.StatusAccepted)
			_, _ = w.Write([]byte(`{"acknowledged":true}`))
		default:
			t.Errorf("unexpected upstream route %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	h := newTestServer(reg).Routes()
	for _, path := range []string{"cluster", "indices/logs"} {
		var plan recoverUnassignedResponse
		if err := json.Unmarshal(adminCall(t, h, "GET", path+"/unassigned-primaries", "", 200), &plan); err != nil {
			t.Fatal(err)
		}
		r := adminRequest("POST", "/api/test/"+path+"/recover-unassigned", "", nil)
		r.Header.Set("If-Match", strconv.Quote(plan.Revision))
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != http.StatusAccepted {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body.String())
		}
	}
}

func TestRecoveryRejectsProtectedIndices(t *testing.T) {
	reg := stubRegistry(t, stubRoutes{
		"GET /_cat/shards": {200, `[
			{"index":"logs","shard":"2","prirep":"p","state":"UNASSIGNED"},
			{"index":".cerebra-v1","shard":"0","prirep":"p","state":"UNASSIGNED"}
		]`},
	})
	h := newTestServer(reg).Routes()
	adminCall(t, h, "POST", "indices/.cerebra/recover-unassigned", "", 403)
	adminCall(t, h, "POST", "indices/.opendistro_security/recover-unassigned", "", 403)
	adminCall(t, h, "POST", "cluster/recover-unassigned", "", 403)
}

func TestEmptyPrimaryPlacementFallsBackToNextTierWhenPreferredExcluded(t *testing.T) {
	reg := testRegistry(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/_cat/shards/logs":
			_, _ = w.Write([]byte(`[{"index":"logs","shard":"0","prirep":"p","state":"UNASSIGNED"}]`))
		case "/_nodes":
			_, _ = w.Write([]byte(`{"nodes":{
				"hot1":{"name":"hot-drain","roles":["data_hot"]},
				"warm1":{"name":"warm-ready","roles":["data_warm"]}}}`))
		case "/_cluster/settings":
			_, _ = w.Write([]byte(`{"persistent":{},"transient":{"cluster.routing.allocation.exclude._name":"hot-*"}}`))
		case "/logs/_settings/" + elastic.IndexTierPreferenceSetting:
			_, _ = w.Write([]byte(`{"logs":{"settings":{"index.routing.allocation.include._tier_preference":"data_hot,data_warm"}}}`))
		case "/_cluster/reroute":
			var body struct {
				Commands []map[string]elastic.EmptyPrimaryTarget `json:"commands"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil || len(body.Commands) != 1 {
				t.Errorf("invalid reroute: %+v, %v", body, err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			if got := body.Commands[0]["allocate_empty_primary"].Node; got != "warm1" {
				t.Errorf("reroute node = %q, want warm1", got)
			}
			w.WriteHeader(http.StatusAccepted)
			_, _ = w.Write([]byte(`{"acknowledged":true}`))
		default:
			t.Errorf("unexpected route %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	h := newTestServer(reg).Routes()
	var plan recoverUnassignedResponse
	if err := json.Unmarshal(adminCall(t, h, "GET", "indices/logs/unassigned-primaries", "", 200), &plan); err != nil {
		t.Fatal(err)
	}
	r := adminRequest("POST", "/api/test/indices/logs/recover-unassigned", "", nil)
	r.Header.Set("If-Match", strconv.Quote(plan.Revision))
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != http.StatusAccepted {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}
}

func TestShardsWithoutLiveCopy(t *testing.T) {
	cases := []struct {
		name string
		rows []catShardRow
		want []unassignedPrimaryShard
	}{
		{
			"no copy at all",
			[]catShardRow{{Index: "a", Shard: "0", Prirep: "p", State: "UNASSIGNED", UnassignedReason: "NODE_LEFT"}},
			[]unassignedPrimaryShard{{Index: "a", Shard: 0, UnassignedReason: "NODE_LEFT"}},
		},
		{
			"replica still alive",
			[]catShardRow{
				{Index: "a", Shard: "0", Prirep: "p", State: "UNASSIGNED"},
				{Index: "a", Shard: "0", Prirep: "r", State: "STARTED"},
			},
			nil,
		},
		{
			"replica relocating counts as live",
			[]catShardRow{
				{Index: "a", Shard: "0", Prirep: "p", State: "UNASSIGNED"},
				{Index: "a", Shard: "0", Prirep: "r", State: "RELOCATING"},
			},
			nil,
		},
		{
			"primary started, not unassigned",
			[]catShardRow{{Index: "a", Shard: "0", Prirep: "p", State: "STARTED"}},
			nil,
		},
		{
			"only the bare shard of the index qualifies",
			[]catShardRow{
				{Index: "a", Shard: "0", Prirep: "p", State: "UNASSIGNED", UnassignedReason: "NODE_LEFT"},
				{Index: "a", Shard: "1", Prirep: "p", State: "STARTED"},
			},
			[]unassignedPrimaryShard{{Index: "a", Shard: 0, UnassignedReason: "NODE_LEFT"}},
		},
		{
			"unparseable shard number is skipped",
			[]catShardRow{{Index: "a", Shard: "x", Prirep: "p", State: "UNASSIGNED"}},
			nil,
		},
		{
			"nothing to recover",
			nil,
			nil,
		},
		{
			"output follows first-seen order, not sorted",
			[]catShardRow{
				{Index: "z", Shard: "0", Prirep: "p", State: "UNASSIGNED"},
				{Index: "a", Shard: "0", Prirep: "p", State: "UNASSIGNED"},
			},
			[]unassignedPrimaryShard{{Index: "z", Shard: 0}, {Index: "a", Shard: 0}},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := shardsWithoutLiveCopy(tc.rows)
			if !reflect.DeepEqual(got, tc.want) {
				t.Errorf("shardsWithoutLiveCopy() = %+v, want %+v", got, tc.want)
			}
		})
	}
}

func TestShardsWithFailedAllocation(t *testing.T) {
	cases := []struct {
		name string
		rows []catShardRow
		want []unassignedPrimaryShard
	}{
		{
			"allocation failed",
			[]catShardRow{{Index: "a", Shard: "0", UnassignedReason: "ALLOCATION_FAILED"}},
			[]unassignedPrimaryShard{{Index: "a", Shard: 0, UnassignedReason: "ALLOCATION_FAILED"}},
		},
		{
			"other reason excluded",
			[]catShardRow{{Index: "a", Shard: "0", UnassignedReason: "NODE_LEFT"}},
			nil,
		},
		{
			"no reason excluded",
			[]catShardRow{{Index: "a", Shard: "0"}},
			nil,
		},
		{
			"unparseable shard number is skipped",
			[]catShardRow{{Index: "a", Shard: "x", UnassignedReason: "ALLOCATION_FAILED"}},
			nil,
		},
		{
			"multiple indices, order preserved",
			[]catShardRow{
				{Index: "b", Shard: "1", UnassignedReason: "ALLOCATION_FAILED"},
				{Index: "a", Shard: "0", UnassignedReason: "ALLOCATION_FAILED"},
			},
			[]unassignedPrimaryShard{
				{Index: "b", Shard: 1, UnassignedReason: "ALLOCATION_FAILED"},
				{Index: "a", Shard: 0, UnassignedReason: "ALLOCATION_FAILED"},
			},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := shardsWithFailedAllocation(tc.rows)
			if !reflect.DeepEqual(got, tc.want) {
				t.Errorf("shardsWithFailedAllocation() = %+v, want %+v", got, tc.want)
			}
		})
	}
}

func TestRecoveryRequiresConfirmedTargetsAndDedicatedPermission(t *testing.T) {
	const row = `[{"index":"logs","shard":"2","prirep":"p","state":"UNASSIGNED"}]`
	h := newTestServer(stubRegistry(t, stubRoutes{
		"GET /_cat/shards": {200, row}, "GET /_cat/shards/logs": {200, row},
	})).Routes()
	roles, err := config.BuildRoles(map[string][]config.Permission{"writer": {config.PermIndexWrite, config.PermClusterRead}})
	if err != nil {
		t.Fatal(err)
	}
	writer := authn.NewPrincipal("writer", "writer", roles)
	for _, path := range []string{"cluster", "indices/logs"} {
		url := "/api/test/" + path + "/recover-unassigned"
		r := adminRequest("POST", url, "", nil)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r.WithContext(authn.WithPrincipal(r.Context(), writer)))
		if w.Code != 403 {
			t.Fatalf("writer can recover %s: %d", path, w.Code)
		}
		adminCall(t, h, "POST", path+"/recover-unassigned", "", 412)
		scope, index := "", "logs"
		if path != "cluster" {
			scope, index = "logs", ""
		}
		old := []unassignedPrimaryShard{{Index: index, Shard: 1}}
		r.Header.Set("If-Match", strconv.Quote(recoveryRevision("test", scope, old)))
		w = httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != 412 {
			t.Fatalf("stale confirmation for %s: %d", path, w.Code)
		}
	}
}

func TestRecoveryRevision(t *testing.T) {
	a, b := unassignedPrimaryShard{Index: "a"}, unassignedPrimaryShard{Index: "b"}
	shards := []unassignedPrimaryShard{a, b}
	rev := recoveryRevision("test", "", shards)
	if rev != recoveryRevision("test", "", []unassignedPrimaryShard{b, a}) {
		t.Error("row order changed revision")
	}
	if rev == recoveryRevision("other", "", shards) || rev == recoveryRevision("test", "a", shards) {
		t.Error("revision ignores scope")
	}
	shards[0].UnassignedReason = "NODE_LEFT"
	if rev == recoveryRevision("test", "", shards) {
		t.Error("revision ignores unassigned reason")
	}
}
