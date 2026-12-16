package httpapi

import (
	"encoding/json"
	"net/http"
	"reflect"
	"testing"
)

func TestShardDetailSelectsReplica(t *testing.T) {
	reg := stubRegistry(t, stubRoutes{
		"GET /_cat/shards/logs": {200, `[{"shard":"2","prirep":"p"},{"shard":"2","prirep":"r"}]`},
		"GET /logs/_stats": {200, `{"indices":{"logs":{"shards":{"2":[
			{"routing":{"primary":true},"node":"first"},
			{"routing":{"primary":false},"node":"second"}
		]}}}}`},
		"GET /_cat/recovery/logs": {200, `[{"shard":"1","stage":"done"},{"shard":"2","stage":"index"}]`},
	})
	h := newTestServer(reg).Routes()
	const path = "indices/logs/shards/2"
	adminCall(t, h, "GET", path+"?prirep=invalid", "", 400)
	body := adminCall(t, h, "GET", path+"?prirep=r", "", 200)
	var got shardDetailResponse
	if err := json.Unmarshal(body, &got); err != nil {
		t.Fatal(err)
	}
	if got.Shard["prirep"] != "r" || got.Stats["node"] != "second" || got.Recovery["stage"] != "index" {
		t.Fatalf("mismatched shard details: %s", body)
	}
}

func TestShardDiagnostics(t *testing.T) {
	const shard = "indices/logs/shards/2/"
	for _, tc := range []struct{ path, body, upstream, want string }{
		{shard + "explain", "", "/_cluster/allocation/explain", `{"index":"logs","shard":2,"primary":true}`},
		{shard + "explain?prirep=r", "", "/_cluster/allocation/explain", `{"index":"logs","shard":2,"primary":false}`},
		{shard + "cancel", `{"node":"a"}`, "/_cluster/reroute", `{"commands":[{"cancel":{"index":"logs","shard":2,"node":"a","allow_primary":true}}]}`},
		{"shards/relocate", `{"index":"logs","shard":2,"from":"a","to":"b"}`, "/_cluster/reroute", `{"commands":[{"move":{"index":"logs","shard":2,"from_node":"a","to_node":"b"}}]}`},
	} {
		t.Run(tc.path, func(t *testing.T) {
			var want map[string]any
			if err := json.Unmarshal([]byte(tc.want), &want); err != nil {
				t.Fatal(err)
			}
			reg := testRegistry(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != "POST" || r.URL.Path != tc.upstream {
					t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
				}
				var got map[string]any
				if err := json.NewDecoder(r.Body).Decode(&got); err != nil || !reflect.DeepEqual(got, want) {
					t.Errorf("got %v (%v), want %s", got, err, tc.want)
				}
				w.WriteHeader(http.StatusAccepted)
				if tc.upstream == "/_cluster/reroute" {
					_ = json.NewEncoder(w).Encode(map[string]bool{"acknowledged": true})
				}
			}))
			adminCall(t, newTestServer(reg).Routes(), "POST", tc.path, tc.body, http.StatusAccepted)
		})
	}
}
