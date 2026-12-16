// Index series, per-index health problems and the shard layout over the nodes.
import type { IndexSummary, NodeSummary, ShardInfo, UnassignedPrimaryShard } from "../../src/api/types";
import type { IndexSpec, ScenarioConfig, Series } from "./types";
import { DAY, GB, MB, NOW_MS, dateParts, fnv, humanSize, pad } from "./util";

export function expandSeries(series: Series[], rng: () => number): IndexSpec[] {
  const out: IndexSpec[] = [];
  for (const s of series) {
    for (let i = 0; i < s.count; i += 1) {
      const createdMs = NOW_MS - i * DAY;
      let name: string;
      if (s.kind === "daily") {
        const { y, m, d } = dateParts(createdMs);
        const sep = s.sep ?? ".";
        name = `${s.prefix}-${y}${sep}${m}${sep}${d}`;
      } else {
        name = `${s.prefix}-${pad((s.firstSeq ?? 1) + s.count - 1 - i, 6)}`;
      }
      const jitter = 0.55 + rng() * 0.9;
      out.push({
        name,
        system: false,
        createdMs,
        primaries: s.primaries,
        replicas: s.replicas,
        shardBytes: Math.round(s.shardGb * GB * jitter),
      });
    }
  }
  return out;
}

export function systemIndices(): IndexSpec[] {
  const mk = (name: string, mb: number, replicas = 1): IndexSpec => ({
    name,
    system: true,
    createdMs: NOW_MS - 400 * DAY,
    primaries: 1,
    replicas,
    shardBytes: mb * MB,
  });
  return [
    mk(".kibana_1", 38),
    mk(".kibana_task_manager_1", 4),
    mk(".apm-agent-configuration", 1),
    mk(".opendistro-ism-config", 2),
    mk(".security-7", 3),
    mk(".tasks", 1),
  ];
}

export interface IndexLayout {
  indices: IndexSummary[];
  shards: ShardInfo[];
  unassignedPrimaries: UnassignedPrimaryShard[];
  failedAllocations: UnassignedPrimaryShard[];
}

/** Marks the problem indices, then lays every index's shards out over the nodes. */
export function buildIndexLayout(cfg: ScenarioConfig, specs: IndexSpec[], nodes: NodeSummary[], rng: () => number): IndexLayout {
  const N = nodes.length;
  const userSpecs = specs.filter((s) => !s.system);
  const bySize = [...userSpecs].sort((a, b) => b.shardBytes * b.primaries - a.shardBytes * a.primaries);
  const top = bySize.slice(0, Math.min(120, bySize.length));
  const taken = new Set<string>();
  const pick = (pool: IndexSpec[], n: number): Set<string> => {
    const chosen = new Set<string>();
    const candidates = pool.filter((s) => !taken.has(s.name));
    for (let guard = 0; chosen.size < n && guard < n * 50 && candidates.length > 0; guard += 1) {
      const s = candidates[Math.floor(rng() * candidates.length)];
      if (!chosen.has(s.name)) {
        chosen.add(s.name);
        taken.add(s.name);
      }
    }
    return chosen;
  };
  const red = pick(top, cfg.red);
  const relocating = pick(top, cfg.relocating);
  const initializing = pick(top, cfg.initializing);
  const yellow = pick(
    [...top, ...userSpecs.filter((_, i) => i % 5 === 0)],
    cfg.yellow,
  );
  const olderDaily = userSpecs.filter((s) => s.createdMs < NOW_MS - 20 * DAY);
  const closed = pick(olderDaily, cfg.closed);
  const aliased = pick(userSpecs.filter((s) => s.createdMs > NOW_MS - 3 * DAY), cfg.aliased);

  const indices: IndexSummary[] = [];
  const shards: ShardInfo[] = [];
  const unassignedPrimaries: UnassignedPrimaryShard[] = [];
  const failedAllocations: UnassignedPrimaryShard[] = [];
  const reasons = ["NODE_LEFT", "ALLOCATION_FAILED", "CLUSTER_RECOVERED", "INDEX_CREATED"];

  for (const s of specs) {
    const isClosed = closed.has(s.name);
    const covered = s.system ? false : rng() < cfg.coverage && s.createdMs < NOW_MS - 1 * DAY;
    const aliasList: string[] = [];
    if (aliased.has(s.name)) {
      const base = s.name.replace(/-\d{4}[.-]\d{2}[.-]\d{2}$|-\d{6}$/, "");
      // Four, so the drawer's alias list renders past its collapse threshold.
      aliasList.push(`${base}-write`, `${base}-read`, `${base}-search`, `${base}-archive`);
    }
    if (s.name === ".kibana_1") aliasList.push(".kibana");
    if (s.name === ".kibana_task_manager_1") aliasList.push(".kibana_task_manager");

    let health: string = "green";
    if (red.has(s.name)) health = "red";
    else if (yellow.has(s.name) || initializing.has(s.name)) health = "yellow";
    if (isClosed) health = "";

    const totalShards = s.primaries * (1 + s.replicas);
    const storeBytes = isClosed ? 0 : s.shardBytes * totalShards;
    const docs = isClosed ? 0 : Math.round((s.shardBytes * s.primaries) / 620);

    indices.push({
      name: s.name,
      health,
      status: isClosed ? "close" : "open",
      primary: s.primaries,
      replica: s.replicas,
      docsCount: docs,
      docsDeleted: isClosed ? 0 : Math.round(docs * 0.004),
      storeSize: isClosed ? "" : humanSize(storeBytes),
      storeSizeBytes: storeBytes,
      aliases: aliasList.length > 0 ? aliasList : undefined,
      hasSnapshot: covered,
    });
    if (isClosed) continue;

    const h = fnv(s.name);
    for (let sh = 0; sh < s.primaries; sh += 1) {
      const pNode = (h + sh * 7) % N;
      const used = new Set<number>([pNode]);
      const bytes = Math.round(s.shardBytes * (0.85 + ((h >>> (sh % 8)) % 30) / 100));
      const primaryUnassigned = red.has(s.name) && sh === 0;
      if (primaryUnassigned) {
        shards.push({ index: s.name, shard: sh, primary: true, state: "UNASSIGNED", node: "" });
        unassignedPrimaries.push({ index: s.name, shard: sh, unassignedReason: reasons[h % reasons.length] });
      } else {
        const isReloc = relocating.has(s.name) && sh === 0;
        let dest = -1;
        if (isReloc) {
          dest = (pNode + 5 + (h % 4)) % N;
          used.add(dest);
        }
        shards.push({
          index: s.name,
          shard: sh,
          primary: true,
          state: isReloc ? "RELOCATING" : "STARTED",
          node: nodes[pNode].name,
          ...(isReloc ? { relocatingTo: nodes[dest].name } : {}),
          storeBytes: bytes,
        });
      }
      for (let r = 0; r < s.replicas; r += 1) {
        let rNode = (pNode + 1 + ((h >>> 3) % 5) + r * 3) % N;
        for (let guard = 0; used.has(rNode) && guard < N; guard += 1) rNode = (rNode + 1) % N;
        used.add(rNode);
        const replicaUnassigned = (yellow.has(s.name) || red.has(s.name)) && sh === 0 && r === 0;
        const replicaInit = initializing.has(s.name) && sh === 0 && r === 0;
        if (replicaUnassigned) {
          shards.push({ index: s.name, shard: sh, primary: false, state: "UNASSIGNED", node: "" });
          if (!red.has(s.name) && failedAllocations.length < 4) {
            failedAllocations.push({ index: s.name, shard: sh, unassignedReason: "ALLOCATION_FAILED" });
          }
        } else if (replicaInit) {
          shards.push({
            index: s.name,
            shard: sh,
            primary: false,
            state: "INITIALIZING",
            node: nodes[rNode].name,
            storeBytes: Math.round(bytes * 0.4),
          });
        } else {
          shards.push({ index: s.name, shard: sh, primary: false, state: "STARTED", node: nodes[rNode].name, storeBytes: bytes });
        }
      }
    }
  }

  return { indices, shards, unassignedPrimaries, failedAllocations };
}
