package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"

	"github.com/flant/cerebra/internal/elastic"
)

const allocationExcludeName = "cluster.routing.allocation.exclude._name"

type allocationNameExclusions struct {
	Persistent map[string]json.RawMessage `json:"persistent"`
	Transient  map[string]json.RawMessage `json:"transient"`
}

func readAllocationExclusions(ctx context.Context, client *elastic.Client) (allocationNameExclusions, error) {
	var settings allocationNameExclusions
	resp, err := client.GetClusterSettings(ctx, false)
	if err != nil {
		return settings, err
	}
	if !resp.OK() {
		return settings, fmt.Errorf("cluster settings: HTTP %d: %s", resp.Status, resp.ErrorMessage())
	}
	if err := resp.JSON(&settings); err != nil {
		return settings, err
	}
	if settings.Transient == nil {
		return settings, fmt.Errorf("cluster settings response is missing transient settings")
	}
	return settings, nil
}

func parseAllocationExclusions(value json.RawMessage) ([]string, error) {
	if len(value) == 0 {
		return []string{}, nil
	}
	var csv string
	var names []string
	if err := json.Unmarshal(value, &csv); err == nil {
		names = strings.Split(csv, ",")
	} else if err := json.Unmarshal(value, &names); err != nil {
		return nil, fmt.Errorf("invalid %s setting: %w", allocationExcludeName, err)
	}
	return normalizeAllocationExclusions(names), nil
}

func normalizeAllocationExclusions(names []string) []string {
	clean := make([]string, 0, len(names))
	for _, name := range names {
		if name = strings.TrimSpace(name); name != "" {
			clean = append(clean, name)
		}
	}
	slices.Sort(clean)
	return slices.Compact(clean)
}

func (s *Server) transientAllocationExclusions(w http.ResponseWriter, r *http.Request, client *elastic.Client) ([]string, bool) {
	settings, err := readAllocationExclusions(r.Context(), client)
	var names []string
	if err == nil {
		names, err = parseAllocationExclusions(settings.Transient[allocationExcludeName])
	}
	if err != nil {
		s.upstreamFailed(w, "could not read node allocation exclusions", err)
		return nil, false
	}
	return names, true
}

func (s *Server) handleGetAllocationExclusions(w http.ResponseWriter, r *http.Request) {
	client, ok := s.clientFor(w, r)
	if !ok {
		return
	}
	names, ok := s.transientAllocationExclusions(w, r, client)
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, names)
}

func (s *Server) handleUpdateAllocationExclusions(w http.ResponseWriter, r *http.Request) {
	client, ok := s.clientFor(w, r)
	if !ok {
		return
	}
	var request struct {
		Action   string   `json:"action"`
		Node     string   `json:"node"`
		Expected []string `json:"expected"`
	}
	if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	switch request.Action {
	case "exclude", "include":
		if request.Node == "" || strings.TrimSpace(request.Node) != request.Node || strings.ContainsAny(request.Node, ",*?") {
			writeError(w, http.StatusBadRequest, "a literal node name is required")
			return
		}
	case "clear":
		if request.Expected == nil {
			writeError(w, http.StatusBadRequest, "the current exclusion list is required to clear it")
			return
		}
	default:
		writeError(w, http.StatusBadRequest, "unknown allocation exclusion action")
		return
	}

	s.writesFor(client).changeSettings(w, r, func(w http.ResponseWriter, r *http.Request, check func() bool) {
		current, ok := s.transientAllocationExclusions(w, r, client)
		if !ok {
			return
		}
		var next []string
		switch request.Action {
		case "exclude":
			next = normalizeAllocationExclusions(append(current, request.Node))
		case "include":
			next = slices.DeleteFunc(slices.Clone(current), func(name string) bool { return name == request.Node })
		case "clear":
			if !slices.Equal(current, normalizeAllocationExclusions(request.Expected)) {
				writeError(w, http.StatusConflict, "The exclusion list changed. Review it before including all nodes.")
				return
			}
			next = []string{}
		}
		if slices.Equal(current, next) {
			writeJSON(w, http.StatusOK, current)
			return
		}

		var value any
		if len(next) > 0 {
			value = strings.Join(next, ",")
		}
		setting := map[string]any{allocationExcludeName: value}
		s.auditSettings(r, "node allocation exclusions", map[string]any{"transient." + allocationExcludeName: value})
		if !check() {
			return
		}
		resp, err := client.UpdateClusterSettings(r.Context(), map[string]any{"transient": setting})
		if err != nil {
			s.upstreamFailed(w, "could not update node allocation exclusions", err)
			return
		}
		if !resp.OK() {
			writeRaw(w, resp)
			return
		}
		if !acknowledged(resp) {
			writeError(w, http.StatusBadGateway, "The cluster did not acknowledge the update. Reload the current exclusions.")
			return
		}
		writeJSON(w, http.StatusOK, next)
	})
}
