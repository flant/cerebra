// Package storage keeps Cerebra's service documents in each configured cluster.
package storage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/flant/cerebra/internal/elastic"
)

var (
	ErrNotFound = errors.New("storage document not found")
	ErrConflict = errors.New("storage conflict")
)

const (
	schemaVersion = 1
	serviceAlias  = ".cerebra"
	createOnly    = "&op_type=create"
)

// Retired generations stay protected even after the last feature using
// service storage is turned off.
func IsProtected(name string) bool {
	if name == serviceAlias {
		return true
	}
	version, ok := strings.CutPrefix(name, serviceAlias+"-v")
	return ok && version != "" && strings.Trim(version, "0123456789") == ""
}

type Store struct {
	client   *elastic.Client
	alias    string
	version  int
	leaseTTL time.Duration
}

func New(client *elastic.Client) *Store {
	return &Store{client: client, alias: serviceAlias, version: schemaVersion, leaseTTL: 90 * time.Second}
}

func (s *Store) index(version int) string {
	return fmt.Sprintf("%s-v%d", s.alias, version)
}

// Each schema has a different opaque payload field. With dynamic:strict an
// older replica cannot write through an alias after another replica upgrades it.
func payload(version int) string {
	return fmt.Sprintf("payload_v%d", version)
}

func (s *Store) do(ctx context.Context, method, path string, body any) (*elastic.Response, error) {
	resp, err := s.client.Do(ctx, method, path, body)
	if err != nil {
		return nil, err
	}
	if resp.Status == http.StatusConflict {
		return nil, ErrConflict
	}
	if !resp.OK() && resp.Status != http.StatusNotFound {
		// Cluster error responses can include private document contents.
		return nil, fmt.Errorf("storage %s %s: HTTP %d", method, path, resp.Status)
	}
	return resp, nil
}

func (s *Store) Get(ctx context.Context, id string, out any) error {
	// A lease has already verified the generation. Standalone reads must
	// also bootstrap storage, including after a cluster was replaced.
	if ctx.Value(leaseKey{}) == nil {
		if err := s.Ensure(ctx); err != nil {
			return err
		}
	}
	_, err := s.read(ctx, "doc", id, out)
	return err
}

func (s *Store) Put(ctx context.Context, id string, value any) error {
	return s.writeDocument(ctx, id, value, "")
}

func (s *Store) Create(ctx context.Context, id string, value any) error {
	return s.writeDocument(ctx, id, value, createOnly)
}

func (s *Store) writeDocument(ctx context.Context, id string, value any, condition string) error {
	var err error
	if ctx.Value(leaseKey{}) != nil {
		err = s.CheckLease(ctx)
	} else {
		err = s.Ensure(ctx)
	}
	if err != nil {
		return err
	}
	return s.write(ctx, "doc", id, value, condition)
}

type revision struct {
	Seq  int64 `json:"_seq_no"`
	Term int64 `json:"_primary_term"`
}

func (v revision) condition() string {
	return fmt.Sprintf("&if_seq_no=%d&if_primary_term=%d", v.Seq, v.Term)
}

func (s *Store) document(kind, id string) string {
	return s.alias + "/_doc/" + url.PathEscape(kind+":"+id)
}

func (s *Store) read(ctx context.Context, kind, id string, out any) (revision, error) {
	resp, err := s.do(ctx, http.MethodGet, s.document(kind, id), nil)
	if err != nil {
		return revision{}, err
	}
	var result struct {
		revision
		Index  string                     `json:"_index"`
		Found  *bool                      `json:"found"`
		Source map[string]json.RawMessage `json:"_source"`
	}
	result.Seq = -1 // A missing sequence number must not become a CAS on revision zero.
	if resp.JSON(&result) != nil || result.Index != s.index(s.version) || result.Found == nil {
		return revision{}, errors.New("missing or incompatible Cerebra storage")
	}
	if resp.Status == http.StatusNotFound && !*result.Found {
		return revision{}, ErrNotFound
	}
	var storedKind string
	data := result.Source[payload(s.version)]
	if !resp.OK() || !*result.Found || result.Term <= 0 || result.Seq < 0 ||
		json.Unmarshal(result.Source["kind"], &storedKind) != nil || storedKind != kind ||
		string(data) == "null" || json.Unmarshal(data, out) != nil {
		return revision{}, errors.New("invalid storage document")
	}
	return result.revision, nil
}

func (s *Store) write(ctx context.Context, kind, id string, value any, condition string) error {
	// Never silently create a concrete index named after a missing alias.
	path := s.document(kind, id) + "?require_alias=true" + condition
	resp, err := s.do(ctx, http.MethodPut, path, map[string]any{"kind": kind, payload(s.version): value})
	if err != nil {
		return err
	}
	var result struct {
		Index  string `json:"_index"`
		Result string `json:"result"`
	}
	if !resp.OK() || resp.JSON(&result) != nil || result.Index != s.index(s.version) ||
		(result.Result != "created" && result.Result != "updated") {
		return errors.New("storage write not acknowledged")
	}
	return nil
}
