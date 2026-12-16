package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/crypto/bcrypt"

	"github.com/flant/cerebra/internal/authn"
	"github.com/flant/cerebra/internal/config"
	"github.com/flant/cerebra/internal/elastic"
	"github.com/flant/cerebra/internal/metrics"
	"github.com/flant/cerebra/internal/models"
)

// Keep both HTTP hops, the login, the permission gate and the real cluster
// clients in the test. Only the clusters' behavior is synthetic.
type faultAPI struct {
	metrics *metrics.Registry
	client  *http.Client
	url     string
}

func newFaultAPI(t *testing.T, clusters map[string]http.Handler, deadline time.Duration) faultAPI {
	t.Helper()
	hosts := make([]config.Host, 0, len(clusters))
	for name, handler := range clusters {
		upstream := httptest.NewServer(handler)
		t.Cleanup(upstream.Close)
		hosts = append(hosts, config.Host{
			Name: name, URL: upstream.URL,
			RoleMapping: config.HostRoleMapping{BasicUsers: map[string]string{"operator": config.RoleAdmin}},
		})
	}
	telemetry := metrics.New()
	reg, err := elastic.NewRegistryWithMetrics(hosts, telemetry)
	if err != nil {
		t.Fatal(err)
	}
	roles, err := config.BuildRoles(nil)
	if err != nil {
		t.Fatal(err)
	}
	hash, err := bcrypt.GenerateFromPassword([]byte("fixture"), bcrypt.MinCost)
	if err != nil {
		t.Fatal(err)
	}
	logger := discardLogger()
	gate, err := authn.NewGate(config.AuthConfig{
		BasicUsers: []config.BasicUser{{Username: "operator", PasswordHash: string(hash)}},
		Roles:      roles,
		Session:    config.SessionConfig{Secret: "fault-integration-fixture"},
	}, hosts, logger, "test")
	if err != nil {
		t.Fatal(err)
	}
	api := New(reg, logger, elastic.Thresholds{}, models.PollingConfig{}, "test").Routes()
	if deadline > 0 {
		// Exercise a real upstream deadline without waiting for the client's 30s limit.
		next := api
		api = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			ctx, cancel := context.WithTimeout(r.Context(), deadline)
			defer cancel()
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
	server := httptest.NewTLSServer(SecurityHeaders(http.NewCrossOriginProtection().Handler(gate.Wrap(api))))
	t.Cleanup(server.Close)
	client := server.Client()
	client.Timeout = 10 * time.Second
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	client.Jar, err = cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	login, err := client.PostForm(server.URL+"/auth/login", url.Values{"username": {"operator"}, "password": {"fixture"}})
	if err != nil {
		t.Fatal(err)
	}
	login.Body.Close()
	if login.StatusCode != http.StatusFound {
		t.Fatalf("login returned HTTP %d", login.StatusCode)
	}
	return faultAPI{telemetry, client, server.URL + "/api/"}
}

func (a faultAPI) call(t *testing.T, method, path, body string, status int) []byte {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), method, a.url+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := a.client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != status || resp.Header.Get("X-Request-ID") == "" || !json.Valid(data) {
		t.Fatalf("%s %s: expected HTTP %d with request ID and JSON, got %d %.300s", method, path, status, resp.StatusCode, data)
	}
	return data
}

func TestFaultOverviewDisconnectAndHostIsolation(t *testing.T) {
	routes := overviewRoutes()
	up := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reply, ok := routes[r.Method+" "+r.URL.Path]
		if !ok {
			t.Errorf("unexpected cluster request %s %s", r.Method, r.URL.Path)
			w.WriteHeader(404)
			return
		}
		w.WriteHeader(reply.status)
		_, _ = io.WriteString(w, reply.body)
	})
	started, stopped := make(chan struct{}), make(chan struct{})
	var first atomic.Bool
	flaky := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/_cat/shards" && !first.Swap(true) {
			_, _ = io.WriteString(w, "[")
			w.(http.Flusher).Flush()
			close(started)
			select {
			case <-r.Context().Done():
				close(stopped)
			case <-t.Context().Done():
			}
			return
		}
		up.ServeHTTP(w, r)
	})
	a := newFaultAPI(t, map[string]http.Handler{"slow": flaky, "healthy": up}, 0)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, a.url+"slow/overview", nil)
	if err != nil {
		t.Fatal(err)
	}
	result := make(chan error, 1)
	go func() {
		resp, err := a.client.Do(req)
		if resp != nil {
			resp.Body.Close()
		}
		result <- err
	}()
	select {
	case <-started:
	case err := <-result:
		t.Fatalf("overview ended before the stalled response: %v", err)
	case <-time.After(5 * time.Second):
		t.Fatal("cluster did not receive the shard request")
	}
	check := func(host string) {
		t.Helper()
		var overview models.Overview
		body := a.call(t, "GET", host+"/overview", "", 200)
		if json.Unmarshal(body, &overview) != nil || overview.Health.Status != "green" || len(overview.Shards) != 2 {
			t.Fatalf("incomplete overview for %s: %.300s", host, body)
		}
	}
	check("healthy")
	cancel()
	if err := <-result; !errors.Is(err, context.Canceled) {
		t.Fatalf("disconnected caller returned %v", err)
	}
	select {
	case <-stopped:
	case <-time.After(5 * time.Second):
		t.Fatal("client disconnect did not cancel the stalled cluster response")
	}
	check("slow")
}

func TestFaultOverviewDependencyRecovery(t *testing.T) {
	routes := overviewRoutes()
	var phase atomic.Int32
	cluster := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case phase.Load() == 0 && r.URL.Path == "/_cluster/health":
			http.Error(w, "private cluster error", http.StatusUnauthorized)
		case phase.Load() == 1 && r.URL.Path == "/_alias":
			http.Error(w, "temporarily unavailable", http.StatusServiceUnavailable)
		default:
			_, _ = io.WriteString(w, routes[r.Method+" "+r.URL.Path].body)
		}
	})
	a := newFaultAPI(t, map[string]http.Handler{"demo": cluster}, 0)
	body := a.call(t, "GET", "demo/overview", "", 502)
	if strings.Contains(string(body), "private cluster error") {
		t.Fatal("upstream authentication details reached the browser")
	}
	for _, step := range []int32{1, 2} {
		phase.Store(step)
		var overview models.Overview
		data := a.call(t, "GET", "demo/overview", "", 200)
		if err := json.Unmarshal(data, &overview); err != nil || len(overview.Indices) != 1 {
			t.Fatalf("missing indices: %s", data)
		}
		if step == 1 && (!slices.Equal(overview.Unavailable, []string{"index aliases"}) || len(overview.Indices[0].Aliases) != 0) {
			t.Fatal("optional dependency failure was not reported")
		}
		if step == 2 && (len(overview.Unavailable) != 0 || !slices.Equal(overview.Indices[0].Aliases, []string{"orders-read"})) {
			t.Fatal("alias recovery was not reflected in the next poll")
		}
	}
}

func TestFaultUnknownMutationOutcomeIsNotReplayed(t *testing.T) {
	for _, fault := range []string{"disconnect", "truncated acknowledgement", "timeout"} {
		t.Run(fault, func(t *testing.T) {
			var moves atomic.Int32
			stopped := make(chan struct{})
			cluster := http.NewServeMux()
			cluster.HandleFunc("POST /_cluster/reroute", func(w http.ResponseWriter, r *http.Request) {
				body, err := io.ReadAll(r.Body)
				if err != nil || !json.Valid(body) || !strings.Contains(string(body), `"move"`) {
					t.Errorf("incomplete mutation: %q, %v", body, err)
				}
				// The cluster applied the command before the response was lost.
				if moves.Add(1) > 1 {
					_, _ = io.WriteString(w, `{"acknowledged":true}`)
					return
				}
				switch fault {
				case "timeout":
					select {
					case <-r.Context().Done():
						close(stopped)
					case <-t.Context().Done():
					}
					return
				case "truncated acknowledgement":
					_, _ = io.WriteString(w, `{"acknowledged":`)
					w.(http.Flusher).Flush()
				}
				panic(http.ErrAbortHandler)
			})
			cluster.HandleFunc("GET /_cluster/settings", func(w http.ResponseWriter, _ *http.Request) {
				_, _ = io.WriteString(w, `{"persistent":{},"transient":{}}`)
			})
			var deadline time.Duration
			if fault == "timeout" {
				deadline = time.Second
			}
			a := newFaultAPI(t, map[string]http.Handler{"demo": cluster}, deadline)
			const move = `{"index":"orders","shard":0,"from":"node-a","to":"node-b"}`
			data := a.call(t, "POST", "demo/shards/relocate", move, 502)
			if fault == "timeout" {
				select {
				case <-stopped:
				case <-time.After(5 * time.Second):
					t.Fatal("deadline did not reach the cluster")
				}
				if !strings.Contains(string(data), context.DeadlineExceeded.Error()) {
					t.Fatalf("expected deadline failure, got %s", data)
				}
			}
			a.call(t, "GET", "demo/cluster/settings", "", 200)
			if n := moves.Load(); n != 1 {
				t.Fatalf("expected one applied mutation, got %d", n)
			}
		})
	}
}

func TestFaultUnavailableDependenciesBlockWrites(t *testing.T) {
	var storageReads, checks, deletes atomic.Int32
	cluster := http.NewServeMux()
	cluster.HandleFunc("GET /.cerebra", func(w http.ResponseWriter, _ *http.Request) {
		storageReads.Add(1)
		http.Error(w, "storage unavailable", 503)
	})
	cluster.HandleFunc("PUT /_cluster/settings", func(w http.ResponseWriter, _ *http.Request) {
		t.Error("settings write reached the cluster without a verified lease")
		w.WriteHeader(503)
	})
	cluster.HandleFunc("GET /_snapshot", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, `{"backup":{"type":"fs"}}`)
	})
	cluster.HandleFunc("GET /_snapshot/backup/_all", func(w http.ResponseWriter, _ *http.Request) {
		if checks.Add(1) == 1 {
			http.Error(w, "repository unavailable", 503)
			return
		}
		_, _ = io.WriteString(w, `{"snapshots":[{"snapshot":"daily","uuid":"abc","state":"SUCCESS","indices":["orders"]}]}`)
	})
	cluster.HandleFunc("DELETE /orders", func(w http.ResponseWriter, _ *http.Request) {
		deletes.Add(1)
		_, _ = io.WriteString(w, `{"acknowledged":true}`)
	})
	a := newFaultAPI(t, map[string]http.Handler{"demo": cluster}, 0)
	a.call(t, "PUT", "demo/cluster/settings", `{"persistent":{"cluster.max_shards_per_node":900}}`, 503)
	if storageReads.Load() == 0 {
		t.Fatal("settings request failed before reaching service storage")
	}
	data := a.call(t, "DELETE", "demo/indices/orders", "", 409)
	var refusal models.APIError
	if json.Unmarshal(data, &refusal) != nil || refusal.Code != "snapshot_unverified" || deletes.Load() != 0 {
		t.Fatalf("unverified delete: %s, deletes=%d", data, deletes.Load())
	}
	a.call(t, "DELETE", "demo/indices/orders", "", 200)
	rec := httptest.NewRecorder()
	a.metrics.Handler().ServeHTTP(rec, httptest.NewRequest("GET", "/metrics", nil))
	text := rec.Body.String()
	for _, line := range []string{
		`cerebra_api_requests_total{cerebra_host="demo",status_class="5xx"} 1`,
		`cerebra_api_requests_total{cerebra_host="demo",status_class="4xx"} 1`,
		`cerebra_api_requests_total{cerebra_host="demo",status_class="2xx"} 1`,
		`cerebra_upstream_requests_total{cerebra_host="demo",operation="_snapshot",result="5xx"} 1`,
		`cerebra_upstream_requests_in_flight{cerebra_host="demo"} 0`,
		`cerebra_lease_events_total{cerebra_host="demo",event="acquire_error",lease="settings-writes"} 1`,
	} {
		if !strings.Contains(text, line+"\n") {
			t.Errorf("missing metric %s", line)
		}
	}
	for _, s := range []string{"orders", "operator", "backup", "unavailable", "fixture", "storage unavailable"} {
		if strings.Contains(text, s) {
			t.Errorf("unexpected label or error text %q", s)
		}
	}
	if checks.Load() != 2 || deletes.Load() != 1 {
		t.Fatalf("expected a fresh check and a single delete, got checks=%d deletes=%d", checks.Load(), deletes.Load())
	}
}
