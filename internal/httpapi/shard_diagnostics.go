package httpapi

import (
	"encoding/json"
	"net/http"
	"strconv"
)

func pathShard(w http.ResponseWriter, r *http.Request) (int, bool) {
	shardParam := r.PathValue("shard")
	if shardParam == "" {
		writeError(w, http.StatusBadRequest, "shard is required")
		return 0, false
	}
	shard, err := strconv.Atoi(shardParam)
	if err != nil {
		writeError(w, http.StatusBadRequest, "shard must be a number")
		return 0, false
	}
	return shard, true
}

func (s *Server) handleExplainAllocation(w http.ResponseWriter, r *http.Request) {
	client, index, ok := s.indexClient(w, r)
	if !ok {
		return
	}
	shard, ok := pathShard(w, r)
	if !ok {
		return
	}
	// Primary and replica can have different allocation constraints.
	primary := r.URL.Query().Get("prirep") != "r"

	resp, err := client.ClusterAllocationExplain(r.Context(), index, shard, primary)
	if err != nil {
		s.upstreamFailed(w, "explain allocation failed", err, "index", index, "shard", shard)
		return
	}
	writeRaw(w, resp)
}

type cancelShardRequest struct {
	Node string `json:"node"`
}

func (s *Server) handleCancelShardAllocation(w http.ResponseWriter, r *http.Request) {
	client, index, ok := s.indexClient(w, r)
	if !ok {
		return
	}
	shard, ok := pathShard(w, r)
	if !ok {
		return
	}

	var req cancelShardRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if req.Node == "" {
		writeError(w, http.StatusBadRequest, "node is required")
		return
	}

	// allow_primary=true to cancel initializing primaries.
	s.auditDetails(r, "cancel allocation", "index", index, "shard", shard, "node", req.Node)
	resp, err := client.CancelShardAllocation(r.Context(), index, shard, req.Node, true)
	if err != nil {
		s.upstreamFailed(w, "cancel shard allocation failed", err, "index", index, "shard", shard)
		return
	}
	writeAcknowledged(w, resp)
}
