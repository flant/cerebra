package httpapi

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/flant/cerebra/internal/storage"
)

type stubLease struct{}

func (stubLease) WithLease(ctx context.Context, _ string, fn func(context.Context) error) error {
	return fn(ctx)
}

func (stubLease) CheckLease(context.Context) error { return nil }

type testWriteLease struct {
	key             string
	acquire, verify error
	checked         bool
	held            bool
}

type testLeaseContext struct{}

func (l *testWriteLease) WithLease(ctx context.Context, key string, fn func(context.Context) error) error {
	l.key = key
	if l.acquire != nil {
		return l.acquire
	}
	l.held = true
	defer func() { l.held = false }()
	return fn(context.WithValue(ctx, testLeaseContext{}, l))
}

func (l *testWriteLease) CheckLease(ctx context.Context) error {
	l.checked = ctx.Value(testLeaseContext{}) == l
	return l.verify
}

func TestWriteRequiresStorage(t *testing.T) {
	reg := stubRegistry(t, stubRoutes{
		"GET /.cerebra":    {404, `{}`},
		"PUT /.cerebra-v1": {403, `{}`},
	})
	client, _ := reg.Get("test")
	s := newTestServer(reg)
	s.writesFor(client).store = storage.New(client)
	adminCall(t, s.Routes(), "DELETE", "index-templates/test", "", http.StatusServiceUnavailable)
}

func TestClusterWriteLeases(t *testing.T) {
	reg := stubRegistry(t, stubRoutes{
		"GET /_snapshot":         {200, `{"backup":{"type":"s3","settings":{"bucket":"test"}}}`},
		"GET /_cluster/settings": {200, `{"transient":{}}`},
	})
	c, _ := reg.Get("test")
	s := newTestServer(reg)
	h := s.Routes()
	for _, route := range []struct{ method, path, body, key string }{
		{"PUT", "snapshot-settings", `{"indices.recovery.max_bytes_per_sec":"40mb"}`, settingsLease},
		{"PUT", "snapshot-repositories/backup/settings", `{"compress":"true"}`, settingsLease},
		{"PUT", "cluster/settings", `{"transient":{"test":1}}`, settingsLease},
		{"PUT", "indices/test/settings", `{"index.number_of_replicas":1}`, settingsLease},
		{"POST", "nodes/allocation-exclusions", `{"action":"exclude","node":"east"}`, settingsLease},
		{"PUT", "index-templates/test?create=true", `{"index_patterns":["test-*"]}`, templatesLease},
		{"DELETE", "index-templates/test", "", templatesLease},
		{"PUT", "component-templates/test?create=true", `{"template":{}}`, templatesLease},
		{"DELETE", "component-templates/test", "", templatesLease},
	} {
		t.Run(route.method+" "+route.path, func(t *testing.T) {
			unavailable := errors.New("storage unavailable")
			for _, failure := range []struct {
				acquire, verify error
				status          int
			}{
				{storage.ErrConflict, nil, 409},
				{unavailable, nil, 503},
				{nil, storage.ErrConflict, 409},
				{nil, unavailable, 503},
			} {
				l := &testWriteLease{acquire: failure.acquire, verify: failure.verify}
				s.writesFor(c).store = l
				adminCall(t, h, route.method, route.path, route.body, failure.status)
				if l.key != route.key || l.checked != (failure.acquire == nil) {
					t.Fatalf("wrong lease or missing context: %q, checked=%t", l.key, l.checked)
				}
			}
		})
	}
	blocked := &testWriteLease{acquire: storage.ErrConflict}
	s.writesFor(c).store = blocked
	adminCall(t, h, http.MethodGet, "cluster/settings", "", 200)
	if blocked.key != "" {
		t.Fatal("read acquired a write lease")
	}
}

type leaseResponse struct {
	*httptest.ResponseRecorder
	onWrite func()
}

func (w *leaseResponse) WriteHeader(code int) {
	w.onWrite()
	w.ResponseRecorder.WriteHeader(code)
}

func TestWriteQueueCancellationAndRelease(t *testing.T) {
	store := &testWriteLease{}
	queue := make(chan struct{}, 1)
	queue <- struct{}{}
	r := httptest.NewRequest("PUT", "/", nil)
	ctx, cancel := context.WithCancel(r.Context())
	cancel()
	canceled := httptest.NewRecorder()
	withWriteLease(canceled, r.WithContext(ctx), store, settingsLease, queue, func(http.ResponseWriter, *http.Request, func() bool) { t.Fatal("canceled writer ran") })
	if canceled.Code != 408 || store.key != "" {
		t.Fatal("canceled waiter attempted to acquire lease")
	}
	<-queue
	w := &leaseResponse{httptest.NewRecorder(), func() {
		if len(queue) != 0 || store.held {
			t.Error("response started while still holding write locks")
		}
	}}
	withWriteLease(w, r, store, settingsLease, queue, func(w http.ResponseWriter, _ *http.Request, check func() bool) {
		if !check() || len(queue) != 1 || !store.held {
			t.Fatal("missing lock")
		}
		writeError(w, 409, "test")
	})
	if w.Code != 409 || !strings.Contains(w.Body.String(), "test") {
		t.Fatalf("lost response: %d %s", w.Code, w.Body.String())
	}
}

func TestWriteAcknowledgements(t *testing.T) {
	for _, tc := range []struct {
		status int
		body   string
		want   int
	}{
		{200, `{"acknowledged":false}`, 502}, {200, `{}`, 502}, {200, "invalid", 502},
		{409, `{"error":"conflict"}`, 409}, {200, `{"acknowledged":true}`, 200},
	} {
		reg := stubRegistry(t, stubRoutes{
			"PUT /_cluster/settings":         {tc.status, tc.body},
			"DELETE /_index_template/logs":   {tc.status, tc.body},
			"POST /logs/_close":              {tc.status, tc.body},
			"POST /_cluster/reroute":         {tc.status, tc.body},
			"DELETE /_snapshot/backup/stale": {tc.status, tc.body},
		})
		h := newTestServer(reg).Routes()
		adminCall(t, h, "PUT", "cluster/settings", `{"persistent":{}}`, tc.want)
		adminCall(t, h, "DELETE", "index-templates/logs", "", tc.want)
		adminCall(t, h, "POST", "indices/logs/close", "", tc.want)
		adminCall(t, h, "POST", "shards/relocate", `{"index":"logs","shard":2,"from":"hot-a","to":"hot-b"}`, tc.want)
		adminCall(t, h, "DELETE", "snapshot-repositories/backup/snapshots/stale", "", tc.want)
	}
}

type leaseLossStore struct {
	stubLease
}

func (l leaseLossStore) WithLease(ctx context.Context, _ string, fn func(context.Context) error) error {
	_ = fn(ctx)
	return storage.ErrConflict
}

func TestLeaseLossDuringWriteReturnsConflictNot502(t *testing.T) {
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodPut, "/", nil)
	withWriteLease(w, r, leaseLossStore{}, settingsLease, make(chan struct{}, 1), func(w http.ResponseWriter, _ *http.Request, _ func() bool) {
		writeError(w, http.StatusBadGateway, "context canceled")
	})
	if w.Code != http.StatusConflict {
		t.Fatalf("status = %d, want 409 (body=%s)", w.Code, w.Body.String())
	}
}
