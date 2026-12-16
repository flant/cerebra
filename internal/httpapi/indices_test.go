package httpapi

import (
	"encoding/json"
	"testing"
)

func TestIndexActionRoutes(t *testing.T) {
	for _, tc := range []struct{ action, upstream string }{
		{"close", "_close"},
		{"open", "_open"},
		{"refresh", "_refresh"},
		{"flush", "_flush"},
		{"force-merge", "_forcemerge"},
		{"clear-cache", "_cache/clear"},
	} {
		t.Run(tc.action, func(t *testing.T) {
			body := `{"_shards":{"failed":0}}`
			if tc.action == "open" || tc.action == "close" {
				body = `{"acknowledged":true}`
			}
			reg := stubRegistry(t, stubRoutes{
				"POST /logs/" + tc.upstream: {202, body},
			})
			h := newTestServer(reg).Routes()
			if got := adminCall(t, h, "POST", "indices/logs/"+tc.action, "", 202); string(got) != body {
				t.Fatalf("unexpected response %s", got)
			}
			adminCall(t, h, "POST", "indices/logs,other/"+tc.action, "", 400)
		})
	}
}

func TestRecoveryScope(t *testing.T) {
	const row = `[{"index":"logs","shard":"2","prirep":"p","state":"UNASSIGNED"}]`
	reg := stubRegistry(t, stubRoutes{
		"GET /_cat/shards":       {200, row},
		"GET /_cat/shards/logs":  {200, row},
		"GET /_cat/shards/empty": {200, "[]"},
	})
	h := newTestServer(reg).Routes()
	for path, want := range map[string]string{
		"cluster":       `{"shards":[{"index":"logs","shard":2}]}`,
		"indices/logs":  `{"shards":[{"shard":2}]}`,
		"indices/empty": `{"shards":[]}`,
	} {
		got := adminCall(t, h, "GET", path+"/unassigned-primaries", "", 200)
		var result recoverUnassignedResponse
		if err := json.Unmarshal(got, &result); err != nil || result.Revision == "" {
			t.Fatalf("missing revision: %s (%v)", got, err)
		}
		result.Revision = ""
		shards, err := json.Marshal(result)
		if err != nil || string(shards) != want {
			t.Errorf("%s: got %s, want %s", path, got, want)
		}
	}
	adminCall(t, h, "POST", "indices/empty/recover-unassigned", "", 409)
	adminCall(t, h, "POST", "indices/logs,other/recover-unassigned", "", 400)
	adminCall(t, h, "POST", "indices/logs/shards/bad/explain", "", 400)
	adminCall(t, h, "POST", "indices/logs/shards/bad/cancel", "", 400)
}

func TestDeleteIndexRequiresSnapshotOrOverride(t *testing.T) {
	reg := stubRegistry(t, stubRoutes{
		"GET /_snapshot": {200, "{}"},
		"DELETE /logs":   {200, `{"acknowledged":true}`},
	})
	h := newTestServer(reg).Routes()
	adminCall(t, h, "DELETE", "indices/logs", "", 409)
	adminCall(t, h, "DELETE", "indices/logs?overrideMissingSnapshot=true", "", 200)
	adminCall(t, h, "DELETE", "indices/.cerebra?overrideMissingSnapshot=true", "", 403)
}
