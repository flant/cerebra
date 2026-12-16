//go:build compose

package httpapi

import (
	"context"
	"crypto/rand"
	"fmt"
	"strings"
	"testing"
	"time"
)

// Move only a fresh, single-shard fixture in the local three-node cluster.
func TestComposeShardRelocation(t *testing.T) {
	reg := composeRegistry(t)
	c, _ := reg.Get("test")
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	health, err := c.ClusterHealth(ctx)
	var cluster struct {
		Name  string `json:"cluster_name"`
		Nodes int    `json:"number_of_data_nodes"`
	}
	if err != nil || !health.OK() || health.JSON(&cluster) != nil || cluster.Name != "cerebra-dev-cluster" || cluster.Nodes != 3 {
		t.Fatalf("expected the local three-node Compose cluster: %+v, %v", cluster, err)
	}

	index := "cerebra-move-test-" + strings.ToLower(rand.Text())
	created, err := c.Do(ctx, "PUT", index, map[string]any{
		"settings": map[string]int{"number_of_shards": 1, "number_of_replicas": 0},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !created.OK() {
		t.Fatalf("create fixture index: HTTP %d", created.Status)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if r, err := c.DeleteIndex(ctx, index); err != nil || !r.OK() {
			t.Errorf("cleanup %s failed: %v", index, err)
		}
	})

	waitStarted := func(target string) string {
		t.Helper()
		for {
			r, err := c.Get(ctx, "_cat/shards/"+index+"?format=json&h=node,state")
			var rows []struct{ Node, State string }
			if err != nil || !r.OK() || r.JSON(&rows) != nil {
				t.Fatalf("read fixture placement: %v", err)
			}
			if len(rows) == 1 && rows[0].State == "STARTED" && rows[0].Node != "" &&
				(target == "" || rows[0].Node == target) {
				return rows[0].Node
			}
			select {
			case <-ctx.Done():
				t.Fatalf("waiting for STARTED on %q, got %+v", target, rows)
			case <-time.After(250 * time.Millisecond):
			}
		}
	}
	from := waitStarted("")
	to := "opensearch-1"
	if from == to {
		to = "opensearch-2"
	}
	body := fmt.Sprintf(`{"index":%q,"shard":0,"from":%q,"to":%q}`, index, from, to)
	adminCall(t, newTestServer(reg).Routes(), "POST", "shards/relocate", body, 200)
	waitStarted(to)
}
