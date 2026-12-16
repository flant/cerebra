import { parse, stringify } from "lossless-json";
import type {
  ComponentTemplateDetail,
  ComponentTemplateSummary,
  CreateSnapshotRequest,
  HostInfo,
  IndexSnapshotCoverage,
  IndexTemplateDetail,
  IndexTemplateSummary,
  SessionInfo,
  NodeMemoryStat,
  Overview,
  RestoreProgress,
  RestoredIndex,
  RestoreSnapshotRequest,
  SimulateIndexTemplateResult,
  SnapshotCacheStatus,
  ActiveSnapshot,
  SnapshotInfo,
  SnapshotRateSetting,
  SnapshotRepository,
  ThreadPoolStat,
  RecoveryPlan,
  UnassignedPrimaryShard,
} from "./types";

class ApiRequestError extends Error {
  // Explicit field: erasableSyntaxOnly rejects constructor parameter properties.
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.name = "ApiRequestError";
  }
}

// cerebra returns {"error": "string"}; ES errors come verbatim with "error" as an object.
// Extract from either shape to avoid "[object Object]" in the UI.
function extractErrorMessage(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const error = (body as { error?: unknown }).error;
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const reason = (error as { reason?: unknown }).reason;
    if (typeof reason === "string") return reason;
    try {
      return JSON.stringify(error);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

async function request<T>(path: string, init?: RequestInit, decode?: (text: string) => unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    headers: { "Content-Type": "application/json" },
    ...init,
  });

  if (res.status === 401) {
    // Vite serves the SPA directly, so only the embedded UI has a login gate at /.
    const returnTo = window.location.pathname + window.location.search;
    window.location.href = import.meta.env.DEV
      ? `/auth/login?returnTo=${encodeURIComponent(returnTo)}`
      : "/";
    // Throw so callers don't act on the response before it's torn down.
    throw new ApiRequestError("unauthorized", 401);
  }

  if (!res.ok) {
    let message = res.statusText;
    let code: string | undefined;
    try {
      const body: unknown = await res.json();
      message = extractErrorMessage(body) ?? message;
      if (body && typeof body === "object" && "code" in body && typeof body.code === "string") {
        code = body.code;
      }
    } catch {
      // No JSON body; use statusText fallback.
    }
    throw new ApiRequestError(message, res.status, code);
  }

  if (res.status === 204) return undefined as T;
  // Template details can carry 64-bit values anywhere, including in mappings and metadata.
  if (decode) return decode(await res.text()) as T;
  return res.json() as Promise<T>;
}

type DefinitionKind = "index-templates" | "component-templates";

function definitionPath(host: string, kind: DefinitionKind, name: string) {
  return `/${encodeURIComponent(host)}/${kind}/${encodeURIComponent(name)}`;
}

function putDefinition(path: string, body: string | undefined, revision: string | null) {
  const query = new URLSearchParams(revision === null ? { create: "true" } : { revision });
  return request(`${path}?${query}`, { method: "PUT", body });
}

function templateBody(body: IndexTemplateDetail | ComponentTemplateDetail) {
  return stringify({ ...body, revision: undefined });
}

export type AllocationExclusionChange =
  | { action: "exclude" | "include"; node: string }
  | { action: "clear"; expected: string[] };

function recoveryPath(host: string, index?: string) {
  const scope = index === undefined ? "cluster" : "indices/" + encodeURIComponent(index);
  return "/" + encodeURIComponent(host) + "/" + scope;
}

export const api = {
  me: () => request<SessionInfo>("/me"),

  hosts: () => request<HostInfo[]>("/hosts"),

  overview: (host: string, signal?: AbortSignal) =>
    request<Overview>(`/${encodeURIComponent(host)}/overview`, { signal }),

  refreshSnapshotCache: (host: string) =>
    request<SnapshotCacheStatus>(`/${encodeURIComponent(host)}/snapshot-cache/refresh`, { method: "POST" }),

  closeIndex: (host: string, index: string) =>
    request(`/${encodeURIComponent(host)}/indices/${encodeURIComponent(index)}/close`, { method: "POST" }),

  openIndex: (host: string, index: string) =>
    request(`/${encodeURIComponent(host)}/indices/${encodeURIComponent(index)}/open`, { method: "POST" }),

  deleteIndex: (host: string, index: string, overrideMissingSnapshot?: boolean) =>
    request(
      `/${encodeURIComponent(host)}/indices/${encodeURIComponent(index)}${
        overrideMissingSnapshot ? "?overrideMissingSnapshot=true" : ""
      }`,
      { method: "DELETE" },
    ),

  indexSnapshotCoverage: (host: string, index: string) =>
    request<IndexSnapshotCoverage>(
      `/${encodeURIComponent(host)}/indices/${encodeURIComponent(index)}/snapshot-coverage`,
    ),

  recoveryPlan: (host: string, index?: string) =>
    request<RecoveryPlan>(recoveryPath(host, index) + "/unassigned-primaries"),

  recoverUnassigned: (host: string, revision: string, index?: string) =>
    request(recoveryPath(host, index) + "/recover-unassigned", {
      method: "POST",
      headers: { "If-Match": JSON.stringify(revision) },
    }),

  listFailedAllocations: (host: string) =>
    request<{ shards: UnassignedPrimaryShard[] }>(`/${encodeURIComponent(host)}/cluster/failed-allocations`),

  retryFailedAllocations: (host: string) =>
    request(`/${encodeURIComponent(host)}/cluster/retry-failed-allocations`, { method: "POST" }),

  refreshIndex: (host: string, index: string) =>
    request(`/${encodeURIComponent(host)}/indices/${encodeURIComponent(index)}/refresh`, { method: "POST" }),

  flushIndex: (host: string, index: string) =>
    request(`/${encodeURIComponent(host)}/indices/${encodeURIComponent(index)}/flush`, { method: "POST" }),

  forceMergeIndex: (host: string, index: string) =>
    request(`/${encodeURIComponent(host)}/indices/${encodeURIComponent(index)}/force-merge`, { method: "POST" }),

  clearIndexCache: (host: string, index: string) =>
    request(`/${encodeURIComponent(host)}/indices/${encodeURIComponent(index)}/clear-cache`, { method: "POST" }),

  relocateShard: (host: string, body: { index: string; shard: number; from: string; to: string }) =>
    request(`/${encodeURIComponent(host)}/shards/relocate`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  getIndexSettings: (host: string, index: string, includeDefaults: boolean) =>
    request<Record<string, { settings: Record<string, string>; defaults?: Record<string, string> }>>(
      `/${encodeURIComponent(host)}/indices/${encodeURIComponent(index)}/settings${includeDefaults ? "?includeDefaults=true" : ""}`,
    ),

  updateIndexSettings: (host: string, index: string, settings: Record<string, string | null>) =>
    request(`/${encodeURIComponent(host)}/indices/${encodeURIComponent(index)}/settings`, {
      method: "PUT",
      body: JSON.stringify(settings),
    }),

  getClusterSettings: (host: string, includeDefaults: boolean) =>
    request<{
      persistent: Record<string, string>;
      transient: Record<string, string>;
      defaults?: Record<string, string>;
    }>(`/${encodeURIComponent(host)}/cluster/settings${includeDefaults ? "?includeDefaults=true" : ""}`),

  listIndexTemplates: (host: string) =>
    request<IndexTemplateSummary[]>(`/${encodeURIComponent(host)}/index-templates`, undefined, parse),

  getIndexTemplate: (host: string, name: string) =>
    request<IndexTemplateDetail>(definitionPath(host, "index-templates", name), undefined, parse),

  putIndexTemplate: (host: string, name: string, body: IndexTemplateDetail, revision: string | null) =>
    putDefinition(definitionPath(host, "index-templates", name), templateBody(body), revision),

  deleteIndexTemplate: (host: string, name: string) =>
    request(definitionPath(host, "index-templates", name), { method: "DELETE" }),

  simulateIndexTemplate: (host: string, name: string, body: IndexTemplateDetail) =>
    request<SimulateIndexTemplateResult>(
      `${definitionPath(host, "index-templates", name)}/_simulate`,
      { method: "POST", body: templateBody(body) },
      parse,
    ),

  listComponentTemplates: (host: string) =>
    request<ComponentTemplateSummary[]>(`/${encodeURIComponent(host)}/component-templates`, undefined, parse),

  getComponentTemplate: (host: string, name: string) =>
    request<ComponentTemplateDetail>(definitionPath(host, "component-templates", name), undefined, parse),

  putComponentTemplate: (host: string, name: string, body: ComponentTemplateDetail, revision: string | null) =>
    putDefinition(definitionPath(host, "component-templates", name), templateBody(body), revision),

  deleteComponentTemplate: (host: string, name: string) =>
    request(definitionPath(host, "component-templates", name), { method: "DELETE" }),

  threadPools: (host: string) => request<ThreadPoolStat[]>(`/${encodeURIComponent(host)}/nodes/thread-pools`),

  memoryStats: (host: string) => request<NodeMemoryStat[]>(`/${encodeURIComponent(host)}/nodes/memory-stats`),

  getAllocationExclusions: (host: string, signal?: AbortSignal) =>
    request<string[]>(`/${encodeURIComponent(host)}/nodes/allocation-exclusions`, { signal }),

  updateAllocationExclusions: (host: string, change: AllocationExclusionChange) =>
    request<string[]>(`/${encodeURIComponent(host)}/nodes/allocation-exclusions`, {
      method: "POST",
      body: JSON.stringify(change),
    }),

  updateClusterSettings: (host: string, body: { persistent?: Record<string, string | null>; transient?: Record<string, string | null> }) =>
    request(`/${encodeURIComponent(host)}/cluster/settings`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),

  getShardDetail: (host: string, index: string, shard: number, primary?: boolean) =>
    request<{
      shard: Record<string, unknown> | null;
      stats?: Record<string, unknown> | null;
      recovery?: Record<string, unknown> | null;
    }>(
      `/${encodeURIComponent(host)}/indices/${encodeURIComponent(index)}/shards/${shard}${
        // Filter by prirep to avoid matching multiple rows of the same shard.
        primary === undefined ? "" : `?prirep=${primary ? "p" : "r"}`
      }`,
    ),

  explainAllocation: (host: string, index: string, shard: number, primary: boolean) =>
    request<Record<string, unknown>>(
      `/${encodeURIComponent(host)}/indices/${encodeURIComponent(index)}/shards/${shard}/explain?prirep=${primary ? "p" : "r"}`,
      { method: "POST" },
    ),

  cancelShardAllocation: (host: string, index: string, shard: number, node: string) =>
    request(`/${encodeURIComponent(host)}/indices/${encodeURIComponent(index)}/shards/${shard}/cancel`, {
      method: "POST",
      body: JSON.stringify({ node }),
    }),

  listSnapshotRepositories: (host: string) =>
    request<SnapshotRepository[]>(`/${encodeURIComponent(host)}/snapshot-repositories`),

  updateRepositorySettings: (host: string, repo: string, settings: Record<string, string | null>) =>
    request(`/${encodeURIComponent(host)}/snapshot-repositories/${encodeURIComponent(repo)}/settings`, {
      method: "PUT",
      body: JSON.stringify(settings),
    }),

  listSnapshots: (host: string, repo: string, signal?: AbortSignal, recheck = false) =>
    request<SnapshotInfo[]>(
      `/${encodeURIComponent(host)}/snapshot-repositories/${encodeURIComponent(repo)}/snapshots` +
        (recheck ? "?recheck=true" : ""),
      { signal },
    ),

  /**
   * Every snapshot currently running, in one call. Polled while any snapshot
   * is in flight, in place of a per-snapshot snapshotStatus poll.
   */
  activeSnapshots: (host: string) =>
    request<ActiveSnapshot[]>(`/${encodeURIComponent(host)}/active-snapshots`),

  restoredIndices: (host: string) =>
    request<RestoredIndex[]>(`/${encodeURIComponent(host)}/restored-indices`),

  activeRestores: (host: string, signal?: AbortSignal) =>
    request<string[]>(`/${encodeURIComponent(host)}/active-restores`, { signal }),

  snapshotStatus: (host: string, repo: string, snapshot: string) =>
    request<{
      snapshots?: {
        shards_stats?: { done: number; total: number };
        // processed = bytes uploaded so far; shards_stats.done/total is too coarse (flips 0→1 at finish).
        stats?: { processed?: { size_in_bytes?: number }; total?: { size_in_bytes?: number } };
        // Per-index stats, only present once snapshot finishes (or per-index as each completes).
        indices?: Record<string, { stats?: { total?: { size_in_bytes?: number } } }>;
      }[];
    }>(
      `/${encodeURIComponent(host)}/snapshot-repositories/${encodeURIComponent(repo)}/snapshots/${encodeURIComponent(snapshot)}/status`,
    ),

  createSnapshot: (host: string, repo: string, snapshot: string, body: CreateSnapshotRequest) =>
    request(
      `/${encodeURIComponent(host)}/snapshot-repositories/${encodeURIComponent(repo)}/snapshots/${encodeURIComponent(snapshot)}`,
      { method: "PUT", body: JSON.stringify(body) },
    ),

  deleteSnapshot: (host: string, repo: string, snapshot: string) =>
    request(
      `/${encodeURIComponent(host)}/snapshot-repositories/${encodeURIComponent(repo)}/snapshots/${encodeURIComponent(snapshot)}`,
      { method: "DELETE" },
    ),

  restoreSnapshot: (host: string, repo: string, snapshot: string, body: RestoreSnapshotRequest) =>
    request<{ accepted: boolean; restoredIndexNames: string[] }>(
      `/${encodeURIComponent(host)}/snapshot-repositories/${encodeURIComponent(repo)}/snapshots/${encodeURIComponent(snapshot)}/restore`,
      { method: "POST", body: JSON.stringify(body) },
    ),

  cancelRestore: (host: string, index: string) =>
    request(
      `/${encodeURIComponent(host)}/indices/${encodeURIComponent(index)}/cancel-restore`,
      { method: "POST" },
    ),

  restoreProgress: (host: string, indices: string[], signal?: AbortSignal) =>
    request<RestoreProgress>(
      `/${encodeURIComponent(host)}/restore-progress?indices=${indices.map(encodeURIComponent).join(",")}`,
      { signal },
    ),

  getSnapshotRateSettings: (host: string, signal?: AbortSignal) =>
    request<SnapshotRateSetting[]>(`/${encodeURIComponent(host)}/snapshot-settings`, { signal }),

  updateSnapshotRateSettings: (host: string, settings: Record<string, string | null>) =>
    request(`/${encodeURIComponent(host)}/snapshot-settings`, {
      method: "PUT",
      body: JSON.stringify(settings),
    }),
};

export { ApiRequestError };
