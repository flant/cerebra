// Node summaries and the per-node thread pool and memory stats.
import type { NodeMemoryStat, NodeSummary, ShardInfo, ThreadPoolStat } from "../../src/api/types";
import type { NodeOpts } from "./types";
import { GB, MB, fnv, humanSize, pad } from "./util";

/** Load average from the node name alone: 12-62% of the cores, never tied to CPU, always below the 70% warn level. */
function loadFor(name: string, cores: number): number {
  return Math.round((0.12 + ((fnv(name) % 1000) / 1000) * 0.5) * cores * 100) / 100;
}

export function buildNodes(opts: NodeOpts, rng: () => number): NodeSummary[] {
  const nodes: NodeSummary[] = [];
  const heapMax = 31 * GB;
  const ramTotal = 64 * GB;
  for (let i = 0; i < opts.count; i += 1) {
    const n = i + 1;
    const o = opts.hot[i] ?? opts.warm?.[i] ?? {};
    const disk = o.disk ?? 38 + rng() * 34;
    const heap = o.heap ?? 42 + rng() * 28;
    const cpu = o.cpu ?? 12 + rng() * 45;
    const diskUsed = (opts.diskTotalBytes * disk) / 100;
    const name = `os-data-${pad(n)}`;
    const zone = ["zone-a", "zone-b", "zone-c"][i % 3];
    nodes.push({
      id: `Xk3${pad(n, 2)}qWc7TqGvB0nJm2d${pad(n, 2)}Lg`,
      name,
      ip: `10.40.${i % 3}.${10 + n}`,
      roles: i < opts.masters ? ["d", "i", "m"] : ["d", "i"],
      master: i === 0,
      heapPercent: Math.round(heap),
      heapUsedBytes: Math.round((heapMax * heap) / 100),
      heapMaxBytes: heapMax,
      heapUsed: humanSize((heapMax * heap) / 100),
      heapMax: humanSize(heapMax),
      ramPercent: Math.round(70 + rng() * 25),
      cpu: Math.round(cpu),
      load1m: loadFor(name, 8),
      cpuCores: 8,
      allocatedCpus: 8,
      ramTotalBytes: ramTotal,
      ramTotal: humanSize(ramTotal),
      diskUsedPercent: Math.round(disk * 10) / 10,
      diskAvailBytes: Math.round(opts.diskTotalBytes - diskUsed),
      diskTotalBytes: opts.diskTotalBytes,
      diskAvail: humanSize(opts.diskTotalBytes - diskUsed),
      diskTotal: humanSize(opts.diskTotalBytes),
      uptime: `${(3 + rng() * 40).toFixed(1)}d`,
      shards: 0,
      version: "7.17.0",
      attributes: { zone, rack: `r${(i % 5) + 1}` },
    });
  }
  // Applied after the draws above so the rng sequence, and every other value, stays as it was.
  for (const [i, o] of Object.entries(opts.loadHot ?? {})) {
    const n = nodes[Number(i)];
    n.cpu = o.cpu;
    n.load1m = Math.round(o.loadPerCore * (n.cpuCores ?? 8) * 100) / 100;
  }
  return nodes;
}

/** Fills each node's shard count from the shard list. */
export function assignShardCounts(nodes: NodeSummary[], shards: ShardInfo[]): void {
  const perNode = new Map<string, number>();
  for (const sh of shards) if (sh.node) perNode.set(sh.node, (perNode.get(sh.node) ?? 0) + 1);
  for (const n of nodes) n.shards = perNode.get(n.name) ?? 0;
}

// A real cluster answers with ~70 pools per node, most of them idle and some
// named past 40 characters - the widest state the dialog has to size for.
const IDLE_POOLS = [
  "analyze", "fetch_shard_started", "fetch_shard_store", "flush", "generic",
  "listener", "opensearch_ml_predict", "opensearch_ml_train", "refresh",
  "remote_recovery", "search_throttled", "system_read", "system_write",
  "translog_sync", "warmer",
  "_plugin_geospatial_ip2geo_datasource_update",
  "opensearch_asynchronous_search_generic",
];

export function buildThreadPools(nodes: NodeSummary[], rng: () => number): ThreadPoolStat[] {
  const pools = ["write", "search", "get", "management", "snapshot", "force_merge"];
  const out: ThreadPoolStat[] = [];
  for (const n of nodes) {
    for (const pool of IDLE_POOLS) {
      out.push({ nodeName: n.name, pool, active: 0, queue: 0, rejected: 0, completed: 0, largest: 0, size: 0 });
    }
    for (const pool of pools) {
      out.push({
        nodeName: n.name,
        pool,
        active: Math.floor(rng() * (pool === "write" ? 6 : 3)),
        queue: n.cpu > 85 && pool === "write" ? 40 + Math.floor(rng() * 60) : Math.floor(rng() * 3),
        rejected: n.cpu > 85 && pool === "write" ? 120 : 0,
        completed: Math.floor(rng() * 50_000_000),
        largest: 8 + Math.floor(rng() * 8),
        size: pool === "write" ? 9 : pool === "search" ? 13 : 5,
      });
    }
  }
  return out;
}

export function buildMemoryStats(nodes: NodeSummary[], rng: () => number): NodeMemoryStat[] {
  return nodes.map((n) => ({
    nodeName: n.name,
    jvmPools: [
      { pool: "young", usedBytes: Math.round(2 * GB * (0.3 + rng() * 0.5)), maxBytes: 0, peakUsedBytes: 2 * GB },
      { pool: "survivor", usedBytes: Math.round(100 * MB * rng()), maxBytes: 0, peakUsedBytes: 160 * MB },
      { pool: "old", usedBytes: n.heapUsedBytes, maxBytes: n.heapMaxBytes, peakUsedBytes: n.heapMaxBytes * 0.9, usagePercent: n.heapPercent },
    ],
    breakers: ["parent", "fielddata", "request", "in_flight_requests", "accounting"].map((b) => ({
      breaker: b,
      estimatedBytes: Math.round(rng() * 4 * GB),
      limitBytes: b === "parent" ? Math.round(n.heapMaxBytes * 0.95) : Math.round(n.heapMaxBytes * 0.4),
      tripped: b === "parent" && n.heapPercent > 85 ? 3 : 0,
    })),
  }));
}
