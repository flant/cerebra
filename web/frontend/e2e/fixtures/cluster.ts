// Cluster-level payloads: health, settings and the signed-in user.
import type { ClusterHealth, IndexSummary, Me, ShardInfo } from "../../src/api/types";
import type { Scenario } from "./types";
import { pad } from "./util";

export function buildHealth(clusterName: string, nodeCount: number, indices: IndexSummary[], shards: ShardInfo[]): ClusterHealth {
  const count = (state: string) => shards.filter((s) => s.state === state).length;
  const unassigned = count("UNASSIGNED");
  const status = indices.some((i) => i.health === "red") ? "red" : unassigned > 0 || count("INITIALIZING") > 0 ? "yellow" : "green";
  const active = shards.filter((s) => s.state === "STARTED" || s.state === "RELOCATING").length;
  return {
    clusterName,
    status,
    numberOfNodes: nodeCount,
    numberOfDataNodes: nodeCount,
    activePrimaryShards: shards.filter((s) => s.primary && (s.state === "STARTED" || s.state === "RELOCATING")).length,
    activeShards: active,
    relocatingShards: count("RELOCATING"),
    initializingShards: count("INITIALIZING"),
    unassignedShards: unassigned,
    activeShardsPercentAsNumber: Math.round((active / Math.max(1, shards.length)) * 1000) / 10,
    diskWatermarkLowPercent: 85,
    diskWatermarkHighPercent: 90,
    heapWarnPercent: 75,
    heapDangerPercent: 85,
    cpuWarnPercent: 70,
    cpuDangerPercent: 85,
    loadWarnPercent: 70,
    loadDangerPercent: 100,
  };
}

export function buildMe(): Me {
  return {
    username: "demo.admin",
    role: "admin",
    permissions: [
      "cluster:read",
      "cluster:settings:write",
      "index:write",
      "index:recover",
      "index:delete",
      "index:settings:write",
      "shard:relocate",
      "index:template:read",
      "index:template:write",
      "snapshot:read",
      "snapshot:write",
      "snapshot:restore:global-state",
      "snapshot:delete",
    ],
    polling: { snapshotProgressSeconds: 15, snapshotListSeconds: 300, restoreProgressLimit: 32 },
    version: "v1.14.0",
  };
}

export function buildClusterSettings(): Scenario["clusterSettings"] {
  const defaults: Record<string, string> = {
    "cluster.routing.allocation.enable": "all",
    "cluster.routing.allocation.disk.threshold_enabled": "true",
    "cluster.routing.allocation.disk.watermark.low": "85%",
    "cluster.routing.allocation.disk.watermark.high": "90%",
    "cluster.routing.allocation.disk.watermark.flood_stage": "95%",
    "cluster.routing.allocation.cluster_concurrent_rebalance": "2",
    "cluster.routing.allocation.node_concurrent_incoming_recoveries": "2",
    "cluster.routing.allocation.node_concurrent_outgoing_recoveries": "2",
    "cluster.routing.allocation.node_concurrent_recoveries": "2",
    "cluster.routing.allocation.node_initial_primaries_recoveries": "4",
    "indices.recovery.max_bytes_per_sec": "40mb",
  };
  const groups = ["indices.breaker", "indices.fielddata", "indices.queries", "search", "thread_pool", "transport", "http", "gateway", "discovery", "action", "bootstrap", "network", "node", "script", "xpack"];
  for (const g of groups) {
    for (let i = 0; i < 9; i += 1) defaults[`${g}.setting_${pad(i)}.generic_option_name_${i}`] = i % 2 === 0 ? "true" : String(i * 16);
  }
  return {
    persistent: {
      "cluster.routing.allocation.disk.watermark.low": "85%",
      "cluster.routing.allocation.disk.watermark.high": "90%",
      "indices.recovery.max_bytes_per_sec": "120mb",
      "cluster.max_shards_per_node": "1500",
    },
    transient: {},
    defaults,
  };
}
