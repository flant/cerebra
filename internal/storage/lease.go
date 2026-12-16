package storage

import (
	"context"
	"crypto/rand"
	"errors"
	"time"
)

type leaseKey struct{}

type lease struct {
	Owner   string    `json:"owner"`
	Expires time.Time `json:"expires"`
}

type heldLease struct {
	store *Store
	key   string
	owner string
}

// WithLease serializes a task across replicas of this cluster. Losing the lease
// cancels the callback context. Use that context for all writes and call
// CheckLease immediately before any external write.
func (s *Store) WithLease(ctx context.Context, key string, fn func(context.Context) error) (err error) {
	m := s.client.Metrics()
	acquired := false
	if m != nil {
		defer func() {
			if !acquired {
				if errors.Is(err, ErrConflict) {
					m.LeaseEvent(key, "conflict")
				} else {
					m.LeaseEvent(key, "acquire_error")
				}
			}
		}()
	}
	if err := s.Ensure(ctx); err != nil {
		return err
	}
	var current lease
	v, err := s.read(ctx, "lock", key, &current)
	condition := createOnly
	switch {
	case errors.Is(err, ErrNotFound):
	case err != nil:
		return err
	case time.Now().Before(current.Expires):
		return ErrConflict
	default:
		condition = v.condition()
	}

	h := heldLease{s, key, rand.Text()}
	if err := h.update(ctx, condition); err != nil {
		return err
	}
	acquired = true
	if m != nil {
		end := m.LeaseAcquired(key)
		defer end()
	}
	task, cancel := context.WithCancelCause(context.WithValue(ctx, leaseKey{}, h))
	done := make(chan struct{})
	go func() {
		defer close(done)
		ticker := time.NewTicker(s.leaseTTL / 3)
		defer ticker.Stop()
		for {
			select {
			case <-task.Done():
				return
			case <-ticker.C:
				if err := h.renew(task); err != nil {
					if task.Err() == nil {
						m.LeaseEvent(key, "renew_error")
					}
					cancel(err)
					return
				}
			}
		}
	}()
	defer func() {
		cancel(nil)
		<-done
		// Expiry also releases the lock on network failure or process exit.
		cleanup, stop := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer stop()
		v, releaseErr := h.verify(cleanup)
		if releaseErr == nil {
			releaseErr = s.write(cleanup, "lock", key, lease{}, v.condition())
		}
		if releaseErr != nil {
			m.LeaseEvent(key, "release_error")
		}
	}()
	err = fn(task)
	if cause := context.Cause(task); cause != nil {
		return cause
	}
	return err
}

func (h heldLease) update(ctx context.Context, condition string) error {
	return h.store.write(ctx, "lock", h.key, lease{h.owner, time.Now().UTC().Add(h.store.leaseTTL)}, condition)
}

func (h heldLease) verify(ctx context.Context) (revision, error) {
	var current lease
	v, err := h.store.read(ctx, "lock", h.key, &current)
	if err != nil {
		return revision{}, err
	}
	if current.Owner != h.owner || !time.Now().Before(current.Expires) {
		return revision{}, ErrConflict
	}
	return v, nil
}

func (h heldLease) renew(ctx context.Context) error {
	v, err := h.verify(ctx)
	if err != nil {
		return err
	}
	return h.update(ctx, v.condition())
}

func (s *Store) CheckLease(ctx context.Context) error {
	if err := context.Cause(ctx); err != nil {
		return err
	}
	h, ok := ctx.Value(leaseKey{}).(heldLease)
	if !ok || h.store != s {
		return ErrConflict
	}
	_, err := h.verify(ctx)
	if err != nil {
		s.client.Metrics().LeaseEvent(h.key, "verify_error")
	}
	return err
}
