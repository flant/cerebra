package storage

import (
	"context"
	"crypto/rand"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/flant/cerebra/internal/config"
	"github.com/flant/cerebra/internal/elastic"
)

// Opt in from inside the dev Compose network. Only this test's randomly
// named physical indices are deleted, never an alias or a wildcard.
func TestComposeStorage(t *testing.T) {
	if os.Getenv("CEREBRA_STORAGE_COMPOSE_TEST") != "1" {
		t.Skip("requires the local Compose network and credentials")
	}
	c, err := elastic.New(config.Host{
		URL: "https://opensearch:9200", CACertFile: "/etc/cerebra/ca/root-ca.pem",
		ClientCertFile: os.Getenv("CEREBRA_STORAGE_CLIENT_CERT"), ClientKeyFile: os.Getenv("CEREBRA_STORAGE_CLIENT_KEY"),
		Auth: &config.HostAuth{Username: os.Getenv("CEREBRA_STORAGE_USER"), Password: os.Getenv("CEREBRA_STORAGE_PASSWORD")},
	})
	if err != nil {
		t.Fatal(err)
	}
	s, replica := New(c), New(c)
	s.alias = ".cerebra-test-" + strings.ToLower(rand.Text())
	replica.alias = s.alias
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancel()
	for _, name := range []string{s.index(1), s.index(2)} {
		t.Cleanup(func() {
			resp, err := c.DeleteIndex(context.Background(), name)
			if err != nil || (!resp.OK() && resp.Status != 404) {
				t.Errorf("failed to remove test index %s: %v", name, err)
			}
		})
	}
	// No explicit setup. First access creates the alias and later access
	// through a newer replica must perform migration automatically.
	const id = "example:latest"
	var read struct{ Hash string }
	if err := s.Get(ctx, id, &read); !errors.Is(err, ErrNotFound) {
		t.Fatalf("absent document: %v", err)
	}
	if err := s.Create(ctx, id, object{"hash": "first"}); err != nil {
		t.Fatal(err)
	}
	if err := replica.Create(ctx, id, object{}); !errors.Is(err, ErrConflict) {
		t.Fatalf("expected create conflict, got %v", err)
	}
	err = s.WithLease(ctx, "update", func(task context.Context) error {
		err := replica.WithLease(ctx, "update", func(context.Context) error {
			t.Fatal("concurrent task acquired lease")
			return nil
		})
		if !errors.Is(err, ErrConflict) {
			t.Fatalf("expected lease conflict, got %v", err)
		}
		return s.Put(task, id, object{"hash": "second", "extra": object{"nested": "value"}})
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := replica.WithLease(ctx, "update", func(task context.Context) error {
		return replica.CheckLease(task)
	}); err != nil {
		t.Fatal(err)
	}
	// Model a crashed owner without waiting 90 seconds or running its cleanup.
	stale := heldLease{s, "interrupted", "stopped-owner"}
	if err := s.write(ctx, "lock", stale.key, lease{stale.owner, time.Now().Add(-time.Minute)}, "&op_type=create"); err != nil {
		t.Fatal(err)
	}
	if err := replica.WithLease(ctx, stale.key, func(task context.Context) error {
		if err := stale.renew(ctx); !errors.Is(err, ErrConflict) {
			t.Fatalf("stale owner renewed another replica's lease: %v", err)
		}
		return replica.CheckLease(task)
	}); err != nil {
		t.Fatal(err)
	}
	replica.version = 2
	if err := replica.Get(ctx, id, &read); err != nil || read.Hash != "second" {
		t.Fatalf("migrated document %v, %v", read, err)
	}
	if err := s.Put(ctx, id, object{}); err == nil {
		t.Fatal("old replica accepted a write after migration")
	}
}
