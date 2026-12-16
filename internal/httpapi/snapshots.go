package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/flant/cerebra/internal/authn"
	"github.com/flant/cerebra/internal/config"
	"github.com/flant/cerebra/internal/elastic"
	"github.com/flant/cerebra/internal/models"
	"github.com/flant/cerebra/internal/storage"
)

// Cluster-level snapshot/restore throughput settings (per-repo settings are separate).
var snapshotRateSettingKeys = []string{
	// Governs restore throughput, since a restore recovers shards.
	"indices.recovery.max_bytes_per_sec",
	"indices.recovery.max_concurrent_file_chunks",
	"snapshot.max_concurrent_operations",
	"snapshot.repository.max_outstanding_ops",
	"cluster.snapshot.info.max_concurrent_fetches",
}

type snapshotRepository = struct {
	Type     string         `json:"type"`
	Settings map[string]any `json:"settings"`
}

func (s *Server) snapshotRepositories(w http.ResponseWriter, r *http.Request, client *elastic.Client, failure string) (map[string]snapshotRepository, bool) {
	resp, err := client.SnapshotRepositories(r.Context())
	if err != nil {
		s.upstreamFailed(w, failure, err)
		return nil, false
	}
	var repos map[string]snapshotRepository
	if !decodeUpstream(w, resp, "repositories", &repos) {
		return nil, false
	}
	return repos, true
}

func (s *Server) handleListRepositories(w http.ResponseWriter, r *http.Request) {
	client, ok := s.clientFor(w, r)
	if !ok {
		return
	}
	raw, ok := s.snapshotRepositories(w, r, client, "list snapshot repositories failed")
	if !ok {
		return
	}

	repos := make([]models.SnapshotRepository, 0, len(raw))
	for name, info := range raw {
		// Cleared settings can remain in the response as explicit nulls.
		maps.DeleteFunc(info.Settings, func(_ string, value any) bool { return value == nil })
		repos = append(repos, models.SnapshotRepository{
			Name:     name,
			Type:     info.Type,
			Settings: info.Settings,
		})
	}
	// Sort for stable ordering across polls.
	sort.Slice(repos, func(i, j int) bool { return repos[i].Name < repos[j].Name })

	writeJSON(w, http.StatusOK, repos)
}

func snapshotInfos(records []elastic.SnapshotRecord) []models.SnapshotInfo {
	out := make([]models.SnapshotInfo, len(records))
	for i, record := range records {
		out[i] = models.SnapshotInfo(record)
	}
	return out
}

func (s *Server) handleListSnapshots(w http.ResponseWriter, r *http.Request) {
	client, ok := s.clientFor(w, r)
	if !ok {
		return
	}
	repo, ok := pathRepo(w, r)
	if !ok {
		return
	}

	records, cached := client.CachedSnapshots(repo)
	// The progress poll and this request can reach different replicas.
	// Recheck only a cached listing that could still show a finished upload.
	running := func(record elastic.SnapshotRecord) bool { return record.State == "IN_PROGRESS" }
	if cached && r.URL.Query().Get("recheck") == "true" && slices.ContainsFunc(records, running) {
		if err := client.InvalidateSnapshotRepo(r.Context(), repo); err != nil {
			s.upstreamFailed(w, "recheck snapshots failed", err, "repo", repo)
			return
		}
		records, cached = client.CachedSnapshots(repo)
	}
	if !cached {
		var err error
		records, err = client.SnapshotRecords(r.Context(), repo)
		if err != nil {
			s.upstreamFailed(w, "list snapshots failed", err, "repo", repo)
			return
		}
	}

	writeJSON(w, http.StatusOK, snapshotInfos(records))
}

func (s *Server) snapshotClient(w http.ResponseWriter, r *http.Request) (*elastic.Client, string, string, bool) {
	client, ok := s.clientFor(w, r)
	if !ok {
		return nil, "", "", false
	}
	repo, snapshot, ok := pathRepoSnapshot(w, r)
	return client, repo, snapshot, ok
}

func (s *Server) handleSnapshotStatus(w http.ResponseWriter, r *http.Request) {
	client, repo, snapshot, ok := s.snapshotClient(w, r)
	if !ok {
		return
	}

	resp, err := client.SnapshotStatus(r.Context(), repo, snapshot)
	if err != nil {
		s.upstreamFailed(w, "snapshot status failed", err, "repo", repo, "snapshot", snapshot)
		return
	}
	writeRaw(w, resp)
}

func (s *Server) handleActiveSnapshots(w http.ResponseWriter, r *http.Request) {
	client, ok := s.clientFor(w, r)
	if !ok {
		return
	}

	resp, err := client.ActiveSnapshotStatus(r.Context())
	if err != nil {
		s.upstreamFailed(w, "active snapshot status failed", err)
		return
	}
	if !resp.OK() {
		writeError(w, resp.Status, resp.ErrorMessage())
		return
	}

	var raw struct {
		Snapshots []struct {
			Snapshot    string `json:"snapshot"`
			UUID        string `json:"uuid"`
			Repository  string `json:"repository"`
			State       string `json:"state"`
			ShardsStats struct {
				Done   int `json:"done"`
				Failed int `json:"failed"`
				Total  int `json:"total"`
			} `json:"shards_stats"`
			Stats struct {
				StartTimeInMillis int64 `json:"start_time_in_millis"`
				TimeInMillis      int64 `json:"time_in_millis"`
				Total             struct {
					SizeInBytes int64 `json:"size_in_bytes"`
				} `json:"total"`
				Processed struct {
					SizeInBytes int64 `json:"size_in_bytes"`
				} `json:"processed"`
			} `json:"stats"`
		} `json:"snapshots"`
	}
	if !decodeUpstream(w, resp, "snapshot status", &raw) {
		return
	}

	out := make([]models.ActiveSnapshot, 0, len(raw.Snapshots))
	for _, snap := range raw.Snapshots {
		out = append(out, models.ActiveSnapshot{
			Name:          snap.Snapshot,
			UUID:          snap.UUID,
			Repository:    snap.Repository,
			State:         snap.State,
			ShardsTotal:   snap.ShardsStats.Total,
			ShardsDone:    snap.ShardsStats.Done,
			ShardsFailed:  snap.ShardsStats.Failed,
			BytesTotal:    snap.Stats.Total.SizeInBytes,
			BytesDone:     snap.Stats.Processed.SizeInBytes,
			StartTimeMs:   snap.Stats.StartTimeInMillis,
			ElapsedMillis: snap.Stats.TimeInMillis,
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].StartTimeMs > out[j].StartTimeMs })

	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleCreateSnapshot(w http.ResponseWriter, r *http.Request) {
	client, repo, snapshot, ok := s.snapshotClient(w, r)
	if !ok {
		return
	}

	var req struct {
		Indices            []string `json:"indices"`
		IncludeGlobalState *bool    `json:"includeGlobalState"`
		IgnoreUnavailable  *bool    `json:"ignoreUnavailable"`
		Partial            *bool    `json:"partial"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body: "+err.Error())
		return
	}

	body := map[string]any{}
	if len(req.Indices) > 0 {
		body["indices"] = joinCSV(req.Indices)
	}
	if req.IncludeGlobalState != nil {
		body["include_global_state"] = *req.IncludeGlobalState
	}
	if req.IgnoreUnavailable != nil {
		body["ignore_unavailable"] = *req.IgnoreUnavailable
	}
	if req.Partial != nil {
		body["partial"] = *req.Partial
	}

	resp, err := client.CreateSnapshot(r.Context(), repo, snapshot, body)
	if err != nil {
		s.upstreamFailed(w, "create snapshot failed", err, "repo", repo, "snapshot", snapshot)
		return
	}
	s.invalidateSnapshotRepo(r, client, repo)
	writeRaw(w, resp)
}

// A failed refresh only leaves the cache stale until the next scheduled run.
func (s *Server) invalidateSnapshotRepo(r *http.Request, client *elastic.Client, repo string) {
	if err := client.InvalidateSnapshotRepo(r.Context(), repo); err != nil {
		s.logger.Warn("snapshot cache invalidation failed", "request_id", requestID(r.Context()), "error", err, "repo", repo)
	}
}

func (s *Server) handleDeleteSnapshot(w http.ResponseWriter, r *http.Request) {
	client, repo, snapshot, ok := s.snapshotClient(w, r)
	if !ok {
		return
	}

	resp, err := client.DeleteSnapshot(r.Context(), repo, snapshot)
	if err != nil {
		s.upstreamFailed(w, "delete snapshot failed", err, "repo", repo, "snapshot", snapshot)
		return
	}
	s.invalidateSnapshotRepo(r, client, repo)
	writeAcknowledged(w, resp)
}

// Expand restore-all against the current snapshot, not the periodically refreshed listing.
func (s *Server) restoreSources(w http.ResponseWriter, r *http.Request, client *elastic.Client, repo, snapshot string, selected []string, ignoreMissing bool) ([]string, bool) {
	if len(selected) != 0 && !ignoreMissing {
		return selected, true
	}
	resp, err := client.Get(r.Context(), "_snapshot/"+url.PathEscape(repo)+"/"+url.PathEscape(snapshot)+"?filter_path=snapshots.snapshot,snapshots.indices")
	if err != nil {
		s.upstreamFailed(w, "read snapshot indices failed", err, "repo", repo, "snapshot", snapshot)
		return nil, false
	}
	if !resp.OK() {
		writeRaw(w, resp)
		return nil, false
	}
	var manifest struct {
		Snapshots []struct {
			Name    string   `json:"snapshot"`
			Indices []string `json:"indices"`
		} `json:"snapshots"`
	}
	if !decodeUpstream(w, resp, "snapshot metadata", &manifest) {
		return nil, false
	}
	if len(manifest.Snapshots) != 1 || manifest.Snapshots[0].Name != snapshot {
		writeError(w, http.StatusBadGateway, "unexpected snapshot metadata")
		return nil, false
	}
	indices := manifest.Snapshots[0].Indices
	if len(selected) > 0 {
		available := make(map[string]bool, len(indices))
		for _, name := range indices {
			available[name] = true
		}
		indices = slices.DeleteFunc(selected, func(name string) bool { return !available[name] })
	}
	if len(indices) == 0 {
		writeError(w, http.StatusConflict, "no matching snapshot indices to restore")
		return nil, false
	}
	return indices, true
}

func restorePrefix(pattern, replacement string) (string, bool) {
	if pattern == "" && replacement == "" {
		return "", true
	}
	// Only the UI's literal prefix has identical semantics in Go and the backend's Java replacement.
	prefix, ok := strings.CutSuffix(replacement, "-$1")
	if !ok || pattern != "(.+)" || prefix == "" || strings.ContainsAny(prefix, "$\\") {
		return "", false
	}
	return prefix + "-", true
}

func (s *Server) handleRestoreSnapshot(w http.ResponseWriter, r *http.Request) {
	client, repo, snapshot, ok := s.snapshotClient(w, r)
	if !ok {
		return
	}

	var req struct {
		Indices            []string `json:"indices"`
		RenamePattern      string   `json:"renamePattern"`
		RenameReplacement  string   `json:"renameReplacement"`
		NumberOfReplicas   *int     `json:"numberOfReplicas"`
		IncludeAliases     *bool    `json:"includeAliases"`
		IncludeGlobalState *bool    `json:"includeGlobalState"`
		IgnoreUnavailable  *bool    `json:"ignoreUnavailable"`
		RestoredIndexNames []string `json:"restoredIndexNames"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body: "+err.Error())
		return
	}

	includeGlobalState := req.IncludeGlobalState != nil && *req.IncludeGlobalState
	if includeGlobalState {
		principal, _ := authn.FromContext(r.Context())
		perm := config.PermSnapshotRestoreGlobalState
		if !principal.Can(perm) {
			s.audit.Warn("denied", requestAttrs(r, principal, perm)...)
			writeError(w, http.StatusForbidden, "restoring global state requires "+string(perm))
			return
		}
		s.audit.Info("restoring global state", requestAttrs(r, principal, perm)...)
	}
	if slices.ContainsFunc(req.Indices, storage.IsProtected) || slices.ContainsFunc(req.RestoredIndexNames, storage.IsProtected) {
		writeError(w, http.StatusForbidden, "protected Cerebra service index")
		return
	}
	if slices.ContainsFunc(req.Indices, isProtectedSecurityIndex) || slices.ContainsFunc(req.RestoredIndexNames, isProtectedSecurityIndex) {
		writeError(w, http.StatusForbidden, "protected cluster security index")
		return
	}
	prefix, ok := restorePrefix(req.RenamePattern, req.RenameReplacement)
	if !ok {
		writeError(w, http.StatusBadRequest, "restore supports only a literal prefix or no rename")
		return
	}
	seen := make(map[string]bool, len(req.Indices))
	for _, name := range req.Indices {
		if err := validateSingleIndexName(name); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		if seen[name] {
			writeError(w, http.StatusBadRequest, "duplicate restore source: "+name)
			return
		}
		seen[name] = true
	}
	sources, ok := s.restoreSources(w, r, client, repo, snapshot, req.Indices, req.IgnoreUnavailable != nil && *req.IgnoreUnavailable)
	if !ok {
		return
	}
	targets := make([]string, len(sources))
	for i, source := range sources {
		target := prefix + source
		if storage.IsProtected(source) || storage.IsProtected(target) {
			writeError(w, http.StatusForbidden, "protected Cerebra service index")
			return
		}
		if isProtectedSecurityIndex(source) || isProtectedSecurityIndex(target) {
			writeError(w, http.StatusForbidden, "protected cluster security index")
			return
		}
		if validateSingleIndexName(source) != nil || validateSingleIndexName(target) != nil {
			writeError(w, http.StatusBadRequest, "invalid restore source or target")
			return
		}
		targets[i] = target
	}
	// Older UI versions sent a hint. It must never choose which indices receive aliases.
	if req.RestoredIndexNames != nil && !slices.Equal(targets, req.RestoredIndexNames) {
		writeError(w, http.StatusBadRequest, "restored index names do not match the restore request")
		return
	}
	body := map[string]any{"include_global_state": includeGlobalState, "indices": joinCSV(sources)}
	if prefix != "" {
		body["rename_pattern"] = req.RenamePattern
		body["rename_replacement"] = req.RenameReplacement
	}
	if req.NumberOfReplicas != nil {
		body["index_settings"] = map[string]any{
			"index.number_of_replicas": *req.NumberOfReplicas,
		}
	}
	includeAliases := false
	if req.IncludeAliases != nil {
		includeAliases = *req.IncludeAliases
	}
	body["include_aliases"] = includeAliases
	if req.IgnoreUnavailable != nil {
		body["ignore_unavailable"] = *req.IgnoreUnavailable
	}

	existing, err := currentIndexNames(r.Context(), client)
	if err != nil {
		s.upstreamFailed(w, "checking restore targets failed", err, "repo", repo, "snapshot", snapshot)
		return
	}
	for _, name := range targets {
		if existing[name] {
			writeError(w, http.StatusConflict, "restore target already exists: "+name)
			return
		}
	}
	s.auditDetails(r, "restore snapshot", "targets", targets, "include_global_state", includeGlobalState)
	resp, err := client.RestoreSnapshot(r.Context(), repo, snapshot, body)
	if err != nil {
		s.upstreamFailed(w, "restore snapshot failed", err, "repo", repo, "snapshot", snapshot)
		return
	}

	if !resp.OK() {
		writeRaw(w, resp)
		return
	}
	var result struct {
		Accepted bool `json:"accepted"`
	}
	if !decodeUpstream(w, resp, "restore acceptance", &result) {
		return
	}
	if !result.Accepted {
		writeError(w, http.StatusBadGateway, "restore was not accepted")
		return
	}
	alias := restoredAliasPrefix + time.Now().UTC().Format(restoredAliasLayout)
	host, id := r.PathValue("host"), requestID(r.Context())
	go func() {
		// After acceptance alias tracking must outlive a disconnected client.
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if err := tagRestoredIndices(ctx, client, targets, alias); err != nil {
			s.logger.Error("tagging restored indices failed", "request_id", id, "host", host, "repo", repo, "snapshot", snapshot, "alias", alias, "error", err)
		}
	}()

	writeJSON(w, resp.Status, map[string]any{"accepted": true, "restoredIndexNames": targets})
}

func tagRestoredIndices(ctx context.Context, client *elastic.Client, indices []string, alias string) error {
	pending := slices.Clone(indices)
	slices.Sort(pending)
	pending = slices.Compact(pending)
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for len(pending) > 0 {
		remaining, err := tagAvailableRestoredIndices(ctx, client, pending, alias)
		if err != nil {
			return fmt.Errorf("indices %v: %w", pending, err)
		}
		pending = remaining
		if len(pending) == 0 {
			break
		}
		select {
		case <-ctx.Done():
			return fmt.Errorf("indices %v did not become available for tagging: %w", pending, ctx.Err())
		case <-ticker.C:
		}
	}
	return nil
}

func currentIndexNames(ctx context.Context, client *elastic.Client) (map[string]bool, error) {
	resp, err := client.CatIndexNames(ctx)
	if err != nil {
		return nil, err
	}
	if !resp.OK() {
		return nil, fmt.Errorf("list restored index names: HTTP %d: %s", resp.Status, resp.ErrorMessage())
	}
	var rows []struct {
		Index string `json:"index"`
	}
	if err := resp.JSON(&rows); err != nil {
		return nil, err
	}
	if rows == nil {
		return nil, fmt.Errorf("missing index listing")
	}
	exists := make(map[string]bool, len(rows))
	for _, row := range rows {
		if row.Index == "" {
			return nil, fmt.Errorf("missing index name")
		}
		exists[row.Index] = true
	}
	return exists, nil
}

func tagAvailableRestoredIndices(ctx context.Context, client *elastic.Client, pending []string, alias string) ([]string, error) {
	exists, err := currentIndexNames(ctx, client)
	if err != nil {
		return nil, err
	}
	var ready, remaining []string
	for _, index := range pending {
		if exists[index] {
			ready = append(ready, index)
		} else {
			remaining = append(remaining, index)
		}
	}
	if len(ready) == 0 {
		return remaining, nil
	}
	resp, err := client.AddAlias(ctx, ready, alias)
	if err != nil {
		return nil, err
	}
	if resp.Status == http.StatusNotFound {
		// An index can disappear, for example when a restore is cancelled.
		return pending, nil
	}
	if !resp.OK() {
		return nil, fmt.Errorf("add restore alias: HTTP %d: %s", resp.Status, resp.ErrorMessage())
	}
	var result struct {
		Acknowledged *bool `json:"acknowledged"`
		Errors       bool  `json:"errors"`
	}
	if err := resp.JSON(&result); err != nil {
		return nil, err
	}
	if result.Errors || result.Acknowledged == nil || !*result.Acknowledged {
		return nil, fmt.Errorf("add restore alias was not fully acknowledged: %s", resp.Body)
	}
	return remaining, nil
}

// Aliases keep restore history on the cluster across Cerebra restarts.
const (
	restoredAliasPrefix = "cerebra-restored-"
	restoredAliasLayout = "20060102-150405"
)

func (s *Server) handleListRestoredIndices(w http.ResponseWriter, r *http.Request) {
	client, ok := s.clientFor(w, r)
	if !ok {
		return
	}

	resp, err := client.IndexAliases(r.Context())
	if err != nil {
		s.upstreamFailed(w, "listing restored indices failed", err)
		return
	}
	if !resp.OK() {
		writeError(w, http.StatusBadGateway, resp.ErrorMessage())
		return
	}

	var raw map[string]struct {
		Aliases map[string]struct{} `json:"aliases"`
	}
	if err := resp.JSON(&raw); err != nil {
		s.upstreamFailed(w, "decoding aliases failed", err)
		return
	}

	out := []models.RestoredIndex{}
	for index, entry := range raw {
		for alias := range entry.Aliases {
			suffix, ok := strings.CutPrefix(alias, restoredAliasPrefix)
			if !ok {
				continue
			}
			restoredAt, err := time.Parse(restoredAliasLayout, suffix)
			if err != nil {
				continue
			}
			out = append(out, models.RestoredIndex{
				Index:      index,
				Alias:      alias,
				RestoredAt: restoredAt.UTC().Format(time.RFC3339),
			})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].RestoredAt > out[j].RestoredAt })

	writeJSON(w, http.StatusOK, out)
}

// A restore may have started before this page load or on another replica.
func (s *Server) handleActiveRestores(w http.ResponseWriter, r *http.Request) {
	client, ok := s.clientFor(w, r)
	if !ok {
		return
	}

	resp, err := client.CatRecoveryAll(r.Context())
	if err != nil {
		s.upstreamFailed(w, "listing active restores failed", err)
		return
	}
	if resp.Status == http.StatusNotFound {
		writeJSON(w, http.StatusOK, []string{})
		return
	}
	if !resp.OK() {
		writeError(w, http.StatusBadGateway, resp.ErrorMessage())
		return
	}

	var rows []struct {
		Index string `json:"index"`
		Type  string `json:"type"`
	}
	if err := resp.JSON(&rows); err != nil {
		s.upstreamFailed(w, "decoding active restores failed", err)
		return
	}

	out := []string{}
	for _, row := range rows {
		if strings.EqualFold(row.Type, "snapshot") {
			out = append(out, row.Index)
		}
	}
	slices.Sort(out)
	writeJSON(w, http.StatusOK, slices.Compact(out))
}

type recoveryRow struct {
	Index          string `json:"index"`
	Shard          string `json:"shard"`
	Type           string `json:"type"`
	Stage          string `json:"stage"`
	BytesRecovered string `json:"bytes_recovered"`
	BytesTotal     string `json:"bytes_total"`
}

func (s *Server) handleCancelRestore(w http.ResponseWriter, r *http.Request) {
	client, index, ok := s.indexClient(w, r)
	if !ok {
		return
	}
	// Cancellation is a delete. Never rely on the banner's last poll or a name resolved via an alias.
	resp, err := client.CatRecoveryFor(r.Context(), []string{index})
	if err != nil {
		s.upstreamFailed(w, "checking active restore failed", err, "index", index)
		return
	}
	if !resp.OK() && resp.Status != http.StatusNotFound {
		writeError(w, http.StatusBadGateway, resp.ErrorMessage())
		return
	}
	var rows []recoveryRow
	if resp.OK() && !decodeUpstream(w, resp, "recovery response", &rows) {
		return
	}
	active := slices.ContainsFunc(rows, func(row recoveryRow) bool {
		if row.Index != index || !strings.EqualFold(row.Type, "snapshot") {
			return false
		}
		switch strings.ToUpper(row.Stage) {
		case "INIT", "INDEX", "VERIFY_INDEX", "TRANSLOG", "FINALIZE":
			return true
		}
		return false
	})
	if !active {
		writeError(w, http.StatusConflict, "no active snapshot restore for "+index)
		return
	}
	resp, err = client.DeleteIndex(r.Context(), index)
	if err != nil {
		s.upstreamFailed(w, "cancel restore failed", err, "index", index)
		return
	}
	writeAcknowledged(w, resp)
}

func (s *Server) restoreProgressLimit() int {
	if s.polling.RestoreProgressLimit > 0 {
		return s.polling.RestoreProgressLimit
	}
	return config.DefaultRestoreProgressLimit
}

func (s *Server) handleRestoreProgress(w http.ResponseWriter, r *http.Request) {
	client, ok := s.clientFor(w, r)
	if !ok {
		return
	}
	raw := r.URL.Query().Get("indices")
	if raw == "" {
		writeError(w, http.StatusBadRequest, "indices is required")
		return
	}
	indices := strings.Split(raw, ",")
	limit := s.restoreProgressLimit()
	if len(indices) > limit {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("too many indices to track at once (max %d)", limit))
		return
	}
	for _, idx := range indices {
		if err := validateSingleIndexName(idx); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	}

	resp, err := client.CatRecoveryFor(r.Context(), indices)
	if err != nil {
		s.upstreamFailed(w, "restore progress lookup failed", err, "indices", raw)
		return
	}

	if resp.Status == http.StatusNotFound {
		writeJSON(w, http.StatusOK, models.RestoreProgress{Shards: []models.RecoveryShard{}})
		return
	}
	if !resp.OK() {
		s.logger.Error("restore progress lookup failed", "request_id", requestID(r.Context()), "status", resp.Status, "indices", raw)
		writeError(w, http.StatusBadGateway, resp.ErrorMessage())
		return
	}

	var rows []recoveryRow
	if err := resp.JSON(&rows); err != nil {
		s.upstreamFailed(w, "restore progress decode failed", err, "indices", raw)
		return
	}

	out := models.RestoreProgress{Shards: []models.RecoveryShard{}}
	for _, row := range rows {
		if !strings.EqualFold(row.Type, "snapshot") {
			continue
		}
		shardNum, shardErr := strconv.Atoi(row.Shard)
		recovered, recoveredErr := strconv.ParseInt(row.BytesRecovered, 10, 64)
		total, totalErr := strconv.ParseInt(row.BytesTotal, 10, 64)
		if shardErr != nil || recoveredErr != nil || totalErr != nil || shardNum < 0 || recovered < 0 || total < 0 {
			writeError(w, http.StatusBadGateway, "invalid recovery counters for "+row.Index)
			return
		}
		out.Shards = append(out.Shards, models.RecoveryShard{
			Index:          row.Index,
			Shard:          shardNum,
			Stage:          row.Stage,
			BytesRecovered: recovered,
			BytesTotal:     total,
		})
		out.BytesRecovered += recovered
		out.BytesTotal += total
	}
	out.Done = len(out.Shards) == 0
	if out.BytesTotal > 0 {
		out.Percent = float64(out.BytesRecovered) / float64(out.BytesTotal) * 100
	}

	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleGetSnapshotRateSettings(w http.ResponseWriter, r *http.Request) {
	client, ok := s.clientFor(w, r)
	if !ok {
		return
	}

	resp, err := client.GetClusterSettings(r.Context(), true)
	if err != nil {
		s.upstreamFailed(w, "get snapshot rate settings failed", err)
		return
	}
	var raw map[string]map[string]any
	if !decodeUpstream(w, resp, "cluster settings", &raw) {
		return
	}

	type rateSetting struct {
		Key    string `json:"key"`
		Value  string `json:"value"`
		Source string `json:"source"`
	}
	out := make([]rateSetting, 0, len(snapshotRateSettingKeys))
	for _, key := range snapshotRateSettingKeys {
		setting := rateSetting{Key: key, Source: "default"}
		for _, scope := range []string{"defaults", "persistent", "transient"} {
			if v, ok := raw[scope][key]; ok {
				setting.Value = toString(v)
				if scope != "defaults" {
					setting.Source = scope
				}
			}
		}
		out = append(out, setting)
	}

	writeJSON(w, http.StatusOK, out)
}

func readSnapshotSettings(w http.ResponseWriter, r *http.Request, allowed []string, invalidKey string) (map[string]*string, bool) {
	var settings map[string]*string
	if err := json.NewDecoder(r.Body).Decode(&settings); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body: "+err.Error())
		return nil, false
	}
	if len(settings) == 0 {
		writeError(w, http.StatusBadRequest, "no settings given")
		return nil, false
	}
	for key := range settings {
		if !slices.Contains(allowed, key) {
			writeError(w, http.StatusBadRequest, invalidKey+key)
			return nil, false
		}
	}
	return settings, true
}

func (s *Server) handleUpdateSnapshotRateSettings(w http.ResponseWriter, r *http.Request) {
	client, ok := s.clientFor(w, r)
	if !ok {
		return
	}
	settings, ok := readSnapshotSettings(w, r, snapshotRateSettingKeys, "not a snapshot rate setting: ")
	if !ok {
		return
	}
	s.updateClusterSettings(w, r, client, map[string]any{"persistent": settings}, "update snapshot rate settings failed")
}

// Changing the bucket, endpoint, region or credentials would repoint the repository.
var editableRepoSettingKeys = []string{
	"max_restore_bytes_per_sec",
	"max_snapshot_bytes_per_sec",
	"chunk_size",
	"max_retries",
	"compress",
	"server_side_encryption",
}

func (s *Server) handleUpdateRepositorySettings(w http.ResponseWriter, r *http.Request) {
	client, ok := s.clientFor(w, r)
	if !ok {
		return
	}
	repo, ok := pathRepo(w, r)
	if !ok {
		return
	}

	changes, ok := readSnapshotSettings(w, r, editableRepoSettingKeys, "setting is not editable: ")
	if !ok {
		return
	}

	// PUT replaces all settings. Read under the lease to preserve concurrent edits.
	s.writesFor(client).changeSettings(w, r, func(w http.ResponseWriter, r *http.Request, check func() bool) {
		all, ok := s.snapshotRepositories(w, r, client, "read repositories failed")
		if !ok {
			return
		}
		existing, found := all[repo]
		if !found {
			writeError(w, http.StatusNotFound, "no such repository: "+repo)
			return
		}

		settings := existing.Settings
		if settings == nil {
			settings = make(map[string]any, len(changes))
		}
		// The backend requires an explicit null to clear a setting.
		for key, value := range changes {
			if value == nil || *value == "" {
				settings[key] = nil
			} else {
				settings[key] = *value
			}
		}

		if !check() {
			return
		}
		resp, err := client.UpdateSnapshotRepository(r.Context(), repo, map[string]any{
			"type":     existing.Type,
			"settings": settings,
		})
		if err != nil {
			s.upstreamFailed(w, "update repository failed", err, "repo", repo)
			return
		}
		writeAcknowledged(w, resp)
	})
}
