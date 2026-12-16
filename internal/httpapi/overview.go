package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"sync"

	"github.com/flant/cerebra/internal/elastic"
	"github.com/flant/cerebra/internal/storage"
)

// A poll is shared only while in flight. Permission checks run before joining.
// All authorized readers of a cluster see the same payload.
type overviewFlights struct {
	mu     sync.Mutex
	active map[*elastic.Client]*overviewFlight
}

type overviewFlight struct {
	done    chan struct{}
	cancel  context.CancelFunc
	waiters int
	body    []byte
	err     error
}

func (s *Server) handleOverview(w http.ResponseWriter, r *http.Request) {
	client, ok := s.clientFor(w, r)
	if !ok {
		return
	}
	host := r.PathValue("host")
	body, err := s.overviews.load(r.Context(), client, func(ctx context.Context) ([]byte, error) {
		overview, warnings, err := client.Overview(ctx, s.thresholds)
		if err != nil {
			return nil, err
		}
		if len(warnings) > 0 {
			s.logger.Warn("overview: some cluster values could not be parsed", "request_id", requestID(ctx), "host", host, "fields", warnings)
		}
		for i := range overview.Indices {
			overview.Indices[i].ServiceIndex = storage.IsProtected(overview.Indices[i].Name)
		}
		return json.Marshal(overview)
	})
	if r.Context().Err() != nil {
		return
	}
	if err != nil {
		s.upstreamFailed(w, "overview failed", err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(body)
}

func (g *overviewFlights) load(ctx context.Context, client *elastic.Client, fetch func(context.Context) ([]byte, error)) ([]byte, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	g.mu.Lock()
	f := g.active[client]
	if f == nil {
		if g.active == nil {
			g.active = make(map[*elastic.Client]*overviewFlight)
		}
		// Overview sets its own timeout. One disconnect must not interrupt
		// other readers, but stop the upstream requests when the last one leaves.
		shared, cancel := context.WithCancel(context.WithoutCancel(ctx))
		f = &overviewFlight{done: make(chan struct{}), cancel: cancel}
		g.active[client] = f
		go func() {
			defer func() {
				if r := recover(); r != nil {
					f.body = nil
					f.err = fmt.Errorf("overview panic: %v", r)
				}
				cancel()
				g.mu.Lock()
				if g.active[client] == f {
					delete(g.active, client)
				}
				close(f.done)
				g.mu.Unlock()
			}()
			f.body, f.err = fetch(shared)
		}()
	}
	f.waiters++
	g.mu.Unlock()

	select {
	case <-f.done:
		return f.body, f.err
	case <-ctx.Done():
		g.mu.Lock()
		f.waiters--
		if f.waiters == 0 && g.active[client] == f {
			delete(g.active, client)
			f.cancel()
		}
		g.mu.Unlock()
		return nil, ctx.Err()
	}
}
