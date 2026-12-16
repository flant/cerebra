// Command cerebra runs the cerebra server: a REST API proxy to
// Elasticsearch/OpenSearch clusters plus the bundled React frontend.
package main

import (
	"context"
	"flag"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/flant/cerebra/internal/authn"
	"github.com/flant/cerebra/internal/config"
	"github.com/flant/cerebra/internal/elastic"
	"github.com/flant/cerebra/internal/httpapi"
	"github.com/flant/cerebra/internal/metrics"
	"github.com/flant/cerebra/internal/models"
	"github.com/flant/cerebra/web"
)

// version is set at build time via -ldflags "-X main.version=...".
var version = "dev"

func main() {
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "version":
			fmt.Println(version)
			return
		case "hash-password":
			err := runHashPassword(
				os.Args[2:], os.Stdin, os.Stdout, os.Stderr,
				isTerminalFD(int(os.Stdin.Fd())),
				func(prompt string) ([]byte, error) { return readPasswordTTY(os.Stdin, os.Stderr, prompt) },
			)
			if err != nil {
				fmt.Fprintln(os.Stderr, err)
				os.Exit(1)
			}
			return
		}
	}

	configPath := flag.String("config", "config.yaml", "path to the YAML config file")
	flag.Parse()

	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))

	cfg, err := config.Load(*configPath)
	if err != nil {
		logger.Error("failed to load config", "error", err)
		os.Exit(1)
	}

	var reg *metrics.Registry
	if cfg.Metrics.Enabled {
		reg = metrics.New()
	}
	registry, err := elastic.NewRegistryWithMetrics(cfg.Hosts, reg)
	if err != nil {
		logger.Error("failed to set up elasticsearch/opensearch clients", "error", err)
		os.Exit(1)
	}
	api := httpapi.New(registry, logger, elastic.Thresholds{
		HeapWarnPercent:   cfg.HeapWarnPercent,
		HeapDangerPercent: cfg.HeapDangerPercent,
		CPUWarnPercent:    cfg.CPUWarnPercent,
		CPUDangerPercent:  cfg.CPUDangerPercent,
		LoadWarnPercent:   cfg.LoadWarnPercent,
		LoadDangerPercent: cfg.LoadDangerPercent,
	}, models.PollingConfig{
		SnapshotProgressSeconds: cfg.SnapshotCache.ProgressPollSeconds,
		SnapshotListSeconds:     cfg.SnapshotCache.RefreshIntervalMinutes * 60,
		RestoreProgressLimit:    cfg.SnapshotCache.RestoreProgressLimit,
	}, version)

	gate, err := authn.NewGate(cfg.Auth, cfg.Hosts, logger, version)
	if err != nil {
		logger.Error("failed to set up authentication", "error", err)
		os.Exit(1)
	}

	app := http.NewServeMux()
	app.Handle("/api/", api.Routes())
	app.Handle("/", web.FrontendHandler())

	// CSRF: SameSite=Lax alone allows cross-site POSTs from sibling subdomains.
	csrf := http.NewCrossOriginProtection()

	servers := newServers(cfg, httpapi.SecurityHeaders(csrf.Handler(gate.Wrap(app))), reg)
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	if err := bindServers(ctx, servers); err != nil {
		stop()
		logger.Error("failed to bind HTTP listeners", "error", err)
		os.Exit(1)
	}

	registry.StartSnapshotCaches(ctx, elastic.SnapshotCacheConfig{
		Enabled:         cfg.SnapshotCache.Enabled == nil || *cfg.SnapshotCache.Enabled,
		RefreshInterval: time.Duration(cfg.SnapshotCache.RefreshIntervalMinutes) * time.Minute,
	}, logger)

	logger.Info("cerebra listening",
		"addr", cfg.Addr(), "healthAddr", cfg.HealthAddr(), "metricsEnabled", cfg.Metrics.Enabled, "hosts", len(cfg.Hosts),
		"basicAuth", len(cfg.Auth.BasicUsers) > 0, "dexAuth", cfg.Auth.Dex.Enabled(),
		"keycloakAuth", cfg.Auth.Keycloak.Enabled(), "gitlabAuth", cfg.Auth.GitLab.Enabled())

	if err := serveServers(ctx, stop, servers, logger); err != nil {
		logger.Error("HTTP server failure", "error", err)
		os.Exit(1)
	}
	logger.Info("shutdown complete")
}
