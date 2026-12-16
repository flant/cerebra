//go:build integration

package integration

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/flant/cerebra/internal/models"
)

func checkSnapshots(t *testing.T, backend, app endpoint) {
	name := "cerebra-it-" + strings.ToLower(rand.Text())
	repo, snapshot := name+"-repo", name+"-backup"
	source := name + "-source"
	restored := "restored-" + source
	repoPath := "/_snapshot/" + repo
	backup := repoPath + "/" + snapshot
	list := api + "snapshot-repositories/" + repo + "/snapshots"
	snap := list + "/" + snapshot
	index := api + "indices/" + source

	// Repository registration can overwrite settings. Verify all names before
	// registering any deletion callbacks, and isolate the files per test run.
	backend.call(t, "GET", repoPath, "", 404, nil)
	backend.call(t, "HEAD", "/"+source, "", 404, nil)
	backend.call(t, "HEAD", "/"+restored, "", 404, nil)
	backend.call(t, "PUT", repoPath, fmt.Sprintf(`{"type":"fs","settings":{"location":"/tmp/cerebra-backups/%s"}}`, repo), 200, nil)
	backend.cleanup(t, repoPath)
	backend.call(t, "PUT", "/"+source, `{"settings":{"number_of_shards":1,"number_of_replicas":0}}`, 200, nil)
	backend.cleanup(t, "/"+source)
	backend.call(t, "PUT", "/"+source+"/_doc/1?refresh=true", fmt.Sprintf(`{"marker":%q}`, name), 201, nil)

	backend.cleanup(t, backup)
	submitSnapshot(t, app, "PUT", snap, fmt.Sprintf(`{"indices":[%q],"includeGlobalState":false,"partial":false}`, source))
	first := waitForBackup(t, backend, backup, snapshot, source)
	refreshAndCheckBackup(t, app, list, index, repo, snapshot, source, first)

	// A retention job can reuse the same name outside Cerebra. Even if the
	// replacement also contains the index, the cached UUID is no longer valid.
	backend.call(t, "DELETE", backup, "", 200, nil)
	submitSnapshot(t, backend, "PUT", backup, fmt.Sprintf(`{"indices":%q,"include_global_state":false}`, source))
	second := waitForBackup(t, backend, backup, snapshot, source)
	if second == first {
		t.Fatal("replacement snapshot retained its old UUID")
	}
	var guard models.APIError
	app.call(t, "DELETE", index, "", 409, &guard)
	if guard.Code != "snapshot_unverified" {
		t.Fatalf("unexpected refusal for stale backup: %+v", guard)
	}
	backend.call(t, "HEAD", "/"+source, "", 200, nil)
	refreshAndCheckBackup(t, app, list, index, repo, snapshot, source, second)
	app.call(t, "DELETE", index, "", 200, nil)
	backend.call(t, "HEAD", "/"+source, "", 404, nil)

	// Restore all from this single-index manifest. The server computes the
	// target name and tracks it via an alias after the restore is accepted.
	backend.cleanup(t, "/"+restored)
	targets := submitSnapshot(t, app, "POST", snap+"/restore", `{"renamePattern":"(.+)","renameReplacement":"restored-$1","includeAliases":false,"includeGlobalState":false,"numberOfReplicas":0}`)
	if !slices.Equal(targets, []string{restored}) {
		t.Fatalf("unexpected restore targets: %v", targets)
	}
	waitForRestore(t, backend, app, restored)
	app.call(t, "POST", api+"indices/"+restored+"/cancel-restore", "", 409, nil)
	var doc struct {
		Source struct{ Marker string } `json:"_source"`
	}
	backend.call(t, "GET", "/"+restored+"/_doc/1", "", 200, &doc)
	if doc.Source.Marker != name {
		t.Fatalf("wrong document after restore: %+v", doc)
	}
	backend.call(t, "HEAD", "/"+source, "", 404, nil)
	app.call(t, "DELETE", snap, "", 200, nil)
	var remaining []models.SnapshotInfo
	app.call(t, "GET", list, "", 200, &remaining)
	if len(remaining) != 0 {
		t.Fatalf("deleted snapshot still listed: %+v", remaining)
	}
}

func submitSnapshot(t *testing.T, e endpoint, method, path, body string) []string {
	t.Helper()
	status, data, err := e.request(t.Context(), method, path, body)
	if err != nil || (status != http.StatusOK && status != http.StatusAccepted) {
		t.Fatalf("%s %s: HTTP %d, %v: %.600s", method, path, status, err, data)
	}
	var reply struct {
		Accepted           bool
		RestoredIndexNames []string
	}
	if err := json.Unmarshal(data, &reply); err != nil || !reply.Accepted {
		t.Fatalf("%s %s was not accepted: %v: %.600s", method, path, err, data)
	}
	return reply.RestoredIndexNames
}

// Poll the live manifest. The snapshot list can still contain IN_PROGRESS
// from the cache invalidation performed on acceptance.
func waitForBackup(t *testing.T, backend endpoint, path, snapshot, source string) string {
	t.Helper()
	deadline := time.Now().Add(time.Minute)
	for {
		var manifest struct {
			Snapshots []struct {
				Snapshot, UUID, State string
				Indices               []string
				IncludeGlobalState    bool `json:"include_global_state"`
			}
		}
		backend.call(t, "GET", path, "", 200, &manifest)
		if len(manifest.Snapshots) != 1 || manifest.Snapshots[0].Snapshot != snapshot {
			t.Fatalf("unexpected snapshot manifest: %+v", manifest)
		}
		entry := manifest.Snapshots[0]
		if entry.State == "SUCCESS" && entry.UUID != "" && !entry.IncludeGlobalState && slices.Equal(entry.Indices, []string{source}) {
			return entry.UUID
		}
		if entry.State != "IN_PROGRESS" || time.Now().After(deadline) {
			t.Fatalf("backup did not complete as expected: %+v", entry)
		}
		time.Sleep(250 * time.Millisecond)
	}
}

func refreshAndCheckBackup(t *testing.T, app endpoint, list, index, repo, snapshot, source, uuid string) {
	t.Helper()
	var cache models.SnapshotCacheStatus
	app.call(t, "POST", api+"snapshot-cache/refresh", "", 200, &cache)
	if cache.RefreshedAt.IsZero() {
		t.Fatal("snapshot cache was not refreshed")
	}
	var entries []models.SnapshotInfo
	app.call(t, "GET", list, "", 200, &entries)
	if len(entries) != 1 || entries[0].Name != snapshot || entries[0].UUID != uuid || entries[0].State != "SUCCESS" ||
		entries[0].ShardsSuccessful != 1 || entries[0].ShardsFailed != 0 || !slices.Equal(entries[0].Indices, []string{source}) {
		t.Fatalf("unexpected cached snapshot: %+v", entries)
	}
	var coverage models.IndexSnapshotCoverage
	app.call(t, "GET", index+"/snapshot-coverage", "", 200, &coverage)
	if coverage.Index != source || len(coverage.Unverified) != 0 || len(coverage.Snapshots) != 1 ||
		coverage.Snapshots[0].Repository != repo || coverage.Snapshots[0].Snapshot != snapshot || coverage.Snapshots[0].State != "SUCCESS" {
		t.Fatalf("unexpected index coverage: %+v", coverage)
	}
}

func waitForRestore(t *testing.T, backend, app endpoint, index string) {
	t.Helper()
	var health struct {
		Status string
		Active int `json:"active_primary_shards"`
	}
	backend.call(t, "GET", "/_cluster/health/"+index+"?wait_for_status=green&timeout=30s", "", 200, &health)
	if health.Status != "green" || health.Active != 1 {
		t.Fatalf("restored primary is not ready: %+v", health)
	}
	deadline := time.Now().Add(30 * time.Second)
	for {
		var restored []models.RestoredIndex
		app.call(t, "GET", api+"restored-indices", "", 200, &restored)
		var progress models.RestoreProgress
		app.call(t, "GET", api+"restore-progress?indices="+index, "", 200, &progress)
		if progress.Done && slices.ContainsFunc(restored, func(row models.RestoredIndex) bool {
			return row.Index == index && strings.HasPrefix(row.Alias, "cerebra-restored-") && row.RestoredAt != ""
		}) {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("missing restore completion or alias: %+v, %+v", progress, restored)
		}
		time.Sleep(250 * time.Millisecond)
	}
}
