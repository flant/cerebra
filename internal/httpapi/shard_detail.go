package httpapi

import "net/http"

type shardDetailResponse struct {
	Shard    map[string]any `json:"shard"`
	Stats    map[string]any `json:"stats,omitempty"`
	Recovery map[string]any `json:"recovery,omitempty"`
}

// indexStatsByShardResponse mirrors GET <index>/_stats?level=shards.
type indexStatsByShardResponse struct {
	Indices map[string]struct {
		Shards map[string][]map[string]any `json:"shards"`
	} `json:"indices"`
}

// findStatsByShard picks the matching copy from _stats?level=shards.
func findStatsByShard(shards map[string][]map[string]any, shardParam, prirep string) map[string]any {
	copies := shards[shardParam]
	if prirep == "" {
		if len(copies) == 0 {
			return nil
		}
		return copies[0]
	}
	wantPrimary := prirep == "p"
	for _, copy := range copies {
		routing, _ := copy["routing"].(map[string]any)
		if routing == nil {
			continue
		}
		if isPrimary, _ := routing["primary"].(bool); isPrimary == wantPrimary {
			return copy
		}
	}
	return nil
}

// findRowByShard finds a row by shard number; prirep ("p"/"r") disambiguates.
func findRowByShard(rows []map[string]any, shardParam, prirep string) map[string]any {
	for _, row := range rows {
		if row["shard"] != shardParam {
			continue
		}
		if prirep != "" && row["prirep"] != prirep {
			continue
		}
		return row
	}
	return nil
}

// handleGetShardDetail returns a shard's _cat/shards, _stats, and _cat/recovery rows.
func (s *Server) handleGetShardDetail(w http.ResponseWriter, r *http.Request) {
	client, index, ok := s.indexClient(w, r)
	if !ok {
		return
	}
	shardParam := r.PathValue("shard")
	if shardParam == "" {
		writeError(w, http.StatusBadRequest, "shard is required")
		return
	}
	// Optional: "p" or "r", to pick the right copy of a replicated shard.
	prirep := r.URL.Query().Get("prirep")
	if prirep != "" && prirep != "p" && prirep != "r" {
		writeError(w, http.StatusBadRequest, `prirep must be "p" or "r"`)
		return
	}

	shardsResp, err := client.CatShardDetail(r.Context(), index)
	if err != nil {
		s.upstreamFailed(w, "get shard detail failed", err, "index", index)
		return
	}
	var shardRows []map[string]any
	if !decodeUpstream(w, shardsResp, "shards response", &shardRows) {
		return
	}

	statsResp, err := client.IndexStatsByShard(r.Context(), index)
	if err != nil {
		s.upstreamFailed(w, "get shard stats failed", err, "index", index)
		return
	}
	var stats indexStatsByShardResponse
	if !decodeUpstream(w, statsResp, "shard stats response", &stats) {
		return
	}

	recoveryResp, err := client.CatRecovery(r.Context(), index)
	if err != nil {
		s.upstreamFailed(w, "get shard recovery failed", err, "index", index)
		return
	}
	var recoveryRows []map[string]any
	if !decodeUpstream(w, recoveryResp, "recovery response", &recoveryRows) {
		return
	}

	writeJSON(w, http.StatusOK, shardDetailResponse{
		Shard: findRowByShard(shardRows, shardParam, prirep),
		Stats: findStatsByShard(stats.Indices[index].Shards, shardParam, prirep),
		// _cat/recovery has no prirep column; match by shard number only.
		Recovery: findRowByShard(recoveryRows, shardParam, ""),
	})
}
