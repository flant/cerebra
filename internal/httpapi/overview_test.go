package httpapi

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"

	"github.com/flant/cerebra/internal/config"
	"github.com/flant/cerebra/internal/elastic"
)

func TestOverviewSharesOnlyOverlappingPollsForOneHost(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var g overviewFlights
		a, b := new(elastic.Client), new(elastic.Client)
		started := make(chan struct{})
		var calls atomic.Int32
		fetch := func(ctx context.Context) ([]byte, error) {
			calls.Add(1)
			select {
			case <-started:
				return []byte("response"), nil
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		first := make(chan error, 1)
		go func() { _, err := g.load(ctx, a, fetch); first <- err }()
		synctest.Wait()
		results := make(chan string, 4)
		for _, host := range []*elastic.Client{a, a, a, b} {
			go func() {
				data, err := g.load(t.Context(), host, fetch)
				if err != nil {
					t.Error(err)
				}
				results <- string(data)
			}()
		}
		synctest.Wait()
		cancel()
		if !errors.Is(<-first, context.Canceled) {
			t.Error("disconnected reader stayed attached")
		}
		close(started)
		for range 4 {
			if data := <-results; data != "response" {
				t.Errorf("missing result %q", data)
			}
		}
		if calls.Load() != 2 {
			t.Fatalf("expected one fetch per host, got %d", calls.Load())
		}
		if _, err := g.load(t.Context(), a, fetch); err != nil || calls.Load() != 3 {
			t.Error("completed poll was reused")
		}
	})
}

func TestOverviewStopsAfterLastReaderLeaves(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var g overviewFlights
		host := new(elastic.Client)
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		upstreamDone := make(chan struct{})
		finish := make(chan struct{})
		go func() {
			_, err := g.load(ctx, host, func(ctx context.Context) ([]byte, error) {
				<-ctx.Done()
				close(upstreamDone)
				<-finish
				return nil, ctx.Err()
			})
			if !errors.Is(err, context.Canceled) {
				t.Error(err)
			}
		}()
		synctest.Wait()
		cancel()
		<-upstreamDone
		// The cancelled fetch is still winding down. A new caller needs a fresh result.
		want := errors.New("upstream unavailable")
		_, err := g.load(t.Context(), host, func(context.Context) ([]byte, error) { return nil, want })
		if !errors.Is(err, want) {
			t.Errorf("unexpected result: %v", err)
		}
		close(finish)
		synctest.Wait()
		if len(g.active) != 0 {
			t.Error("leaked flight")
		}
	})
}

func TestOverviewResponseLimitsAndClusterAuth(t *testing.T) {
	oversized := strings.Repeat(" ", 1<<20)
	for _, tc := range []struct {
		name, path string
		stub       stubResponse
		status     int
		want       string
	}{
		{"required shards", "/_cat/shards", stubResponse{200, "[]" + oversized}, 502, "exceeds configured limit"},
		{"required indices", "/_cat/indices", stubResponse{200, "[]" + oversized}, 502, "exceeds configured limit"},
		{"optional aliases", "/_alias", stubResponse{200, "{}" + oversized}, 200, `"unavailable":["index aliases"]`},
		{"cluster authorization", "/_cluster/health", stubResponse{401, "private cluster response"}, 502, "cluster rejected"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			routes := overviewRoutes()
			routes["GET "+tc.path] = tc.stub
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				response, ok := routes[r.Method+" "+r.URL.Path]
				if !ok {
					t.Errorf("unexpected request %s", r.URL.Path)
					w.WriteHeader(404)
					return
				}
				w.WriteHeader(response.status)
				_, _ = io.WriteString(w, response.body)
			}))
			defer upstream.Close()
			registry, err := elastic.NewRegistry([]config.Host{{URL: upstream.URL, Name: "test", ResponseLimits: config.ResponseLimits{DefaultMiB: 1, ShardsMiB: 1}}})
			if err != nil {
				t.Fatal(err)
			}
			body := string(adminCall(t, newTestServer(registry).Routes(), "GET", "overview", "", tc.status))
			if !strings.Contains(body, tc.want) || strings.Contains(body, "private cluster response") {
				t.Errorf("unexpected overview response %.200s", body)
			}
		})
	}
}

func TestOverviewFlightRecoversFromPanic(t *testing.T) {
	var g overviewFlights
	host := &elastic.Client{}
	_, err := g.load(t.Context(), host, func(context.Context) ([]byte, error) {
		panic("boom")
	})
	if err == nil || !strings.Contains(err.Error(), "boom") {
		t.Fatalf("expected panic error, got %v", err)
	}
	body, err := g.load(t.Context(), host, func(context.Context) ([]byte, error) {
		return []byte(`{"ok":true}`), nil
	})
	if err != nil || string(body) != `{"ok":true}` {
		t.Fatalf("subsequent call failed after panic: %s, %v", body, err)
	}
}
