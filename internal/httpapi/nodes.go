package httpapi

import (
	"fmt"
	"net/http"

	"github.com/flant/cerebra/internal/elastic"
	"github.com/flant/cerebra/internal/models"
)

// catThreadPoolRow mirrors one row of _cat/thread_pool?format=json.
type catThreadPoolRow struct {
	NodeName  string `json:"node_name"`
	Name      string `json:"name"`
	Active    string `json:"active"`
	Queue     string `json:"queue"`
	Rejected  string `json:"rejected"`
	Completed string `json:"completed"`
	Largest   string `json:"largest"`
	Size      string `json:"size"`
}

// handleThreadPools returns all nodes' thread pool stats.
func (s *Server) handleThreadPools(w http.ResponseWriter, r *http.Request) {
	client, ok := s.clientFor(w, r)
	if !ok {
		return
	}

	resp, err := client.CatThreadPool(r.Context())
	if err != nil {
		s.upstreamFailed(w, "thread pools failed", err)
		return
	}
	var rows []catThreadPoolRow
	if !decodeUpstream(w, resp, "thread pool response", &rows) {
		return
	}

	out := make([]models.ThreadPoolStat, 0, len(rows))
	var parseWarnings []string
	for _, row := range rows {
		var unparsed elastic.UnparsedFields
		active, ok := elastic.Atoi(row.Active)
		unparsed.Add(ok, "active")
		queue, ok := elastic.Atoi(row.Queue)
		unparsed.Add(ok, "queue")
		rejected, ok := elastic.Atoi64(row.Rejected)
		unparsed.Add(ok, "rejected")
		completed, ok := elastic.Atoi64(row.Completed)
		unparsed.Add(ok, "completed")
		largest, ok := elastic.Atoi(row.Largest)
		unparsed.Add(ok, "largest")
		// An unbounded pool's size is "-", which is a real absence, not a
		// failure - leave it 0 ("unbounded") rather than flagging it.
		size, ok := elastic.Atoi(row.Size)
		unparsed.Add(ok || row.Size == "-", "size")
		for _, field := range unparsed {
			parseWarnings = append(parseWarnings, fmt.Sprintf("node %q pool %q: %s", row.NodeName, row.Name, field))
		}
		out = append(out, models.ThreadPoolStat{
			NodeName:  row.NodeName,
			Pool:      row.Name,
			Active:    active,
			Queue:     queue,
			Rejected:  rejected,
			Completed: completed,
			Largest:   largest,
			Size:      size,
			Unparsed:  unparsed,
		})
	}
	if len(parseWarnings) > 0 {
		s.logger.Warn("thread pools: some values could not be parsed", "request_id", requestID(r.Context()), "host", r.PathValue("host"), "fields", parseWarnings)
	}
	writeJSON(w, http.StatusOK, out)
}

// nodesMemoryStatsResponse mirrors GET _nodes/stats/jvm,breaker response shape.
type nodesMemoryStatsResponse struct {
	Nodes map[string]struct {
		Name string `json:"name"`
		JVM  struct {
			Mem struct {
				Pools map[string]struct {
					UsedBytes     int64 `json:"used_in_bytes"`
					MaxBytes      int64 `json:"max_in_bytes"`
					PeakUsedBytes int64 `json:"peak_used_in_bytes"`
					LastGCStats   struct {
						UsagePercent int `json:"usage_percent"`
					} `json:"last_gc_stats"`
				} `json:"pools"`
			} `json:"mem"`
		} `json:"jvm"`
		Breakers map[string]struct {
			EstimatedSizeBytes int64 `json:"estimated_size_in_bytes"`
			LimitSizeBytes     int64 `json:"limit_size_in_bytes"`
			Tripped            int64 `json:"tripped"`
		} `json:"breakers"`
	} `json:"nodes"`
}

// handleMemoryStats returns all nodes' JVM pool and circuit breaker stats.
func (s *Server) handleMemoryStats(w http.ResponseWriter, r *http.Request) {
	client, ok := s.clientFor(w, r)
	if !ok {
		return
	}

	resp, err := client.NodesMemoryStats(r.Context())
	if err != nil {
		s.upstreamFailed(w, "memory stats failed", err)
		return
	}
	var parsed nodesMemoryStatsResponse
	if !decodeUpstream(w, resp, "memory stats response", &parsed) {
		return
	}

	out := make([]models.NodeMemoryStat, 0, len(parsed.Nodes))
	for _, node := range parsed.Nodes {
		stat := models.NodeMemoryStat{NodeName: node.Name}
		for poolName, pool := range node.JVM.Mem.Pools {
			stat.JVMPools = append(stat.JVMPools, models.JVMPoolStat{
				Pool:         poolName,
				UsedBytes:    pool.UsedBytes,
				MaxBytes:     pool.MaxBytes,
				PeakUsed:     pool.PeakUsedBytes,
				UsagePercent: pool.LastGCStats.UsagePercent,
			})
		}
		for breakerName, breaker := range node.Breakers {
			stat.Breakers = append(stat.Breakers, models.CircuitBreakerStat{
				Breaker:        breakerName,
				EstimatedBytes: breaker.EstimatedSizeBytes,
				LimitBytes:     breaker.LimitSizeBytes,
				Tripped:        breaker.Tripped,
			})
		}
		out = append(out, stat)
	}
	writeJSON(w, http.StatusOK, out)
}
