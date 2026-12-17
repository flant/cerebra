// Package elastic implements a thin HTTP client for the subset of the
// Elasticsearch/OpenSearch REST API that cerebra needs.
package elastic

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync/atomic"
	"time"

	"github.com/flant/cerebra/internal/config"
	"github.com/flant/cerebra/internal/metrics"
)

// Client talks to a single Elasticsearch/OpenSearch cluster over HTTP.
type Client struct {
	metrics           *metrics.Host
	baseURL           string
	limits            config.ResponseLimits
	auth              *config.HostAuth
	http              *http.Client
	snapshotReadSlots chan struct{}
	lastShardCount    atomic.Int64   // capacity hint only, updated after a complete Overview shard listing
	snapCache         *snapshotCache // nil if not enabled; Overview computes coverage inline then
}

func (c *Client) Metrics() *metrics.Host { return c.metrics }

// New builds a Client for the given host configuration.
func New(host config.Host) (*Client, error) {
	timeout, err := host.RequestTimeout()
	if err != nil {
		return nil, fmt.Errorf("host %q: %w", host.Name, err)
	}
	limits, err := host.ResponseLimits.WithDefaults()
	if err != nil {
		return nil, fmt.Errorf("response limits: %w", err)
	}
	transport := &http.Transport{
		// Keep the connections opened by an overview poll for the next poll.
		MaxIdleConnsPerHost: 16,
		IdleConnTimeout:     90 * time.Second,
	}
	transport.TLSClientConfig, err = backendTLSConfig(host)
	if err != nil {
		return nil, err
	}

	return &Client{
		limits:            limits,
		baseURL:           strings.TrimRight(host.URL, "/"),
		auth:              host.Auth,
		snapshotReadSlots: make(chan struct{}, snapshotReadConcurrency),
		http: &http.Client{
			Timeout:   timeout,
			Transport: transport,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}, nil
}

func backendTLSConfig(host config.Host) (*tls.Config, error) {
	if !host.SkipTLSVerify && host.CACertFile == "" && host.ClientCertFile == "" && host.ClientKeyFile == "" {
		return nil, nil
	}
	cfg := &tls.Config{InsecureSkipVerify: host.SkipTLSVerify} //nolint:gosec // opt-in via config
	if !host.SkipTLSVerify && host.CACertFile != "" {
		pool, err := loadCAPool(host.CACertFile)
		if err != nil {
			return nil, fmt.Errorf("loading caCertFile for host %q: %w", host.Name, err)
		}
		cfg.RootCAs = pool
	}
	if host.ClientCertFile != "" || host.ClientKeyFile != "" {
		cert, err := tls.LoadX509KeyPair(host.ClientCertFile, host.ClientKeyFile)
		if err != nil {
			return nil, fmt.Errorf("loading clientCertFile and clientKeyFile for host %q: %w", host.Name, err)
		}
		cfg.Certificates = []tls.Certificate{cert}
	}
	return cfg, nil
}

// loadCAPool augments the system cert pool with CA certs from caCertFile.
func loadCAPool(caCertFile string) (*x509.CertPool, error) {
	pool, err := x509.SystemCertPool()
	if err != nil || pool == nil {
		pool = x509.NewCertPool()
	}

	data, err := os.ReadFile(caCertFile)
	if err != nil {
		return nil, fmt.Errorf("reading %q: %w", caCertFile, err)
	}
	if !pool.AppendCertsFromPEM(data) {
		return nil, fmt.Errorf("%q contains no valid PEM certificates", caCertFile)
	}

	return pool, nil
}

// Response wraps a raw cluster response.
type Response struct {
	Status int
	Body   []byte
}

// JSON unmarshals the response body into v.
func (r *Response) JSON(v any) error {
	return json.Unmarshal(r.Body, v)
}

// ErrorMessage extracts readable text from an error response; falls back to raw body.
func (r *Response) ErrorMessage() string {
	var payload struct {
		Error struct {
			Reason string `json:"reason"`
			Type   string `json:"type"`
		} `json:"error"`
	}
	if err := r.JSON(&payload); err != nil || payload.Error.Reason == "" {
		return string(r.Body)
	}
	if payload.Error.Type == "" {
		return payload.Error.Reason
	}
	return payload.Error.Type + ": " + payload.Error.Reason
}

// OK reports whether the response status indicates success.
func (r *Response) OK() bool {
	return r.Status >= 200 && r.Status < 300
}

// Do issues an HTTP request against the cluster with an optional JSON body.
func (c *Client) Do(ctx context.Context, method, path string, body any) (*Response, error) {
	var data []byte
	status, err := c.readResponse(ctx, method, path, body, func(_ int, r io.Reader) error {
		var err error
		data, err = io.ReadAll(r)
		return err
	})
	if err != nil {
		return nil, err
	}
	return &Response{Status: status, Body: data}, nil
}

var ErrResponseTooLarge = errors.New("cluster response exceeds configured limit")

var errClusterAuth = errors.New("cluster rejected Cerebra service credentials")

func upstreamResult(status int, err error) string {
	switch {
	case err == nil || status >= 400:
		return metrics.StatusClass(status)
	case errors.Is(err, errClusterAuth):
		return "4xx"
	case errors.Is(err, context.DeadlineExceeded):
		return "timeout"
	case errors.Is(err, context.Canceled):
		return "canceled"
	case errors.Is(err, ErrResponseTooLarge):
		return "oversized"
	default:
		return "error"
	}
}

// Keep path parameters and arbitrary backend routes out of labels.
func operationFamily(path string) string {
	root, _, _ := strings.Cut(strings.TrimLeft(path, "/"), "?")
	root, _, _ = strings.Cut(root, "/")
	switch {
	case root == "_cat" || root == "_nodes" || root == "_cluster" || root == "_snapshot" ||
		root == "_alias" || root == "_index_template" || root == "_component_template":
		return root
	case root == ".cerebra" || strings.HasPrefix(root, ".cerebra-v"):
		return "storage"
	default:
		return "other"
	}
}

func (c *Client) responseLimit(path string) int64 {
	route, _, _ := strings.Cut(strings.TrimLeft(path, "/"), "?")
	switch {
	case route == "_cat/shards" || strings.HasPrefix(route, "_cat/shards/"):
		return c.limits.ShardsMiB << 20
	case route == "_snapshot" || strings.HasPrefix(route, "_snapshot/"):
		return c.limits.SnapshotsMiB << 20
	default:
		return c.limits.DefaultMiB << 20
	}
}

// Enforce the limit on the decoded body too. Compressed and chunked
// responses may have no useful Content-Length.
func (c *Client) readResponse(ctx context.Context, method, path string, body any, consume func(int, io.Reader) error) (status int, err error) {
	if c.metrics != nil {
		start := time.Now()
		c.metrics.StartUpstream()
		defer func() { c.metrics.FinishUpstream(start, operationFamily(path), upstreamResult(status, err)) }()
	}
	var reader io.Reader
	if body != nil {
		switch v := body.(type) {
		case string:
			reader = strings.NewReader(v)
		case []byte:
			reader = bytes.NewReader(v)
		default:
			data, err := json.Marshal(body)
			if err != nil {
				return 0, fmt.Errorf("marshaling request body: %w", err)
			}
			reader = bytes.NewReader(data)
		}
	}

	url := c.baseURL + "/" + strings.TrimLeft(path, "/")
	req, err := http.NewRequestWithContext(ctx, method, url, reader)
	if err != nil {
		return 0, fmt.Errorf("building request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	if c.auth != nil {
		req.SetBasicAuth(c.auth.Username, c.auth.Password)
	}

	resp, err := c.http.Do(req)
	if err != nil {
		return 0, fmt.Errorf("requesting %s %s: %w", method, path, err)
	}
	defer resp.Body.Close()
	// Only the Cerebra gate may return 401 to the SPA. A rejected cluster
	// account must not redirect a signed-in user and discard their draft.
	if resp.StatusCode == http.StatusUnauthorized {
		return 0, errClusterAuth
	}

	limit := c.responseLimit(path)
	tooLarge := func() error {
		return fmt.Errorf("%w (%d MiB) for %s", ErrResponseTooLarge, limit>>20, strings.SplitN(path, "?", 2)[0])
	}
	if resp.ContentLength > limit {
		return 0, tooLarge()
	}
	readerLimit := &io.LimitedReader{R: resp.Body, N: limit + 1}
	err = consume(resp.StatusCode, readerLimit)
	if readerLimit.N == 0 {
		return 0, tooLarge()
	}
	if err != nil {
		return resp.StatusCode, fmt.Errorf("reading response body: %w", err)
	}
	return resp.StatusCode, nil
}

func (c *Client) Get(ctx context.Context, path string) (*Response, error) {
	return c.Do(ctx, http.MethodGet, path, nil)
}

func (c *Client) ClusterHealth(ctx context.Context) (*Response, error) {
	return c.Get(ctx, "_cluster/health")
}

// CatIndices calls GET _cat/indices with expand_wildcards=all for hidden indices.
func (c *Client) CatIndices(ctx context.Context) (*Response, error) {
	return c.Get(ctx, "_cat/indices?format=json&bytes=b&expand_wildcards=all&h=health,status,index,pri,rep,docs.count,docs.deleted,store.size")
}

func (c *Client) CatIndexNames(ctx context.Context) (*Response, error) {
	return c.Get(ctx, "_cat/indices?format=json&expand_wildcards=all&h=index")
}

// CatNodes requests bytes so heap sizes parse as integers.
func (c *Client) CatNodes(ctx context.Context) (*Response, error) {
	return c.Get(ctx, "_cat/nodes?format=json&bytes=b&h=id,name,ip,node.role,master,heap.percent,heap.current,heap.max,ram.percent,cpu,load_1m,disk.used_percent,disk.avail,disk.total,uptime,version")
}

func (c *Client) NodesOS(ctx context.Context) (*Response, error) {
	return c.Get(ctx, "_nodes/os?filter_path=nodes.*.name,nodes.*.os.available_processors,nodes.*.os.allocated_processors")
}

func (c *Client) NodesOSStats(ctx context.Context) (*Response, error) {
	return c.Get(ctx, "_nodes/stats/os?filter_path=nodes.*.name,nodes.*.os.mem.total_in_bytes")
}

func (c *Client) NodesAttributes(ctx context.Context) (*Response, error) {
	return c.Get(ctx, "_nodes?filter_path=nodes.*.name,nodes.*.attributes")
}

func (c *Client) NodeRoles(ctx context.Context) (*Response, error) {
	return c.Get(ctx, "_nodes?filter_path=nodes.*.name,nodes.*.roles")
}

// CatThreadPool must fetch all nodes because _cat/thread_pool lacks a node filter.
func (c *Client) CatThreadPool(ctx context.Context) (*Response, error) {
	return c.Get(ctx, "_cat/thread_pool?format=json&h=node_name,name,active,queue,rejected,completed,largest,size")
}

// NodesMemoryStats calls GET _nodes/stats/jvm,breaker for JVM pool and
// circuit breaker detail (tripped breaker is a common "data too large" cause).
func (c *Client) NodesMemoryStats(ctx context.Context) (*Response, error) {
	return c.Get(ctx, "_nodes/stats/jvm,breaker?filter_path=nodes.*.name,nodes.*.jvm.mem.pools,nodes.*.breakers")
}

// CatAllShardsForRecovery calls GET _cat/shards cluster-wide with just the
// columns needed to find primaries with no live copy anywhere.
func (c *Client) CatAllShardsForRecovery(ctx context.Context) (*Response, error) {
	return c.Get(ctx, "_cat/shards?format=json&h=index,shard,prirep,state,unassigned.reason")
}

// CatShardDetail uses h=* because _cat returns only eight columns by default.
func (c *Client) CatShardDetail(ctx context.Context, index string) (*Response, error) {
	return c.Get(ctx, "_cat/shards/"+url.PathEscape(index)+"?format=json&bytes=b&h=*")
}

// IndexStatsByShard includes nested statistics that _cat/shards flattens away.
func (c *Client) IndexStatsByShard(ctx context.Context, index string) (*Response, error) {
	return c.Get(ctx, url.PathEscape(index)+"/_stats?level=shards")
}

// ClusterAllocationExplain calls POST _cluster/allocation/explain for one
// shard copy - the decider-by-decider detail behind a bare unassigned.reason.
func (c *Client) ClusterAllocationExplain(ctx context.Context, index string, shard int, primary bool) (*Response, error) {
	body := map[string]any{
		"index":   index,
		"shard":   shard,
		"primary": primary,
	}
	return c.Do(ctx, http.MethodPost, "_cluster/allocation/explain", body)
}

func (c *Client) reroute(ctx context.Context, commands ...map[string]any) (*Response, error) {
	return c.Do(ctx, http.MethodPost, "_cluster/reroute", map[string]any{"commands": commands})
}

func (c *Client) CancelShardAllocation(ctx context.Context, index string, shard int, node string, allowPrimary bool) (*Response, error) {
	return c.reroute(ctx, map[string]any{"cancel": map[string]any{
		"index":         index,
		"shard":         shard,
		"node":          node,
		"allow_primary": allowPrimary,
	}})
}

const recoveryQuery = "?format=json&active_only=true&bytes=b&h="
const restoreProgressQuery = recoveryQuery + "index,shard,type,stage,bytes_recovered,bytes_total,bytes_percent"

// CatRecovery requests all columns for the raw shard details.
func (c *Client) CatRecovery(ctx context.Context, index string) (*Response, error) {
	return c.Get(ctx, "_cat/recovery/"+url.PathEscape(index)+recoveryQuery+"*")
}

func (c *Client) CatRecoveryFor(ctx context.Context, indices []string) (*Response, error) {
	return c.Get(ctx, "_cat/recovery/"+url.PathEscape(strings.Join(indices, ","))+restoreProgressQuery)
}

// Discovery needs only the target and recovery type, even on large clusters.
func (c *Client) CatRecoveryAll(ctx context.Context) (*Response, error) {
	return c.Get(ctx, "_cat/recovery?format=json&active_only=true&h=index,type")
}

func (c *Client) IndexAliases(ctx context.Context) (*Response, error) {
	return c.Get(ctx, "_alias")
}

func (c *Client) CloseIndex(ctx context.Context, index string) (*Response, error) {
	return c.Do(ctx, http.MethodPost, url.PathEscape(index)+"/_close", nil)
}

func (c *Client) OpenIndex(ctx context.Context, index string) (*Response, error) {
	return c.Do(ctx, http.MethodPost, url.PathEscape(index)+"/_open", nil)
}

func (c *Client) DeleteIndex(ctx context.Context, index string) (*Response, error) {
	return c.Do(ctx, http.MethodDelete, url.PathEscape(index), nil)
}

func (c *Client) RefreshIndex(ctx context.Context, index string) (*Response, error) {
	return c.Do(ctx, http.MethodPost, url.PathEscape(index)+"/_refresh", nil)
}

func (c *Client) FlushIndex(ctx context.Context, index string) (*Response, error) {
	return c.Do(ctx, http.MethodPost, url.PathEscape(index)+"/_flush", nil)
}

func (c *Client) ForceMerge(ctx context.Context, index string) (*Response, error) {
	return c.Do(ctx, http.MethodPost, url.PathEscape(index)+"/_forcemerge", nil)
}

func (c *Client) ClearCache(ctx context.Context, index string) (*Response, error) {
	return c.Do(ctx, http.MethodPost, url.PathEscape(index)+"/_cache/clear", nil)
}

func (c *Client) getSettings(ctx context.Context, path string, includeDefaults bool) (*Response, error) {
	path += "?flat_settings=true"
	if includeDefaults {
		path += "&include_defaults=true"
	}
	return c.Get(ctx, path)
}

func (c *Client) GetIndexSettings(ctx context.Context, index string, includeDefaults bool) (*Response, error) {
	return c.getSettings(ctx, url.PathEscape(index)+"/_settings", includeDefaults)
}

const IndexTierPreferenceSetting = "index.routing.allocation.include._tier_preference"

func (c *Client) IndexTierPreferences(ctx context.Context, index string) (*Response, error) {
	if index == "" {
		index = "_all"
	}
	path := url.PathEscape(index) + "/_settings/" + IndexTierPreferenceSetting + "?flat_settings=true&expand_wildcards=all"
	return c.Get(ctx, path)
}

func (c *Client) UpdateIndexSettings(ctx context.Context, index string, settings map[string]any) (*Response, error) {
	return c.Do(ctx, http.MethodPut, url.PathEscape(index)+"/_settings", settings)
}

func (c *Client) RelocateShard(ctx context.Context, index string, shard int, from, to string) (*Response, error) {
	return c.reroute(ctx, map[string]any{"move": map[string]any{
		"index":     index,
		"shard":     shard,
		"from_node": from,
		"to_node":   to,
	}})
}

type EmptyPrimaryTarget struct {
	Index string
	Shard int
	Node  string
}

// AllocateEmptyPrimaries batches targets so either all allocations queue or none do.
func (c *Client) AllocateEmptyPrimaries(ctx context.Context, targets []EmptyPrimaryTarget) (*Response, error) {
	commands := make([]map[string]any, len(targets))
	for i, t := range targets {
		commands[i] = map[string]any{
			"allocate_empty_primary": map[string]any{
				"index":            t.Index,
				"shard":            t.Shard,
				"node":             t.Node,
				"accept_data_loss": true,
			},
		}
	}
	return c.reroute(ctx, commands...)
}

// RetryFailedAllocation resets the retry counter cluster-wide.
func (c *Client) RetryFailedAllocation(ctx context.Context) (*Response, error) {
	return c.Do(ctx, http.MethodPost, "_cluster/reroute?retry_failed=true", nil)
}

func (c *Client) GetClusterSettings(ctx context.Context, includeDefaults bool) (*Response, error) {
	return c.getSettings(ctx, "_cluster/settings", includeDefaults)
}

// UpdateClusterSettings calls PUT _cluster/settings with the given body,
// which should have "persistent" and/or "transient" keys.
func (c *Client) UpdateClusterSettings(ctx context.Context, body map[string]any) (*Response, error) {
	return c.Do(ctx, http.MethodPut, "_cluster/settings", body)
}

func (c *Client) SnapshotRepositories(ctx context.Context) (*Response, error) {
	return c.Get(ctx, "_snapshot")
}

// Snapshots calls GET _snapshot/<repo>/_all. ignore_unavailable keeps one
// corrupt snapshot from failing the whole listing.
func (c *Client) Snapshots(ctx context.Context, repo string) (*Response, error) {
	return c.Get(ctx, "_snapshot/"+url.PathEscape(repo)+"/_all?ignore_unavailable=true")
}

func snapshotPath(repo, snapshot string) string {
	return "_snapshot/" + url.PathEscape(repo) + "/" + url.PathEscape(snapshot)
}

func (c *Client) SnapshotStatus(ctx context.Context, repo, snapshot string) (*Response, error) {
	return c.Get(ctx, snapshotPath(repo, snapshot)+"/_status")
}

// ActiveSnapshotStatus avoids polling every snapshot separately.
func (c *Client) ActiveSnapshotStatus(ctx context.Context) (*Response, error) {
	return c.Get(ctx, "_snapshot/_status")
}

// CreateSnapshot returns on acceptance because the HTTP timeout is 30 seconds.
func (c *Client) CreateSnapshot(ctx context.Context, repo, snapshot string, body map[string]any) (*Response, error) {
	return c.Do(ctx, http.MethodPut, snapshotPath(repo, snapshot), body)
}

func (c *Client) DeleteSnapshot(ctx context.Context, repo, snapshot string) (*Response, error) {
	return c.Do(ctx, http.MethodDelete, snapshotPath(repo, snapshot), nil)
}

// RestoreSnapshot returns on acceptance. Progress is available via _cat/recovery.
func (c *Client) RestoreSnapshot(ctx context.Context, repo, snapshot string, body map[string]any) (*Response, error) {
	return c.Do(ctx, http.MethodPost, snapshotPath(repo, snapshot)+"/_restore", body)
}

// UpdateSnapshotRepository replaces all settings. ES has no partial update.
func (c *Client) UpdateSnapshotRepository(ctx context.Context, repo string, body map[string]any) (*Response, error) {
	return c.Do(ctx, http.MethodPut, "_snapshot/"+url.PathEscape(repo), body)
}

func (c *Client) AddAlias(ctx context.Context, indices []string, alias string) (*Response, error) {
	actions := make([]map[string]any, len(indices))
	for i, index := range indices {
		actions[i] = map[string]any{"add": map[string]any{"index": index, "alias": alias}}
	}
	return c.Do(ctx, http.MethodPost, "_aliases", map[string]any{"actions": actions})
}

func (c *Client) IndexTemplates(ctx context.Context) (*Response, error) {
	return c.Get(ctx, "_index_template")
}

func (c *Client) IndexTemplate(ctx context.Context, name string) (*Response, error) {
	return c.Get(ctx, "_index_template/"+url.PathEscape(name))
}

func (c *Client) putTemplate(ctx context.Context, path string, body map[string]any, create bool) (*Response, error) {
	if create {
		path += "?create=true"
	}
	return c.Do(ctx, http.MethodPut, path, body)
}

func (c *Client) PutIndexTemplate(ctx context.Context, name string, body map[string]any, create bool) (*Response, error) {
	return c.putTemplate(ctx, "_index_template/"+url.PathEscape(name), body, create)
}

func (c *Client) DeleteIndexTemplate(ctx context.Context, name string) (*Response, error) {
	return c.Do(ctx, http.MethodDelete, "_index_template/"+url.PathEscape(name), nil)
}

// SimulateIndexTemplate previews the merged settings, mappings and aliases.
func (c *Client) SimulateIndexTemplate(ctx context.Context, name string, body map[string]any) (*Response, error) {
	return c.Do(ctx, http.MethodPost, "_index_template/_simulate/"+url.PathEscape(name), body)
}

func (c *Client) ComponentTemplates(ctx context.Context) (*Response, error) {
	return c.Get(ctx, "_component_template")
}

func (c *Client) ComponentTemplate(ctx context.Context, name string) (*Response, error) {
	return c.Get(ctx, "_component_template/"+url.PathEscape(name))
}

func (c *Client) PutComponentTemplate(ctx context.Context, name string, body map[string]any, create bool) (*Response, error) {
	return c.putTemplate(ctx, "_component_template/"+url.PathEscape(name), body, create)
}

// DeleteComponentTemplate fails with 400 while an index template still references it.
func (c *Client) DeleteComponentTemplate(ctx context.Context, name string) (*Response, error) {
	return c.Do(ctx, http.MethodDelete, "_component_template/"+url.PathEscape(name), nil)
}
