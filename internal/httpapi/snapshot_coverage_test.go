package httpapi

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/flant/cerebra/internal/config"
	"github.com/flant/cerebra/internal/elastic"
	"github.com/flant/cerebra/internal/models"
)

// The guard logs a failed lookup; tests don't need to see it.
func discardLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

// fakeCluster serves just enough of the snapshot API to drive the coverage
// scan: the repository list, and one listing per repository.
func fakeCluster(t *testing.T, repos string, listings map[string]string) *elastic.Client {
	t.Helper()

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/_snapshot" {
			_, _ = w.Write([]byte(repos))
			return
		}
		// "/_snapshot/<repo>/_all"
		parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
		if len(parts) == 3 && parts[0] == "_snapshot" && parts[2] == "_all" {
			body, ok := listings[parts[1]]
			if !ok {
				w.WriteHeader(http.StatusInternalServerError)
				_, _ = w.Write([]byte(`{"error":{"reason":"repository_missing"}}`))
				return
			}
			if body == "" {
				w.WriteHeader(http.StatusInternalServerError)
				_, _ = w.Write([]byte(`{"error":{"reason":"storage unreachable"}}`))
				return
			}
			_, _ = w.Write([]byte(body))
			return
		}
		t.Errorf("unexpected request: %s", r.URL.Path)
		w.WriteHeader(http.StatusNotFound)
	}))
	t.Cleanup(srv.Close)

	client, err := elastic.New(config.Host{Name: "test", URL: srv.URL})
	if err != nil {
		t.Fatalf("elastic.New: %v", err)
	}
	return client
}

func TestIndexSnapshotCoverageFindsSuccessfulSnapshots(t *testing.T) {
	client := fakeCluster(t,
		`{"repo-a":{"type":"s3"},"repo-b":{"type":"s3"}}`,
		map[string]string{
			"repo-a": `{"snapshots":[
				{"snapshot":"snap-1","state":"SUCCESS","indices":["orders","products"],"start_time":"2026-01-01T00:00:00Z","end_time":"2026-01-01T00:01:00Z"}
			]}`,
			"repo-b": `{"snapshots":[
				{"snapshot":"snap-2","state":"SUCCESS","indices":["orders"],"start_time":"2026-02-01T00:00:00Z","end_time":"2026-02-01T00:01:00Z"}
			]}`,
		})

	got, cached, err := indexSnapshotCoverage(context.Background(), client, "orders")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if cached {
		t.Fatal("direct scan reported cached results")
	}
	if len(got.Snapshots) != 2 {
		t.Fatalf("got %d snapshots, want 2: %+v", len(got.Snapshots), got.Snapshots)
	}
	// Most recent first, so the newest copy leads.
	if got.Snapshots[0].Snapshot != "snap-2" {
		t.Errorf("got %q first, want snap-2 (newest)", got.Snapshots[0].Snapshot)
	}
	if got.Snapshots[0].Repository != "repo-b" {
		t.Errorf("got repository %q, want repo-b", got.Snapshots[0].Repository)
	}
	if len(got.Unverified) != 0 {
		t.Errorf("got unverified %+v, want none", got.Unverified)
	}
}

// A PARTIAL snapshot completed with shards missing and a FAILED one may hold
// nothing, so neither may stand in for a backup.
func TestIndexSnapshotCoverageIgnoresUnsuccessfulStates(t *testing.T) {
	client := fakeCluster(t,
		`{"repo-a":{"type":"s3"}}`,
		map[string]string{
			"repo-a": `{"snapshots":[
				{"snapshot":"partial","state":"PARTIAL","indices":["orders"]},
				{"snapshot":"failed","state":"FAILED","indices":["orders"]},
				{"snapshot":"running","state":"IN_PROGRESS","indices":["orders"]}
			]}`,
		})

	got, _, err := indexSnapshotCoverage(context.Background(), client, "orders")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(got.Snapshots) != 0 {
		t.Errorf("got %+v, want no snapshots", got.Snapshots)
	}
	// Non-nil so the JSON is [] rather than null.
	if got.Snapshots == nil {
		t.Error("Snapshots is nil; want an empty slice so it marshals as []")
	}
}

// A repository that can't be read must not read as "no snapshot here": the
// guard would then fail open exactly when the storage is broken.
func TestIndexSnapshotCoverageReportsUnreadableRepositories(t *testing.T) {
	client := fakeCluster(t,
		`{"good":{"type":"s3"},"broken":{"type":"s3"}}`,
		map[string]string{
			"good":   `{"snapshots":[{"snapshot":"snap-1","state":"SUCCESS","indices":["orders"]}]}`,
			"broken": "",
		})

	got, _, err := indexSnapshotCoverage(context.Background(), client, "orders")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(got.Snapshots) != 1 {
		t.Errorf("got %d snapshots, want 1", len(got.Snapshots))
	}
	if len(got.Unverified) != 1 || got.Unverified[0].Repository != "broken" {
		t.Fatalf("got unverified %+v, want one entry for 'broken'", got.Unverified)
	}
	if got.Unverified[0].Error == "" {
		t.Error("unverified entry carries no reason")
	}
}

func TestIndexSnapshotCoverageWithNoRepositories(t *testing.T) {
	client := fakeCluster(t, `{}`, nil)

	got, _, err := indexSnapshotCoverage(context.Background(), client, "orders")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(got.Snapshots) != 0 || len(got.Unverified) != 0 {
		t.Errorf("got %+v, want an empty result", got)
	}
}

// The delete guard's verdict, which is what actually gates the API.
func TestDeleteAllowedBySnapshot(t *testing.T) {
	srv := &Server{logger: discardLogger()}

	t.Run("allows when a successful snapshot holds it", func(t *testing.T) {
		client := fakeCluster(t,
			`{"repo-a":{"type":"s3"}}`,
			map[string]string{"repo-a": `{"snapshots":[{"snapshot":"s","state":"SUCCESS","indices":["orders"]}]}`})

		msg, allowed := srv.deleteAllowedBySnapshot(context.Background(), client, "orders")
		if !allowed {
			t.Errorf("refused with %q, want allowed", msg)
		}
	})

	t.Run("refuses when nothing holds it", func(t *testing.T) {
		client := fakeCluster(t,
			`{"repo-a":{"type":"s3"}}`,
			map[string]string{"repo-a": `{"snapshots":[{"snapshot":"s","state":"SUCCESS","indices":["other"]}]}`})

		msg, allowed := srv.deleteAllowedBySnapshot(context.Background(), client, "orders")
		if allowed {
			t.Error("allowed the delete, want refusal")
		}
		if !strings.Contains(msg, "no successful snapshot") {
			t.Errorf("message %q doesn't explain why", msg)
		}
	})

	t.Run("refuses when a repository can't be read", func(t *testing.T) {
		client := fakeCluster(t,
			`{"broken":{"type":"s3"}}`,
			map[string]string{"broken": ""})

		msg, allowed := srv.deleteAllowedBySnapshot(context.Background(), client, "orders")
		if allowed {
			t.Error("allowed the delete although a repository was unreadable")
		}
		if !strings.Contains(msg, "broken") {
			t.Errorf("message %q doesn't name the repository", msg)
		}
	})
}

func warmSnapshotCache(t *testing.T, reg *elastic.Registry) {
	t.Helper()
	client, err := reg.Get("test")
	if err != nil {
		t.Fatal(err)
	}
	client.StartSnapshotCache(t.Context(), elastic.SnapshotCacheConfig{Enabled: true}, discardLogger(), "test")
	deadline := time.Now().Add(5 * time.Second)
	for {
		if _, ready := client.LastSnapshotCacheRefresh(); ready {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("snapshot cache did not warm up")
		}
		time.Sleep(time.Millisecond)
	}
}

func TestCachedSnapshotCoverageGuardsDelete(t *testing.T) {
	var listings, checks atomic.Int32
	var removedBroken atomic.Bool
	reg := testRegistry(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/_all") {
			listings.Add(1)
		}
		switch r.Method + " " + r.URL.Path {
		case "GET /_snapshot":
			if removedBroken.Load() {
				io.WriteString(w, `{"backup":{},"empty":{}}`)
			} else {
				io.WriteString(w, `{"backup":{},"empty":{},"broken":{}}`)
			}
		case "GET /_snapshot/empty/_all":
			io.WriteString(w, `{"snapshots":[]}`)
		case "GET /_snapshot/broken/_all":
			w.WriteHeader(http.StatusServiceUnavailable)
		case "GET /_snapshot/backup/_all":
			io.WriteString(w, `{"snapshots":[
				{"snapshot":"partial","state":"PARTIAL","indices":["logs","orders"]},
				{"snapshot":"nightly","uuid":"abc","state":"SUCCESS","indices":["logs"],"start_time":"2026-01-01T00:00:00Z"}
			]}`)
		case "GET /_snapshot/backup/nightly/_status":
			io.WriteString(w, `{"snapshots":[{"stats":{"total":{"size_in_bytes":4096}}}]}`)
		case "GET /_snapshot/backup/nightly":
			if got := r.URL.Query().Get("filter_path"); got != "snapshots.snapshot,snapshots.uuid,snapshots.state,snapshots.indices" {
				t.Errorf("unexpected snapshot verification filter %q", got)
			}
			checks.Add(1)
			io.WriteString(w, `{"snapshots":[{"snapshot":"nightly","uuid":"abc","state":"SUCCESS","indices":["other","logs"]}]}`)
		case "DELETE /logs":
			if !removedBroken.Load() || checks.Load() != 1 {
				t.Error("deleted without first verifying snapshot coverage")
			}
			io.WriteString(w, `{"acknowledged":true}`)
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	warmSnapshotCache(t, reg)

	h := newTestServer(reg).Routes()
	list := adminCall(t, h, "GET", "snapshot-repositories/backup/snapshots", "", 200)
	var snapshots []models.SnapshotInfo
	if err := json.Unmarshal(list, &snapshots); err != nil {
		t.Fatal(err)
	}
	if len(snapshots) != 2 || snapshots[0].Name != "nightly" || snapshots[0].TotalBytes == nil ||
		*snapshots[0].TotalBytes != 4096 || snapshots[1].TotalBytes != nil {
		t.Fatalf("unexpected snapshot sizes: %s", list)
	}
	body := adminCall(t, h, "GET", "indices/logs/snapshot-coverage", "", 200)
	var coverage models.IndexSnapshotCoverage
	if err := json.Unmarshal(body, &coverage); err != nil {
		t.Fatal(err)
	}
	if len(coverage.Snapshots) != 1 || coverage.Snapshots[0].Snapshot != "nightly" ||
		len(coverage.Unverified) != 1 || coverage.Unverified[0].Repository != "broken" {
		t.Fatalf("unexpected coverage: %s", body)
	}
	adminCall(t, h, "DELETE", "indices/logs", "", 409)
	removedBroken.Store(true)
	adminCall(t, h, "DELETE", "indices/orders", "", 409)
	if checks.Load() != 0 || strings.Contains(string(body), "uuid") {
		t.Error("preview or blocked delete performed a metadata check or exposed a UUID")
	}
	adminCall(t, h, "DELETE", "indices/logs", "", 200)
	if got := listings.Load(); got != 3 {
		t.Errorf("got %d snapshot listings, want one per repository during warm-up", got)
	}
}

func TestCachedSnapshotDeleteRevalidatesNewest(t *testing.T) {
	const cached = `{"snapshot":"nightly","uuid":"original","state":"SUCCESS","indices":["orders"],"start_time":"2026-02-01T00:00:00Z"}`
	for _, tc := range []struct {
		name   string
		status int
		body   string
	}{
		{"removed", 404, `{}`},
		{"unavailable", 503, `{}`},
		{"malformed", 200, `{`},
		{"empty", 200, `{"snapshots":[]}`},
		{"ambiguous", 200, `{"snapshots":[` + cached + `,` + cached + `]}`},
		{"wrong name", 200, `{"snapshots":[` + strings.Replace(cached, "nightly", "other", 1) + `]}`},
		{"recreated", 200, `{"snapshots":[` + strings.Replace(cached, "original", "replacement", 1) + `]}`},
		{"empty UUID", 200, `{"snapshots":[` + strings.Replace(cached, "original", "", 1) + `]}`},
		{"partial", 200, `{"snapshots":[` + strings.Replace(cached, "SUCCESS", "PARTIAL", 1) + `]}`},
		{"missing index", 200, `{"snapshots":[` + strings.Replace(cached, "orders", "unrelated", 1) + `]}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var lists, checks, deletes atomic.Int32
			reg := testRegistry(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.Method + " " + r.URL.Path {
				case "GET /_snapshot":
					io.WriteString(w, `{"archive":{},"backup":{}}`)
				case "GET /_snapshot/archive/_all":
					lists.Add(1)
					io.WriteString(w, `{"snapshots":[{"snapshot":"older","uuid":"previous","state":"SUCCESS","indices":["orders"],"start_time":"2026-01-01T00:00:00Z"}]}`)
				case "GET /_snapshot/backup/_all":
					lists.Add(1)
					io.WriteString(w, `{"snapshots":[`+cached+`]}`)
				case "GET /_snapshot/archive/older/_status", "GET /_snapshot/backup/nightly/_status":
					io.WriteString(w, `{"snapshots":[{"stats":{"total":{"size_in_bytes":100}}}]}`)
				case "GET /_snapshot/backup/nightly":
					checks.Add(1)
					w.WriteHeader(tc.status)
					io.WriteString(w, tc.body)
				case "DELETE /orders":
					deletes.Add(1)
					io.WriteString(w, `{"acknowledged":true}`)
				default:
					t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
					w.WriteHeader(http.StatusNotFound)
				}
			}))
			warmSnapshotCache(t, reg)
			h := newTestServer(reg).Routes()
			resp := adminCall(t, h, "DELETE", "indices/orders", "", 409)
			var failure models.APIError
			if err := json.Unmarshal(resp, &failure); err != nil || failure.Code != "snapshot_unverified" ||
				!strings.Contains(failure.Error, "backup/nightly") || !strings.Contains(failure.Error, "explicitly confirm") {
				t.Fatalf("unexpected guard response %s", resp)
			}
			if deletes.Load() != 0 || lists.Load() != 2 || checks.Load() != 1 {
				t.Fatalf("deletes=%d listings=%d checks=%d", deletes.Load(), lists.Load(), checks.Load())
			}
		})
	}
}

func TestDeleteSnapshotGuardRejectsMissingCachedUUID(t *testing.T) {
	reg := stubRegistry(t, stubRoutes{
		"GET /_snapshot":                        {200, `{"backup":{}}`},
		"GET /_snapshot/backup/_all":            {200, `{"snapshots":[{"snapshot":"nightly","state":"SUCCESS","indices":["orders"]}]}`},
		"GET /_snapshot/backup/nightly/_status": {200, `{"snapshots":[]}`},
	})
	warmSnapshotCache(t, reg)
	adminCall(t, newTestServer(reg).Routes(), "DELETE", "indices/orders", "", 409)
}

func TestDeleteSnapshotOverrideSkipsSnapshotReads(t *testing.T) {
	reg := stubRegistry(t, stubRoutes{"DELETE /orders": {200, `{"acknowledged":true}`}})
	h := newTestServer(reg).Routes()
	adminCall(t, h, "DELETE", "indices/orders?overrideMissingSnapshot=true", "", 200)
	adminCall(t, h, "DELETE", "indices/.cerebra?overrideMissingSnapshot=true", "", 403)
}

func TestDeleteSnapshotGuardRejectsFailedRepositoryLookup(t *testing.T) {
	// This body looks like a valid repository listing despite the failure status.
	reg := stubRegistry(t, stubRoutes{"GET /_snapshot": {503, `{"backup":{"type":"s3"}}`}})
	msg := adminCall(t, newTestServer(reg).Routes(), "DELETE", "indices/orders", "", 409)
	if !strings.Contains(string(msg), "snapshot_unverified") {
		t.Fatalf("missing confirmation: %s", msg)
	}
}
