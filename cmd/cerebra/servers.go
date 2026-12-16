package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"time"

	"github.com/flant/cerebra/internal/config"
	"github.com/flant/cerebra/internal/metrics"
)

const (
	shutdownTimeout   = 15 * time.Second
	readHeaderTimeout = 10 * time.Second
)

type endpoint struct {
	name     string
	server   *http.Server
	listener net.Listener
}

func newServers(cfg *config.Config, app http.Handler, reg *metrics.Registry) []endpoint {
	health := http.NewServeMux()
	health.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	if reg != nil {
		health.Handle("GET /metrics", reg.Handler())
	}
	// Shutdown follows this order so readiness fails before the API drains.
	return []endpoint{
		{name: "health", server: &http.Server{
			Addr:              cfg.HealthAddr(),
			ReadHeaderTimeout: readHeaderTimeout,
			ReadTimeout:       10 * time.Second,
			WriteTimeout:      15 * time.Second,
			IdleTimeout:       60 * time.Second,
			Handler:           health,
		}},
		{name: "main", server: &http.Server{
			Addr:              cfg.Addr(),
			ReadHeaderTimeout: readHeaderTimeout,
			ReadTimeout:       30 * time.Second,
			IdleTimeout:       2 * time.Minute,
			Handler:           app,
		}},
	}
}

// Reserve all ports before starting background work or answering probes.
func bindServers(ctx context.Context, servers []endpoint) error {
	var lc net.ListenConfig
	for i, ep := range servers {
		listener, err := lc.Listen(ctx, "tcp", ep.server.Addr)
		if err != nil {
			err = fmt.Errorf("%s listener: %w", ep.name, err)
			for _, bound := range servers[:i] {
				err = errors.Join(err, bound.listener.Close())
			}
			return err
		}
		servers[i].listener = listener
	}
	return nil
}

func serveServers(ctx context.Context, stop context.CancelFunc, servers []endpoint, logger *slog.Logger) error {
	results := make(chan error, len(servers))
	for _, ep := range servers {
		go func() {
			err := ep.server.Serve(ep.listener)
			if errors.Is(err, http.ErrServerClosed) {
				err = nil
			} else if err != nil {
				err = fmt.Errorf("%s server: %w", ep.name, err)
			}
			results <- err
		}()
	}

	remaining := len(servers)
	var cause error
	select {
	case <-ctx.Done():
	case cause = <-results:
		remaining--
	}
	stop()
	logger.Info("draining in-flight requests", "timeoutPerServer", shutdownTimeout)
	for _, ep := range servers {
		drain, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
		err := ep.server.Shutdown(drain)
		cancel()
		if err != nil {
			cause = errors.Join(cause, fmt.Errorf("%s shutdown: %w", ep.name, err), ep.server.Close())
		}
	}
	for range remaining {
		cause = errors.Join(cause, <-results)
	}
	return cause
}
