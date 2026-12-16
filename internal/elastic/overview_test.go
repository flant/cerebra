package elastic

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/flant/cerebra/internal/config"
)

func TestAtoiEmptyVsUnparseable(t *testing.T) {
	// Empty strings are ok; unparseable values are the error.
	if v, ok := atoi(""); v != 0 || !ok {
		t.Errorf("atoi(\"\") = (%d, %v), want (0, true)", v, ok)
	}
	if v, ok := atoi("garbage"); v != 0 || ok {
		t.Errorf("atoi(%q) = (%d, %v), want (0, false)", "garbage", v, ok)
	}
	if v, ok := atoi("42"); v != 42 || !ok {
		t.Errorf("atoi(\"42\") = (%d, %v), want (42, true)", v, ok)
	}

	if v, ok := atoi64(""); v != 0 || !ok {
		t.Errorf("atoi64(\"\") = (%d, %v), want (0, true)", v, ok)
	}
	if v, ok := atoi64("not-a-number"); v != 0 || ok {
		t.Errorf("atoi64(%q) = (%d, %v), want (0, false)", "not-a-number", v, ok)
	}

	if v, ok := atof(""); v != 0 || !ok {
		t.Errorf("atof(\"\") = (%v, %v), want (0, true)", v, ok)
	}
	if v, ok := atof("nope"); v != 0 || ok {
		t.Errorf("atof(%q) = (%v, %v), want (0, false)", "nope", v, ok)
	}
}

func TestUnparsedFieldsAdd(t *testing.T) {
	var u unparsedFields
	u.add(true, "docsCount")
	u.add(false, "storeSizeBytes")
	u.add(true, "primary")
	u.add(false, "replica")

	want := []string{"storeSizeBytes", "replica"}
	if len(u) != len(want) {
		t.Fatalf("unparsedFields = %v, want %v", u, want)
	}
	for i := range want {
		if u[i] != want[i] {
			t.Fatalf("unparsedFields = %v, want %v", u, want)
		}
	}
}

func TestSplitRelocatingNode(t *testing.T) {
	tests := []struct {
		name         string
		in           string
		wantCurrent  string
		wantRelocate string
	}{
		{
			name:        "plain node name",
			in:          "opensearch-1",
			wantCurrent: "opensearch-1",
		},
		{
			name:        "unassigned shard has no node",
			in:          "",
			wantCurrent: "",
		},
		{
			name:         "relocating row carries the whole transition",
			in:           "opensearch-1 -> 10.200.0.3 SjNE119wQWav-Z26YFh2Uw opensearch-3",
			wantCurrent:  "opensearch-1",
			wantRelocate: "opensearch-3",
		},
		{
			name:         "destination name containing spaces is kept whole",
			in:           "node a -> 10.0.0.2 AbCdEf123456 node b",
			wantCurrent:  "node a",
			wantRelocate: "node b",
		},
		{
			name:         "unexpected destination shape falls back to the remainder",
			in:           "opensearch-1 -> opensearch-2",
			wantCurrent:  "opensearch-1",
			wantRelocate: "opensearch-2",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			current, relocating := splitRelocatingNode(tt.in)
			if current != tt.wantCurrent {
				t.Errorf("current = %q, want %q", current, tt.wantCurrent)
			}
			if relocating != tt.wantRelocate {
				t.Errorf("relocatingTo = %q, want %q", relocating, tt.wantRelocate)
			}
		})
	}
}

// TestOverviewCarriesThresholds checks thresholds flow to the health response.
func TestOverviewCarriesThresholds(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasPrefix(r.URL.Path, "/_cat/"):
			_, _ = w.Write([]byte(`[]`))
		default:
			_, _ = w.Write([]byte(`{"cluster_name":"c","status":"green"}`))
		}
	}))
	t.Cleanup(srv.Close)

	client, err := New(config.Host{Name: "test", URL: srv.URL})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	want := Thresholds{
		HeapWarnPercent: 71, HeapDangerPercent: 86,
		CPUWarnPercent: 72, CPUDangerPercent: 87,
		LoadWarnPercent: 73, LoadDangerPercent: 110,
	}
	overview, _, err := client.Overview(context.Background(), want)
	if err != nil {
		t.Fatalf("Overview: %v", err)
	}

	raw, err := json.Marshal(overview.Health)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	var got map[string]any
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	for key, value := range map[string]float64{
		"heapWarnPercent": 71, "heapDangerPercent": 86,
		"cpuWarnPercent": 72, "cpuDangerPercent": 87,
		"loadWarnPercent": 73, "loadDangerPercent": 110,
	} {
		if got[key] != value {
			t.Errorf("health.%s = %v, want %v", key, got[key], value)
		}
	}
}

func TestOverviewStartsIndependentRequestsInParallel(t *testing.T) {
	indicesStarted := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/_cluster/health":
			select {
			case <-indicesStarted:
				_, _ = w.Write([]byte(`{"status":"green"}`))
			case <-r.Context().Done():
			}
		case "/_cat/indices":
			close(indicesStarted)
			_, _ = w.Write([]byte(`[]`))
		case "/_cat/nodes", "/_cat/shards":
			_, _ = w.Write([]byte(`[]`))
		default:
			_, _ = w.Write([]byte(`{}`))
		}
	}))
	defer server.Close()
	client, err := New(config.Host{URL: server.URL})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	if _, _, err := client.Overview(ctx, Thresholds{}); err != nil {
		t.Fatalf("Overview did not run health and index requests together: %v", err)
	}
}

func TestOverviewDistinguishesFailedHealthFromMissingDetails(t *testing.T) {
	for _, tc := range []struct {
		name, health string
		status       int
		wantError    bool
	}{
		{"upstream error", `{"error":"unavailable"}`, http.StatusServiceUnavailable, true},
		{"malformed success", `{"error":"unavailable"}`, http.StatusOK, true},
		{"partial overview", `{"status":"yellow"}`, http.StatusOK, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/_cluster/health":
					w.WriteHeader(tc.status)
					_, _ = w.Write([]byte(tc.health))
				case "/_alias":
					w.WriteHeader(http.StatusForbidden)
					_, _ = w.Write([]byte(`{"error":"forbidden"}`))
				case "/_cat/indices", "/_cat/nodes", "/_cat/shards":
					_, _ = w.Write([]byte(`[]`))
				default:
					_, _ = w.Write([]byte(`{}`))
				}
			}))
			defer server.Close()
			client, err := New(config.Host{URL: server.URL})
			if err != nil {
				t.Fatal(err)
			}
			got, _, err := client.Overview(t.Context(), Thresholds{})
			if tc.wantError {
				if err == nil || got != nil {
					t.Fatalf("got overview=%+v error=%v, want failed poll", got, err)
				}
			} else if err != nil || got.Health.Status != "yellow" || strings.Join(got.Unavailable, ",") != "index aliases" {
				t.Fatalf("got overview=%+v error=%v, want yellow with unavailable aliases", got, err)
			}
		})
	}
}
