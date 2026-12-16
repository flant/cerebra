package storage

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"
)

type object = map[string]any

var writeAlias = object{"is_write_index": true, "is_hidden": true}

// Ensure is repeatable and never adopts an unrelated index. Creation attaches
// the alias in the same request, so racing initializers can re-read the winner.
func (s *Store) Ensure(ctx context.Context) error {
	version, err := s.inspect(ctx)
	if err != nil {
		return err
	}
	if version == 0 {
		if err := s.createIndex(ctx, s.version, true); err != nil {
			if s.checkSchema(ctx) == nil {
				return nil
			}
			return err
		}
		return s.checkSchema(ctx)
	}
	for version < s.version {
		if err := s.migrate(ctx, version); err != nil {
			return err
		}
		version++
	}
	return nil
}

func (s *Store) checkSchema(ctx context.Context) error {
	v, err := s.inspect(ctx)
	if err != nil {
		return err
	}
	if v != s.version {
		return fmt.Errorf("expected storage schema %d, found %d", s.version, v)
	}
	return nil
}

// inspect returns zero only for a missing alias. The schema marker belongs
// to the mapping, not a document that a failed bootstrap could leave absent.
func (s *Store) inspect(ctx context.Context) (int, error) {
	resp, err := s.do(ctx, http.MethodGet, s.alias, nil)
	if err != nil {
		return 0, err
	}
	if resp.Status == http.StatusNotFound {
		return 0, nil
	}
	var indices map[string]struct {
		Aliases map[string]struct {
			Hidden        bool   `json:"is_hidden"`
			Write         bool   `json:"is_write_index"`
			Filter        any    `json:"filter"`
			Routing       string `json:"routing"`
			IndexRouting  string `json:"index_routing"`
			SearchRouting string `json:"search_routing"`
		} `json:"aliases"`
		Settings struct {
			Index struct {
				Hidden          string `json:"hidden"`
				DefaultPipeline string `json:"default_pipeline"`
				FinalPipeline   string `json:"final_pipeline"`
			} `json:"index"`
		} `json:"settings"`
		Mappings struct {
			Meta struct {
				Version int `json:"cerebra_schema"`
			} `json:"_meta"`
			Source struct {
				Enabled *bool `json:"enabled"`
			} `json:"_source"`
			Dynamic    string `json:"dynamic"`
			Properties map[string]struct {
				Type    string `json:"type"`
				Enabled *bool  `json:"enabled"`
			} `json:"properties"`
		} `json:"mappings"`
	}
	if resp.JSON(&indices) != nil || len(indices) != 1 {
		return 0, errors.New("storage alias must point to a single index")
	}
	for name, index := range indices {
		version := index.Mappings.Meta.Version
		if version > s.version {
			return 0, fmt.Errorf("storage schema %d is newer than supported schema %d", version, s.version)
		}
		alias := index.Aliases[s.alias]
		props := index.Mappings.Properties
		value := props[payload(version)]
		source := index.Mappings.Source.Enabled
		dp := index.Settings.Index.DefaultPipeline
		fp := index.Settings.Index.FinalPipeline
		if version > 0 && name == s.index(version) && index.Settings.Index.Hidden == "true" &&
			(dp == "" || dp == "_none") && (fp == "" || fp == "_none") &&
			len(index.Aliases) == 1 && alias.Hidden && alias.Write && alias.Filter == nil &&
			alias.Routing == "" && alias.IndexRouting == "" && alias.SearchRouting == "" &&
			index.Mappings.Dynamic == "strict" && len(props) == 2 && props["kind"].Type == "keyword" &&
			(source == nil || *source) && (value.Type == "" || value.Type == "object") &&
			value.Enabled != nil && !*value.Enabled {
			return version, nil
		}
	}
	return 0, errors.New("unexpected Cerebra storage mapping or alias")
}

func (s *Store) createIndex(ctx context.Context, version int, attach bool) error {
	body := object{
		"settings": object{
			"index.hidden":           true,
			"number_of_shards":       1,
			"auto_expand_replicas":   "0-1",
			"index.default_pipeline": "_none",
			"index.final_pipeline":   "_none",
		},
		"mappings": object{
			"_meta":   object{"cerebra_schema": version},
			"dynamic": "strict",
			"properties": object{
				"kind":           object{"type": "keyword"},
				payload(version): object{"type": "object", "enabled": false},
			},
		},
	}
	if attach {
		body["aliases"] = object{s.alias: writeAlias}
	}
	return s.ack(ctx, http.MethodPut, s.index(version), body)
}

func (s *Store) ack(ctx context.Context, method, path string, body any) error {
	resp, err := s.do(ctx, method, path, body)
	if err != nil {
		return err
	}
	var result struct {
		Acknowledged bool `json:"acknowledged"`
		Errors       bool `json:"errors"`
	}
	if !resp.OK() || resp.JSON(&result) != nil || !result.Acknowledged || result.Errors {
		return fmt.Errorf("storage operation on %s not acknowledged", path)
	}
	return nil
}

// The exclusive creation of the next generation elects a single migrator.
// Never delete or overwrite a pre-existing target, including an interrupted
// migration. Leave it for inspection before the operator retries.
func (s *Store) migrate(ctx context.Context, version int) (err error) {
	old, next := s.index(version), s.index(version+1)
	if err = s.createIndex(ctx, version+1, false); err != nil {
		if current, checkErr := s.inspect(ctx); checkErr == nil && current > version {
			return nil
		}
		return err
	}
	// The blocks API drains in-flight writes. Refresh before reindexing so
	// all successful writes are searchable, even with refresh disabled.
	if err = s.ack(ctx, http.MethodPut, old+"/_block/write", nil); err != nil {
		return err
	}
	defer func() {
		if err == nil {
			return // Keep the retired generation read-only.
		}
		// If the swap timed out it may actually have succeeded.
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
		defer cancel()
		if current, checkErr := s.inspect(cleanup); checkErr == nil && current == version {
			err = errors.Join(err, s.ack(cleanup, http.MethodPut, old+"/_settings", object{"index.blocks.write": false}))
		}
	}()
	resp, err := s.do(ctx, http.MethodPost, old+"/_refresh", nil)
	if err != nil {
		return err
	}
	var refresh struct {
		Shards struct {
			Failed *int `json:"failed"`
		} `json:"_shards"`
	}
	if !resp.OK() || resp.JSON(&refresh) != nil || refresh.Shards.Failed == nil || *refresh.Shards.Failed != 0 {
		return errors.New("storage migration could not refresh all shards")
	}
	// A lease belongs to its original generation and must not survive a swap.
	resp, err = s.do(ctx, http.MethodPost, "_reindex?refresh=true", object{
		"source": object{"index": old, "query": object{"term": object{"kind": "doc"}}},
		"dest":   object{"index": next, "op_type": "create"},
		"script": object{"lang": "painless", "source": "ctx._source[params.to] = ctx._source.remove(params.from)",
			"params": object{"from": payload(version), "to": payload(version + 1)}},
	})
	if err != nil {
		return err
	}
	var copied struct {
		Total    *int64 `json:"total"`
		Created  int64  `json:"created"`
		TimedOut bool   `json:"timed_out"`
		Failures []any  `json:"failures"`
	}
	if !resp.OK() || resp.JSON(&copied) != nil || copied.Total == nil || *copied.Total != copied.Created ||
		copied.TimedOut || len(copied.Failures) > 0 {
		return errors.New("incomplete storage migration")
	}
	if err = s.ack(ctx, http.MethodPost, "_aliases", object{"actions": []object{
		{"remove": object{"index": old, "alias": s.alias, "must_exist": true}},
		{"add": object{"index": next, "alias": s.alias, "is_write_index": true, "is_hidden": true}},
	}}); err != nil {
		return err
	}
	current, err := s.inspect(ctx)
	if err == nil && current != version+1 {
		return errors.New("storage alias did not switch to the next schema")
	}
	return err
}
