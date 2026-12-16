package httpapi

import (
	"context"
	"net/http"
	"slices"
	"sort"
	"sync"

	"github.com/flant/cerebra/internal/elastic"
	"github.com/flant/cerebra/internal/models"
)

// snapshotStateSuccess is the only state that counts as a backup: PARTIAL
// may be missing shards, FAILED may hold nothing, IN_PROGRESS isn't done.
const snapshotStateSuccess = "SUCCESS"

// Return the source alongside the coverage. A cache warm-up can finish during a direct lookup.
func indexSnapshotCoverage(ctx context.Context, client *elastic.Client, index string) (coverage models.IndexSnapshotCoverage, cached bool, err error) {
	byRepo, cached := client.CachedSnapshotsByRepo()
	names, err := client.ListRepositoryNames(ctx)
	if err != nil {
		return models.IndexSnapshotCoverage{Index: index, Snapshots: []models.IndexSnapshotRef{}}, cached, err
	}
	if cached {
		return indexSnapshotCoverageFromCache(names, byRepo, index), true, nil
	}
	return indexSnapshotCoverageDirect(ctx, client, names, index), false, nil
}

// An absent repository failed its last refresh and must remain unverified.
func indexSnapshotCoverageFromCache(names []string, byRepo map[string][]elastic.SnapshotRecord, index string) models.IndexSnapshotCoverage {
	found := []models.IndexSnapshotRef{}
	bad := []models.RepositoryError{}
	for _, repo := range names {
		records, ok := byRepo[repo]
		if !ok {
			bad = append(bad, models.RepositoryError{Repository: repo, Error: "not in the snapshot cache - a background refresh couldn't read it"})
			continue
		}
		found = append(found, refsHoldingIndex(records, repo, index)...)
	}
	return sortedCoverage(index, found, bad)
}

func indexSnapshotCoverageDirect(ctx context.Context, client *elastic.Client, names []string, index string) models.IndexSnapshotCoverage {
	found := []models.IndexSnapshotRef{}
	var (
		mu  sync.Mutex
		wg  sync.WaitGroup
		bad []models.RepositoryError
	)
	for _, repo := range names {
		wg.Go(func() {
			records, err := client.SnapshotRecords(ctx, repo)
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				bad = append(bad, models.RepositoryError{Repository: repo, Error: err.Error()})
				return
			}
			found = append(found, refsHoldingIndex(records, repo, index)...)
		})
	}
	wg.Wait()
	return sortedCoverage(index, found, bad)
}

func sortedCoverage(index string, found []models.IndexSnapshotRef, bad []models.RepositoryError) models.IndexSnapshotCoverage {
	sort.Slice(found, func(i, j int) bool {
		if found[i].StartTime != found[j].StartTime {
			return found[i].StartTime > found[j].StartTime
		}
		if found[i].Snapshot != found[j].Snapshot {
			return found[i].Snapshot < found[j].Snapshot
		}
		return found[i].Repository < found[j].Repository
	})
	sort.Slice(bad, func(i, j int) bool { return bad[i].Repository < bad[j].Repository })
	return models.IndexSnapshotCoverage{Index: index, Snapshots: found, Unverified: bad}
}

// refsHoldingIndex picks the SUCCESS records in repo that hold index.
func refsHoldingIndex(records []elastic.SnapshotRecord, repo, index string) []models.IndexSnapshotRef {
	var refs []models.IndexSnapshotRef
	for _, rec := range records {
		if rec.State != snapshotStateSuccess || !slices.Contains(rec.Indices, index) {
			continue
		}
		refs = append(refs, models.IndexSnapshotRef{
			Repository: repo,
			Snapshot:   rec.Name,
			UUID:       rec.UUID,
			State:      rec.State,
			StartTime:  rec.StartTime,
			EndTime:    rec.EndTime,
		})
	}
	return refs
}

// A failed lookup requires the same explicit override as a missing backup.
func (s *Server) deleteAllowedBySnapshot(ctx context.Context, client *elastic.Client, index string) (string, bool) {
	coverage, cached, err := indexSnapshotCoverage(ctx, client, index)
	if err != nil {
		s.logger.Error("snapshot check before delete failed", "request_id", requestID(ctx), "error", err, "index", index)
		return "cannot delete " + index + ": checking its snapshots failed. Retry or explicitly confirm deletion without a verified backup.", false
	}

	if len(coverage.Unverified) > 0 {
		repos := make([]string, 0, len(coverage.Unverified))
		for _, bad := range coverage.Unverified {
			repos = append(repos, bad.Repository+" ("+bad.Error+")")
		}
		return "cannot delete " + index + ": these repositories could not be read, so a snapshot there can't be ruled out: " +
			joinCSV(repos) + ". Retry or explicitly confirm deletion without a verified backup.", false
	}

	if len(coverage.Snapshots) == 0 {
		return "cannot delete " + index + ": no successful snapshot of it exists in any repository. Take a snapshot first, " +
			"or confirm the deletion explicitly.", false
	}

	if cached {
		// Other replicas and external retention policies can remove or replace a cached snapshot.
		ref := coverage.Snapshots[0]
		if reason := s.verifyCachedBackup(ctx, client, index, ref); reason != "" {
			return "cannot delete " + index + ": " + ref.Repository + "/" + ref.Snapshot + " " + reason +
				". Refresh the snapshot list or explicitly confirm deletion without a verified backup.", false
		}
	}
	return "", true
}

func (s *Server) verifyCachedBackup(ctx context.Context, client *elastic.Client, index string, ref models.IndexSnapshotRef) string {
	if !isSingleName(ref.Repository) || !isSingleName(ref.Snapshot) || ref.UUID == "" {
		return "has incomplete or invalid cached identity"
	}
	live, err := client.SnapshotMetadata(ctx, ref.Repository, ref.Snapshot)
	if err != nil {
		s.logger.Warn("snapshot verification failed", "request_id", requestID(ctx), "repo", ref.Repository, "snapshot", ref.Snapshot, "index", index, "error", err)
		return "could not be verified against the cluster"
	}
	switch {
	case live.UUID != ref.UUID:
		return "no longer has the cached UUID"
	case live.State != snapshotStateSuccess:
		return "is no longer a successful snapshot"
	case !slices.Contains(live.Indices, index):
		return "does not contain this index"
	}
	return ""
}

// handleIndexSnapshotCoverage reports which snapshots hold an index.
func (s *Server) handleIndexSnapshotCoverage(w http.ResponseWriter, r *http.Request) {
	client, index, ok := s.indexClient(w, r)
	if !ok {
		return
	}

	coverage, _, err := indexSnapshotCoverage(r.Context(), client, index)
	if err != nil {
		s.upstreamFailed(w, "index snapshot coverage lookup failed", err, "index", index)
		return
	}

	writeJSON(w, http.StatusOK, coverage)
}
