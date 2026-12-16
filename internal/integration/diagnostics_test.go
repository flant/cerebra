//go:build integration

package integration

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/flant/cerebra/internal/models"
)

func checkDiagnostics(t *testing.T, backend, app endpoint) {
	t.Run("nodes", func(t *testing.T) {
		var memory []models.NodeMemoryStat
		app.call(t, "GET", api+"nodes/memory-stats", "", 200, &memory)
		if len(memory) != 1 || memory[0].NodeName == "" {
			t.Fatalf("expected one named node: %+v", memory)
		}
		hasPool := slices.ContainsFunc(memory[0].JVMPools, func(p models.JVMPoolStat) bool {
			return p.Pool != "" && p.PeakUsed > 0
		})
		hasBreaker := slices.ContainsFunc(memory[0].Breakers, func(b models.CircuitBreakerStat) bool {
			return b.Breaker == "parent" && b.LimitBytes > 0
		})
		if !hasPool || !hasBreaker {
			t.Fatalf("missing JVM or breaker statistics: %+v", memory)
		}
		var pools []models.ThreadPoolStat
		app.call(t, "GET", api+"nodes/thread-pools", "", 200, &pools)
		if !slices.ContainsFunc(pools, func(p models.ThreadPoolStat) bool {
			return p.NodeName == memory[0].NodeName && p.Pool == "search" && len(p.Unparsed) == 0
		}) {
			t.Fatalf("missing search pool for %s: %+v", memory[0].NodeName, pools)
		}
		var excluded []string
		app.call(t, "GET", api+"nodes/allocation-exclusions", "", 200, &excluded)
		if excluded == nil || slices.Contains(excluded, memory[0].NodeName) {
			t.Fatalf("unexpected allocation exclusions: %v", excluded)
		}
	})

	t.Run("shards", func(t *testing.T) {
		index := "cerebra-diag-" + strings.ToLower(rand.Text())
		backend.cleanup(t, "/"+index)
		backend.call(t, "PUT", "/"+index, `{"settings":{"number_of_shards":1,"number_of_replicas":1}}`, 200, nil)
		backend.call(t, "PUT", "/"+index+"/_doc/1?refresh=true", `{"value":1}`, 201, nil)

		path := api + "indices/" + index
		var detail struct {
			Shard struct{ Index, Shard, Prirep, State string }
			Stats struct {
				Routing struct{ Primary bool }
				Docs    struct{ Count int }
			}
		}
		app.call(t, "GET", path+"/shards/0?prirep=p", "", 200, &detail)
		if detail.Shard.Index != index || detail.Shard.Shard != "0" || detail.Shard.Prirep != "p" ||
			detail.Shard.State != "STARTED" || !detail.Stats.Routing.Primary || detail.Stats.Docs.Count != 1 {
			t.Fatalf("primary shard detail: %+v", detail)
		}

		// The replica cannot share the only node with its primary.
		var explain struct {
			Index        string
			Primary      bool
			CurrentState string `json:"current_state"`
			CanAllocate  string `json:"can_allocate"`
		}
		app.call(t, "POST", path+"/shards/0/explain?prirep=r", "", 200, &explain)
		if explain.Index != index || explain.Primary || explain.CurrentState != "unassigned" || explain.CanAllocate != "no" {
			t.Fatalf("replica allocation explanation: %+v", explain)
		}

		type preview struct {
			Revision string
			Shards   []struct {
				Index, UnassignedReason string
				Shard                   int
			}
		}
		var healthy preview
		app.call(t, "GET", path+"/unassigned-primaries", "", 200, &healthy)
		if healthy.Revision == "" || healthy.Shards == nil || len(healthy.Shards) != 0 {
			t.Fatalf("a missing replica must not qualify for empty recovery: %+v", healthy)
		}

		// Leave just this new empty index unassigned. Never execute recovery.
		blocked := index + "-blocked"
		backend.cleanup(t, "/"+blocked)
		body := fmt.Sprintf(`{"settings":{"number_of_shards":1,"number_of_replicas":0,"index.routing.allocation.require._name":%q}}`, blocked)
		backend.call(t, "PUT", "/"+blocked+"?wait_for_active_shards=0", body, 200, nil)
		var scoped, cluster preview
		app.call(t, "GET", api+"indices/"+blocked+"/unassigned-primaries", "", 200, &scoped)
		app.call(t, "GET", api+"cluster/unassigned-primaries", "", 200, &cluster)
		if scoped.Revision == "" || cluster.Revision == "" || scoped.Revision == cluster.Revision ||
			len(scoped.Shards) != 1 || scoped.Shards[0].Shard != 0 || scoped.Shards[0].UnassignedReason == "" ||
			len(cluster.Shards) != 1 || cluster.Shards[0].Index != blocked || cluster.Shards[0].Shard != 0 ||
			cluster.Shards[0].UnassignedReason != scoped.Shards[0].UnassignedReason {
			t.Fatalf("unexpected recovery previews: index=%+v cluster=%+v", scoped, cluster)
		}
	})

	t.Run("cluster-settings", func(t *testing.T) {
		// A single node has no peer to rebalance shards to.
		const key = "cluster.routing.allocation.cluster_concurrent_rebalance"
		const path = api + "cluster/settings"
		read := func() json.RawMessage {
			t.Helper()
			var settings struct{ Transient map[string]json.RawMessage }
			app.call(t, "GET", path, "", 200, &settings)
			if settings.Transient == nil {
				t.Fatal("cluster settings missing transient section")
			}
			return settings.Transient[key]
		}
		write := func(value json.RawMessage) {
			t.Helper()
			body, err := json.Marshal(map[string]map[string]json.RawMessage{"transient": {key: value}})
			if err != nil {
				t.Fatal(err)
			}
			var result struct{ Acknowledged bool }
			app.call(t, "PUT", path, string(body), 200, &result)
			if !result.Acknowledged {
				t.Fatal("cluster settings update not acknowledged")
			}
		}
		before := read()
		// Register rollback before the write in case its response is lost.
		// A nil RawMessage marshals as null, removing a previously absent key.
		defer func() {
			write(before)
			if got := read(); !slices.Equal(got, before) {
				t.Errorf("restored %s = %s, want %s", key, got, before)
			}
		}()
		value := json.RawMessage(`"3"`)
		if slices.Equal(value, before) {
			value = json.RawMessage(`"2"`)
		}
		write(value)
		if got := read(); !slices.Equal(got, value) {
			t.Fatalf("updated %s = %s, want %s", key, got, value)
		}
	})
}
