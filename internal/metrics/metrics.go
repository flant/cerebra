// Package metrics owns a private registry per Cerebra process. Host labels
// come from configuration. Neither user input nor cluster errors are labels.
package metrics

import (
	"net/http"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

type Registry struct {
	reg                                   *prometheus.Registry
	upstream, api, refresh, reads, leases *prometheus.CounterVec
	upstreamDuration, apiDuration, held   *prometheus.HistogramVec
	inflight, lastSuccess, active         *prometheus.GaugeVec
}

func New() *Registry {
	reg := prometheus.NewRegistry()
	reg.MustRegister(collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}), collectors.NewGoCollector())
	counter := func(name, help string, labels ...string) *prometheus.CounterVec {
		v := prometheus.NewCounterVec(prometheus.CounterOpts{Namespace: "cerebra", Name: name, Help: help}, append([]string{"cerebra_host"}, labels...))
		reg.MustRegister(v)
		return v
	}
	gauge := func(name, help string, labels ...string) *prometheus.GaugeVec {
		v := prometheus.NewGaugeVec(prometheus.GaugeOpts{Namespace: "cerebra", Name: name, Help: help}, append([]string{"cerebra_host"}, labels...))
		reg.MustRegister(v)
		return v
	}
	hist := func(name, help string, labels ...string) *prometheus.HistogramVec {
		v := prometheus.NewHistogramVec(prometheus.HistogramOpts{Namespace: "cerebra", Name: name, Help: help,
			Buckets: []float64{.005, .01, .025, .05, .1, .25, .5, 1, 2.5, 5, 10, 30, 60, 120}}, append([]string{"cerebra_host"}, labels...))
		reg.MustRegister(v)
		return v
	}
	return &Registry{
		reg:              reg,
		upstream:         counter("upstream_requests_total", "Completed cluster calls by operation family and result.", "operation", "result"),
		upstreamDuration: hist("upstream_request_duration_seconds", "Time spent on cluster calls including response reads.", "operation"),
		inflight:         gauge("upstream_requests_in_flight", "Cluster calls currently in progress."),
		api:              counter("api_requests_total", "Completed host-scoped API requests after authentication.", "status_class"),
		apiDuration:      hist("api_request_duration_seconds", "Time serving host-scoped API requests after authentication."),
		reads:            counter("snapshot_cache_lookups_total", "Snapshot listing cache reads while caching is enabled.", "result"),
		refresh:          counter("snapshot_cache_refreshes_total", "Completed full cache refresh attempts, excluding per-repository invalidation.", "result"),
		lastSuccess:      gauge("snapshot_cache_last_success_timestamp_seconds", "Last full refresh with all repository listings, zero until the first success."),
		leases:           counter("lease_events_total", "Distributed write lease events, including contention and cleanup failures.", "lease", "event"),
		active:           gauge("leases_in_use", "Active lease callbacks on this replica.", "lease"),
		held:             hist("lease_hold_duration_seconds", "Time from acquisition until callback and cleanup complete.", "lease"),
	}
}

func (r *Registry) Handler() http.Handler {
	return promhttp.HandlerFor(r.reg, promhttp.HandlerOpts{})
}

// Host binds measurements once when the cluster client is created.
type Host struct {
	r        *Registry
	name     string
	inflight prometheus.Gauge
}

func (r *Registry) Host(name string) *Host {
	if r == nil {
		return nil
	}
	return &Host{r: r, name: name, inflight: r.inflight.WithLabelValues(name)}
}

func (h *Host) StartUpstream() { h.inflight.Inc() }

func (h *Host) FinishUpstream(start time.Time, operation, result string) {
	h.inflight.Dec()
	h.r.upstream.WithLabelValues(h.name, operation, result).Inc()
	h.r.upstreamDuration.WithLabelValues(h.name, operation).Observe(time.Since(start).Seconds())
}

func (h *Host) API(start time.Time, status int) {
	h.r.api.WithLabelValues(h.name, StatusClass(status)).Inc()
	h.r.apiDuration.WithLabelValues(h.name).Observe(time.Since(start).Seconds())
}

func StatusClass(status int) string {
	switch status / 100 {
	case 2:
		return "2xx"
	case 3:
		return "3xx"
	case 4:
		return "4xx"
	case 5:
		return "5xx"
	default:
		return "other"
	}
}

func (h *Host) EnableCache() {
	if h != nil {
		h.r.lastSuccess.WithLabelValues(h.name).Set(0)
	}
}

func (h *Host) CacheRefresh(result string) {
	if h == nil {
		return
	}
	h.r.refresh.WithLabelValues(h.name, result).Inc()
	if result == "success" {
		h.r.lastSuccess.WithLabelValues(h.name).SetToCurrentTime()
	}
}

func (h *Host) CacheLookup(hit bool) {
	if h == nil {
		return
	}
	outcome := "miss"
	if hit {
		outcome = "hit"
	}
	h.r.reads.WithLabelValues(h.name, outcome).Inc()
}

func leaseLabel(key string) string {
	switch key {
	case "settings-writes", "template-writes":
		return key
	default:
		return "other"
	}
}

func (h *Host) LeaseEvent(key, event string) {
	if h != nil {
		h.r.leases.WithLabelValues(h.name, leaseLabel(key), event).Inc()
	}
}

func (h *Host) LeaseAcquired(key string) func() {
	label := leaseLabel(key)
	h.LeaseEvent(key, "acquired")
	active := h.r.active.WithLabelValues(h.name, label)
	active.Inc()
	start := time.Now()
	return func() {
		active.Dec()
		h.r.held.WithLabelValues(h.name, label).Observe(time.Since(start).Seconds())
	}
}
