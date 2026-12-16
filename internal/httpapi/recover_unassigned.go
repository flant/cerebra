package httpapi

import (
	"context"
	"crypto/sha256"
	"fmt"
	"math/rand"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/flant/cerebra/internal/elastic"
	"github.com/flant/cerebra/internal/storage"
)

type unassignedPrimaryShard struct {
	Index            string `json:"index,omitempty"`
	Shard            int    `json:"shard"`
	UnassignedReason string `json:"unassignedReason,omitempty"`
}

type recoverUnassignedResponse struct {
	Revision string                   `json:"revision,omitempty"`
	Shards   []unassignedPrimaryShard `json:"shards"`
}

type catShardRow struct {
	Index            string `json:"index"`
	Shard            string `json:"shard"`
	Prirep           string `json:"prirep"`
	State            string `json:"state"`
	UnassignedReason string `json:"unassigned.reason"`
}

// shardsWithoutLiveCopy finds (index, shard) pairs where the primary is
// UNASSIGNED and no copy is STARTED/RELOCATING — the only shards
// candidates for empty allocation. An offline node may still hold data.
func shardsWithoutLiveCopy(rows []catShardRow) []unassignedPrimaryShard {
	type key struct {
		index string
		shard int
	}
	type shardState struct {
		primaryUnassigned bool
		unassignedReason  string
		hasLiveCopy       bool
	}
	byShard := map[key]*shardState{}
	order := []key{}

	for _, row := range rows {
		num, err := strconv.Atoi(row.Shard)
		if err != nil {
			continue
		}
		k := key{index: row.Index, shard: num}
		st, ok := byShard[k]
		if !ok {
			st = &shardState{}
			byShard[k] = st
			order = append(order, k)
		}
		switch row.State {
		case "STARTED", "RELOCATING":
			st.hasLiveCopy = true
		}
		if row.Prirep == "p" && row.State == "UNASSIGNED" {
			st.primaryUnassigned = true
			st.unassignedReason = row.UnassignedReason
		}
	}

	var out []unassignedPrimaryShard
	for _, k := range order {
		st := byShard[k]
		if st.primaryUnassigned && !st.hasLiveCopy {
			out = append(out, unassignedPrimaryShard{Index: k.index, Shard: k.shard, UnassignedReason: st.unassignedReason})
		}
	}
	return out
}

type recoveryNode struct {
	Name  string   `json:"name"`
	Roles []string `json:"roles"`
}

func liveDataNodes(nodes map[string]recoveryNode) map[string]recoveryNode {
	data := make(map[string]recoveryNode)
	for id, node := range nodes {
		for _, role := range node.Roles {
			switch role {
			case "data", "data_content", "data_hot", "data_warm", "data_cold", "data_frozen":
				data[id] = node
			}
		}
	}
	return data
}

func recoveryNodesForTier(nodes map[string]recoveryNode, preference string) map[string]recoveryNode {
	if preference == "" {
		return nodes
	}
	for tier := range strings.SplitSeq(preference, ",") {
		tier = strings.TrimSpace(tier)
		matches := make(map[string]recoveryNode)
		for id, node := range nodes {
			if slices.Contains(node.Roles, "data") || slices.Contains(node.Roles, tier) {
				matches[id] = node
			}
		}
		if len(matches) > 0 {
			return matches
		}
	}
	return nil
}

// Keep the preview and the recovery action on the same live-copy check.
func (s *Server) unassignedPrimaries(w http.ResponseWriter, r *http.Request, client *elastic.Client, index string) ([]unassignedPrimaryShard, bool) {
	var (
		resp  *elastic.Response
		err   error
		attrs []any
	)
	if index == "" {
		resp, err = client.CatAllShardsForRecovery(r.Context())
	} else {
		attrs = []any{"index", index}
		resp, err = client.CatShardDetail(r.Context(), index)
	}
	var rows []catShardRow
	if err == nil && !resp.OK() {
		err = fmt.Errorf("list shards: HTTP %d", resp.Status)
	}
	if err == nil {
		err = resp.JSON(&rows)
	}
	if err != nil {
		s.upstreamFailed(w, "list unassigned primaries failed", err, attrs...)
		return nil, false
	}
	shards := shardsWithoutLiveCopy(rows)
	if index != "" {
		for i := range shards {
			if shards[i].Index != index {
				writeError(w, http.StatusConflict, "select a concrete index for recovery")
				return nil, false
			}
			shards[i].Index = ""
		}
	}
	return shards, true
}

// shardsWithFailedAllocation finds shards ES gave up retrying (unassigned.reason
// "ALLOCATION_FAILED"). No data-loss risk: retrying just resets the counter.
func shardsWithFailedAllocation(rows []catShardRow) []unassignedPrimaryShard {
	var out []unassignedPrimaryShard
	for _, row := range rows {
		if row.UnassignedReason != "ALLOCATION_FAILED" {
			continue
		}
		num, err := strconv.Atoi(row.Shard)
		if err != nil {
			continue
		}
		out = append(out, unassignedPrimaryShard{Index: row.Index, Shard: num, UnassignedReason: row.UnassignedReason})
	}
	return out
}

// Bind the confirmation to both the scope and the exact candidates. CAT row
// order can change between the preview and the POST.
func recoveryRevision(host, index string, shards []unassignedPrimaryShard) string {
	keys := make([]string, len(shards))
	for i, sh := range shards {
		keys[i] = fmt.Sprintf("%q %d %q", sh.Index, sh.Shard, sh.UnassignedReason)
	}
	slices.Sort(keys)
	h := sha256.New()
	fmt.Fprintf(h, "%q %q\n", host, index)
	for _, key := range keys {
		fmt.Fprintln(h, key)
	}
	return fmt.Sprintf("%x", h.Sum(nil))
}

func writeShardList(w http.ResponseWriter, shards []unassignedPrimaryShard, revision string) {
	if shards == nil {
		shards = []unassignedPrimaryShard{} // The UI expects an array even when no shards qualify.
	}
	writeJSON(w, http.StatusOK, recoverUnassignedResponse{Shards: shards, Revision: revision})
}

func (s *Server) recoveryTarget(w http.ResponseWriter, r *http.Request) (*elastic.Client, string, bool) {
	if r.PathValue("index") != "" {
		return s.indexClient(w, r)
	}
	client, ok := s.clientFor(w, r)
	return client, "", ok
}

func (s *Server) handleListUnassignedPrimaries(w http.ResponseWriter, r *http.Request) {
	client, index, ok := s.recoveryTarget(w, r)
	if !ok {
		return
	}
	if shards, ok := s.unassignedPrimaries(w, r, client, index); ok {
		writeShardList(w, shards, recoveryRevision(r.PathValue("host"), index, shards))
	}
}

func (s *Server) handleRecoverUnassigned(w http.ResponseWriter, r *http.Request) {
	client, index, ok := s.recoveryTarget(w, r)
	if !ok {
		return
	}
	shards, ok := s.unassignedPrimaries(w, r, client, index)
	if !ok {
		return
	}
	if len(shards) == 0 {
		writeError(w, http.StatusConflict, "no unassigned primary shards without a live copy found")
		return
	}
	for _, sh := range shards {
		if storage.IsProtected(sh.Index) {
			writeError(w, 403, "cannot allocate empty primaries for Cerebra storage")
			return
		}
		if isProtectedSecurityIndex(sh.Index) {
			writeError(w, http.StatusForbidden, "cannot allocate empty primaries for cluster security indices")
			return
		}
	}
	revision := recoveryRevision(r.PathValue("host"), index, shards)
	if r.Header.Get("If-Match") != strconv.Quote(revision) {
		writeError(w, http.StatusPreconditionFailed, "Recovery targets changed or were not confirmed. Review the shard list again.")
		return
	}
	s.allocateEmptyPrimaries(w, r, client, shards, index)
}

func (s *Server) allocateEmptyPrimaries(w http.ResponseWriter, r *http.Request, client *elastic.Client, shards []unassignedPrimaryShard, index string) {
	ctx := r.Context()
	dataNodes, err := readRecoveryNodes(ctx, client)
	if err != nil {
		s.upstreamFailed(w, "could not read data node roles", err)
		return
	}
	if len(dataNodes) == 0 {
		writeError(w, http.StatusBadGateway, "no live data nodes to allocate onto")
		return
	}

	excludedName, err := recoveryExclusions(ctx, client)
	if err != nil {
		s.upstreamFailed(w, "could not read allocation exclusions", err)
		return
	}

	tiers, err := readIndexTierPreferences(ctx, client, index)
	if err != nil {
		s.upstreamFailed(w, "could not read index allocation settings", err, "index", index)
		return
	}
	eligible := make(map[string]recoveryNode, len(dataNodes))
	for id, node := range dataNodes {
		if excludedName == nil || !excludedName.MatchString(node.Name) {
			eligible[id] = node
		}
	}
	candidates := map[string][]string{}
	targets := make([]elastic.EmptyPrimaryTarget, len(shards))
	for i, sh := range shards {
		targetIndex := index
		if targetIndex == "" {
			targetIndex = sh.Index
		}
		nodes, ok := candidates[targetIndex]
		if !ok {
			for id := range recoveryNodesForTier(eligible, tiers[targetIndex]) {
				nodes = append(nodes, id)
			}
			if len(nodes) == 0 {
				writeError(w, http.StatusConflict, fmt.Sprintf("no data nodes match the tier preference and exclusions for %q", targetIndex))
				return
			}
			candidates[targetIndex] = nodes
		}
		targets[i] = elastic.EmptyPrimaryTarget{
			Index: targetIndex,
			Shard: sh.Shard,
			Node:  nodes[rand.Intn(len(nodes))], //nolint:gosec // placement choice, not security-sensitive
		}
	}
	s.auditDetails(r, "allocate empty primaries", "targets", targets)
	resp, err := client.AllocateEmptyPrimaries(r.Context(), targets)
	if err != nil {
		s.upstreamFailed(w, "allocate empty primaries failed", err, "index", index)
		return
	}
	writeAcknowledged(w, resp)
}

func (s *Server) handleListFailedAllocations(w http.ResponseWriter, r *http.Request) {
	client, ok := s.clientFor(w, r)
	if !ok {
		return
	}

	resp, err := client.CatAllShardsForRecovery(r.Context())
	if err != nil {
		s.upstreamFailed(w, "list shards for failed-allocation scan failed", err)
		return
	}
	var rows []catShardRow
	if !decodeUpstream(w, resp, "shards response", &rows) {
		return
	}
	writeShardList(w, shardsWithFailedAllocation(rows), "")
}

func (s *Server) handleRetryFailedAllocations(w http.ResponseWriter, r *http.Request) {
	client, ok := s.clientFor(w, r)
	if !ok {
		return
	}

	resp, err := client.RetryFailedAllocation(r.Context())
	if err != nil {
		s.upstreamFailed(w, "retry failed allocation failed", err)
		return
	}
	writeAcknowledged(w, resp)
}

func recoveryExclusions(ctx context.Context, client *elastic.Client) (*regexp.Regexp, error) {
	settings, err := readAllocationExclusions(ctx, client)
	if err != nil {
		return nil, err
	}
	excluded := settings.Transient[allocationExcludeName]
	if excluded == nil {
		excluded = settings.Persistent[allocationExcludeName]
	}
	names, err := parseAllocationExclusions(excluded)
	if err != nil || len(names) == 0 {
		return nil, err
	}
	for i, name := range names {
		names[i] = strings.ReplaceAll(regexp.QuoteMeta(name), `\*`, ".*")
	}
	return regexp.Compile("^(?:" + strings.Join(names, "|") + ")$")
}

func readRecoveryNodes(ctx context.Context, client *elastic.Client) (map[string]recoveryNode, error) {
	resp, err := client.NodeRoles(ctx)
	if err != nil {
		return nil, err
	}
	if !resp.OK() {
		return nil, fmt.Errorf("node roles: HTTP %d: %s", resp.Status, resp.ErrorMessage())
	}
	var result struct {
		Nodes map[string]recoveryNode `json:"nodes"`
	}
	if err := resp.JSON(&result); err != nil {
		return nil, err
	}
	return liveDataNodes(result.Nodes), nil
}

func readIndexTierPreferences(ctx context.Context, client *elastic.Client, index string) (map[string]string, error) {
	resp, err := client.IndexTierPreferences(ctx, index)
	if err != nil {
		return nil, err
	}
	if !resp.OK() {
		return nil, fmt.Errorf("index settings: HTTP %d: %s", resp.Status, resp.ErrorMessage())
	}
	var result map[string]struct {
		Settings map[string]string `json:"settings"`
	}
	if err := resp.JSON(&result); err != nil {
		return nil, err
	}
	tiers := make(map[string]string, len(result))
	for name, entry := range result {
		tiers[name] = entry.Settings[elastic.IndexTierPreferenceSetting]
	}
	return tiers, nil
}
