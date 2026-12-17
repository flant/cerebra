package elastic

import (
	"context"
	"fmt"
	"log/slog"
	"maps"
	"sync"
	"time"
)

// SnapshotCacheConfig controls snapshot cache refresh intervals.
type SnapshotCacheConfig struct {
	Enabled         bool
	RefreshInterval time.Duration
}

const snapshotReadConcurrency = 4

type snapshotRefresh struct {
	done chan struct{}
	err  error
}

// Snapshot listing and size requests share slots even on direct cache misses.
func (c *Client) snapshotRead(ctx context.Context, get func() (*Response, error)) (*Response, error) {
	select {
	case c.snapshotReadSlots <- struct{}{}:
		defer func() { <-c.snapshotReadSlots }()
		return get()
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func forEachSnapshotItem(ctx context.Context, count int, visit func(int)) {
	workers := min(count, snapshotReadConcurrency)
	var wg sync.WaitGroup
	for worker := range workers {
		wg.Go(func() {
			for i := worker; i < count && ctx.Err() == nil; i += workers {
				visit(i)
			}
		})
	}
	wg.Wait()
}

// snapshotCache holds the full snapshot listing per repository, refreshed periodically.
// Mutations invalidate their repository at once; both pages carry a Refresh button.
type snapshotCache struct {
	mu            sync.RWMutex
	ctx           context.Context
	refresh       *snapshotRefresh
	revision      uint64
	fullRevision  uint64
	repoRevisions map[string]uint64
	byRepo        map[string][]SnapshotRecord // absent if repo fails to list, not empty
	indexSet      map[string]bool
	lastRefresh   time.Time
	ready         bool // "nothing snapshotted" vs. "not loaded yet"
}

type SnapshotRecord struct {
	Name               string
	UUID               string
	State              string
	Indices            []string
	StartTime          string
	EndTime            string
	DurationMillis     int64
	ShardsTotal        int
	ShardsSuccessful   int
	ShardsFailed       int
	Failures           []any
	IncludeGlobalState bool
	Version            string
	TotalBytes         *int64 // nil until fetched; SUCCESS snapshots only
}

// SnapshotMetadata reads one snapshot directly, sharing the per-host read limit with cache refreshes.
func (c *Client) SnapshotMetadata(ctx context.Context, repo, name string) (SnapshotRecord, error) {
	resp, err := c.snapshotRead(ctx, func() (*Response, error) {
		path := snapshotPath(repo, name) + "?filter_path=snapshots.snapshot,snapshots.uuid,snapshots.state,snapshots.indices"
		return c.Get(ctx, path)
	})
	if err != nil {
		return SnapshotRecord{}, fmt.Errorf("read snapshot metadata: %w", err)
	}
	if !resp.OK() {
		return SnapshotRecord{}, fmt.Errorf("read snapshot metadata: HTTP %d", resp.Status)
	}
	var result struct {
		Snapshots []struct {
			Name    string   `json:"snapshot"`
			UUID    string   `json:"uuid"`
			State   string   `json:"state"`
			Indices []string `json:"indices"`
		} `json:"snapshots"`
	}
	if err := resp.JSON(&result); err != nil {
		return SnapshotRecord{}, fmt.Errorf("decode snapshot metadata: %w", err)
	}
	if len(result.Snapshots) != 1 || result.Snapshots[0].Name != name {
		return SnapshotRecord{}, fmt.Errorf("expected exactly one snapshot named %q", name)
	}
	snap := result.Snapshots[0]
	return SnapshotRecord{Name: snap.Name, UUID: snap.UUID, State: snap.State, Indices: snap.Indices}, nil
}

// get returns one repository's listing and whether the cache is populated.
func (c *snapshotCache) get(repo string) ([]SnapshotRecord, bool) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	if !c.ready {
		return nil, false
	}
	return c.byRepo[repo], true
}

func (c *snapshotCache) snapshotBytesByUUID() (map[string]int64, bool) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	if !c.ready {
		return nil, false
	}
	sizes := make(map[string]int64)
	for _, records := range c.byRepo {
		for _, rec := range records {
			if rec.TotalBytes != nil {
				sizes[rec.UUID] = *rec.TotalBytes
			}
		}
	}
	return sizes, true
}

// all returns a shallow copy, so callers can range over it unlocked.
func (c *snapshotCache) all() (map[string][]SnapshotRecord, bool) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	if !c.ready {
		return nil, false
	}
	byRepo := make(map[string][]SnapshotRecord, len(c.byRepo))
	maps.Copy(byRepo, c.byRepo)
	return byRepo, true
}

func (c *snapshotCache) snapshottedIndices() (map[string]bool, bool) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	if !c.ready {
		return nil, false
	}
	return c.indexSet, true
}

func foldSnapshottedIndices(byRepo map[string][]SnapshotRecord) map[string]bool {
	indices := make(map[string]bool)
	for _, records := range byRepo {
		for _, rec := range records {
			if rec.State != "SUCCESS" {
				continue
			}
			for _, name := range rec.Indices {
				indices[name] = true
			}
		}
	}
	return indices
}

func (c *snapshotCache) set(byRepo map[string][]SnapshotRecord, revision uint64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	// A repo mutation that was refreshed after this full refresh began wins.
	for repo, updatedAt := range c.repoRevisions {
		if updatedAt > revision {
			byRepo[repo] = c.byRepo[repo]
		} else {
			delete(c.repoRevisions, repo)
		}
	}
	c.byRepo = byRepo
	c.indexSet = foldSnapshottedIndices(byRepo)
	c.fullRevision = revision
	c.lastRefresh = time.Now()
	c.ready = true
}

func (c *snapshotCache) setRepo(repo string, records []SnapshotRecord, revision uint64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if revision < c.fullRevision || revision <= c.repoRevisions[repo] {
		return
	}
	if c.byRepo == nil {
		c.byRepo = make(map[string][]SnapshotRecord)
	}
	if c.repoRevisions == nil {
		c.repoRevisions = make(map[string]uint64)
	}
	c.byRepo[repo] = records
	c.indexSet = foldSnapshottedIndices(c.byRepo)
	c.repoRevisions[repo] = revision
}

// LastSnapshotCacheRefresh reports when the snapshot cache was last
// refreshed, and whether it has been populated at least once. Zero time and
// false if the cache is disabled or hasn't completed its first refresh yet.
func (c *Client) LastSnapshotCacheRefresh() (time.Time, bool) {
	if c.snapCache == nil {
		return time.Time{}, false
	}
	c.snapCache.mu.RLock()
	defer c.snapCache.mu.RUnlock()
	return c.snapCache.lastRefresh, c.snapCache.ready
}

// RefreshSnapshotCache shares one refresh between the timer and manual callers.
func (c *Client) RefreshSnapshotCache(ctx context.Context) error {
	cache := c.snapCache
	if cache == nil {
		return nil
	}

	cache.mu.Lock()
	refresh := cache.refresh
	if refresh == nil {
		refresh = &snapshotRefresh{done: make(chan struct{})}
		cache.refresh = refresh
		cache.revision++
		runContext := cache.ctx
		if runContext == nil {
			runContext = ctx
		}
		go c.refreshSnapshotCache(runContext, refresh, cache.revision)
	}
	cache.mu.Unlock()

	select {
	case <-refresh.done:
		return refresh.err
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (c *Client) refreshSnapshotCache(ctx context.Context, refresh *snapshotRefresh, revision uint64) {
	cache := c.snapCache
	// Repository discovery precedes the listings. Allow a full request for each phase.
	ctx, cancel := context.WithTimeout(ctx, max(time.Minute, 2*c.http.Timeout))
	defer cancel()

	byRepo, partial, err := c.listAllSnapshots(ctx)
	if err == nil {
		// Sizes are optional. A slow repository should not hold the listing
		// indefinitely, and missing sizes can be picked up on the next refresh.
		sizeContext, stopSizes := context.WithTimeout(ctx, 15*time.Second)
		previous, _ := cache.snapshotBytesByUUID()
		for repo, records := range byRepo {
			byRepo[repo] = c.fetchSnapshotSizes(sizeContext, repo, records, previous)
		}
		stopSizes()
		cache.set(byRepo, revision)
	}
	switch {
	case err != nil:
		c.metrics.CacheRefresh("error")
	case partial:
		c.metrics.CacheRefresh("partial")
	default:
		c.metrics.CacheRefresh("success")
	}

	cache.mu.Lock()
	defer cache.mu.Unlock()
	refresh.err = err
	cache.refresh = nil
	close(refresh.done)
}

// InvalidateSnapshotRepo re-lists one repository after a mutation or a
// possible snapshot completion. A failed read leaves the previous entry intact.
func (c *Client) InvalidateSnapshotRepo(ctx context.Context, repo string) error {
	if c.snapCache == nil {
		return nil
	}
	c.snapCache.mu.Lock()
	c.snapCache.revision++
	revision := c.snapCache.revision
	c.snapCache.mu.Unlock()

	records, err := c.SnapshotRecords(ctx, repo)
	if err != nil {
		return err
	}
	previous, _ := c.snapCache.snapshotBytesByUUID()
	records = c.fetchSnapshotSizes(ctx, repo, records, previous)
	c.snapCache.setRepo(repo, records, revision)
	return nil
}

// fetchSnapshotSizes fills TotalBytes only for a SUCCESS record with no
// known size yet - a size already seen is carried over, never re-fetched.
func (c *Client) fetchSnapshotSizes(ctx context.Context, repo string, records []SnapshotRecord, previous map[string]int64) []SnapshotRecord {
	var missing []*SnapshotRecord
	for i := range records {
		rec := &records[i]
		if rec.State != "SUCCESS" {
			continue
		}
		if known, ok := previous[rec.UUID]; ok && rec.UUID != "" {
			rec.TotalBytes = &known
		} else {
			missing = append(missing, rec)
		}
	}
	forEachSnapshotItem(ctx, len(missing), func(i int) {
		rec := missing[i]
		if size, err := c.snapshotTotalBytes(ctx, repo, rec.Name); err == nil {
			rec.TotalBytes = &size
		}
	})
	return records
}

// CachedSnapshots returns one repository's listing, or false if the cache is
// disabled, unloaded, or holds no entry for it - fetch directly then.
func (c *Client) CachedSnapshots(repo string) ([]SnapshotRecord, bool) {
	if c.snapCache == nil {
		return nil, false
	}
	records, ready := c.snapCache.get(repo)
	c.metrics.CacheLookup(ready && records != nil)
	if !ready || records == nil {
		return nil, false
	}
	return records, true
}

// CachedSnapshotsByRepo returns every repository's listing at once, or false
// if the cache is disabled or unloaded - fetch directly then.
func (c *Client) CachedSnapshotsByRepo() (map[string][]SnapshotRecord, bool) {
	if c.snapCache == nil {
		return nil, false
	}
	records, ready := c.snapCache.all()
	c.metrics.CacheLookup(ready)
	return records, ready
}

// Omit unreadable repositories so the delete guard can distinguish them from empty ones.
func (c *Client) listAllSnapshots(ctx context.Context) (map[string][]SnapshotRecord, bool, error) {
	repoNames, err := c.ListRepositoryNames(ctx)
	if err != nil || len(repoNames) == 0 {
		return map[string][]SnapshotRecord{}, false, err
	}

	byRepo := make(map[string][]SnapshotRecord, len(repoNames))
	var mu sync.Mutex
	forEachSnapshotItem(ctx, len(repoNames), func(i int) {
		repo := repoNames[i]
		records, err := c.SnapshotRecords(ctx, repo)
		if err != nil {
			return
		}
		mu.Lock()
		byRepo[repo] = records
		mu.Unlock()
	})
	if err := ctx.Err(); err != nil {
		return nil, false, err
	}
	return byRepo, len(byRepo) != len(repoNames), nil
}

// StartSnapshotCache warms the cache immediately, then refreshes it until cancellation.
func (c *Client) StartSnapshotCache(ctx context.Context, cfg SnapshotCacheConfig, logger *slog.Logger, hostName string) {
	if !cfg.Enabled {
		return
	}
	c.snapCache = &snapshotCache{ctx: ctx}
	c.metrics.EnableCache()

	interval := cfg.RefreshInterval
	if interval <= 0 {
		interval = 5 * time.Minute
	}

	go func() {
		refresh := func(message string) {
			if err := c.RefreshSnapshotCache(ctx); err != nil && ctx.Err() == nil {
				logger.Warn(message, "host", hostName, "error", err)
			}
		}
		refresh("snapshot cache warm-up failed")
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				refresh("snapshot cache refresh failed")
			}
		}
	}()
}
