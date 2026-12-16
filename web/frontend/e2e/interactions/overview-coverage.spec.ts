import { expect, test as base, type Page } from "@playwright/test";
import { buildHealth } from "../fixtures/cluster";
import { buildScenario, NOW_MS, type Scenario } from "../fixtures/generator";
import { installMockApi } from "../fixtures/mockApi";
import { GB } from "../fixtures/util";
import { spyOn } from "./helpers";

const test = base.extend<{ sc: Scenario }>({
  sc: async ({ page }, provideScenario) => {
    const sc = buildScenario("S");
    const unmocked: string[] = [];
    await installMockApi(page, sc, unmocked);
    await provideScenario(sc);
    expect(unmocked).toEqual([]);
  },
});

test.use({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });

// A small board with known totals, one backed-up index, one empty target
// for orders[0] and a different index to catch cross-index drops.
function board(sc: Scenario) {
  const view = sc.overview;
  const [a, b, c] = view.nodes.map(n => n.name);
  const index = view.indices[0];
  view.indices = [
    { ...index, name: "orders", docsCount: 1234, storeSizeBytes: 4 * GB, hasSnapshot: true, replica: 1 },
    { ...index, name: "events", docsCount: 5, storeSizeBytes: GB, hasSnapshot: false, replica: 0 },
  ];
  view.shards = [
    { index: "orders", shard: 0, primary: true, state: "STARTED", node: a },
    { index: "orders", shard: 0, primary: false, state: "STARTED", node: b },
    { index: "events", shard: 0, primary: true, state: "STARTED", node: a },
  ];
  view.health = buildHealth("test-cluster", view.nodes.length, view.indices, view.shards);
  return { a, b, c };
}

async function pauseTime(page: Page) {
  await page.clock.install({ time: new Date(NOW_MS) });
  await page.clock.pauseAt(new Date(NOW_MS + 1000));
}

const cell = (page: Page, index: string, node: string) =>
  page.locator(`[data-index-name="${index}"][data-node-name="${node}"]`);
const indices = (page: Page) => page.locator("button[data-index-label]");
const headers = (page: Page) => page.locator('[data-e2e="node-header"]');
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

for (const view of ["overview", "nodes"]) {
  test(`${view} adapts polls and recovers stale data`, async ({ page, sc }) => {
    await pauseTime(page);
    const { c } = board(sc);
    const { nodes, shards } = sc.overview;
    let polls = 0;
    await page.route("**/api/*/overview", route => {
      polls++;
      if (polls === 4) return route.fulfill({ status: 502, json: { error: "poll unavailable" } });
      nodes[0].cpu = 10 + polls;
      return route.fallback();
    });
    await page.goto(`/${sc.host}/${view}`);
    const cpu = view === "overview" ? headers(page).first().locator('[data-metric="cpu"]') : page.locator('td[data-label="CPU"]').first();
    await expect(cpu).toContainText("11%");
    async function tick(delay: number, next: number) {
      await page.clock.fastForward(delay - 1);
      expect(polls).toBe(next - 1);
      await page.clock.fastForward(1);
      if (next !== 4) await expect(cpu).toContainText(`${10 + next}%`);
    }
    Object.assign(shards[0], { state: "RELOCATING", relocatingTo: c });
    await tick(10_000, 2);
    delete shards[0].relocatingTo;
    shards[0].state = "INITIALIZING";
    await tick(1500, 3);
    shards[0].state = "STARTED";
    await tick(1500, 4);
    const warning = page.locator('[data-e2e="stale-banner"]');
    await expect(warning).toContainText("poll unavailable");
    await expect(cpu).toContainText("13%");
    await tick(10_000, 5);
    await expect(warning).toHaveCount(0);
    await tick(10_000, 6);
  });
}

test("overview distinguishes initial failure and missing details", async ({ page, sc }) => {
  await pauseTime(page);
  sc.overview.unavailable = ["aliases", "watermarks"];
  await page.route("**/api/*/overview", route =>
    route.fulfill({ status: 502, json: { error: "health unavailable" } }), { times: 1 });
  await page.goto(`/${sc.host}/overview`);
  await expect(page.getByText("Failed to load overview: health unavailable")).toBeVisible();
  await page.clock.fastForward(10_000);
  await expect(page.getByRole("status").filter({ hasText: "Some cluster details" })).toContainText("aliases, watermarks");
  await expect(indices(page).first()).toBeVisible();
});

test("health totals and shortcuts", async ({ page, sc }) => {
  const { a, b, c } = board(sc);
  sc.overview.nodes.forEach((node, i) => {
    node.diskTotalBytes = (i + 1) * GB;
    node.diskUsedPercent = [80, 90, 85][i];
  });
  await page.goto(`/${sc.host}/overview`);
  await expect(page.getByText("test-cluster")).toBeVisible();
  await expect(page.getByText("green", { exact: true })).toBeVisible();
  for (const [label, value] of [
    ["Active shards", "3"], ["Indices", "2"], ["Data nodes", "3"], ["Docs", "1,239"],
    ["Size", "5.0gb"], ["Disk capacity", "6.0gb"],
  ]) {
    await expect(page.getByText(`${value}${label}`, { exact: true })).toBeVisible();
  }
  const disk = page.locator('[data-tooltip="Sort nodes by disk usage"]');
  await expect(disk).toContainText("85.0%");
  await expect(disk.getByText("85.0%")).toHaveClass(/statValueWarn/);
  await expect(headers(page)).toHaveText([new RegExp(a), new RegExp(b), new RegExp(c)]);
  await disk.click();
  await expect(headers(page)).toHaveText([new RegExp(b), new RegExp(c), new RegExp(a)]);
  const nodes = page.locator('[data-tooltip="Open Nodes view"]');
  await expect(nodes).toContainText("3");
  await nodes.click();
  await expect(page).toHaveURL(/\/nodes$/);
});

test("reset clears query preselection", async ({ page, sc }) => {
  const { b } = board(sc);
  await page.goto(`/${sc.host}/overview?index=orders&node=${b}`);
  await expect(indices(page)).toHaveText(["orders"]);
  await expect(headers(page)).toHaveText([new RegExp(b)]);
  const reset = page.getByRole("button", { name: /Reset/ });
  await reset.click();
  await expect(page).toHaveURL(/\/overview$/);
  await expect(indices(page)).toHaveText(["orders", "events"]);
  await expect(headers(page)).toHaveCount(3);
});

test("multi-select and snapshot filters", async ({ page, sc }) => {
  const { a, b } = board(sc);
  sc.overview.indices.push(
    { ...sc.overview.indices[0], name: "archived", status: "close" },
    { ...sc.overview.indices[1], name: ".system" },
  );
  sc.overview.shards.push({ ...sc.overview.shards[2], index: ".system" });
  sc.restoredIndices = [{ index: "events", alias: "restored", restoredAt: new Date(NOW_MS).toISOString() }];
  await page.goto(`/${sc.host}/overview`);
  const reset = page.getByRole("button", { name: /Reset/ });
  await expect(indices(page)).toHaveText(["orders", "events"]);
  const toolbar = page.locator('[data-e2e="overview-toolbar"]');
  await toolbar.getByRole("button", { name: /Filter nodes/ }).click();
  for (const name of [a, b]) await toolbar.getByRole("button", { name, exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(headers(page)).toHaveText([new RegExp(a), new RegExp(b)]);
  await toolbar.getByRole("button", { name: /Filter indices/ }).click();
  await page.getByPlaceholder("Type to filter…").fill("event");
  await expect(indices(page)).toHaveCount(2);
  await button(page, "Select all").click();
  await expect(indices(page)).toHaveText(["events"]);
  await button(page, "Clear selection").click();
  await page.keyboard.press("Escape");
  await expect(indices(page)).toHaveCount(2);
  await button(page, "Backed up").click();
  await expect(indices(page)).toHaveText(["orders"]);
  await button(page, "No backup").click();
  await expect(indices(page)).toHaveText(["events"]);
  await button(page, "System").click();
  await expect(indices(page)).toHaveCount(2);
  await expect(button(page, ".system")).toBeVisible();
  await button(page, "Restored").click();
  await expect(indices(page)).toHaveText(["events"]);
  await reset.click();
  await button(page, "Closed").click();
  await button(page, "archived").click();
  const actions = page.locator('[data-e2e="index-actions"]');
  await expect(actions.getByRole("button", { name: "Open", exact: true })).toBeEnabled();
  await expect(actions.getByRole("button", { name: /Refresh|Clear cache|Flush|Force merge|Close index/ })).toHaveCount(0);
});

test("live shard status clears the affected filter", async ({ page, sc }) => {
  await pauseTime(page);
  const { c } = board(sc);
  const view = sc.overview;
  const original = structuredClone(view);
  Object.assign(view.shards[0], { state: "RELOCATING", relocatingTo: c });
  view.shards[1].state = "INITIALIZING";
  view.shards.push({ ...view.shards[0], shard: 1, state: "UNASSIGNED", node: "", relocatingTo: undefined });
  view.health = buildHealth("test-cluster", view.nodes.length, view.indices, view.shards);
  await page.goto(`/${sc.host}/overview`);
  const notes = page.getByText(/^1 (relocating|initializing|unassigned) shard$/);
  await expect(notes).toHaveCount(3);
  await button(page, "show only affected indices").click();
  await expect(indices(page)).toHaveText(["orders"]);
  sc.overview = original;
  await page.clock.fastForward(1500);
  await expect(notes).toHaveCount(0);
  await expect(button(page, "show all indices")).toHaveCount(0);
  await expect(indices(page)).toHaveText(["orders", "events"]);
});

test("cache refresh precedes the new overview", async ({ page, sc }) => {
  await pauseTime(page);
  const log: string[] = [];
  await page.route(/\/api\/[^/]+\/(snapshot-cache\/refresh|overview)$/, route => {
    const req = route.request();
    log.push(`${req.method()} ${req.url().split("/").at(-1)}`);
    if (req.method() === "POST") sc.overview.snapshotCache = { refreshedAt: new Date(NOW_MS).toISOString() };
    return route.fallback();
  });
  await page.goto(`/${sc.host}/overview`);
  const pill = page.getByRole("button", { name: /Snapshots ·/ });
  await expect(pill).toContainText("11:58:00 AM");
  await pill.click();
  await expect(pill).toContainText("12:00:00 PM");
  expect(log).toEqual(["GET overview", "POST refresh", "GET overview"]);
  delete sc.overview.snapshotCache;
  await page.reload();
  await expect(indices(page).first()).toBeVisible();
  await expect(pill).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Retry failed allocations/ })).toHaveCount(0);
});

test("retry allocations waits for confirmation", async ({ page, sc }) => {
  await pauseTime(page);
  board(sc);
  sc.failedAllocations = [{ index: "orders", shard: 0, unassignedReason: "ALLOCATION_FAILED" }];
  const retry = button(page, "Retry failed allocations (1)");
  const posted = await spyOn(page, "POST", /\/cluster\/retry-failed-allocations$/);
  await page.goto(`/${sc.host}/overview`);
  await retry.click();
  const dialog = page.getByRole("alertdialog", { name: "Retry failed allocations" });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(posted).toHaveLength(0);
  await retry.click();
  sc.overview.health.clusterName = "refreshed";
  await dialog.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByText("refreshed", { exact: true })).toBeVisible();
  expect(posted).toHaveLength(1);
});

for (const layout of ["Table", "Matrix"]) {
  test(`${layout} restricts shard drops and mirrors relocation`, async ({ page, sc }) => {
    const { a, b, c } = board(sc);
    const { shards } = sc.overview;
    Object.assign(shards[0], { state: "RELOCATING", relocatingTo: c });
    shards[2].state = "INITIALIZING";
    shards.push({ index: "events", primary: false, shard: 1, state: "UNASSIGNED", node: "" });
    const moves = await spyOn(page, "POST", /\/shards\/relocate$/);
    await page.goto(`/${sc.host}/overview`);
    await expect(button(page, "Table")).toHaveAttribute("aria-pressed", "true");
    if (layout === "Matrix") await button(page, layout).click();
    const source = cell(page, "orders", a).getByRole("button", { name: /RELOCATING/ });
    const ghost = cell(page, "orders", c).getByRole("button", { name: /RELOCATING/ });
    const unassigned = page.getByRole("button", { name: /Shard 1 · UNASSIGNED/ });
    await expect(source).toHaveAttribute("data-shard-key", /.+/);
    for (const chip of [ghost, unassigned]) {
      await expect(chip).toBeVisible();
      await expect(chip).not.toHaveAttribute("data-shard-key", /.+/);
    }
    await source.click({ button: "right" });
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem", { name: /Inspect/ })).toBeVisible();
    await expect(menu).not.toContainText("Move to node");
    await page.keyboard.press("Escape");

    const initializing = cell(page, "events", a).getByRole("button", { name: /INITIALIZING/ });
    await initializing.dragTo(cell(page, "orders", c));
    await initializing.dragTo(cell(page, "events", b));
    await expect.poll(() => moves.map(m => m.body)).toEqual([
      { index: "events", shard: 0, from: a, to: b },
    ]);
    await expect(initializing).toBeVisible();
  });
}

test("shard menu keyboard and occupied nodes", async ({ page, sc }) => {
  sc.overview.nodes = buildScenario("M").overview.nodes;
  const { a, b, c } = board(sc);
  sc.overview.nodes[1].diskUsedPercent = 1;
  sc.overview.nodes[2].diskUsedPercent = 2;
  const moves = await spyOn(page, "POST", /\/shards\/relocate$/);
  await page.goto(`/${sc.host}/overview`);
  const chip = cell(page, "orders", a).getByRole("button");
  const menu = page.getByRole("menu", { name: "Actions for orders shard 0" });
  await chip.press("ContextMenu");
  const filter = menu.getByRole("textbox", { name: "Filter target nodes" });
  await expect(filter).toBeFocused();
  await expect(menu.getByRole("menuitem")).toHaveCount(10);
  const occupied = menu.getByRole("menuitem").nth(1);
  await expect(occupied).toContainText(b);
  await expect(occupied).toContainText("has #0");
  await expect(occupied).toBeDisabled();
  await filter.fill(c);
  await expect(menu.locator('[data-e2e="shard-menu-count"]')).toHaveText("1 of 9 nodes");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await chip.press("Shift+F10");
  await expect(filter).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: /Inspect/ })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: new RegExp(c) })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => moves.map(m => m.body)).toEqual([{ index: "orders", shard: 0, from: a, to: c }]);
});

test("viewer cannot move shards, retry allocations or exclude nodes", async ({ page, sc }) => {
  const { a, c } = board(sc);
  sc.me.permissions = ["cluster:read"];
  sc.failedAllocations = [{ index: "orders", shard: 0 }];
  const moves = await spyOn(page, "POST", /\/shards\/relocate$/);
  await page.goto(`/${sc.host}/overview`);
  const retry = button(page, "Retry failed allocations (1)");
  await expect(retry).toBeDisabled();
  await expect(retry).toHaveAttribute("data-tooltip", /cluster:settings:write/);
  const chip = cell(page, "orders", a).getByRole("button");
  for (const layout of ["Table", "Matrix"]) {
    await button(page, layout).click();
    await chip.dragTo(cell(page, "orders", c));
    await chip.click({ button: "right" });
    const menu = page.getByRole("menu");
    await expect(menu).toContainText("Requires the shard:relocate permission");
    await expect(menu.getByRole("menuitem")).toHaveCount(1);
    await page.keyboard.press("Escape");
  }
  expect(moves).toHaveLength(0);
  await page.goto(`/${sc.host}/nodes`);
  const exclude = page.locator('[data-e2e="node-exclude"]').first();
  await expect(exclude).toBeDisabled();
  await expect(exclude).toHaveAttribute("data-tooltip", /cluster:settings:write/);
});

test("inspect unassigned shard and confirm cancellation", async ({ page, sc }) => {
  const { a } = board(sc);
  sc.overview.shards[2].node = "";
  sc.overview.shards[2].state = "UNASSIGNED";
  sc.overview.shards[0].state = "INITIALIZING";
  const explain = await spyOn(page, "POST", /\/indices\/events\/shards\/0\/explain$/, {
    unassigned_info: { reason: "NODE_LEFT" },
    node_allocation_decisions: [{
      node_name: a, node_decision: "NO", deciders: [
        { decision: "YES", explanation: "allowed" },
        { decision: "NO", explanation: "disk full" },
        { decision: "NO", explanation: "other failure" },
      ],
    }],
  });
  const cancel = await spyOn(page, "POST", /\/indices\/orders\/shards\/0\/cancel$/);
  await page.goto(`/${sc.host}/overview`);
  await page.getByRole("button", { name: /Shard 0 · UNASSIGNED/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: /Inspect/ }).click();
  const panel = page.locator('[data-e2e="shard-details"]');
  const why = panel.getByRole("button", { name: /Why is this unassigned/ });
  await expect(why).toBeVisible();
  expect(explain).toHaveLength(0);
  await why.click();
  await expect(panel).toContainText("Reason: NODE_LEFT");
  await expect(panel).toContainText("disk full");
  await expect(panel).not.toContainText("other failure");
  expect(explain.map(r => r.query)).toEqual(["?prirep=p"]);
  await panel.getByRole("button", { name: "Close", exact: true }).click();
  await cell(page, "orders", a).getByRole("button").click();
  await button(page, "Cancel initializing").click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("orders[0]");
  expect(cancel).toHaveLength(0);
  await dialog.getByRole("button", { name: "Cancel shard" }).click();
  await expect.poll(() => cancel.map(r => r.body)).toEqual([{ node: a }]);
});

test("nodes sort by metric and filter by remaining roles", async ({ page, sc }) => {
  const [a, b, c] = sc.overview.nodes;
  Object.assign(a, { name: "node-10", roles: ["m"], cpu: 20, heapPercent: 70, diskUsedPercent: 30, uptime: "3h", shards: 10, load1m: 3, cpuCores: 8 });
  Object.assign(b, { name: "node-2", roles: ["d", "m"], cpu: 90, heapPercent: 10, diskUsedPercent: 45, uptime: "25m", shards: 12, load1m: 2, cpuCores: 2 });
  Object.assign(c, { name: "node-1", roles: ["d"], cpu: 40, heapPercent: 40, diskUsedPercent: 20, uptime: "1d", shards: 2, load1m: 4, cpuCores: 16 });
  await page.goto(`/${sc.host}/nodes`);
  const names = page.locator("tbody tr td:first-child button [data-identity]");
  await expect(names).toHaveText([c.name, b.name, a.name]);
  for (const [label, order] of [
    ["Load", [b, a, c]], ["CPU", [b, c, a]], ["Heap", [a, c, b]],
    ["Disk", [b, a, c]], ["Uptime", [c, a, b]], ["Shards", [b, a, c]],
  ] as const) {
    const header = page.locator("thead button").filter({ hasText: new RegExp(`^${label}`) });
    await header.click();
    await expect(names).toHaveText(order.map(n => n.name));
    await header.click();
    await expect(names).toHaveText(order.map(n => n.name).reverse());
  }
  await page.locator("thead button").filter({ hasText: /^Name/ }).click();
  await button(page, "Data node").click();
  await expect(names).toHaveText([b.name, a.name]);
  await button(page, "Master-eligible node").click();
  await expect(names).toHaveCount(0);
  await button(page, "Data node").click();
  await expect(names).toHaveText([c.name, b.name]);
});

test("node facts, thresholds and unreadable values", async ({ page, sc }) => {
  const [master, unknown, good] = sc.overview.nodes;
  Object.assign(master, { diskUsedPercent: 80, heapPercent: 88, cpu: 12, load1m: 8, allocatedCpus: 3 });
  Object.assign(unknown, { diskUsedPercent: 0, cpu: 0, heapPercent: 0, load1m: 0, unparsed: ["diskUsedPercent", "cpu", "heapPercent", "load1m"] });
  Object.assign(good, { diskUsedPercent: 70, cpu: 0, heapPercent: 0, load1m: 0 });
  Object.assign(sc.overview.health, { diskWatermarkLowPercent: 70, diskWatermarkHighPercent: 79 });

  await page.goto(`/${sc.host}/overview`);
  await expect(headers(page).nth(1).locator('[data-metric="disk"]')).toContainText("—");
  await expect(headers(page).nth(0).locator('[data-metric="disk"]')).toHaveAttribute("data-level", "danger");
  await page.goto(`/${sc.host}/nodes`);
  const rows = page.locator("tbody tr");
  await expect(rows).toHaveCount(3);
  const first = rows.first();
  await expect(page.getByText("MASTER", { exact: true })).toHaveCount(1);
  await expect(first).toContainText("MASTER");
  await expect(first).toContainText(master.ip);
  await expect(first.locator('[data-tooltip="Master-eligible node"]')).toHaveText("m");
  await first.locator("summary").click();
  await expect(first.getByText("zone-a")).toBeVisible();
  for (const [label, value] of [["Version", master.version], ["Uptime", master.uptime], ["Shards", String(master.shards)], ["CPU", "12%"]]) {
    await expect(first.locator(`[data-label="${label}"]`)).toHaveText(value);
  }
  const load = first.locator('[data-label="Load"]');
  await expect(load).toHaveAttribute("data-tooltip", /100% per core.*8 cores on the host, ES is capped to 3/s);
  await expect(load.getByRole("img", { name: "Threads are waiting" })).toHaveAttribute("data-tooltip", /disk I\/O, GC or locks/);
  for (const value of ["8.0", "88%", "80%"]) await expect(first.getByText(value, { exact: true })).toHaveClass(/textDanger/);
  await expect(rows.nth(2).getByText("70%")).toHaveClass(/textWarn/);
  for (const label of ["Load", "CPU", "Disk", "Heap"]) {
    await expect(rows.nth(1).locator(`[data-label="${label}"]`)).toHaveText("?");
  }
  await expect(rows.nth(2).locator('[data-label="CPU"]')).toHaveText("0%");
});

test("node detail polls only while open", async ({ page, sc }) => {
  await pauseTime(page);
  await page.setViewportSize({ width: 768, height: 900 });
  const requests = { "thread-pools": 0, "memory-stats": 0 };
  for (const endpoint of ["thread-pools", "memory-stats"] as const) {
    await page.route(`**/nodes/${endpoint}`, route => {
      requests[endpoint]++;
      return route.fallback();
    });
  }
  const node = sc.overview.nodes[0];
  await page.goto(`/${sc.host}/nodes`);
  await expect(page.locator('td[data-label="Version"]').first()).toBeHidden();
  await button(page, node.name).click();
  const panel = page.locator('[data-e2e="node-details"]');
  const refresh = button(page, "Refresh now");
  const interval = panel.getByLabel("Auto-refresh interval");
  const count = (n: number) => ({ "thread-pools": n, "memory-stats": n });
  await expect(panel.getByText(node.version)).toBeVisible();
  await expect(panel.getByText(node.uptime)).toBeVisible();
  const show = panel.getByRole("button", { name: /Show all \(\d+ idle hidden\)/ });
  await expect(show).toBeVisible();
  const idle = panel.getByText("analyze", { exact: true });
  await expect(idle).toHaveCount(0);
  await show.click();
  await expect(idle).toBeVisible();
  await expect(refresh).toBeEnabled();
  expect(requests).toEqual(count(1));
  await refresh.click();
  await expect.poll(() => requests).toEqual(count(2));
  let n = 2;
  for (const seconds of [5, 10, 15, 30, 60]) {
    await interval.selectOption(String(seconds * 1000));
    await page.clock.fastForward(seconds * 1000 - 1);
    expect(requests).toEqual(count(n));
    await page.clock.fastForward(1);
    n++;
    await expect.poll(() => requests).toEqual(count(n));
    await expect(refresh).toBeEnabled();
  }
  await panel.getByRole("button", { name: "Close", exact: true }).click();
  await expect(panel).toBeHidden();
  await page.clock.fastForward(120_000);
  expect(requests).toEqual(count(n));
});

test("failed inclusion reloads exclusions before clearing", async ({ page, sc }) => {
  const [a, b] = sc.overview.nodes.map(node => node.name);
  const writes: unknown[] = [];
  await page.route("**/nodes/allocation-exclusions", route => {
    if (route.request().method() === "GET") return route.fulfill({ json: writes.length ? [b] : [a] });
    writes.push(route.request().postDataJSON());
    if (writes.length === 1) return route.fulfill({ status: 409, json: { error: "Exclusions changed" } });
    return route.fulfill({ json: [] });
  });
  await page.goto(`/${sc.host}/nodes`);
  const banner = page.getByText(/Excluded from shard allocation/);
  await expect(banner).toContainText(a);
  await button(page, "Include back").click();
  await expect(page.getByRole("alert")).toContainText("Exclusions changed");
  await expect(banner).toContainText(b);
  await expect(page.locator("tbody tr").filter({ hasText: b })).toContainText("EXCLUDED");
  await button(page, "Include all back").click();
  await expect(banner).toHaveCount(0);
  expect(writes).toEqual([{ action: "include", node: a }, { action: "clear", expected: [b] }]);
});

test("delete waits for coverage and can retry a failed lookup", async ({ page, sc }) => {
  board(sc);
  sc.overview.indices[0].unparsed = ["docsCount", "storeSizeBytes"];
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/indices/orders/snapshot-coverage", async route => {
    await wait;
    await route.fulfill({ status: 502, json: { error: "repository offline" } });
  }, { times: 1 });
  await page.goto(`/${sc.host}/overview`);
  await button(page, "orders").click();
  const panel = page.locator('[data-e2e="details-panel"]');
  const remove = button(page, "Delete index");
  try {
    await expect(button(page, "Checking snapshots…")).toBeDisabled();
    await expect(remove).toBeDisabled();
    await expect(panel.getByText("?", { exact: true })).toHaveCount(2);
  } finally {
    release();
  }
  await expect(panel).toContainText("Could not check snapshots (repository offline)");
  await expect(remove).toBeEnabled();
  await button(page, "Retry").click();
  await expect(button(page, "Not held by any successful snapshot")).toBeVisible();
  await remove.click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByRole("textbox")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Delete", exact: true })).toBeDisabled();
});

test("series expansion, overloaded ordering and Matrix paging", async ({ page, sc }) => {
  const view = sc.overview;
  view.nodes[2].heapPercent = 91;
  const series = view.indices.filter(i => i.name.startsWith("logs-app-"));
  series.forEach((index, i) => {
    index.hasSnapshot = i === 0;
    index.storeSizeBytes = GB;
    if (i === 1) index.health = "red";
  });
  const count = view.indices.filter(i => !i.name.startsWith(".")).length;
  await page.goto(`/${sc.host}/overview`);
  await button(page, "Overloaded · 1").click();
  await expect(headers(page).first()).toHaveAttribute("data-node", view.nodes[2].name);
  await expect(headers(page).first().locator('[data-e2e="stress-badge"]')).toHaveText("HEAP 91%");
  await button(page, "Group").click();
  const group = page.locator("tbody tr").filter({ hasText: "logs-app-*" });
  await expect(group).toContainText("12.0gb");
  await expect(group.locator('[data-e2e="group-backup"]')).toContainText("1/12");
  await expect(group.locator('[class*="healthRed"]')).toHaveCount(1);
  await group.getByRole("button").click();
  await expect(indices(page)).toHaveCount(12);
  await button(page, "Matrix").click();
  const columns = page.locator("thead [data-matrix-col]");
  const pager = page.locator('[data-e2e="matrix-pager"]');
  await expect(pager).toBeVisible();
  const size = await columns.count();
  expect(size).toBeGreaterThanOrEqual(3);
  expect(size).toBeLessThanOrEqual(16);
  await expect(pager).toContainText(`Indices 1–${size} of ${count}`);
  await button(page, "Next indices").click();
  await expect(pager).toContainText(`Indices ${size + 1}–${2 * size} of ${count}`);
  await button(page, "Previous indices").click();
  await expect(button(page, "Previous indices")).toBeDisabled();
  await button(page, "Shard sizes").click();
  const chip = page.locator("[data-shard-key]").first();
  const shownSize = (await chip.getAttribute("aria-label"))?.split(" · ").at(-1);
  expect(shownSize).toMatch(/^\d+\.\d[mg]b$/);
  await expect(chip).toContainText(shownSize!);
  expect(await columns.first().evaluate(th => th.getBoundingClientRect().width)).toBeGreaterThanOrEqual(150);
  await page.reload();
  await expect(button(page, "Table")).toHaveAttribute("aria-pressed", "true");
});
