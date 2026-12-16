package httpapi

import (
	"encoding/json"
	"net/http"

	"github.com/flant/cerebra/internal/storage"
)

type relocateShardRequest struct {
	Index string `json:"index"`
	Shard int    `json:"shard"`
	From  string `json:"from"`
	To    string `json:"to"`
}

func (s *Server) handleRelocateShard(w http.ResponseWriter, r *http.Request) {
	client, ok := s.clientFor(w, r)
	if !ok {
		return
	}

	var req relocateShardRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if req.Index == "" || req.From == "" || req.To == "" {
		writeError(w, http.StatusBadRequest, "index, from and to are required")
		return
	}

	if storage.IsProtected(req.Index) {
		writeError(w, 403, "protected Cerebra service index")
		return
	}
	s.auditDetails(r, "relocate shard", "index", req.Index, "shard", req.Shard, "from", req.From, "to", req.To)
	resp, err := client.RelocateShard(r.Context(), req.Index, req.Shard, req.From, req.To)
	if err != nil {
		s.upstreamFailed(w, "relocate shard failed", err)
		return
	}
	writeAcknowledged(w, resp)
}
