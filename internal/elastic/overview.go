package elastic

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/flant/cerebra/internal/models"
)

type catIndexRow struct {
	Health      string `json:"health"`
	Status      string `json:"status"`
	Index       string `json:"index"`
	Pri         string `json:"pri"`
	Rep         string `json:"rep"`
	DocsCount   string `json:"docs.count"`
	DocsDeleted string `json:"docs.deleted"`
	StoreSize   string `json:"store.size"`
}

type catNodeRow struct {
	ID              string `json:"id"`
	Name            string `json:"name"`
	IP              string `json:"ip"`
	NodeRole        string `json:"node.role"`
	Master          string `json:"master"`
	HeapPercent     string `json:"heap.percent"`
	HeapCurrent     string `json:"heap.current"`
	HeapMax         string `json:"heap.max"`
	RAMPercent      string `json:"ram.percent"`
	CPU             string `json:"cpu"`
	Load1m          string `json:"load_1m"`
	DiskUsedPercent string `json:"disk.used_percent"`
	DiskAvail       string `json:"disk.avail"`
	DiskTotal       string `json:"disk.total"`
	Uptime          string `json:"uptime"` // pre-formatted by _cat (no raw-value switch)
	Version         string `json:"version"`
}

type catShardRow struct {
	Index  string `json:"index"`
	Shard  string `json:"shard"`
	Prirep string `json:"prirep"`
	State  string `json:"state"`
	Node   string `json:"node"`
	Store  string `json:"store"`
}

type clusterHealthResp struct {
	ClusterName              string  `json:"cluster_name"`
	Status                   string  `json:"status"`
	NumberOfNodes            int     `json:"number_of_nodes"`
	NumberOfDataNodes        int     `json:"number_of_data_nodes"`
	ActivePrimaryShards      int     `json:"active_primary_shards"`
	ActiveShards             int     `json:"active_shards"`
	RelocatingShards         int     `json:"relocating_shards"`
	InitializingShards       int     `json:"initializing_shards"`
	UnassignedShards         int     `json:"unassigned_shards"`
	ActiveShardsPercentAsNum float64 `json:"active_shards_percent_as_number"`
}

// atoi parses _cat numeric columns; empty strings are ok, return 0.
func atoi(s string) (int, bool) {
	if s == "" {
		return 0, true
	}
	v, err := strconv.Atoi(s)
	return v, err == nil
}

func atoi64(s string) (int64, bool) {
	if s == "" {
		return 0, true
	}
	v, err := strconv.ParseInt(s, 10, 64)
	return v, err == nil
}

func atof(s string) (float64, bool) {
	if s == "" {
		return 0, true
	}
	v, err := strconv.ParseFloat(s, 64)
	return v, err == nil
}

// Atoi and Atoi64 are atoi/atoi64 for callers outside this package, so every
// _cat number is parsed the one way: empty is a real absence, not a failure.
func Atoi(s string) (int, bool)     { return atoi(s) }
func Atoi64(s string) (int64, bool) { return atoi64(s) }

// unparsedFields tracks field names that failed to parse.
type unparsedFields []string

func (u *unparsedFields) add(ok bool, field string) {
	if !ok {
		*u = append(*u, field)
	}
}

// Add records field as unparsed when ok is false, for callers outside this
// package; see models.IndexSummary.Unparsed for what the name is used for.
func (u *unparsedFields) Add(ok bool, field string) { u.add(ok, field) }

// UnparsedFields collects the JSON names of fields whose non-empty _cat value
// didn't parse, so a handler can report them instead of serving a fake 0.
type UnparsedFields = unparsedFields

func parseField[T int | int64 | float64](u *unparsedFields, field, raw string, parse func(string) (T, bool)) T {
	value, ok := parse(raw)
	u.add(ok, field)
	return value
}

func splitRelocatingNode(node string) (current, relocatingTo string) {
	src, dst, found := strings.Cut(node, " -> ")
	if !found {
		return node, ""
	}
	current = strings.TrimSpace(src)
	// "<ip> <node id> <name>" - split into 3 so a name with spaces survives.
	dst = strings.TrimSpace(dst)
	fields := strings.SplitN(dst, " ", 3)
	if len(fields) == 3 {
		relocatingTo = strings.TrimSpace(fields[2])
	} else {
		relocatingTo = dst
	}
	return current, relocatingTo
}

// Absolute byte thresholds have no single percentage across different disk sizes.
const (
	defaultDiskWatermarkLowPercent  = 85.0
	defaultDiskWatermarkHighPercent = 90.0
)

func settingToString(v any) string {
	s, _ := v.(string)
	return s
}

// parseWatermarkPercent accepts explicit percentages and fractional ratios.
func parseWatermarkPercent(raw string, fallback float64) float64 {
	number, percent := strings.CutSuffix(strings.TrimSpace(raw), "%")
	value, err := strconv.ParseFloat(strings.TrimSpace(number), 64)
	if err != nil {
		return fallback
	}
	if percent {
		return value
	}
	if value <= 1 {
		return value * 100
	}
	return fallback
}

func (c *Client) ListRepositoryNames(ctx context.Context) ([]string, error) {
	resp, err := c.snapshotRead(ctx, func() (*Response, error) { return c.SnapshotRepositories(ctx) })
	if err != nil {
		return nil, err
	}
	if !resp.OK() {
		return nil, fmt.Errorf("listing snapshot repositories: HTTP %d", resp.Status)
	}
	var repos map[string]struct {
		Type string `json:"type"`
	}
	if err := resp.JSON(&repos); err != nil {
		return nil, err
	}
	names := make([]string, 0, len(repos))
	for name := range repos {
		names = append(names, name)
	}
	return names, nil
}

// SnapshotRecords lists one repository's snapshots, newest first.
func (c *Client) SnapshotRecords(ctx context.Context, repo string) ([]SnapshotRecord, error) {
	resp, err := c.snapshotRead(ctx, func() (*Response, error) { return c.Snapshots(ctx, repo) })
	if err != nil {
		return nil, err
	}
	if resp.Status >= 400 {
		return nil, fmt.Errorf("listing snapshots for %q: %s", repo, resp.ErrorMessage())
	}
	var raw struct {
		Snapshots []struct {
			Snapshot           string   `json:"snapshot"`
			UUID               string   `json:"uuid"`
			State              string   `json:"state"`
			Indices            []string `json:"indices"`
			StartTime          string   `json:"start_time"`
			EndTime            string   `json:"end_time"`
			DurationInMillis   int64    `json:"duration_in_millis"`
			IncludeGlobalState bool     `json:"include_global_state"`
			Version            string   `json:"version"`
			Failures           []any    `json:"failures"`
			Shards             struct {
				Total      int `json:"total"`
				Successful int `json:"successful"`
				Failed     int `json:"failed"`
			} `json:"shards"`
		} `json:"snapshots"`
	}
	if err := resp.JSON(&raw); err != nil {
		return nil, err
	}

	out := make([]SnapshotRecord, 0, len(raw.Snapshots))
	for _, snap := range raw.Snapshots {
		out = append(out, SnapshotRecord{
			Name:               snap.Snapshot,
			UUID:               snap.UUID,
			State:              snap.State,
			Indices:            snap.Indices,
			StartTime:          snap.StartTime,
			EndTime:            snap.EndTime,
			DurationMillis:     snap.DurationInMillis,
			ShardsTotal:        snap.Shards.Total,
			ShardsSuccessful:   snap.Shards.Successful,
			ShardsFailed:       snap.Shards.Failed,
			Failures:           snap.Failures,
			IncludeGlobalState: snap.IncludeGlobalState,
			Version:            snap.Version,
		})
	}
	// ES returns oldest-first; sort here so every reader agrees.
	sort.Slice(out, func(i, j int) bool { return out[i].StartTime > out[j].StartTime })
	return out, nil
}

// snapshotTotalBytes is only meaningful for successful snapshots.
func (c *Client) snapshotTotalBytes(ctx context.Context, repo, name string) (int64, error) {
	resp, err := c.snapshotRead(ctx, func() (*Response, error) {
		path := snapshotPath(repo, name) + "/_status?filter_path=snapshots.stats.total.size_in_bytes"
		return c.Get(ctx, path)
	})
	if err != nil {
		return 0, err
	}
	if resp.Status >= 400 {
		return 0, fmt.Errorf("snapshot status for %q: %s", name, resp.ErrorMessage())
	}
	var raw struct {
		Snapshots []struct {
			Stats struct {
				Total struct {
					SizeInBytes int64 `json:"size_in_bytes"`
				} `json:"total"`
			} `json:"stats"`
		} `json:"snapshots"`
	}
	if err := resp.JSON(&raw); err != nil {
		return 0, err
	}
	if len(raw.Snapshots) == 0 {
		return 0, fmt.Errorf("snapshot status for %q: empty response", name)
	}
	return raw.Snapshots[0].Stats.Total.SizeInBytes, nil
}

func formatBytes(b int64) string {
	const unit = 1024
	if b < unit {
		return fmt.Sprintf("%db", b)
	}
	div, exp := int64(unit), 0
	for n := b / unit; n >= unit; n /= unit {
		div *= unit
		exp++
	}
	return fmt.Sprintf("%.1f%cb", float64(b)/float64(div), "kmgtpe"[exp])
}

// Thresholds supplies UI limits that the cluster does not expose.
type Thresholds struct {
	HeapWarnPercent   float64
	HeapDangerPercent float64
	CPUWarnPercent    float64
	CPUDangerPercent  float64
	// Load is load1m divided by the node's cores, in percent.
	LoadWarnPercent   float64
	LoadDangerPercent float64
}

// Overview returns parse warnings separately so malformed _cat fields remain distinguishable from zeros.
func (c *Client) Overview(ctx context.Context, thresholds Thresholds) (*models.Overview, []string, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()

	type result struct {
		response *Response
		err      error
	}
	var healthResult, indicesResult, aliasesResult, nodesResult result
	var osResult, memResult, attrsResult, settingsResult result
	var requests sync.WaitGroup
	fetch := func(request func(context.Context) (*Response, error), target *result) {
		requests.Go(func() {
			target.response, target.err = request(ctx)
		})
	}
	fetch(c.ClusterHealth, &healthResult)
	fetch(c.CatIndices, &indicesResult)
	fetch(c.IndexAliases, &aliasesResult)
	fetch(c.CatNodes, &nodesResult)
	var shards overviewShards
	var shardErr error
	requests.Go(func() {
		shards, shardErr = c.readOverviewShards(ctx)
	})
	fetch(c.NodesOS, &osResult)
	fetch(c.NodesOSStats, &memResult)
	fetch(c.NodesAttributes, &attrsResult)
	fetch(func(ctx context.Context) (*Response, error) { return c.GetClusterSettings(ctx, true) }, &settingsResult)
	var snapshottedIndices map[string]bool
	if c.snapCache == nil {
		requests.Go(func() {
			byRepo, _, _ := c.listAllSnapshots(ctx)
			snapshottedIndices = foldSnapshottedIndices(byRepo)
		})
	} else {
		var ready bool
		snapshottedIndices, ready = c.snapCache.snapshottedIndices()
		c.metrics.CacheLookup(ready)
	}
	requests.Wait()

	decode := func(name string, result result, target any) error {
		if result.err != nil {
			return fmt.Errorf("fetching %s: %w", name, result.err)
		}
		if !result.response.OK() {
			return fmt.Errorf("fetching %s: HTTP %d: %s", name, result.response.Status, result.response.ErrorMessage())
		}
		if err := result.response.JSON(target); err != nil {
			return fmt.Errorf("parsing %s: %w", name, err)
		}
		return nil
	}
	var unavailable []string
	decodeOptional := func(label string, result result, target any) bool {
		if err := decode(label, result, target); err != nil {
			unavailable = append(unavailable, label)
			return false
		}
		return true
	}

	var health clusterHealthResp
	if err := decode("cluster health", healthResult, &health); err != nil {
		return nil, nil, err
	}
	switch health.Status {
	case "green", "yellow", "red":
	default:
		return nil, nil, fmt.Errorf("invalid cluster health status %q", health.Status)
	}

	var indexRows []catIndexRow
	if err := decode("indices", indicesResult, &indexRows); err != nil {
		return nil, nil, err
	}

	var aliasesRaw map[string]struct {
		Aliases map[string]struct{} `json:"aliases"`
	}
	if !decodeOptional("index aliases", aliasesResult, &aliasesRaw) {
		aliasesRaw = nil
	}

	var nodeRows []catNodeRow
	if err := decode("nodes", nodesResult, &nodeRows); err != nil {
		return nil, nil, err
	}

	// _cat/nodes lacks core counts and total RAM. Join them by node name.
	type hostStats struct {
		cpuCores      int
		allocatedCPUs int
		ramTotalBytes int64
	}
	statsByNode := map[string]hostStats{}
	var processors struct {
		Nodes map[string]struct {
			Name string `json:"name"`
			OS   struct {
				AvailableProcessors int `json:"available_processors"`
				AllocatedProcessors int `json:"allocated_processors"`
			} `json:"os"`
		} `json:"nodes"`
	}
	if decodeOptional("node processor counts", osResult, &processors) {
		for _, n := range processors.Nodes {
			s := statsByNode[n.Name]
			s.cpuCores = n.OS.AvailableProcessors
			s.allocatedCPUs = n.OS.AllocatedProcessors
			statsByNode[n.Name] = s
		}
	}
	var memory struct {
		Nodes map[string]struct {
			Name string `json:"name"`
			OS   struct {
				Mem struct {
					TotalInBytes int64 `json:"total_in_bytes"`
				} `json:"mem"`
			} `json:"os"`
		} `json:"nodes"`
	}
	if decodeOptional("node memory totals", memResult, &memory) {
		for _, n := range memory.Nodes {
			s := statsByNode[n.Name]
			s.ramTotalBytes = n.OS.Mem.TotalInBytes
			statsByNode[n.Name] = s
		}
	}

	attrsByNode := map[string]map[string]string{}
	var attributes struct {
		Nodes map[string]struct {
			Name       string            `json:"name"`
			Attributes map[string]string `json:"attributes"`
		} `json:"nodes"`
	}
	if decodeOptional("node attributes", attrsResult, &attributes) {
		for _, n := range attributes.Nodes {
			attrsByNode[n.Name] = n.Attributes
		}
	}

	if shardErr != nil {
		return nil, nil, fmt.Errorf("fetching shards: %w", shardErr)
	}

	diskWatermarkLow := defaultDiskWatermarkLowPercent
	diskWatermarkHigh := defaultDiskWatermarkHighPercent
	var settings struct {
		Persistent map[string]any `json:"persistent"`
		Transient  map[string]any `json:"transient"`
		Defaults   map[string]any `json:"defaults"`
	}
	if decodeOptional("cluster disk watermarks", settingsResult, &settings) {
		lookup := func(key string) string {
			if v, ok := settings.Transient[key]; ok {
				return settingToString(v)
			}
			if v, ok := settings.Persistent[key]; ok {
				return settingToString(v)
			}
			return settingToString(settings.Defaults[key])
		}
		diskWatermarkLow = parseWatermarkPercent(lookup("cluster.routing.allocation.disk.watermark.low"), defaultDiskWatermarkLowPercent)
		diskWatermarkHigh = parseWatermarkPercent(lookup("cluster.routing.allocation.disk.watermark.high"), defaultDiskWatermarkHighPercent)
	}

	var parseWarnings []string

	indices := make([]models.IndexSummary, 0, len(indexRows))
	for _, row := range indexRows {
		var aliases []string
		for alias := range aliasesRaw[row.Index].Aliases {
			aliases = append(aliases, alias)
		}
		var unparsed unparsedFields
		pri := parseField(&unparsed, "primary", row.Pri, atoi)
		rep := parseField(&unparsed, "replica", row.Rep, atoi)
		docsCount := parseField(&unparsed, "docsCount", row.DocsCount, atoi64)
		docsDeleted := parseField(&unparsed, "docsDeleted", row.DocsDeleted, atoi64)
		storeSizeBytes := parseField(&unparsed, "storeSizeBytes", row.StoreSize, atoi64)
		for _, field := range unparsed {
			parseWarnings = append(parseWarnings, fmt.Sprintf("index %q: %s", row.Index, field))
		}
		indices = append(indices, models.IndexSummary{
			Name:           row.Index,
			Health:         row.Health,
			Status:         row.Status,
			Primary:        pri,
			Replica:        rep,
			DocsCount:      docsCount,
			DocsDeleted:    docsDeleted,
			StoreSize:      formatBytes(storeSizeBytes),
			StoreSizeBytes: storeSizeBytes,
			Aliases:        aliases,
			HasSnapshot:    snapshottedIndices[row.Index],
			Unparsed:       unparsed,
		})
	}

	parseWarnings = append(parseWarnings, shards.warnings...)

	nodes := make([]models.NodeSummary, 0, len(nodeRows))
	for _, row := range nodeRows {
		var roles []string
		for _, r := range row.NodeRole {
			roles = append(roles, string(r))
		}
		var unparsed unparsedFields
		heapPercent := parseField(&unparsed, "heapPercent", row.HeapPercent, atoi)
		heapUsedBytes := parseField(&unparsed, "heapUsedBytes", row.HeapCurrent, atoi64)
		heapMaxBytes := parseField(&unparsed, "heapMaxBytes", row.HeapMax, atoi64)
		ramPercent := parseField(&unparsed, "ramPercent", row.RAMPercent, atoi)
		cpu := parseField(&unparsed, "cpu", row.CPU, atoi)
		load1m := parseField(&unparsed, "load1m", row.Load1m, atof)
		diskUsedPercent := parseField(&unparsed, "diskUsedPercent", row.DiskUsedPercent, atof)
		diskAvailBytes := parseField(&unparsed, "diskAvailBytes", row.DiskAvail, atoi64)
		diskTotalBytes := parseField(&unparsed, "diskTotalBytes", row.DiskTotal, atoi64)
		for _, field := range unparsed {
			parseWarnings = append(parseWarnings, fmt.Sprintf("node %q: %s", row.Name, field))
		}

		stats := statsByNode[row.Name]
		nodes = append(nodes, models.NodeSummary{
			ID:              row.ID,
			Name:            row.Name,
			IP:              row.IP,
			Roles:           roles,
			Master:          row.Master == "*",
			HeapPercent:     heapPercent,
			HeapUsedBytes:   heapUsedBytes,
			HeapMaxBytes:    heapMaxBytes,
			HeapUsed:        formatBytes(heapUsedBytes),
			HeapMax:         formatBytes(heapMaxBytes),
			RAMPercent:      ramPercent,
			CPU:             cpu,
			Load1m:          load1m,
			CPUCores:        stats.cpuCores,
			AllocatedCPUs:   stats.allocatedCPUs,
			RAMTotalBytes:   stats.ramTotalBytes,
			RAMTotal:        formatBytes(stats.ramTotalBytes),
			DiskUsedPercent: diskUsedPercent,
			DiskAvailBytes:  diskAvailBytes,
			DiskTotalBytes:  diskTotalBytes,
			DiskAvail:       formatBytes(diskAvailBytes),
			DiskTotal:       formatBytes(diskTotalBytes),
			Uptime:          row.Uptime,
			Shards:          shards.perNode[row.Name],
			Version:         row.Version,
			Attributes:      attrsByNode[row.Name],
			Unparsed:        unparsed,
		})
	}

	return &models.Overview{
		Health: models.ClusterHealth{
			ClusterName:              health.ClusterName,
			Status:                   health.Status,
			NumberOfNodes:            health.NumberOfNodes,
			NumberOfDataNodes:        health.NumberOfDataNodes,
			ActivePrimaryShards:      health.ActivePrimaryShards,
			ActiveShards:             health.ActiveShards,
			RelocatingShards:         health.RelocatingShards,
			InitializingShards:       health.InitializingShards,
			UnassignedShards:         health.UnassignedShards,
			ActiveShardsPercentAsNum: health.ActiveShardsPercentAsNum,
			DiskWatermarkLowPercent:  diskWatermarkLow,
			DiskWatermarkHighPercent: diskWatermarkHigh,
			HeapWarnPercent:          thresholds.HeapWarnPercent,
			HeapDangerPercent:        thresholds.HeapDangerPercent,
			CPUWarnPercent:           thresholds.CPUWarnPercent,
			CPUDangerPercent:         thresholds.CPUDangerPercent,
			LoadWarnPercent:          thresholds.LoadWarnPercent,
			LoadDangerPercent:        thresholds.LoadDangerPercent,
		},
		Indices:       indices,
		Nodes:         nodes,
		Shards:        shards.rows,
		SnapshotCache: c.snapshotCacheStatus(),
		Unavailable:   unavailable,
	}, parseWarnings, nil
}

// snapshotCacheStatus reports cache state for the frontend, or nil if disabled.
func (c *Client) snapshotCacheStatus() *models.SnapshotCacheStatus {
	if c.snapCache == nil {
		return nil
	}
	refreshedAt, _ := c.LastSnapshotCacheRefresh()
	return &models.SnapshotCacheStatus{RefreshedAt: refreshedAt}
}

type overviewShards struct {
	rows     []models.ShardInfo
	perNode  map[string]int
	warnings []string
}

// Decode the largest CAT listing one row at a time. Only the final shard
// summaries need to stay live while the other Overview requests complete.
func (c *Client) readOverviewShards(ctx context.Context) (overviewShards, error) {
	const path = "_cat/shards?format=json&bytes=b&h=index,shard,prirep,state,node,store"
	// Shard counts usually change little between polls. Reuse the count,
	// never the slice or the contents of the previous result.
	out := overviewShards{rows: make([]models.ShardInfo, 0, c.lastShardCount.Load()), perNode: make(map[string]int)}
	_, err := c.readResponse(ctx, http.MethodGet, path, nil, func(status int, r io.Reader) error {
		if status < 200 || status >= 300 {
			return fmt.Errorf("HTTP %d", status)
		}
		dec := json.NewDecoder(r)
		tok, err := dec.Token()
		if err != nil {
			return err
		}
		if tok != json.Delim('[') {
			return fmt.Errorf("expected a shard array")
		}
		var row catShardRow
		for dec.More() {
			row = catShardRow{}
			if err := dec.Decode(&row); err != nil {
				return err
			}
			node, relocatingTo := splitRelocatingNode(row.Node)
			var unparsed unparsedFields
			shardNum := parseField(&unparsed, "shard", row.Shard, atoi)
			store := parseField(&unparsed, "storeBytes", row.Store, atoi64)
			for _, field := range unparsed {
				out.warnings = append(out.warnings, fmt.Sprintf("shard %s/%s: %s", row.Index, row.Shard, field))
			}
			out.rows = append(out.rows, models.ShardInfo{
				Index:        row.Index,
				Shard:        shardNum,
				Primary:      row.Prirep == "p",
				State:        row.State,
				Node:         node,
				RelocatingTo: relocatingTo,
				Store:        store,
				Unparsed:     unparsed,
			})
			if node != "" {
				out.perNode[node]++
			}
		}
		if _, err := dec.Token(); err != nil {
			return err
		}
		if _, err := dec.Token(); err != io.EOF {
			return fmt.Errorf("unexpected data after the shard array")
		}
		return nil
	})
	if err != nil {
		return overviewShards{}, err
	}
	c.lastShardCount.Store(int64(len(out.rows)))
	return out, nil
}
