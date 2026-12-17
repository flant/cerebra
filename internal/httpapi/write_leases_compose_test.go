//go:build compose

package httpapi

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/flant/cerebra/internal/storage"
)

func TestComposeReplicaLeases(t *testing.T) {
	reg := composeRegistry(t)
	client, _ := reg.Get("test")
	owner, index := storage.NewComposeStore(client)
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if r, err := client.DeleteIndex(ctx, index); err != nil || (!r.OK() && r.Status != 404) {
			t.Errorf("cleanup index %s: %v", index, err)
		}
	})

	// A separate store using the same alias must observe the persisted lease.
	replica := *owner
	tryWrite := func(key string, want int) {
		t.Helper()
		w := httptest.NewRecorder()
		r := httptest.NewRequestWithContext(t.Context(), http.MethodPut, "/", nil)
		withWriteLease(w, r, &replica, key, make(chan struct{}, 1), func(w http.ResponseWriter, _ *http.Request, check func() bool) {
			if want == http.StatusConflict {
				t.Error("competing writer entered the critical section")
			}
			if check() {
				w.WriteHeader(http.StatusNoContent)
			}
		})
		if w.Code != want {
			t.Fatalf("write with lease %q: HTTP %d, want %d: %s", key, w.Code, want, w.Body)
		}
	}
	err := owner.WithLease(t.Context(), "first", func(context.Context) error {
		tryWrite("first", http.StatusConflict)
		tryWrite("second", http.StatusNoContent)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	tryWrite("first", http.StatusNoContent)
}
