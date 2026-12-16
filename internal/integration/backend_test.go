//go:build integration

package integration

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/flant/cerebra/internal/models"
)

const api = "/api/test/"

// Each job owns a fresh single-node service. Cerebra's fixed service index is
// discarded with that service. Cleanup only deletes this run's random names.
func TestBackendIntegration(t *testing.T) {
	backend := requireBackend(t)
	session := newSession(t)
	first := session.start(t, backend.base)
	first.call(t, "GET", "/api/me", "", 401, nil)
	first.call(t, "POST", "/auth/login", url.Values{
		"username": {"operator"}, "password": {session.password},
	}.Encode(), 302, nil)
	first.checkSession(t)

	t.Run("compatibility", func(t *testing.T) {
		checkCompatibility(t, backend, first.endpoint)
	})
	t.Run("diagnostics", func(t *testing.T) {
		checkDiagnostics(t, backend, first.endpoint)
	})
	t.Run("snapshots", func(t *testing.T) {
		checkSnapshots(t, backend, first.endpoint)
	})
	t.Run("metrics", func(t *testing.T) {
		first.call(t, "GET", api+"overview", "", 200, nil)
		status, text, err := first.probes.request(t.Context(), "GET", "/metrics", "")
		if err != nil || status != 200 {
			t.Fatalf("metrics HTTP %d: %v", status, err)
		}
		for _, expected := range []string{
			`cerebra_api_requests_total{cerebra_host="test",status_class="2xx"}`,
			`cerebra_upstream_request_duration_seconds_count{cerebra_host="test",operation="_cluster"}`,
			`cerebra_snapshot_cache_lookups_total{cerebra_host="test"`,
		} {
			if !strings.Contains(string(text), expected) {
				t.Errorf("missing %s", expected)
			}
		}
	})
	t.Run("replica-restart", func(t *testing.T) {
		checkReplicaRestart(t, backend, first.endpoint, session)
	})
}

type endpoint struct {
	base   string
	client *http.Client
}

func newEndpoint(t *testing.T, base string) endpoint {
	client := &http.Client{
		Timeout:       35 * time.Second,
		Transport:     &http.Transport{},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	t.Cleanup(client.CloseIdleConnections)
	return endpoint{base: base, client: client}
}

func (e endpoint) request(ctx context.Context, method, path, body string) (int, []byte, error) {
	req, err := http.NewRequestWithContext(ctx, method, e.base+path, strings.NewReader(body))
	if err != nil {
		return 0, nil, err
	}
	if e.client.Jar != nil {
		// Keep the public audience identical across the replicas' private ports.
		req.Host = "cerebra.example.invalid"
		req.Header.Set("Origin", "http://"+req.Host)
	}
	if path == "/auth/login" {
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	} else if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := e.client.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	return resp.StatusCode, data, err
}

func (e endpoint) call(t *testing.T, method, path, body string, want int, out any) {
	t.Helper()
	status, data, err := e.request(t.Context(), method, path, body)
	if err != nil {
		t.Fatalf("%s %s: %v", method, path, err)
	}
	if status != want {
		t.Fatalf("%s %s returned HTTP %d, want %d: %.600s", method, path, status, want, data)
	}
	if out != nil {
		if err := json.Unmarshal(data, out); err != nil {
			t.Fatalf("%s %s: %v: %.600s", method, path, err, data)
		}
	}
}

func (e endpoint) cleanup(t *testing.T, path string) {
	t.Helper()
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		status, data, err := e.request(ctx, "DELETE", path, "")
		if err != nil || status != 200 && status != 404 {
			t.Errorf("cleanup %s: HTTP %d, %v: %.500s", path, status, err, data)
		}
	})
}

func (e endpoint) waitReady(t *testing.T, path string, timeout time.Duration, out any) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), timeout)
	defer cancel()
	for {
		status, data, err := e.request(ctx, "GET", path, "")
		if err == nil && status == http.StatusOK {
			if out == nil {
				return
			}
			if err := json.Unmarshal(data, out); err != nil {
				t.Fatalf("GET %s: %v: %.500s", path, err, data)
			}
			return
		}
		select {
		case <-ctx.Done():
			t.Fatalf("service %s not ready after %v: HTTP %d, %v: %.500s", path, timeout, status, err, data)
		case <-time.After(300 * time.Millisecond):
		}
	}
}

func requireBackend(t *testing.T) endpoint {
	t.Helper()
	product := os.Getenv("CEREBRA_TEST_PRODUCT")
	version := os.Getenv("CEREBRA_TEST_VERSION")
	if product != "elasticsearch" && product != "opensearch" || !regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+$`).MatchString(version) {
		t.Fatal("set CEREBRA_TEST_PRODUCT to elasticsearch or opensearch and CEREBRA_TEST_VERSION to the exact X.Y.Z release")
	}
	u, err := url.Parse(os.Getenv("CEREBRA_TEST_URL"))
	if err != nil || u.Scheme != "http" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		t.Fatal("CEREBRA_TEST_URL must be the HTTP origin of a disposable single-node service")
	}
	backend := newEndpoint(t, "http://"+u.Host)
	var info struct {
		Cluster string `json:"cluster_name"`
		Version struct{ Number, Distribution string }
		Tagline string
	}
	backend.waitReady(t, "/", 2*time.Minute, &info)
	if info.Cluster != "cerebra-compatibility" {
		t.Fatal("only disposable clusters named cerebra-compatibility can run write tests")
	}
	got := info.Version.Distribution
	if got == "" && info.Tagline == "You Know, for Search" {
		got = "elasticsearch"
	}
	if got != product || info.Version.Number != version {
		t.Fatalf("backend is %q %q, want %q %q", got, info.Version.Number, product, version)
	}
	var health struct {
		Status   string
		Nodes    int  `json:"number_of_nodes"`
		TimedOut bool `json:"timed_out"`
	}
	backend.call(t, "GET", "/_cluster/health?wait_for_status=yellow&timeout=30s", "", 200, &health)
	if health.TimedOut || health.Nodes != 1 || (health.Status != "green" && health.Status != "yellow") {
		t.Fatalf("expected one healthy node, got %+v", health)
	}
	t.Logf("verified %s %s, cluster health %s", got, info.Version.Number, health.Status)
	for _, path := range []string{"/.cerebra", "/.cerebra-v1"} {
		backend.call(t, "HEAD", path, "", 404, nil)
	}
	return backend
}

func checkCompatibility(t *testing.T, backend, app endpoint) {
	t.Helper()
	name := "cerebra-it-" + strings.ToLower(rand.Text())
	index := name + "-000001"
	component := api + "component-templates/" + name
	template := api + "index-templates/" + name

	backend.cleanup(t, "/_component_template/"+name)
	app.call(t, "PUT", component+"?create=true", `{"template":{"settings":{"index.number_of_shards":"1","index.number_of_replicas":"0"}}}`, 200, nil)
	backend.cleanup(t, "/_index_template/"+name)
	draft := fmt.Sprintf(`{"indexPatterns":["%s-*"],"composedOf":[%q],"priority":500,"template":{"mappings":{"properties":{"marker":{"type":"keyword"}}}}}`, name, name)
	app.call(t, "PUT", template+"?create=true", draft, 200, nil)
	var detail models.IndexTemplateDetail
	app.call(t, "GET", template, "", 200, &detail)
	if detail.Revision == "" || !slices.Equal(detail.ComposedOf, []string{name}) || !slices.Equal(detail.IndexPatterns, []string{name + "-*"}) {
		t.Fatalf("unexpected template: %+v", detail)
	}
	var simulation models.SimulateIndexTemplateResult
	app.call(t, "POST", template+"/_simulate", draft, 200, &simulation)
	if fmt.Sprint(simulation.Template.Settings["index.number_of_replicas"]) != "0" {
		t.Fatalf("template simulation did not apply the component: %+v", simulation.Template)
	}

	backend.cleanup(t, "/"+index)
	backend.call(t, "PUT", "/"+index, `{}`, 200, nil)
	backend.call(t, "PUT", "/"+index+"/_doc/1?refresh=true", `{"marker":"present"}`, 201, nil)
	var overview models.Overview
	app.call(t, "GET", api+"overview", "", 200, &overview)
	if overview.Health.NumberOfNodes != 1 || len(overview.Nodes) != 1 || overview.Nodes[0].Name == "" ||
		overview.Nodes[0].Version != os.Getenv("CEREBRA_TEST_VERSION") ||
		(overview.Health.Status != "green" && overview.Health.Status != "yellow") {
		t.Fatalf("unexpected Overview health %+v or nodes %+v", overview.Health, overview.Nodes)
	}
	if !slices.ContainsFunc(overview.Indices, func(row models.IndexSummary) bool {
		return row.Name == index && row.DocsCount == 1 && row.Primary == 1 && row.Replica == 0 && row.Health == "green" && len(row.Unparsed) == 0
	}) || !slices.ContainsFunc(overview.Shards, func(row models.ShardInfo) bool {
		return row.Index == index && row.Primary && row.Shard == 0 && row.State == "STARTED" && row.Node == overview.Nodes[0].Name
	}) {
		t.Fatalf("missing test index or its started primary: indices=%+v shards=%+v", overview.Indices, overview.Shards)
	}

	path := api + "indices/" + index
	app.call(t, "PUT", path+"/settings", `{"index.refresh_interval":"3s"}`, 200, nil)
	var settings map[string]struct{ Settings map[string]string }
	app.call(t, "GET", path+"/settings", "", 200, &settings)
	if settings[index].Settings["index.refresh_interval"] != "3s" {
		t.Fatalf("missing index settings change: %+v", settings[index])
	}
	app.call(t, "POST", path+"/refresh", "", 200, nil)
	var guard models.APIError
	app.call(t, "DELETE", path, "", 409, &guard)
	if guard.Code != "snapshot_unverified" {
		t.Fatalf("unexpected delete refusal: %+v", guard)
	}
	backend.call(t, "HEAD", "/"+index, "", 200, nil)
	app.call(t, "DELETE", path+"?overrideMissingSnapshot=true", "", 200, nil)
	backend.call(t, "HEAD", "/"+index, "", 404, nil)
	app.call(t, "DELETE", template, "", 200, nil)
	app.call(t, "DELETE", component, "", 200, nil)
}
