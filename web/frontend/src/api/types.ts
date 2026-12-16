export interface HostInfo {
  name: string;
  url: string;
  role: string;
  permissions: Permission[];
}

// Mirrors config.AllPermissions in internal/config/permissions.go (keep in sync).
export type Permission =
  | "cluster:read"
  | "cluster:settings:write"
  | "index:write"
  | "index:recover"
  | "index:delete"
  | "index:settings:write"
  | "shard:relocate"
  | "index:template:read"
  | "index:template:write"
  | "snapshot:read"
  | "snapshot:write"
  | "snapshot:restore:global-state"
  | "snapshot:delete";

export interface SessionInfo {
  username?: string;
  polling: PollingConfig;
  /** Version embedded at build time. */
  version: string;
}

export interface Me extends SessionInfo {
  role?: string;
  permissions: Permission[];
}

/** Server-configured snapshot intervals and restore tracking limit. */
export interface PollingConfig {
  snapshotProgressSeconds: number; // Poll interval for active snapshots only.
  snapshotListSeconds: number; // List refresh interval; mirrors server cache.
  restoreProgressLimit?: number; // Max restoring indices polled per restore-progress request.
}

export interface ClusterHealth {
  clusterName: string;
  status: "green" | "yellow" | "red" | string;
  numberOfNodes: number;
  numberOfDataNodes: number;
  activePrimaryShards: number;
  activeShards: number;
  relocatingShards: number;
  initializingShards: number;
  unassignedShards: number;
  activeShardsPercentAsNumber: number;
  /** cluster.routing.allocation.disk.watermark.low, as percent used. */
  diskWatermarkLowPercent: number;
  /** cluster.routing.allocation.disk.watermark.high, as percent used. */
  diskWatermarkHighPercent: number;
  /** Configured in config.yml; no cluster-side equivalent for heap/CPU. */
  heapWarnPercent: number;
  heapDangerPercent: number;
  cpuWarnPercent: number;
  cpuDangerPercent: number;
  /** load1m / cpuCores, in percent. */
  loadWarnPercent: number;
  loadDangerPercent: number;
}

export interface IndexSummary {
  name: string;
  /** The backend reserved this storage generation for Cerebra. */
  serviceIndex?: boolean;
  health: "green" | "yellow" | "red" | string;
  status: "open" | "close" | string;
  primary: number;
  replica: number;
  docsCount: number;
  docsDeleted: number;
  storeSize: string;
  storeSizeBytes: number;
  aliases?: string[];
  hasSnapshot: boolean; // Some successful snapshot in some repository holds this index.
  // Field names whose raw value was non-empty but unparseable (not just missing/closed);
  // still default to 0, shown as unreadable instead of a real zero.
  unparsed?: string[];
}

export interface ShardInfo {
  index: string;
  shard: number;
  primary: boolean;
  state: string;
  /** Node the shard lives on; for RELOCATING, the source node. */
  node: string;
  /** Destination node name, set only while the shard is RELOCATING. */
  relocatingTo?: string;
  storeBytes?: number;
  /** See IndexSummary.unparsed. */
  unparsed?: string[];
}

export interface NodeSummary {
  id: string;
  name: string;
  ip: string;
  roles: string[];
  master: boolean;
  heapPercent: number;
  heapUsedBytes: number;
  heapMaxBytes: number;
  /** Pre-formatted by the backend, e.g. "617.3mb". */
  heapUsed: string;
  heapMax: string;
  ramPercent: number;
  cpu: number;
  load1m: number;
  /** Absent if the node didn't report it. allocatedCpus can be lower (the
      `processors` setting can cap ES/OpenSearch below the host's cores). */
  cpuCores?: number;
  allocatedCpus?: number;
  /** Host's physical RAM, not the JVM heap (see heapMaxBytes for that). */
  ramTotalBytes?: number;
  ramTotal?: string;
  diskUsedPercent: number;
  diskAvailBytes: number;
  diskTotalBytes: number;
  diskAvail: string;
  diskTotal: string;
  /** ES's own formatted string, e.g. "28.6m", "3.1d". */
  uptime: string;
  shards: number;
  version: string;
  /** node.attr.* custom key/value pairs (shard allocation awareness zones,
      racks, anything an operator set) - absent if _nodes couldn't be reached,
      an empty object if the node genuinely has none. */
  attributes?: Record<string, string>;
  /** See IndexSummary.unparsed. */
  unparsed?: string[];
}

/** State of the background cache behind IndexSummary.hasSnapshot. */
export interface SnapshotCacheStatus {
  /** Empty/epoch if the cache hasn't completed its first refresh yet. */
  refreshedAt: string;
}

export interface Overview {
  unavailable?: string[];
  health: ClusterHealth;
  indices: IndexSummary[];
  nodes: NodeSummary[];
  shards: ShardInfo[];
  /** Absent when the snapshot cache is disabled. */
  snapshotCache?: SnapshotCacheStatus;
}

/** One node's one thread pool, from _cat/thread_pool. */
export interface ThreadPoolStat {
  nodeName: string;
  pool: string;
  active: number;
  queue: number;
  rejected: number;
  completed: number;
  largest: number;
  /** 0 for an unbounded pool (ES reports "-" for those). */
  size: number;
  /** Field names whose _cat/thread_pool value was non-empty but unparseable. */
  unparsed?: string[];
}

/** One node's one JVM heap pool (young/old/survivor generation). */
export interface JVMPoolStat {
  pool: string;
  usedBytes: number;
  maxBytes: number;
  peakUsedBytes: number;
  /** -1 (omitted) for a pool GC doesn't report usage for, e.g. young/survivor. */
  usagePercent?: number;
}

/** One node's one circuit breaker, from _nodes/stats/breaker. */
export interface CircuitBreakerStat {
  breaker: string;
  estimatedBytes: number;
  limitBytes: number;
  /** How many times this breaker has ever rejected a request for exceeding its limit. */
  tripped: number;
}

export interface NodeMemoryStat {
  nodeName: string;
  jvmPools: JVMPoolStat[];
  breakers: CircuitBreakerStat[];
}

export interface SnapshotRepository {
  name: string;
  type: string;
  settings?: Record<string, unknown>;
}

export interface SnapshotInfo {
  name: string;
  uuid?: string;
  /** SUCCESS, IN_PROGRESS, PARTIAL, FAILED, INCOMPATIBLE. */
  state: string;
  indices: string[];
  startTime?: string;
  endTime?: string;
  durationMillis: number;
  shardsTotal: number;
  shardsSuccessful: number;
  shardsFailed: number;
  failures?: unknown[];
  includeGlobalState: boolean;
  version?: string;
  /** Absent for anything but a SUCCESS snapshot, or one the cache hasn't sized yet. */
  totalBytes?: number;
}

/** One in-flight snapshot from GET _snapshot/_status, cluster-wide. */
export interface ActiveSnapshot {
  name: string;
  uuid?: string;
  repository: string;
  state: string;
  shardsTotal: number;
  shardsDone: number;
  shardsFailed: number;
  bytesTotal: number;
  bytesDone: number;
  startTimeMs: number;
  elapsedMillis: number;
}

export interface SnapshotRateSetting {
  key: string;
  value: string;
  /** "default", "persistent" or "transient". */
  source: string;
}

export interface CreateSnapshotRequest {
  indices?: string[];
  includeGlobalState?: boolean;
  ignoreUnavailable?: boolean;
  partial?: boolean;
}

export interface RestoreSnapshotRequest {
  indices?: string[];
  renamePattern?: string;
  renameReplacement?: string;
  numberOfReplicas?: number;
  includeAliases?: boolean;
  includeGlobalState?: boolean;
  ignoreUnavailable?: boolean;
}

/** One index carrying a cerebra-restored-* alias — read off the cluster, not tracked in memory. */
export interface RestoredIndex {
  index: string;
  alias: string;
  restoredAt: string;
}

export interface RecoveryShard {
  index: string;
  shard: number;
  /** ES's recovery stage: INIT, INDEX, VERIFY_INDEX, TRANSLOG, FINALIZE, DONE. */
  stage: string;
  bytesRecovered: number;
  bytesTotal: number;
}

/** Snapshot recovery progress across the indices in one poll. */
export interface RestoreProgress {
  /** True once nothing among the requested indices is still recovering. */
  done: boolean;
  bytesRecovered: number;
  bytesTotal: number;
  percent: number;
  shards: RecoveryShard[];
}

/** One snapshot holding an index, and the repository it lives in. */
export interface IndexSnapshotRef {
  repository: string;
  snapshot: string;
  state: string;
  startTime?: string;
  endTime?: string;
}

/** A repository that couldn't be listed, and why. */
export interface RepositoryError {
  repository: string;
  error: string;
}

/**
 * Which snapshots back an index up, used to decide whether deleting it is
 * allowed. Mirrors models.IndexSnapshotCoverage.
 */
export interface IndexSnapshotCoverage {
  index: string;
  /** SUCCESS snapshots only — a PARTIAL one is not a safety net. */
  snapshots: IndexSnapshotRef[];
  /** Repositories that couldn't be read; any entry blocks the delete. */
  unverified?: RepositoryError[];
}

/**
 * A primary shard that is UNASSIGNED with no live copy anywhere — a
 * candidate for "Recover unassigned shards". `index` is only present on the
 * cluster-wide listing; the per-index one omits it since the caller already
 * knows which index it asked about.
 */
export interface UnassignedPrimaryShard {
  index?: string;
  shard: number;
  unassignedReason?: string;
}

export interface RecoveryPlan {
  shards: UnassignedPrimaryShard[];
  revision: string;
}

/** Both list and detail responses preserve the full int64 range. */
type TemplateInteger = number | import("lossless-json").LosslessNumber;

/** One row of the template list. Mirrors models.IndexTemplateSummary. */
export interface IndexTemplateSummary {
  name: string;
  indexPatterns: string[];
  priority: TemplateInteger;
  composedOf?: string[];
  version?: TemplateInteger;
}

/** A template's settings/mappings/aliases, as applied to a matching index. */
export interface IndexTemplateBody {
  settings?: Record<string, unknown>;
  mappings?: Record<string, unknown>;
  aliases?: Record<string, unknown>;
  extra?: Record<string, unknown>;
}

/** One template's full definition. Mirrors models.IndexTemplateDetail. */
export interface IndexTemplateDetail {
  revision?: string;
  indexPatterns: string[];
  priority: TemplateInteger;
  composedOf?: string[];
  version?: TemplateInteger;
  template: IndexTemplateBody;
  meta?: Record<string, unknown>;
  extra?: Record<string, unknown>;
}

/** An existing template whose index_patterns also match the simulated candidate. Mirrors models.OverlappingTemplate. */
export interface OverlappingTemplate {
  name: string;
  indexPatterns: string[];
}

/** What _index_template/_simulate resolves a candidate template body to. Mirrors models.SimulateIndexTemplateResult. */
export interface SimulateIndexTemplateResult {
  template: IndexTemplateBody;
  overlapping?: OverlappingTemplate[];
}

/** One row of the component template list. Mirrors models.ComponentTemplateSummary. */
export interface ComponentTemplateSummary {
  name: string;
  version?: TemplateInteger;
  usedBy?: string[];
}

/** One component template's full definition. Mirrors models.ComponentTemplateDetail. */
export interface ComponentTemplateDetail {
  revision?: string;
  version?: TemplateInteger;
  template: IndexTemplateBody;
  meta?: Record<string, unknown>;
  extra?: Record<string, unknown>;
}
