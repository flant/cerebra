// Package models holds the JSON shapes returned by cerebra's HTTP API.
package models

import "time"

// ClusterHealth mirrors the relevant subset of the _cluster/health response.
type ClusterHealth struct {
	ClusterName              string  `json:"clusterName"`
	Status                   string  `json:"status"`
	NumberOfNodes            int     `json:"numberOfNodes"`
	NumberOfDataNodes        int     `json:"numberOfDataNodes"`
	ActivePrimaryShards      int     `json:"activePrimaryShards"`
	ActiveShards             int     `json:"activeShards"`
	RelocatingShards         int     `json:"relocatingShards"`
	InitializingShards       int     `json:"initializingShards"`
	UnassignedShards         int     `json:"unassignedShards"`
	ActiveShardsPercentAsNum float64 `json:"activeShardsPercentAsNumber"`
	// Absolute byte watermarks use the default 85/90 percentages for the UI.
	DiskWatermarkLowPercent  float64 `json:"diskWatermarkLowPercent"`
	DiskWatermarkHighPercent float64 `json:"diskWatermarkHighPercent"`
	HeapWarnPercent          float64 `json:"heapWarnPercent"`
	HeapDangerPercent        float64 `json:"heapDangerPercent"`
	CPUWarnPercent           float64 `json:"cpuWarnPercent"`
	CPUDangerPercent         float64 `json:"cpuDangerPercent"`
	// load1m / cpuCores, in percent.
	LoadWarnPercent   float64 `json:"loadWarnPercent"`
	LoadDangerPercent float64 `json:"loadDangerPercent"`
}

// IndexSummary describes one index as shown in the overview screen.
type IndexSummary struct {
	ServiceIndex   bool     `json:"serviceIndex,omitempty"`
	Name           string   `json:"name"`
	Health         string   `json:"health"`
	Status         string   `json:"status"`
	Primary        int      `json:"primary"`
	Replica        int      `json:"replica"`
	DocsCount      int64    `json:"docsCount"`
	DocsDeleted    int64    `json:"docsDeleted"`
	StoreSize      string   `json:"storeSize"`
	StoreSizeBytes int64    `json:"storeSizeBytes"`
	Aliases        []string `json:"aliases,omitempty"`
	// HasSnapshot counts only successful snapshots in readable repositories.
	HasSnapshot bool `json:"hasSnapshot"`
	// Unparsed distinguishes malformed _cat fields from valid zeros and absent values.
	Unparsed []string `json:"unparsed,omitempty"`
}

type ShardInfo struct {
	Index   string `json:"index"`
	Shard   int    `json:"shard"`
	Primary bool   `json:"primary"`
	State   string `json:"state"`
	// A relocating shard still serves from its source node.
	Node         string   `json:"node"`
	RelocatingTo string   `json:"relocatingTo,omitempty"`
	Store        int64    `json:"storeBytes,omitempty"`
	Unparsed     []string `json:"unparsed,omitempty"`
}

// NodeSummary describes a node as shown in the overview and nodes screens.
type NodeSummary struct {
	ID            string   `json:"id"`
	Name          string   `json:"name"`
	IP            string   `json:"ip"`
	Roles         []string `json:"roles"`
	Master        bool     `json:"master"`
	HeapPercent   int      `json:"heapPercent"`
	HeapUsedBytes int64    `json:"heapUsedBytes"`
	HeapMaxBytes  int64    `json:"heapMaxBytes"`
	HeapUsed      string   `json:"heapUsed"`
	HeapMax       string   `json:"heapMax"`
	RAMPercent    int      `json:"ramPercent"`
	CPU           int      `json:"cpu"`
	Load1m        float64  `json:"load1m"`
	// Load is relative to CPUCores. The processors setting can cap AllocatedCPUs.
	CPUCores      int `json:"cpuCores,omitempty"`
	AllocatedCPUs int `json:"allocatedCpus,omitempty"`
	// RAMTotalBytes is host memory, independent of the JVM heap.
	RAMTotalBytes   int64   `json:"ramTotalBytes,omitempty"`
	RAMTotal        string  `json:"ramTotal,omitempty"`
	DiskUsedPercent float64 `json:"diskUsedPercent"`
	DiskAvailBytes  int64   `json:"diskAvailBytes"`
	DiskTotalBytes  int64   `json:"diskTotalBytes"`
	DiskAvail       string  `json:"diskAvail"`
	DiskTotal       string  `json:"diskTotal"`
	// Uptime is ES's formatted string ("28.6m", "3.1d").
	Uptime  string `json:"uptime"`
	Shards  int    `json:"shards"`
	Version string `json:"version"`
	// _cat/nodes omits custom attributes, so we fetch node.attr.* separately from _nodes.
	Attributes map[string]string `json:"attributes,omitempty"`
	Unparsed   []string          `json:"unparsed,omitempty"`
}

// Overview is the aggregate payload for the main cluster overview screen.
type Overview struct {
	Unavailable []string       `json:"unavailable,omitempty"`
	Health      ClusterHealth  `json:"health"`
	Indices     []IndexSummary `json:"indices"`
	Nodes       []NodeSummary  `json:"nodes"`
	Shards      []ShardInfo    `json:"shards"`
	// SnapshotCache is omitted when caching is disabled.
	SnapshotCache *SnapshotCacheStatus `json:"snapshotCache,omitempty"`
}

type SnapshotCacheStatus struct {
	// RefreshedAt stays zero until the first refresh completes.
	RefreshedAt time.Time `json:"refreshedAt"`
}

// ThreadPoolStat represents one thread pool from _cat/thread_pool.
type ThreadPoolStat struct {
	NodeName  string `json:"nodeName"`
	Pool      string `json:"pool"`
	Active    int    `json:"active"`
	Queue     int    `json:"queue"`
	Rejected  int64  `json:"rejected"`
	Completed int64  `json:"completed"`
	// Largest is the peak thread count. Size is the configured maximum.
	Largest  int      `json:"largest"`
	Size     int      `json:"size,omitempty"`
	Unparsed []string `json:"unparsed,omitempty"`
}

type JVMPoolStat struct {
	Pool         string `json:"pool"`
	UsedBytes    int64  `json:"usedBytes"`
	MaxBytes     int64  `json:"maxBytes"`
	PeakUsed     int64  `json:"peakUsedBytes"`
	UsagePercent int    `json:"usagePercent,omitempty"`
}

type CircuitBreakerStat struct {
	Breaker        string `json:"breaker"`
	EstimatedBytes int64  `json:"estimatedBytes"`
	LimitBytes     int64  `json:"limitBytes"`
	Tripped        int64  `json:"tripped"`
}

type NodeMemoryStat struct {
	NodeName string               `json:"nodeName"`
	JVMPools []JVMPoolStat        `json:"jvmPools"`
	Breakers []CircuitBreakerStat `json:"breakers"`
}

// HostInfo describes a cluster and the caller's effective role on it.
type HostInfo struct {
	Name        string   `json:"name"`
	URL         string   `json:"url"`
	Role        string   `json:"role"`
	Permissions []string `json:"permissions"`
}

// APIError is the JSON shape returned for any handled error.
type APIError struct {
	Error string `json:"error"`
	Code  string `json:"code,omitempty"`
}

// Me describes the caller and application-wide info. Roles are in HostInfo.
type Me struct {
	Username string `json:"username,omitempty"`

	Polling PollingConfig `json:"polling"`
	// Version comes from main.version at build time and defaults to "dev".
	Version string `json:"version"`
}

// PollingConfig carries the server-configured poll intervals and tracking limits to the UI.
type PollingConfig struct {
	// SnapshotProgressSeconds controls polling for active snapshots only.
	SnapshotProgressSeconds int `json:"snapshotProgressSeconds"`
	// SnapshotListSeconds matches the cache refresh interval to avoid redundant polls.
	SnapshotListSeconds int `json:"snapshotListSeconds"`
	// RestoreProgressLimit caps how many restoring indices are polled at once.
	RestoreProgressLimit int `json:"restoreProgressLimit,omitempty"`
}

// SnapshotRepository is one entry from GET _snapshot.
type SnapshotRepository struct {
	Name     string         `json:"name"`
	Type     string         `json:"type"`
	Settings map[string]any `json:"settings,omitempty"`
}

// SnapshotInfo describes a single snapshot in a repository.
type SnapshotInfo struct {
	Name    string   `json:"name"`
	UUID    string   `json:"uuid,omitempty"`
	State   string   `json:"state"`
	Indices []string `json:"indices"`
	// StartTime/EndTime are ES's ISO-8601 strings, passed through as-is.
	StartTime        string `json:"startTime,omitempty"`
	EndTime          string `json:"endTime,omitempty"`
	DurationMillis   int64  `json:"durationMillis"`
	ShardsTotal      int    `json:"shardsTotal"`
	ShardsSuccessful int    `json:"shardsSuccessful"`
	ShardsFailed     int    `json:"shardsFailed"`
	// Failures is ES's raw list, shown verbatim for PARTIAL/FAILED snapshots.
	Failures           []any  `json:"failures,omitempty"`
	IncludeGlobalState bool   `json:"includeGlobalState"`
	Version            string `json:"version,omitempty"`
	// TotalBytes stays nil until the cache sizes a successful snapshot.
	TotalBytes *int64 `json:"totalBytes,omitempty"`
}

// ActiveSnapshot comes from the cluster-wide _snapshot/_status poll.
type ActiveSnapshot struct {
	Name          string `json:"name"`
	UUID          string `json:"uuid,omitempty"`
	Repository    string `json:"repository"`
	State         string `json:"state"`
	ShardsTotal   int    `json:"shardsTotal"`
	ShardsDone    int    `json:"shardsDone"`
	ShardsFailed  int    `json:"shardsFailed"`
	BytesTotal    int64  `json:"bytesTotal"`
	BytesDone     int64  `json:"bytesDone"`
	StartTimeMs   int64  `json:"startTimeMs"`
	ElapsedMillis int64  `json:"elapsedMillis"`
}

// The cerebra-restored-* alias identifies restored indices across restarts.
type RestoredIndex struct {
	Index      string `json:"index"`
	Alias      string `json:"alias"`
	RestoredAt string `json:"restoredAt"`
}

type IndexSnapshotRef struct {
	Repository string `json:"repository"`
	Snapshot   string `json:"snapshot"`
	UUID       string `json:"-"` // The delete guard compares identities without changing the coverage API.
	State      string `json:"state"`
	// StartTime is ES's ISO-8601 string (sorts most recent first).
	StartTime string `json:"startTime,omitempty"`
	EndTime   string `json:"endTime,omitempty"`
}

// IndexSnapshotCoverage determines whether the delete guard permits deletion.
type IndexSnapshotCoverage struct {
	Index string `json:"index"`
	// Only successful snapshots count because partial ones may omit shards.
	Snapshots []IndexSnapshotRef `json:"snapshots"`
	// An unreadable repository blocks deletion.
	Unverified []RepositoryError `json:"unverified,omitempty"`
}

// RepositoryError records a repository that couldn't be listed, and why.
type RepositoryError struct {
	Repository string `json:"repository"`
	Error      string `json:"error"`
}

// RestoreProgress aggregates snapshot recoveries for the indices in one poll.
type RestoreProgress struct {
	// Done is true when no shard in the requested indices is actively recovering
	// (restore finished, not started, or already past it at poll time).
	Done bool `json:"done"`
	// BytesRecovered/BytesTotal sum across all actively-recovering shards.
	// Total is 0 when nothing is left, so Done is separate from Percent == 100.
	BytesRecovered int64           `json:"bytesRecovered"`
	BytesTotal     int64           `json:"bytesTotal"`
	Percent        float64         `json:"percent"`
	Shards         []RecoveryShard `json:"shards"`
}

type RecoveryShard struct {
	Index          string `json:"index"`
	Shard          int    `json:"shard"`
	Stage          string `json:"stage"`
	BytesRecovered int64  `json:"bytesRecovered"`
	BytesTotal     int64  `json:"bytesTotal"`
}

// The list omits template bodies, which the editor loads on demand.
type IndexTemplateSummary struct {
	Name          string   `json:"name"`
	IndexPatterns []string `json:"indexPatterns"`
	Priority      int64    `json:"priority"`
	ComposedOf    []string `json:"composedOf,omitempty"`
	Version       *int64   `json:"version,omitempty"`
}

type IndexTemplateDetail struct {
	Revision      string            `json:"revision,omitempty"`
	IndexPatterns []string          `json:"indexPatterns"`
	Priority      int64             `json:"priority"`
	ComposedOf    []string          `json:"composedOf,omitempty"`
	Version       *int64            `json:"version,omitempty"`
	Template      IndexTemplateBody `json:"template"`
	Meta          map[string]any    `json:"meta,omitempty"`
	Extra         map[string]any    `json:"extra,omitempty"`
}

// IndexTemplateBody is shared by index and component templates.
type IndexTemplateBody struct {
	Settings map[string]any `json:"settings,omitempty"`
	Mappings map[string]any `json:"mappings,omitempty"`
	Aliases  map[string]any `json:"aliases,omitempty"`
	Extra    map[string]any `json:"extra,omitempty"`
}

// The backend reports overlapping templates without identifying the winner.
type SimulateIndexTemplateResult struct {
	Template    IndexTemplateBody     `json:"template"`
	Overlapping []OverlappingTemplate `json:"overlapping,omitempty"`
}

type OverlappingTemplate struct {
	Name          string   `json:"name"`
	IndexPatterns []string `json:"indexPatterns"`
}

// UsedBy comes from index templates referencing this component in composed_of.
type ComponentTemplateSummary struct {
	Name    string   `json:"name"`
	Version *int64   `json:"version,omitempty"`
	UsedBy  []string `json:"usedBy,omitempty"`
}

type ComponentTemplateDetail struct {
	Revision string            `json:"revision,omitempty"`
	Version  *int64            `json:"version,omitempty"`
	Template IndexTemplateBody `json:"template"`
	Meta     map[string]any    `json:"meta,omitempty"`
	Extra    map[string]any    `json:"extra,omitempty"`
}
