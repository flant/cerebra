package elastic

import (
	"context"
	"fmt"
	"log/slog"

	"github.com/flant/cerebra/internal/config"
	"github.com/flant/cerebra/internal/metrics"
)

// Registry holds one Client per configured host, keyed by host name.
type Registry struct {
	metricsEnabled bool
	clients        map[string]*Client
	hosts          []config.Host
}

// NewRegistry builds a Registry from the configured hosts.
func NewRegistry(hosts []config.Host) (*Registry, error) {
	return NewRegistryWithMetrics(hosts, nil)
}

func NewRegistryWithMetrics(hosts []config.Host, reg *metrics.Registry) (*Registry, error) {
	r := &Registry{metricsEnabled: reg != nil, clients: make(map[string]*Client, len(hosts)), hosts: hosts}
	for _, h := range hosts {
		c, err := New(h)
		if err != nil {
			return nil, err
		}
		c.metrics = reg.Host(h.Name)
		r.clients[h.Name] = c
	}
	return r, nil
}

// StartSnapshotCaches enables snapshot caches on all clients (no-op if
// cfg.Enabled is false).
func (r *Registry) StartSnapshotCaches(ctx context.Context, cfg SnapshotCacheConfig, logger *slog.Logger) {
	for name, c := range r.clients {
		c.StartSnapshotCache(ctx, cfg, logger, name)
	}
}

func (r *Registry) Get(name string) (*Client, error) {
	c, ok := r.clients[name]
	if !ok {
		return nil, fmt.Errorf("unknown host %q", name)
	}
	return c, nil
}

func (r *Registry) MetricsEnabled() bool { return r.metricsEnabled }

func (r *Registry) Hosts() []config.Host {
	return r.hosts
}
