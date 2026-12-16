package httpapi

import (
	"context"
	"net/http"

	"github.com/flant/cerebra/internal/elastic"
	"github.com/flant/cerebra/internal/models"
)

type indexActionFunc func(*elastic.Client, context.Context, string) (*elastic.Response, error)

type indexResponseFunc func(http.ResponseWriter, *elastic.Response)

func (s *Server) handleIndexAction(action indexActionFunc, respond indexResponseFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		client, index, ok := s.indexClient(w, r)
		if !ok {
			return
		}
		resp, err := action(client, r.Context(), index)
		if err != nil {
			s.upstreamFailed(w, "index action failed", err, "index", index)
			return
		}
		respond(w, resp)
	}
}

func (s *Server) handleDeleteIndex(w http.ResponseWriter, r *http.Request) {
	client, index, ok := s.indexClient(w, r)
	if !ok {
		return
	}
	if r.URL.Query().Get("overrideMissingSnapshot") != "true" {
		if msg, allowed := s.deleteAllowedBySnapshot(r.Context(), client, index); !allowed {
			writeJSON(w, http.StatusConflict, models.APIError{Code: "snapshot_unverified", Error: msg})
			return
		}
	}
	resp, err := client.DeleteIndex(r.Context(), index)
	if err != nil {
		s.upstreamFailed(w, "delete index failed", err, "index", index)
		return
	}
	writeAcknowledged(w, resp)
}
