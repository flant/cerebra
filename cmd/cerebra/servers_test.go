package main

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/flant/cerebra/internal/config"
	"github.com/flant/cerebra/internal/metrics"
)

func TestMetricsOnHealthListener(t *testing.T) {
	cfg := &config.Config{Host: "127.0.0.1", Port: 5173, HealthPort: 8081}
	app := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
	})
	servers := newServers(cfg, app, metrics.New())
	if len(servers) != 2 {
		t.Fatalf("got %d listeners, want 2", len(servers))
	}
	health, main := servers[0].server, servers[1].server
	if health.Addr != cfg.HealthAddr() || health.ReadHeaderTimeout <= 0 ||
		health.ReadTimeout <= 0 || health.WriteTimeout <= 0 || health.IdleTimeout <= 0 {
		t.Fatalf("invalid health listener: %+v", health)
	}
	disabled := newServers(cfg, app, nil)[0].server
	for _, tc := range []struct {
		server       *http.Server
		method, path string
		status       int
	}{
		{main, "GET", "/metrics", 401},
		{health, "GET", "/healthz", 200},
		{health, "GET", "/metrics", 200},
		{health, "POST", "/metrics", 405},
		{health, "GET", "/api/me", 404},
		{health, "GET", "/", 404},
		{disabled, "GET", "/healthz", 200},
		{disabled, "GET", "/metrics", 404},
	} {
		rec := httptest.NewRecorder()
		tc.server.Handler.ServeHTTP(rec, httptest.NewRequest(tc.method, tc.path, nil))
		if tc.path == "/healthz" && rec.Body.Len() != 0 {
			t.Errorf("unexpected probe body %q", rec.Body.String())
		}
		if rec.Code != tc.status {
			t.Errorf("%s %s %s: got %d, want %d", tc.server.Addr, tc.method, tc.path, rec.Code, tc.status)
		}
	}
}

func TestMainBindFailureClosesHealthListener(t *testing.T) {
	occupied, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer occupied.Close()
	cfg := &config.Config{Host: "127.0.0.1", Port: occupied.Addr().(*net.TCPAddr).Port}
	servers := newServers(cfg, http.NotFoundHandler(), metrics.New())
	if err := bindServers(t.Context(), servers); err == nil || !strings.Contains(err.Error(), "main listener") {
		t.Fatalf("expected main bind failure, got %v", err)
	}
	if !errors.Is(servers[0].listener.Close(), net.ErrClosed) {
		t.Fatal("health listener leaked after main bind failure")
	}
}

func TestShutdownDrainsActiveScrape(t *testing.T) {
	testDrain(t, 0, "/metrics")
}

func TestShutdownDrainsActiveAPI(t *testing.T) {
	testDrain(t, 1, "/api/me")
}

func testDrain(t *testing.T, index int, path string) {
	t.Helper()
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	cfg := &config.Config{Host: "127.0.0.1"}
	app := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) })
	servers := newServers(cfg, app, metrics.New())
	if err := bindServers(ctx, servers); err != nil {
		t.Fatal(err)
	}
	active := servers[index]
	draining := make(chan struct{})
	active.server.RegisterOnShutdown(func() { close(draining) })
	handler := active.server.Handler
	active.server.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		stop()
		select {
		case <-draining:
			if index == 1 {
				conn, err := net.DialTimeout("tcp", servers[0].listener.Addr().String(), time.Second)
				if err == nil {
					conn.Close()
					t.Error("readiness port still open during API drain")
				}
			}
			handler.ServeHTTP(w, r)
		case <-r.Context().Done():
			t.Error("active request interrupted during shutdown")
		}
	})
	done := make(chan error, 1)
	go func() { done <- serveServers(ctx, stop, servers, slog.New(slog.DiscardHandler)) }()
	client := &http.Client{Timeout: 5 * time.Second}
	resp, err := client.Get("http://" + active.listener.Addr().String() + path)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if _, err := io.Copy(io.Discard, resp.Body); err != nil || resp.StatusCode != http.StatusOK {
		t.Errorf("request returned HTTP %d: %v", resp.StatusCode, err)
	}
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("shutdown left listeners running")
	}
}

func TestListenerTimeouts(t *testing.T) {
	servers := newServers(&config.Config{}, http.NotFoundHandler(), metrics.New())
	for _, ep := range servers {
		if ep.server.ReadHeaderTimeout != 10*time.Second {
			t.Errorf("%s header timeout: %s", ep.name, ep.server.ReadHeaderTimeout)
		}
	}
	api := servers[1].server
	if api.ReadTimeout != 30*time.Second || api.IdleTimeout != 2*time.Minute || api.WriteTimeout != 0 {
		t.Fatalf("unexpected main listener timeouts: read=%s idle=%s write=%s", api.ReadTimeout, api.IdleTimeout, api.WriteTimeout)
	}
}
