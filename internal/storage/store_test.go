package storage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/flant/cerebra/internal/config"
	"github.com/flant/cerebra/internal/elastic"
)

func testStore(t *testing.T, handler http.HandlerFunc) *Store {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	client, err := elastic.New(config.Host{URL: server.URL})
	if err != nil {
		t.Fatal(err)
	}
	return New(client)
}

const active = `{".cerebra-v1":{
 "aliases":{".cerebra":{"is_write_index":true,"is_hidden":true}},
 "settings":{"index":{"hidden":"true"}},
 "mappings":{"_meta":{"cerebra_schema":1},"dynamic":"strict",
 "properties":{"kind":{"type":"keyword"},"payload_v1":{"enabled":false}}}
}}`

func TestProtectedNames(t *testing.T) {
	for name, want := range map[string]bool{
		".cerebra": true, ".cerebra-v1": true, ".cerebra-v21": true,
		".cerebra-test": false, ".cerebra-v": false, ".cerebra-v1-prod": false, ".private": false,
	} {
		if IsProtected(name) != want {
			t.Errorf("wrong protection for %q", name)
		}
	}
}

func TestStorageGuards(t *testing.T) {
	for _, tc := range []struct {
		name, metadata string
		code, version  int
	}{
		{"permission denied", "{}", 403, 1},
		{"concrete index", `{".cerebra":{"aliases":{}}}`, 200, 1},
		{"multiple targets", `{".cerebra-v1":{},".cerebra-v2":{}}`, 200, 1},
		{"non-write alias", strings.Replace(active, `"is_write_index":true`, `"is_write_index":false`, 1), 200, 1},
		{"filtered alias", strings.Replace(active, `"is_hidden":true`, `"is_hidden":true,"filter":{}`, 1), 200, 1},
		{"disabled source", strings.Replace(active, `"_meta":`, `"_source":{"enabled":false},"_meta":`, 1), 200, 1},
		{"hijacked default pipeline", strings.Replace(active, `"hidden":"true"`, `"hidden":"true","default_pipeline":"evil"`, 1), 200, 1},
		{"hijacked final pipeline", strings.Replace(active, `"hidden":"true"`, `"hidden":"true","final_pipeline":"evil"`, 1), 200, 1},
		{"dynamic payload", strings.Replace(active, `"enabled":false`, `"enabled":true`, 1), 200, 1},
		{"newer version", `{".cerebra-v2":{"mappings":{"_meta":{"cerebra_schema":2}}}}`, 200, 1},
		{"malformed", "{", 200, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := testStore(t, func(w http.ResponseWriter, r *http.Request) {
				if r.Method != "GET" || r.URL.Path != "/.cerebra" {
					t.Errorf("unexpected request %s %s", r.Method, r.URL)
				}
				w.WriteHeader(tc.code)
				fmt.Fprint(w, tc.metadata)
			})
			s.version = tc.version

			if s.Ensure(t.Context()) == nil || s.Put(t.Context(), "id", object{}) == nil {
				t.Fatal("expected storage rejection")
			}
		})
	}
}

func TestDocumentGuards(t *testing.T) {
	const valid = `{"_index":".cerebra-v1","found":true,"_source":{"kind":"doc","payload_v1":{"state":"ok"}},"_seq_no":0,"_primary_term":1}`
	for _, tc := range []struct {
		name, body string
		status     int
	}{
		{"missing alias", `{"error":"index_not_found_exception"}`, 404},
		{"new generation", strings.Replace(valid, ".cerebra-v1", ".cerebra-v2", 1), 200},
		{"missing revision", strings.Replace(valid, `"_seq_no":0,`, "", 1), 200},
		{"wrong kind", strings.Replace(valid, `"doc"`, `"lock"`, 1), 200},
		{"empty payload", strings.Replace(valid, `{"state":"ok"}`, "null", 1), 200},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := testStore(t, func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/.cerebra" {
					fmt.Fprint(w, active)
					return
				}
				w.WriteHeader(tc.status)
				fmt.Fprint(w, tc.body)
			})
			var data object
			if err := s.Get(t.Context(), "latest", &data); err == nil || errors.Is(err, ErrNotFound) {
				t.Fatalf("malformed response treated as valid or absent: %v", err)
			}
		})
	}
}

func TestBootstrapRace(t *testing.T) {
	created := false
	s := testStore(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /.cerebra":
			if !created {
				w.WriteHeader(404)
				return
			}
			fmt.Fprint(w, active)
		case "PUT /.cerebra-v1":
			created = true
			w.WriteHeader(400) // Another pod created the generation first.
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL)
		}
	})
	if err := s.Ensure(t.Context()); err != nil {
		t.Fatal(err)
	}
}

func TestMigrationRejectsPartialCopy(t *testing.T) {
	restored := make(chan struct{}, 1)
	s := testStore(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /.cerebra":
			fmt.Fprint(w, active)
			return
		case "PUT /.cerebra-v2", "PUT /.cerebra-v1/_block/write":
		case "POST /.cerebra-v1/_refresh":
			fmt.Fprint(w, `{"_shards":{"failed":0}}`)
			return
		case "POST /_reindex":
			fmt.Fprint(w, `{"total":2,"created":1,"failures":[{}]}`)
			return
		case "PUT /.cerebra-v1/_settings":
			var settings map[string]bool
			if json.NewDecoder(r.Body).Decode(&settings) != nil || settings["index.blocks.write"] {
				t.Error("did not remove write block")
			}
			restored <- struct{}{}
		default:
			t.Errorf("unexpected operation during failed migration %s %s", r.Method, r.URL)
		}
		fmt.Fprint(w, `{"acknowledged":true}`)
	})
	s.version = 2
	if err := s.Ensure(t.Context()); err == nil || len(restored) == 0 {
		t.Fatalf("migration failed to keep previous generation writable: %v", err)
	}
}

func TestLeaseRenewalAndLoss(t *testing.T) {
	var mu sync.Mutex
	var version int
	var current lease
	renewed := make(chan struct{})
	s := testStore(t, func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		switch r.Method + " " + r.URL.Path {
		case "GET /.cerebra":
			fmt.Fprint(w, active)
		case "GET /.cerebra/_doc/lock:sync":
			if version == 0 {
				w.WriteHeader(404)
				fmt.Fprint(w, `{"_index":".cerebra-v1","found":false}`)
				return
			}
			_ = json.NewEncoder(w).Encode(object{"_index": ".cerebra-v1", "found": true, "_source": object{"kind": "lock", "payload_v1": current}, "_seq_no": version, "_primary_term": 1})
		case "PUT /.cerebra/_doc/lock:sync":
			params := r.URL.Query()
			if params.Get("require_alias") != "true" || (version == 0 && params.Get("op_type") != "create") ||
				(version > 0 && (params.Get("if_seq_no") != strconv.Itoa(version) || params.Get("if_primary_term") != "1")) {
				t.Errorf("missing condition: %s", r.URL)
			}
			var in struct {
				Lease lease `json:"payload_v1"`
			}
			if json.NewDecoder(r.Body).Decode(&in) != nil {
				t.Error("invalid lease document")
			}
			if version == 1 {
				if !in.Lease.Expires.After(current.Expires) || in.Lease.Owner != current.Owner {
					t.Error("renewal changed owner or did not extend expiry")
				}
				close(renewed)
			}
			current = in.Lease
			version++
			fmt.Fprint(w, `{"_index":".cerebra-v1","result":"updated"}`)
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL)
		}
	})
	s.leaseTTL = 300 * time.Millisecond
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	err := s.WithLease(ctx, "sync", func(task context.Context) error {
		select {
		case <-renewed:
		case <-task.Done():
			return task.Err()
		}
		mu.Lock()
		current.Owner = "another-replica"
		version++
		mu.Unlock()
		if err := s.Put(task, "blocked", object{}); !errors.Is(err, ErrConflict) {
			t.Fatalf("expected stale owner rejection, got %v", err)
		}
		<-task.Done()
		return nil
	})
	mu.Lock()
	defer mu.Unlock()
	if !errors.Is(err, ErrConflict) || current.Owner != "another-replica" {
		t.Errorf("unexpected lease loss result: %v, owner=%q", err, current.Owner)
	}
}

func TestMigrationRaceReusesWinner(t *testing.T) {
	const v2 = `{".cerebra-v2":{
		"aliases":{".cerebra":{"is_write_index":true,"is_hidden":true}},
		"settings":{"index":{"hidden":"true","default_pipeline":"_none","final_pipeline":"_none"}},
		"mappings":{"_meta":{"cerebra_schema":2},"dynamic":"strict",
		"properties":{"kind":{"type":"keyword"},"payload_v2":{"enabled":false}}}
	}}`
	migrated := false
	s := testStore(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /.cerebra":
			if !migrated {
				fmt.Fprint(w, active)
				return
			}
			fmt.Fprint(w, v2)
		case "PUT /.cerebra-v2":
			migrated = true
			w.WriteHeader(http.StatusBadRequest)
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL)
		}
	})
	s.version = 2
	if err := s.Ensure(t.Context()); err != nil {
		t.Fatalf("concurrent migration failed instead of accepting winner: %v", err)
	}
}
