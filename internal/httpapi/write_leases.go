package httpapi

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/flant/cerebra/internal/storage"
)

const (
	settingsLease  = "settings-writes"
	templatesLease = "template-writes"
)

type clusterStore interface {
	WithLease(context.Context, string, func(context.Context) error) error
	CheckLease(context.Context) error
}

type leasedWrite func(w http.ResponseWriter, r *http.Request, check func() bool)

func (cw *clusterWrites) changeSettings(w http.ResponseWriter, r *http.Request, fn leasedWrite) {
	withWriteLease(w, r, cw.store, settingsLease, cw.settings, fn)
}

func (cw *clusterWrites) changeTemplates(w http.ResponseWriter, r *http.Request, fn leasedWrite) {
	withWriteLease(w, r, cw.store, templatesLease, cw.templates, fn)
}

// Stage the acknowledgement or error so a slow browser cannot hold either lock.
type stagedResponse struct {
	header http.Header
	status int
	bytes.Buffer
}

func (r *stagedResponse) Header() http.Header    { return r.header }
func (r *stagedResponse) WriteHeader(status int) { r.status = status }

func withWriteLease(w http.ResponseWriter, r *http.Request, store clusterStore, key string, queue chan struct{}, fn leasedWrite) {
	result := &stagedResponse{header: w.Header(), status: http.StatusOK}
	runLeasedWrite(result, r, store, key, queue, fn)
	// Start the response deadline after the upstream work, which can take
	// longer than the time allowed to deliver a small acknowledgement.
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(30 * time.Second))
	w.WriteHeader(result.status)
	_, _ = w.Write(result.Bytes())
}

func runLeasedWrite(result *stagedResponse, r *http.Request, store clusterStore, key string, queue chan struct{}, fn leasedWrite) {
	select {
	case queue <- struct{}{}:
		defer func() { <-queue }()
	case <-r.Context().Done():
		writeError(result, http.StatusRequestTimeout, "request canceled while waiting for the write lock")
		return
	}
	fail := func(err error) {
		if errors.Is(err, storage.ErrConflict) {
			writeError(result, http.StatusConflict, "another write owns the lock or the lock expired, reload and retry")
			return
		}
		writeError(result, http.StatusServiceUnavailable, "could not verify the cluster write lock")
	}
	started := false
	err := store.WithLease(r.Context(), key, func(ctx context.Context) error {
		started = true
		check := func() bool {
			if err := store.CheckLease(ctx); err != nil {
				fail(err)
				return false
			}
			return true
		}
		fn(result, r.WithContext(ctx), check)
		return nil
	})
	// If lease acquisition failed, or if lease renewal failed and turned an
	// upstream call into a 502/503 cancellation, surface the lease conflict.
	if err != nil && (!started || (errors.Is(err, storage.ErrConflict) && result.status >= http.StatusInternalServerError)) {
		result.Reset()
		fail(err)
	}
}
