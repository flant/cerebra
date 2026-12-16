import type { Page } from "@playwright/test";
import { buildScenario, NOW_MS } from "../../web/frontend/e2e/fixtures/generator";
import { CONFIGS } from "../../web/frontend/e2e/fixtures/scenarios";
import { installMockApi } from "../../web/frontend/e2e/fixtures/mockApi";
import { DAY, GB, humanSize } from "../../web/frontend/e2e/fixtures/util";

export async function installCluster(page: Page, missing: string[]) {
  // The fixture generator reads CONFIGS synchronously. Keep this override in the demo worker.
  const original = CONFIGS.S;
  CONFIGS.S = {
    ...original, host: "demo", clusterName: "search-demo", withSystem: false,
    nodes: {
      count: 6, masters: 3, diskTotalBytes: 512 * GB,
      hot: { 2: { heap: 81, cpu: 74 } }, loadHot: { 4: { cpu: 12, loadPerCore: 1.2 } },
    },
    series: ["logs-api", "logs-worker", "logs-gateway", "logs-audit"].map((prefix, i) => ({
      prefix, kind: "daily", count: 10, primaries: 2, replicas: 1, shardGb: 9 + i,
    })),
    coverage: 1, repos: [{ name: "daily", bucket: "demo-backups", count: 7, inProgress: 0, failed: 0, partial: 0 }],
  };
  const sc = buildScenario("S");
  CONFIGS.S = original;
  sc.me.version = "dev";
  const { nodes, shards, indices } = sc.overview;
  for (const node of nodes) {
    node.version = "2.19.4";
    const used = shards.filter(s => s.node === node.name).reduce((sum, s) => sum + s.storeBytes!, 0);
    node.diskUsedPercent = Math.round(1000 * used / node.diskTotalBytes!) / 10;
    node.diskAvailBytes = node.diskTotalBytes! - used;
    node.diskAvail = humanSize(node.diskAvailBytes);
  }
  const sizes: Record<string, number> = {};
  for (const index of indices) {
    const copies = shards.filter(s => s.index === index.name);
    sizes[index.name] = copies.filter(s => s.primary).reduce((sum, s) => sum + s.storeBytes!, 0);
    index.storeSizeBytes = sizes[index.name] * 2;
    index.storeSize = humanSize(index.storeSizeBytes);
  }
  for (const [day, snapshot] of sc.snapshots.daily.entries()) {
    const cutoff = new Date(NOW_MS - (day + 2) * DAY).toISOString().slice(0, 10).replaceAll("-", ".");
    snapshot.indices = indices.filter(i => i.hasSnapshot && i.name.slice(-10) <= cutoff).map(i => i.name);
    snapshot.shardsTotal = snapshot.shardsSuccessful = snapshot.indices.length * 2;
    snapshot.totalBytes = snapshot.indices.reduce((sum, name) => sum + sizes[name], 0);
    snapshot.version = nodes[0].version;
  }
  await installMockApi(page, sc, missing);
  // Keep the selected copy and the per-index byte count consistent with Overview.
  await page.route(/\/indices\/[^/]+\/shards\/\d+/, route => {
    const url = new URL(route.request().url());
    const parts = url.pathname.split("/");
    const primary = url.searchParams.get("prirep") !== "r";
    const s = shards.find(row => row.index === parts.at(-3) && row.shard === Number(parts.at(-1)) && row.primary === primary)!;
    const node = nodes.find(n => n.name === s.node)!;
    const docs = Math.floor(indices.find(i => i.name === s.index)!.docsCount / 2);
    return route.fulfill({ json: {
      shard: { index: s.index, shard: String(s.shard), prirep: primary ? "p" : "r", state: s.state,
        docs: String(docs), store: String(s.storeBytes), ip: node.ip, node: node.name },
      stats: { docs: { count: docs }, store: { size_in_bytes: s.storeBytes } },
    } });
  });
  await page.route(/\/snapshots\/[^/]+\/status$/, route => {
    const name = new URL(route.request().url()).pathname.split("/").at(-2);
    const snap = sc.snapshots.daily.find(s => s.name === name)!;
    const total = (bytes: number) => ({ total: { size_in_bytes: bytes }, processed: { size_in_bytes: bytes } });
    return route.fulfill({ json: { snapshots: [{
      shards_stats: { total: snap.shardsTotal, done: snap.shardsSuccessful }, stats: total(snap.totalBytes!),
      indices: Object.fromEntries(snap.indices.map(i => [i, { stats: total(sizes[i]) }])),
    }] } });
  });
  await page.clock.setFixedTime(new Date(NOW_MS));
}
