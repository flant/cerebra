package elastic

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/flant/cerebra/internal/config"
	"github.com/flant/cerebra/internal/metrics"
)

// snapshotsBody builds a _snapshot/<repo>/_all payload.
func snapshotsBody(entries ...string) string {
	return `{"snapshots":[` + strings.Join(entries, ",") + `]}`
}

func snapshotEntry(name, uuid, state string) string {
	return `{"snapshot":"` + name + `","uuid":"` + uuid + `","state":"` + state +
		`","indices":["orders"],"start_time":"2026-12-01T00:00:00Z","shards":{"total":1,"successful":1,"failed":0}}`
}

type slowSnapshotTransport struct{}

func (slowSnapshotTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	body := `{}`
	switch req.URL.Path {
	case "/_snapshot":
		body = `{"s3-backup":{"type":"s3"}}`
	case "/_snapshot/s3-backup/_all":
		select {
		case <-req.Context().Done():
			return nil, req.Context().Err()
		case <-time.After(75 * time.Second):
			body = snapshotsBody(snapshotEntry("snapshot", "uuid", "SUCCESS"))
		}
	case "/_cluster/health":
		body = `{"status":"green"}`
	case "/_cat/indices":
		body = `[{"index":"orders"}]`
	case "/_cat/shards", "/_cat/nodes":
		body = `[]`
	}
	return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}, nil
}

func TestSlowSnapshotListing(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		client := func(seconds config.TimeoutSeconds) *Client {
			c, err := New(config.Host{URL: "https://opendistro:9200", RequestTimeoutSeconds: seconds})
			if err != nil {
				t.Fatal(err)
			}
			c.http.Transport = slowSnapshotTransport{}
			return c
		}
		ctx := t.Context()
		const repo = "s3-backup"
		start := time.Now()
		if _, err := client(0).SnapshotRecords(ctx, repo); !errors.Is(err, context.DeadlineExceeded) || time.Since(start) != 30*time.Second {
			t.Fatalf("default timeout after %s: %v", time.Since(start), err)
		}
		c := client(120)
		if records, err := c.SnapshotRecords(ctx, repo); err != nil || len(records) != 1 {
			t.Fatalf("direct listing: %v, %v", records, err)
		}
		overview, _, err := c.Overview(ctx, Thresholds{})
		if err != nil || len(overview.Indices) != 1 || !overview.Indices[0].HasSnapshot {
			t.Fatalf("uncached Overview lost snapshot coverage: %v", err)
		}
		c.snapCache = &snapshotCache{}
		if err := c.RefreshSnapshotCache(ctx); err != nil {
			t.Fatal(err)
		}
		if records, ok := c.CachedSnapshots(repo); !ok || len(records) != 1 {
			t.Fatal("slow repository missing from cache")
		}
	})
}

func TestRefreshSnapshotCacheLeavesFailedRepoAbsent(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/_snapshot":
			_, _ = w.Write([]byte(`{"good":{"type":"fs"},"broken":{"type":"s3"}}`))
		case strings.HasPrefix(r.URL.Path, "/_snapshot/good/"):
			_, _ = w.Write([]byte(snapshotsBody(snapshotEntry("snap-1", "uuid-1", "SUCCESS"))))
		case strings.HasPrefix(r.URL.Path, "/_snapshot/broken/"):
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = w.Write([]byte(`{"error":{"reason":"repository_exception"}}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(srv.Close)

	client := newCachingClient(t, srv.URL)
	telemetry := metrics.New()
	client.metrics = telemetry.Host("test")
	client.metrics.EnableCache()
	if err := client.RefreshSnapshotCache(context.Background()); err != nil {
		t.Fatalf("RefreshSnapshotCache: %v", err)
	}

	byRepo, ready := client.CachedSnapshotsByRepo()
	if !ready {
		t.Fatal("cache not ready after a refresh")
	}
	if _, present := byRepo["broken"]; present {
		t.Error("a repository that failed to list is in the cache; the delete guard could not tell it from an empty one")
	}
	if len(byRepo["good"]) != 1 {
		t.Errorf("good repo has %d records, want 1", len(byRepo["good"]))
	}

	if _, ok := client.CachedSnapshots("broken"); ok {
		t.Error("CachedSnapshots reported a hit for the failed repository, want a miss so the caller lists directly")
	}
	if _, ok := client.CachedSnapshots("good"); !ok {
		t.Error("CachedSnapshots missed the repository that listed fine")
	}
	rec := httptest.NewRecorder()
	telemetry.Handler().ServeHTTP(rec, httptest.NewRequest("GET", "/metrics", nil))
	for _, line := range []string{
		`cerebra_snapshot_cache_refreshes_total{cerebra_host="test",result="partial"} 1`,
		`cerebra_snapshot_cache_last_success_timestamp_seconds{cerebra_host="test"} 0`,
		`cerebra_snapshot_cache_lookups_total{cerebra_host="test",result="miss"} 1`,
		`cerebra_snapshot_cache_lookups_total{cerebra_host="test",result="hit"} 2`,
	} {
		if !strings.Contains(rec.Body.String(), line+"\n") {
			t.Errorf("missing metric %s", line)
		}
	}
}

func TestFetchSnapshotSizesCarriesKnownSizesForward(t *testing.T) {
	var statusCalls atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if strings.HasSuffix(r.URL.Path, "/_status") {
			statusCalls.Add(1)
			_, _ = w.Write([]byte(`{"snapshots":[{"stats":{"total":{"size_in_bytes":4096}}}]}`))
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	t.Cleanup(srv.Close)
	client := newCachingClient(t, srv.URL)

	cases := []struct {
		name      string
		records   []SnapshotRecord
		previous  map[string]int64
		wantCalls int64
		wantSized map[string]int64
		wantUnset []string
	}{
		{
			name:      "success snapshot with no known size is fetched",
			records:   []SnapshotRecord{{Name: "snap-1", UUID: "uuid-1", State: "SUCCESS"}},
			previous:  map[string]int64{},
			wantCalls: 1,
			wantSized: map[string]int64{"uuid-1": 4096},
		},
		{
			name:      "known size is carried over without a request",
			records:   []SnapshotRecord{{Name: "snap-1", UUID: "uuid-1", State: "SUCCESS"}},
			previous:  map[string]int64{"uuid-1": 1234},
			wantCalls: 0,
			wantSized: map[string]int64{"uuid-1": 1234},
		},
		{
			name:      "reused name draws a new UUID, so the size is fetched again",
			records:   []SnapshotRecord{{Name: "snap-1", UUID: "uuid-2", State: "SUCCESS"}},
			previous:  map[string]int64{"uuid-1": 1234},
			wantCalls: 1,
			wantSized: map[string]int64{"uuid-2": 4096},
		},
		{
			name:      "a non-SUCCESS snapshot is never sized",
			records:   []SnapshotRecord{{Name: "part", UUID: "uuid-3", State: "PARTIAL"}},
			previous:  map[string]int64{},
			wantCalls: 0,
			wantUnset: []string{"uuid-3"},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			statusCalls.Store(0)
			got := client.fetchSnapshotSizes(context.Background(), "backup", tc.records, tc.previous)

			if calls := statusCalls.Load(); calls != tc.wantCalls {
				t.Errorf("_status calls = %d, want %d", calls, tc.wantCalls)
			}
			byUUID := map[string]*int64{}
			for i := range got {
				byUUID[got[i].UUID] = got[i].TotalBytes
			}
			for uuid, want := range tc.wantSized {
				size := byUUID[uuid]
				if size == nil {
					t.Fatalf("%s has no size, want %d", uuid, want)
				}
				if *size != want {
					t.Errorf("%s size = %d, want %d", uuid, *size, want)
				}
			}
			for _, uuid := range tc.wantUnset {
				if byUUID[uuid] != nil {
					t.Errorf("%s was sized (%d), want it left unset", uuid, *byUUID[uuid])
				}
			}
		})
	}
}

func TestSnapshotBytesByUUIDCollectsAcrossRepos(t *testing.T) {
	size := int64(512)
	c := &snapshotCache{}
	c.set(map[string][]SnapshotRecord{
		"a": {{UUID: "uuid-1", State: "SUCCESS", TotalBytes: &size}},
		"b": {{UUID: "uuid-2", State: "SUCCESS"}},
	}, 1)

	sizes, ready := c.snapshotBytesByUUID()
	if !ready {
		t.Fatal("cache not ready after set")
	}
	if sizes["uuid-1"] != 512 {
		t.Errorf("uuid-1 = %d, want 512", sizes["uuid-1"])
	}
	if _, ok := sizes["uuid-2"]; ok {
		t.Error("a record with no size is in the carry-forward map, so it would never be fetched")
	}
}

// newCachingClient returns a client with the cache enabled but no refresh
// goroutine, which StartSnapshotCache would otherwise leave running.
func newCachingClient(t *testing.T, url string) *Client {
	t.Helper()
	client, err := New(config.Host{Name: "test", URL: url})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	client.snapCache = &snapshotCache{}
	return client
}

func TestSnapshotCacheWarmsInBackgroundAndSharesRefresh(t *testing.T) {
	begun := make(chan struct{})
	unblock := make(chan struct{})
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if calls.Add(1) == 1 {
			close(begun)
		}
		select {
		case <-unblock:
			_, _ = io.WriteString(w, `{}`)
		case <-r.Context().Done():
		}
	}))
	defer server.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()

	client := newCachingClient(t, server.URL)
	client.StartSnapshotCache(ctx, SnapshotCacheConfig{Enabled: true, RefreshInterval: time.Hour}, slog.New(slog.DiscardHandler), "test")
	select {
	case <-begun:
	case <-ctx.Done():
		t.Fatal("warm-up did not reach the backend")
	}
	if _, ready := client.CachedSnapshotsByRepo(); ready {
		t.Fatal("cache should stay unready while startup fetch is in progress")
	}
	waitCtx, stopWaiting := context.WithCancel(ctx)
	stopWaiting()
	if err := client.RefreshSnapshotCache(waitCtx); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled manual waiter returned %v", err)
	}
	client.snapCache.mu.RLock()
	refresh := client.snapCache.refresh
	client.snapCache.mu.RUnlock()
	close(unblock)
	select {
	case <-refresh.done:
	case <-ctx.Done():
		t.Fatal("warm-up did not finish")
	}
	if _, ready := client.CachedSnapshotsByRepo(); !ready || calls.Load() != 1 {
		t.Fatalf("ready = %t, calls = %d, want a single successful refresh", ready, calls.Load())
	}
}

func TestSnapshotRefreshPreservesNewerRepositoryListing(t *testing.T) {
	cache := &snapshotCache{}
	cache.setRepo("repo", []SnapshotRecord{{Name: "new"}}, 2)
	cache.set(map[string][]SnapshotRecord{"repo": {{Name: "old"}}}, 1)
	cache.setRepo("repo", []SnapshotRecord{{Name: "even older"}}, 1)
	if records, _ := cache.get("repo"); len(records) != 1 || records[0].Name != "new" {
		t.Fatalf("repository listing was overwritten: %v", records)
	}
}
