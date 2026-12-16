// Synthetic, deterministic cluster fixtures. Shapes mirror src/api/types.ts.
// Every name here is generic on purpose: no real hosts, domains or clients.
// The pieces live in per-area modules (cluster, nodes, indices, snapshots); this
// file composes them and keeps the exports the rest of the harness imports.
import { buildClusterSettings, buildHealth, buildMe } from "./cluster";
import { buildIndexLayout, expandSeries, systemIndices } from "./indices";
import { assignShardCounts, buildMemoryStats, buildNodes, buildThreadPools } from "./nodes";
import { CONFIGS } from "./scenarios";
import { buildSnapshotData } from "./snapshots";
import { buildComponentTemplates } from "./componentTemplates";
import { buildIndexTemplates } from "./templates";
import type { Scenario, ScenarioConfig, ScenarioId } from "./types";
import { NOW_MS, mulberry32 } from "./util";

export type { Scenario, ScenarioId };
export { NOW_MS };

export function buildScenario(id: ScenarioId): Scenario {
  return generate(CONFIGS[id]);
}

// The rng is shared and order-sensitive: series, nodes and index layout draw from it
// in this order, and thread pools and memory stats last, so existing renders stay stable.
function generate(cfg: ScenarioConfig): Scenario {
  const rng = mulberry32(cfg.seed);
  const specs = [...expandSeries(cfg.series, rng), ...(cfg.withSystem ? systemIndices() : [])];
  const nodes = buildNodes(cfg.nodes, rng);
  const { indices, shards, unassignedPrimaries, failedAllocations } = buildIndexLayout(cfg, specs, nodes, rng);
  assignShardCounts(nodes, shards);
  const health = buildHealth(cfg.clusterName, nodes.length, indices, shards);
  const { repositories, snapshots, activeSnapshots, restoredIndices, activeRestores } = buildSnapshotData(cfg, indices);

  return {
    id: cfg.id,
    host: cfg.host,
    me: buildMe(),
    overview: {
      health,
      indices,
      nodes,
      shards,
      snapshotCache: { refreshedAt: new Date(NOW_MS - 2 * 60_000).toISOString() },
    },
    repositories,
    snapshots,
    activeSnapshots,
    restoredIndices,
    activeRestores,
    unassignedPrimaries,
    failedAllocations,
    clusterSettings: buildClusterSettings(),
    threadPools: buildThreadPools(nodes, rng),
    memoryStats: buildMemoryStats(nodes, rng),
    indexTemplates: buildIndexTemplates(),
    componentTemplates: buildComponentTemplates(),
  };
}

/** An index that is open, healthy, has snapshot coverage and a long name: good drawer subject. */
export function featuredIndex(sc: Scenario): string {
  const open = sc.overview.indices.filter((i) => i.status === "open" && i.health === "green" && i.hasSnapshot && !i.name.startsWith("."));
  // Aliases first, a preference rather than a filter: the drawer renders them,
  // so a subject without any leaves that section unrendered at every viewport.
  open.sort(
    (a, b) =>
      (b.aliases?.length ?? 0) - (a.aliases?.length ?? 0) ||
      b.storeSizeBytes - a.storeSizeBytes ||
      a.name.localeCompare(b.name),
  );
  return open[0]?.name ?? sc.overview.indices[0].name;
}
