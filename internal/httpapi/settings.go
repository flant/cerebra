package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"github.com/flant/cerebra/internal/elastic"
)

func (s *Server) handleGetIndexSettings(w http.ResponseWriter, r *http.Request) {
	client, index, ok := s.indexClient(w, r)
	if !ok {
		return
	}
	includeDefaults := r.URL.Query().Get("includeDefaults") == "true"

	resp, err := client.GetIndexSettings(r.Context(), index, includeDefaults)
	if err != nil {
		s.upstreamFailed(w, "get index settings failed", err, "index", index)
		return
	}
	writeRaw(w, resp)
}

func (s *Server) handleGetClusterSettings(w http.ResponseWriter, r *http.Request) {
	client, ok := s.clientFor(w, r)
	if !ok {
		return
	}
	includeDefaults := r.URL.Query().Get("includeDefaults") == "true"

	resp, err := client.GetClusterSettings(r.Context(), includeDefaults)
	if err != nil {
		s.upstreamFailed(w, "get cluster settings failed", err)
		return
	}
	writeRaw(w, resp)
}

// deniedClusterSettings can't be changed through cerebra: remote clusters dial
// caller-chosen addresses, security plugin config is out-of-band.
var deniedClusterSettings = []string{
	"cluster.remote",
	"search.remote",
	"plugins.security",
	"opendistro_security",
	"xpack.security",
	"xpack.watcher",
	"xpack.notification",
	"xpack.ccr",
	"xpack.http",
	"xpack.ml",
	"plugins.alerting",
	"plugins.destination",
	"plugins.notifications",
	"opensearch.notifications",
	"plugins.ml_commons",
	"plugins.replication",
	"plugins.flow_framework",
	"action.destructive_requires_name",
	"script",
	"cluster.blocks",
}

func flattenSettings(prefix string, v any, out map[string]any) {
	m, ok := v.(map[string]any)
	if !ok {
		out[prefix] = v
		return
	}
	for k, child := range m {
		key := k
		if prefix != "" {
			key = prefix + "." + k
		}
		flattenSettings(key, child, out)
	}
}

func deniedClusterSetting(flat map[string]any) (string, bool) {
	for key := range flat {
		if strings.ContainsAny(key, "*?") {
			return key, true
		}
		_, unscoped, _ := strings.Cut(key, ".")
		for _, denied := range deniedClusterSettings {
			for _, k := range []string{key, unscoped} {
				if k == denied || strings.HasPrefix(k, denied+".") {
					return key, true
				}
			}
		}
	}
	return "", false
}

func readSettings(w http.ResponseWriter, r *http.Request) (body, flat map[string]any, ok bool) {
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return nil, nil, false
	}
	flat = map[string]any{}
	flattenSettings("", body, flat)
	return body, flat, true
}

func (s *Server) handleUpdateClusterSettings(w http.ResponseWriter, r *http.Request) {
	client, ok := s.clientFor(w, r)
	if !ok {
		return
	}

	body, flat, ok := readSettings(w, r)
	if !ok {
		return
	}
	if key, denied := deniedClusterSetting(flat); denied {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("setting %q can't be changed through cerebra", key))
		return
	}
	s.auditSettings(r, "cluster settings", flat)
	s.updateClusterSettings(w, r, client, body, "update cluster settings failed")
}

func (s *Server) updateClusterSettings(w http.ResponseWriter, r *http.Request, client *elastic.Client, body map[string]any, failure string) {
	s.writesFor(client).changeSettings(w, r, func(w http.ResponseWriter, r *http.Request, check func() bool) {
		if !check() {
			return
		}
		resp, err := client.UpdateClusterSettings(r.Context(), body)
		if err != nil {
			s.upstreamFailed(w, failure, err)
			return
		}
		writeAcknowledged(w, resp)
	})
}

func (s *Server) handleUpdateIndexSettings(w http.ResponseWriter, r *http.Request) {
	client, index, ok := s.indexClient(w, r)
	if !ok {
		return
	}

	settings, flat, ok := readSettings(w, r)
	if !ok {
		return
	}
	s.auditSettings(r, "index settings", flat)

	s.writesFor(client).changeSettings(w, r, func(w http.ResponseWriter, r *http.Request, check func() bool) {
		if !check() {
			return
		}
		resp, err := client.UpdateIndexSettings(r.Context(), index, settings)
		if err != nil {
			s.upstreamFailed(w, "update index settings failed", err, "index", index)
			return
		}
		writeAcknowledged(w, resp)
	})
}
