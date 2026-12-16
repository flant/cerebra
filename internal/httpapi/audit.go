package httpapi

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"

	"github.com/flant/cerebra/internal/authn"
	"github.com/flant/cerebra/internal/config"
)

func requestAttrs(r *http.Request, p authn.Principal, perm config.Permission) []any {
	query := url.Values{}
	for key, values := range r.URL.Query() {
		switch key {
		case "create", "overrideMissingSnapshot":
			if values[0] == "true" || values[0] == "false" {
				query.Set(key, values[0])
			}
		}
	}
	return []any{
		"request_id", requestID(r.Context()),
		"user", p.Username,
		"role", p.Role,
		"host", r.PathValue("host"),
		"permission", perm,
		"method", r.Method,
		"path", r.URL.Path,
		"query", query.Encode(),
		"remote", authn.ClientIP(r),
	}
}

func (s *Server) auditDetails(r *http.Request, msg string, details ...any) {
	p, _ := authn.FromContext(r.Context())
	fields := []any{"request_id", requestID(r.Context()), "user", p.Username, "host", r.PathValue("host"), "path", r.URL.Path}
	s.audit.Info(msg, append(fields, details...)...)
}

// Plugin settings may contain credentials. Only include values for known
// operational keys. Never record arbitrary template metadata or mappings.
func (s *Server) auditSettings(r *http.Request, msg string, flat map[string]any) {
	safe := make(map[string]any, len(flat))
	for key, value := range flat {
		name := key
		for _, prefix := range []string{"persistent.", "transient.", "template.settings."} {
			if trimmed, ok := strings.CutPrefix(key, prefix); ok {
				name = trimmed
				break
			}
		}
		safe[key] = "[redacted]"
		switch name {
		case "index.number_of_replicas", "index.refresh_interval", allocationExcludeName,
			"cluster.routing.allocation.disk.watermark.low", "cluster.routing.allocation.disk.watermark.high",
			"cluster.routing.allocation.disk.watermark.flood_stage":
			switch value.(type) {
			case nil, string, bool, float64, json.Number:
				safe[key] = value
			}
		}
	}
	s.auditDetails(r, msg, "settings", safe)
}
