// Package httpapi wires the HTTP handlers that back cerebra's frontend.
package httpapi

import (
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"sync"

	"github.com/flant/cerebra/internal/authn"
	"github.com/flant/cerebra/internal/config"
	"github.com/flant/cerebra/internal/elastic"
	"github.com/flant/cerebra/internal/models"
	"github.com/flant/cerebra/internal/storage"
)

type Server struct {
	overviews  overviewFlights
	registry   *elastic.Registry
	logger     *slog.Logger
	audit      *slog.Logger         // separate component=audit logger for mutations
	thresholds elastic.Thresholds   // heap/CPU bar colors
	polling    models.PollingConfig // poll intervals to UI
	version    string               // binary version for /api/me
	writes     sync.Map             // *elastic.Client -> *clusterWrites
}

type clusterWrites struct {
	settings  chan struct{}
	templates chan struct{}
	store     clusterStore
}

func (s *Server) writesFor(client *elastic.Client) *clusterWrites {
	if locks, ok := s.writes.Load(client); ok {
		return locks.(*clusterWrites)
	}
	locks, _ := s.writes.LoadOrStore(client, &clusterWrites{
		store:     storage.New(client),
		settings:  make(chan struct{}, 1),
		templates: make(chan struct{}, 1),
	})
	return locks.(*clusterWrites)
}

func New(registry *elastic.Registry, logger *slog.Logger, thresholds elastic.Thresholds, polling models.PollingConfig, version string) *Server {
	return &Server{
		registry:   registry,
		logger:     logger,
		audit:      logger.With("component", "audit"),
		thresholds: thresholds,
		polling:    polling,
		version:    version,
	}
}

func (s *Server) Routes() http.Handler {
	mux := &apiMux{registry: s.registry}

	// /api/me and /api/hosts require authentication only; no role gate.
	mux.HandleFunc("GET /api/me", s.handleMe)
	mux.HandleFunc("GET /api/hosts", s.handleHosts)

	read := config.PermClusterRead
	mux.HandleFunc("GET /api/{host}/overview", s.require(read, s.handleOverview))
	mux.HandleFunc("POST /api/{host}/snapshot-cache/refresh", s.require(read, s.handleRefreshSnapshotCache))
	mux.HandleFunc("GET /api/{host}/indices/{index}/snapshot-coverage", s.require(read, s.handleIndexSnapshotCoverage))
	mux.HandleFunc("GET /api/{host}/indices/{index}/unassigned-primaries", s.require(read, s.handleListUnassignedPrimaries))
	mux.HandleFunc("GET /api/{host}/indices/{index}/settings", s.require(read, s.handleGetIndexSettings))
	mux.HandleFunc("GET /api/{host}/indices/{index}/shards/{shard}", s.require(read, s.handleGetShardDetail))
	// Both POSTs are read-only previews.
	mux.HandleFunc("POST /api/{host}/indices/{index}/shards/{shard}/explain", s.require(read, s.handleExplainAllocation))
	mux.HandleFunc("POST /api/{host}/index-templates/{template}/_simulate", s.require(config.PermIndexTemplateRead, s.handleSimulateIndexTemplate))
	mux.HandleFunc("GET /api/{host}/cluster/unassigned-primaries", s.require(read, s.handleListUnassignedPrimaries))
	mux.HandleFunc("GET /api/{host}/cluster/failed-allocations", s.require(read, s.handleListFailedAllocations))
	mux.HandleFunc("GET /api/{host}/cluster/settings", s.require(read, s.handleGetClusterSettings))
	mux.HandleFunc("GET /api/{host}/index-templates", s.require(config.PermIndexTemplateRead, s.handleListIndexTemplates))
	mux.HandleFunc("GET /api/{host}/index-templates/{template}", s.require(config.PermIndexTemplateRead, s.handleGetIndexTemplate))
	mux.HandleFunc("GET /api/{host}/component-templates", s.require(config.PermIndexTemplateRead, s.handleListComponentTemplates))
	mux.HandleFunc("GET /api/{host}/component-templates/{template}", s.require(config.PermIndexTemplateRead, s.handleGetComponentTemplate))
	mux.HandleFunc("GET /api/{host}/nodes/thread-pools", s.require(read, s.handleThreadPools))
	mux.HandleFunc("GET /api/{host}/nodes/memory-stats", s.require(read, s.handleMemoryStats))
	mux.HandleFunc("GET /api/{host}/nodes/allocation-exclusions", s.require(read, s.handleGetAllocationExclusions))

	indexWrite := config.PermIndexWrite
	indexAction := func(path string, action indexActionFunc, respond indexResponseFunc) {
		mux.HandleFunc("POST /api/{host}/indices/{index}/"+path, s.require(indexWrite, s.handleIndexAction(action, respond)))
	}
	indexAction("close", (*elastic.Client).CloseIndex, writeAcknowledged)
	indexAction("open", (*elastic.Client).OpenIndex, writeAcknowledged)
	indexAction("refresh", (*elastic.Client).RefreshIndex, writeRaw)
	indexAction("flush", (*elastic.Client).FlushIndex, writeRaw)
	indexAction("force-merge", (*elastic.Client).ForceMerge, writeRaw)
	indexAction("clear-cache", (*elastic.Client).ClearCache, writeRaw)
	mux.HandleFunc("POST /api/{host}/indices/{index}/recover-unassigned", s.require(config.PermIndexRecover, s.handleRecoverUnassigned))
	mux.HandleFunc("POST /api/{host}/cluster/recover-unassigned", s.require(config.PermIndexRecover, s.handleRecoverUnassigned))

	mux.HandleFunc("DELETE /api/{host}/indices/{index}", s.require(config.PermIndexDelete, s.handleDeleteIndex))
	mux.HandleFunc("PUT /api/{host}/indices/{index}/settings", s.require(config.PermIndexSettingsWrite, s.handleUpdateIndexSettings))

	relocate := config.PermShardRelocate
	mux.HandleFunc("POST /api/{host}/shards/relocate", s.require(relocate, s.handleRelocateShard))
	mux.HandleFunc("POST /api/{host}/indices/{index}/shards/{shard}/cancel", s.require(relocate, s.handleCancelShardAllocation))

	clusterWrite := config.PermClusterSettingsWrite
	mux.HandleFunc("PUT /api/{host}/cluster/settings", s.require(clusterWrite, s.handleUpdateClusterSettings))
	mux.HandleFunc("POST /api/{host}/nodes/allocation-exclusions", s.require(clusterWrite, s.handleUpdateAllocationExclusions))
	mux.HandleFunc("POST /api/{host}/cluster/retry-failed-allocations", s.require(clusterWrite, s.handleRetryFailedAllocations))

	templateWrite := config.PermIndexTemplateWrite
	mux.HandleFunc("PUT /api/{host}/index-templates/{template}", s.require(templateWrite, s.handlePutIndexTemplate))
	mux.HandleFunc("DELETE /api/{host}/index-templates/{template}", s.require(templateWrite, s.handleDeleteIndexTemplate))
	mux.HandleFunc("PUT /api/{host}/component-templates/{template}", s.require(templateWrite, s.handlePutComponentTemplate))
	mux.HandleFunc("DELETE /api/{host}/component-templates/{template}", s.require(templateWrite, s.handleDeleteComponentTemplate))

	snapRead := config.PermSnapshotRead
	mux.HandleFunc("GET /api/{host}/snapshot-repositories", s.require(snapRead, s.handleListRepositories))
	mux.HandleFunc("GET /api/{host}/snapshot-repositories/{repo}/snapshots", s.require(snapRead, s.handleListSnapshots))
	mux.HandleFunc("GET /api/{host}/snapshot-repositories/{repo}/snapshots/{snapshot}/status", s.require(snapRead, s.handleSnapshotStatus))
	mux.HandleFunc("GET /api/{host}/restore-progress", s.require(snapRead, s.handleRestoreProgress))
	mux.HandleFunc("GET /api/{host}/active-snapshots", s.require(snapRead, s.handleActiveSnapshots))
	mux.HandleFunc("GET /api/{host}/snapshot-settings", s.require(snapRead, s.handleGetSnapshotRateSettings))
	mux.HandleFunc("GET /api/{host}/restored-indices", s.require(snapRead, s.handleListRestoredIndices))
	mux.HandleFunc("GET /api/{host}/active-restores", s.require(snapRead, s.handleActiveRestores))
	mux.HandleFunc("POST /api/{host}/indices/{index}/cancel-restore", s.require(config.PermIndexDelete, s.require(snapRead, s.handleCancelRestore)))

	snapWrite := config.PermSnapshotWrite
	mux.HandleFunc("PUT /api/{host}/snapshot-repositories/{repo}/snapshots/{snapshot}", s.require(snapWrite, s.handleCreateSnapshot))
	mux.HandleFunc("POST /api/{host}/snapshot-repositories/{repo}/snapshots/{snapshot}/restore", s.require(snapWrite, s.handleRestoreSnapshot))
	mux.HandleFunc("PUT /api/{host}/snapshot-repositories/{repo}/settings", s.require(snapWrite, s.handleUpdateRepositorySettings))
	mux.HandleFunc("PUT /api/{host}/snapshot-settings", s.require(snapWrite, s.handleUpdateSnapshotRateSettings))

	mux.HandleFunc("DELETE /api/{host}/snapshot-repositories/{repo}/snapshots/{snapshot}", s.require(config.PermSnapshotDelete, s.handleDeleteSnapshot))

	return mux
}

// readPermissions don't require audit logging; every poll would drown mutations.
var readPermissions = map[config.Permission]bool{
	config.PermClusterRead:       true,
	config.PermIndexTemplateRead: true,
	config.PermSnapshotRead:      true,
}

// require wraps h to respond 403 unless caller holds perm; audit logs mutations only.
func (s *Server) require(perm config.Permission, h http.HandlerFunc) http.HandlerFunc {
	audit := !readPermissions[perm]
	return func(w http.ResponseWriter, r *http.Request) {
		p, ok := authn.FromContext(r.Context())
		p = p.ForHost(r.PathValue("host"))
		if !ok || !p.Can(perm) {
			if audit {
				s.audit.Warn("denied", requestAttrs(r, p, perm)...)
			}
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
		// Secondary permission checks inside the handler use this same role.
		r = r.WithContext(authn.WithPrincipal(r.Context(), p))
		if !audit {
			h(w, r)
			return
		}
		indexName := r.PathValue("index")
		if storage.IsProtected(indexName) {
			s.audit.Warn("protected storage index", requestAttrs(r, p, perm)...)
			writeError(w, 403, "Cerebra service storage cannot be changed through index actions")
			return
		}
		if isProtectedSecurityIndex(indexName) {
			s.audit.Warn("protected security index", requestAttrs(r, p, perm)...)
			writeError(w, http.StatusForbidden, "cluster security indices cannot be changed through index actions")
			return
		}
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		h(rec, r)
		s.audit.Info("action", append(requestAttrs(r, p, perm), "status", rec.status)...)
	}
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (r *statusRecorder) Unwrap() http.ResponseWriter { return r.ResponseWriter }

func (r *statusRecorder) WriteHeader(status int) {
	r.status = status
	r.ResponseWriter.WriteHeader(status)
}

func (s *Server) handleMe(w http.ResponseWriter, r *http.Request) {
	p, ok := authn.FromContext(r.Context())
	if !ok {
		writeJSON(w, http.StatusOK, models.Me{Version: s.version})
		return
	}
	writeJSON(w, http.StatusOK, models.Me{
		Username: p.Username,
		Polling:  s.polling,
		Version:  s.version,
	})
}

func permissionNames(p authn.Principal) []string {
	perms := p.Permissions()
	names := make([]string, 0, len(perms))
	for _, perm := range perms {
		names = append(names, string(perm))
	}
	return names
}

func (s *Server) clientFor(w http.ResponseWriter, r *http.Request) (*elastic.Client, bool) {
	host := r.PathValue("host")
	client, err := s.registry.Get(host)
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return nil, false
	}
	return client, true
}

func (s *Server) indexClient(w http.ResponseWriter, r *http.Request) (*elastic.Client, string, bool) {
	client, ok := s.clientFor(w, r)
	if !ok {
		return nil, "", false
	}
	index := r.PathValue("index")
	if err := validateSingleIndexName(index); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return nil, "", false
	}
	return client, index, true
}

func isProtectedSecurityIndex(name string) bool {
	return name == ".opendistro_security" || name == ".security" || strings.HasPrefix(name, ".security-")
}

func validateSingleIndexName(index string) error {
	if index == "" {
		return fmt.Errorf("index is required")
	}
	if len(index) > 255 || !isSingleName(index) || strings.Contains(index, ":") {
		return fmt.Errorf("invalid index name %q", index)
	}
	return nil
}

// isSingleName reports whether name is safe to splice into a backend URL path as one literal.
func isSingleName(name string) bool {
	if name == "" || name == "." || name == ".." ||
		strings.HasPrefix(name, "_") || strings.HasPrefix(name, "+") || strings.HasPrefix(name, "-") {
		return false
	}
	return !strings.ContainsFunc(name, func(c rune) bool {
		return strings.ContainsRune("*,\\/<>|?\"# %", c) || c < 0x20 || c == 0x7f
	})
}

func pathRepo(w http.ResponseWriter, r *http.Request) (string, bool) {
	repo := r.PathValue("repo")
	if !isSingleName(repo) {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("invalid repository name %q", repo))
		return "", false
	}
	return repo, true
}

func pathRepoSnapshot(w http.ResponseWriter, r *http.Request) (repo, snapshot string, ok bool) {
	repo, ok = pathRepo(w, r)
	if !ok {
		return "", "", false
	}
	snapshot = r.PathValue("snapshot")
	if !isSingleName(snapshot) {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("invalid snapshot name %q", snapshot))
		return "", "", false
	}
	return repo, snapshot, true
}

func (s *Server) handleHosts(w http.ResponseWriter, r *http.Request) {
	p, _ := authn.FromContext(r.Context())
	hosts := s.registry.Hosts()
	out := make([]models.HostInfo, 0, len(hosts))
	for _, h := range hosts {
		effective := p.ForHost(h.Name)
		if !effective.HasRole() {
			continue
		}
		out = append(out, models.HostInfo{
			Name: h.Name, URL: h.URL, Role: effective.Role, Permissions: permissionNames(effective),
		})
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleRefreshSnapshotCache(w http.ResponseWriter, r *http.Request) {
	client, ok := s.clientFor(w, r)
	if !ok {
		return
	}
	if err := client.RefreshSnapshotCache(r.Context()); err != nil {
		s.upstreamFailed(w, "snapshot cache refresh failed", err)
		return
	}
	refreshedAt, _ := client.LastSnapshotCacheRefresh()
	writeJSON(w, http.StatusOK, models.SnapshotCacheStatus{RefreshedAt: refreshedAt})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, models.APIError{Error: msg})
}

func (s *Server) upstreamFailed(w http.ResponseWriter, msg string, err error, ctx ...any) {
	s.logger.Error(msg, append([]any{"request_id", w.Header().Get("X-Request-ID"), "error", err}, ctx...)...)
	writeError(w, http.StatusBadGateway, err.Error())
}

// decodeUpstream forwards non-2xx backend responses and unmarshals 2xx bodies
// into v, answering 502 with "parsing <what>: ..." if it doesn't fit.
func decodeUpstream(w http.ResponseWriter, resp *elastic.Response, what string, v any) bool {
	if !resp.OK() {
		writeRaw(w, resp)
		return false
	}
	if err := resp.JSON(v); err != nil {
		writeError(w, http.StatusBadGateway, "parsing "+what+": "+err.Error())
		return false
	}
	return true
}

func acknowledged(resp *elastic.Response) bool {
	var result struct {
		Acknowledged bool `json:"acknowledged"`
	}
	return resp.JSON(&result) == nil && result.Acknowledged
}

const missingAcknowledgement = "The cluster did not acknowledge the change. Reload the current state before retrying."

func writeAcknowledged(w http.ResponseWriter, resp *elastic.Response) {
	if resp.OK() && !acknowledged(resp) {
		writeError(w, http.StatusBadGateway, missingAcknowledgement)
		return
	}
	writeRaw(w, resp)
}

func writeRaw(w http.ResponseWriter, resp *elastic.Response) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(resp.Status)
	_, _ = w.Write(resp.Body)
}

func toString(v any) string {
	switch t := v.(type) {
	case string:
		return t
	case nil:
		return ""
	default:
		return fmt.Sprint(t)
	}
}

func joinCSV(values []string) string {
	return strings.Join(values, ",")
}
