package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/flant/cerebra/internal/config"
	"github.com/flant/cerebra/internal/elastic"
	"github.com/flant/cerebra/internal/models"
)

func TestAllocationExclusionsPreserveConcurrentChanges(t *testing.T) {
	var mu sync.Mutex
	var names *string
	registry := testRegistry(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if r.URL.Path != "/_cluster/settings" {
			t.Errorf("unexpected upstream route %s", r.URL.Path)
		}
		if r.Method == http.MethodGet {
			_ = json.NewEncoder(w).Encode(map[string]any{"transient": map[string]*string{allocationExcludeName: names}})
			return
		}
		var body struct {
			Transient map[string]*string `json:"transient"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		names = body.Transient[allocationExcludeName]
		_, _ = w.Write([]byte(`{"acknowledged":true}`))
	}))
	routes := newTestServer(registry).Routes()
	const path = "/api/test/nodes/allocation-exclusions"
	update := func(body string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		routes.ServeHTTP(w, adminRequest(http.MethodPost, path, body, nil))
		return w
	}
	var requests sync.WaitGroup
	for _, node := range []string{"east", "west"} {
		requests.Go(func() {
			w := update(`{"action":"exclude","node":"` + node + `"}`)
			if w.Code != http.StatusOK {
				t.Errorf("excluding %s: %d %s", node, w.Code, w.Body)
			}
		})
	}
	requests.Wait()
	if w := update(`{"action":"clear","expected":["east"]}`); w.Code != http.StatusConflict {
		t.Errorf("stale clear: got %d %s", w.Code, w.Body)
	}
	w := httptest.NewRecorder()
	routes.ServeHTTP(w, adminRequest(http.MethodGet, path, "", nil))
	if w.Code != http.StatusOK || w.Body.String() != "[\"east\",\"west\"]\n" {
		t.Errorf("exclusions: got %d %s", w.Code, w.Body)
	}
	if w := update(`{"action":"clear","expected":["west","east"]}`); w.Code != http.StatusOK || w.Body.String() != "[]\n" {
		t.Errorf("clear: got %d %s", w.Code, w.Body)
	}
}

// threadPoolServer serves one _cat/thread_pool body as host "h".
func threadPoolServer(t *testing.T, body string) *Server {
	t.Helper()

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)

	reg, err := elastic.NewRegistry([]config.Host{{Name: "h", URL: srv.URL}})
	if err != nil {
		t.Fatalf("NewRegistry: %v", err)
	}
	return &Server{registry: reg, logger: discardLogger()}
}

func threadPools(t *testing.T, body string) []models.ThreadPoolStat {
	t.Helper()

	req := httptest.NewRequest(http.MethodGet, "/api/h/nodes/thread-pools", nil)
	req.SetPathValue("host", "h")
	rec := httptest.NewRecorder()
	threadPoolServer(t, body).handleThreadPools(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body %s)", rec.Code, rec.Body)
	}
	var got []models.ThreadPoolStat
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decoding response: %v", err)
	}
	return got
}

// A value that isn't a number must not render as a confident 0 - it is zeroed
// but named in Unparsed, the same contract _cat/indices and _cat/nodes keep.
func TestThreadPoolsFlagUnparseableNumbers(t *testing.T) {
	got := threadPools(t, `[{"node_name":"n1","name":"write","active":"oops","queue":"2",
		"rejected":"120","completed":"9","largest":"8","size":"9"}]`)

	if len(got) != 1 {
		t.Fatalf("got %d rows, want 1", len(got))
	}
	row := got[0]
	if row.Active != 0 {
		t.Errorf("Active = %d, want 0 for an unparseable value", row.Active)
	}
	if len(row.Unparsed) != 1 || row.Unparsed[0] != "active" {
		t.Errorf("Unparsed = %v, want [active]", row.Unparsed)
	}
	if row.Queue != 2 || row.Rejected != 120 || row.Largest != 8 {
		t.Errorf("sibling fields did not parse: %+v", row)
	}
}

// "-" is how _cat/thread_pool writes an unbounded pool, and "" is a missing
// column: both are real absences, so neither is a parse failure.
func TestThreadPoolsTreatDashAndEmptySizeAsUnbounded(t *testing.T) {
	for _, size := range []string{"-", ""} {
		got := threadPools(t, `[{"node_name":"n1","name":"generic","active":"0","queue":"0",
			"rejected":"0","completed":"0","largest":"0","size":"`+size+`"}]`)

		if len(got) != 1 {
			t.Fatalf("size %q: got %d rows, want 1", size, len(got))
		}
		if got[0].Size != 0 {
			t.Errorf("size %q: Size = %d, want 0", size, got[0].Size)
		}
		if len(got[0].Unparsed) != 0 {
			t.Errorf("size %q: Unparsed = %v, want none", size, got[0].Unparsed)
		}
	}
}

// Every column parses, so the row carries no "unparsed" key at all.
func TestThreadPoolsOmitUnparsedWhenEverythingParses(t *testing.T) {
	got := threadPools(t, `[{"node_name":"n1","name":"search","active":"3","queue":"0",
		"rejected":"0","completed":"5000","largest":"13","size":"13"}]`)

	if len(got) != 1 || len(got[0].Unparsed) != 0 {
		t.Fatalf("Unparsed = %v, want none", got[0].Unparsed)
	}
	if got[0].Completed != 5000 || got[0].Size != 13 {
		t.Errorf("values did not parse: %+v", got[0])
	}
}

func TestNodeDiagnosticsRejectMalformedResponses(t *testing.T) {
	reg := stubRegistry(t, stubRoutes{
		"GET /_cat/thread_pool":         {200, "["},
		"GET /_nodes/stats/jvm,breaker": {200, "{"},
	})
	h := newTestServer(reg).Routes()
	for _, path := range []string{"nodes/thread-pools", "nodes/memory-stats"} {
		body := adminCall(t, h, "GET", path, "", http.StatusBadGateway)
		var failure models.APIError
		if err := json.Unmarshal(body, &failure); err != nil || failure.Error == "" {
			t.Errorf("%s: missing parse error in %s", path, body)
		}
	}
}
