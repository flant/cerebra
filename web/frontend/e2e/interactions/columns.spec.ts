import { expect, test, type Locator, type Page } from "@playwright/test";
import { buildScenario, NOW_MS } from "../fixtures/generator";
import { installMockApi } from "../fixtures/mockApi";
import { waitReady } from "../states";
import { openPage } from "./helpers";

test.use({ viewport: { width: 1920, height: 1080 }, colorScheme: "dark" });

/** A drag on L re-renders a table of tens of thousands of cells; on a loaded runner that outlasts the default 5 s. */
const slow = expect.configure({ timeout: 15_000 });

async function openOverview(page: Page, host: string): Promise<void> {
  await page.goto(`/${encodeURIComponent(host)}/overview`);
  await waitReady(page, "overview");
  await page.evaluate(() => document.fonts.ready);
}

const indexHeader = (page: Page) => page.locator("table thead th").first();
const indexWidth = async (page: Page) => (await indexHeader(page).boundingBox())?.width ?? 0;

test("Index column: drag resizes, the width survives a reload, double-click fits it again", async ({ page }) => {
  const sc = buildScenario("L");
  const unmocked: string[] = [];
  await installMockApi(page, sc, unmocked);
  await page.clock.setFixedTime(new Date(NOW_MS));
  await openOverview(page, sc.host);

  const fitted = await indexWidth(page);
  expect(fitted).toBeGreaterThanOrEqual(220);
  expect(fitted).toBeLessThanOrEqual(480);

  const handle = page.getByRole("separator", { name: "Resize the Index column" });
  const box = await handle.boundingBox();
  if (!box) throw new Error("no resize handle");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2, { steps: 6 });
  await page.mouse.up();
  // Polled to the release width: the pointerup can land after mouse.up() returns.
  await slow.poll(async () => Math.abs((await indexWidth(page)) - (fitted + 120))).toBeLessThanOrEqual(2);
  const dragged = await indexWidth(page);

  await page.reload();
  await waitReady(page, "overview");
  await slow.poll(() => indexWidth(page)).toBeCloseTo(dragged, 0);

  await handle.dblclick();
  await slow.poll(() => indexWidth(page)).toBeCloseTo(fitted, 0);
  expect(await page.evaluate(() => localStorage.getItem("cerebra.indexTable.columns.v1"))).toBe("{}");
  expect(unmocked).toEqual([]);
});

const INDEX_KEY = "cerebra.indexTable.columns.v1";
const MATRIX_KEY = "cerebra.matrix.columns.v1";
const NODES_KEY = "cerebra.nodesTable.columns.v1";
const SNAPSHOTS_KEY = "cerebra.snapshotsTable.columns.v1";

const stored = (page: Page, key: string) => page.evaluate((k) => localStorage.getItem(k), key);
const storedMap = async (page: Page, key: string) => JSON.parse((await stored(page, key)) ?? "{}") as Record<string, number>;

/** Web fonts land after the first paint and refit the Index column, which moves every other column: widths are read after that. */
async function settled(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function drag(page: Page, handle: Locator, dx: number): Promise<void> {
  const box = await handle.boundingBox();
  if (!box) throw new Error("no resize handle");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 8 });
  await page.mouse.up();
}

const widthOf = async (l: Locator) => (await l.boundingBox())?.width ?? 0;

/** Widths of the header cells that take part in the layout (display: none ones are skipped), in DOM order. */
const headerWidths = (page: Page, selector = "table thead tr:first-child th") =>
  page.locator(selector).evaluateAll((els) => els.filter((el) => el.getClientRects().length > 0).map((el) => el.getBoundingClientRect().width));

const tableWidth = async (page: Page) => (await page.locator("table").first().boundingBox())?.width ?? 0;

function expectWidths(actual: number[], expected: number[], tolerance: number, what: string): void {
  expect(actual.length, `${what}: header count`).toBe(expected.length);
  actual.forEach((w, i) => expect(Math.abs(w - expected[i]), `${what}: header ${i} is ${w}, was ${expected[i]}`).toBeLessThanOrEqual(tolerance));
}

const nodeHeaders = (page: Page) => page.locator('th[data-e2e="node-header"]');
const headerOf = (page: Page, label: string) => page.locator("table thead th").filter({ has: page.getByRole("separator", { name: `Resize the ${label} column` }) });
const handleOf = (page: Page, label: string) => page.getByRole("separator", { name: `Resize the ${label} column` });

// Scenario S: with the 10 nodes of M and the 30 of L the columns already sit near the 72-120px floor at 1920px, so 80px cannot be taken off one and the neighbours cannot visibly take it.
test("Overview table, node column: drag narrows it, the next one grows, a reload keeps it, double-click gives the shared width back", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "overview");
  await settled(page);
  const before = await nodeHeaders(page).evaluateAll((els) => els.slice(0, 3).map((el) => ({ name: el.getAttribute("data-node") ?? "", width: el.getBoundingClientRect().width })));
  const [first, second] = before;
  expect(first.name).not.toBe("");
  const first0 = () => widthOf(nodeHeaders(page).nth(0));
  const second0 = () => widthOf(nodeHeaders(page).nth(1));
  const handle = handleOf(page, first.name);

  await drag(page, handle, -80);
  await slow.poll(async () => Math.abs((await first0()) - (first.width - 80))).toBeLessThanOrEqual(3);
  const dragged = await first0();
  expect(Math.abs(dragged - (first.width - 80)), `first node column is ${dragged}, was ${first.width}`).toBeLessThanOrEqual(3);
  expect(await second0(), "the next node column got wider").toBeGreaterThan(second.width + 1);
  expect((await storedMap(page, INDEX_KEY))[`node:${first.name}`]).toBeCloseTo(first.width - 80, -1);

  await page.reload();
  await waitReady(page, "overview");
  await settled(page);
  await slow.poll(first0).toBeCloseTo(dragged, 0);

  await handle.dblclick();
  await slow.poll(first0).toBeGreaterThan(first.width - 3);
  expect(Math.abs((await first0()) - first.width)).toBeLessThanOrEqual(3);
  const map = await storedMap(page, INDEX_KEY);
  expect(Object.keys(map).filter((k) => k.startsWith("node:"))).toEqual([]);
  expect(unmocked).toEqual([]);
});

test("Overview table: a click on a handle without moving changes and stores nothing", async ({ page }) => {
  const { unmocked } = await openPage(page, "L", "overview");
  await settled(page);
  const before = await headerWidths(page);
  const name = (await nodeHeaders(page).first().getAttribute("data-node")) ?? "";
  for (const label of ["Index", name]) await handleOf(page, label).click();
  expectWidths(await headerWidths(page), before, 0.5, "after clicks");
  const raw = await stored(page, INDEX_KEY);
  expect(raw === null || raw === "{}", `stored ${raw}`).toBe(true);
  expect(unmocked).toEqual([]);
});

test("Matrix: dragging an index column sets every index column, fewer fit on the page, reload keeps it, double-click resets", async ({ page }) => {
  const { unmocked } = await openPage(page, "L", "overview");
  await settled(page);
  await page.getByRole("button", { name: "Matrix", exact: true }).click();
  const indexHeaders = page.locator("th[data-matrix-col]").filter({ has: page.getByRole("separator") });
  await indexHeaders.first().waitFor();
  const widths = () => indexHeaders.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width));
  const before = await widths();
  const handle = indexHeaders.first().getByRole("separator");
  const base = before[0];

  await drag(page, handle, 120);
  await slow.poll(async () => (await widths()).length).toBeLessThan(before.length);
  const dragged = await widths();
  expect(dragged.length).toBeLessThan(before.length);
  dragged.forEach((w, i) => expect(Math.abs(w - (base + 120)), `index header ${i} is ${w}, expected ${base + 120}`).toBeLessThanOrEqual(3));
  expect((await storedMap(page, MATRIX_KEY)).index).toBeCloseTo(base + 120, -1);

  await page.reload();
  await waitReady(page, "overview");
  await settled(page);
  if ((await indexHeaders.count()) === 0) await page.getByRole("button", { name: "Matrix", exact: true }).click();
  await indexHeaders.first().waitFor();
  const reloaded = await widths();
  expect(reloaded.length).toBe(dragged.length);
  reloaded.forEach((w, i) => expect(Math.abs(w - (base + 120)), `after reload index header ${i} is ${w}`).toBeLessThanOrEqual(3));

  await indexHeaders.first().getByRole("separator").dblclick();
  await slow.poll(async () => (await widths()).length).toBe(before.length);
  (await widths()).forEach((w, i) => expect(Math.abs(w - base), `after reset index header ${i} is ${w}, was ${base}`).toBeLessThanOrEqual(3));
  expect((await storedMap(page, MATRIX_KEY)).index).toBeUndefined();
  expect(unmocked).toEqual([]);
});

test("Nodes page: dragging Name moves only Name, a reload keeps it, double-click restores the automatic layout", async ({ page }) => {
  const { unmocked } = await openPage(page, "L", "nodes");
  await settled(page);
  const before = await headerWidths(page);
  const tableBefore = await tableWidth(page);
  expect(before.length).toBeGreaterThanOrEqual(8);
  const handle = handleOf(page, "Name");

  await drag(page, handle, 100);
  await slow.poll(async () => Math.abs((await headerWidths(page))[0] - (before[0] + 100))).toBeLessThanOrEqual(3);
  const dragged = await headerWidths(page);
  expect(Math.abs(dragged[0] - (before[0] + 100)), `Name is ${dragged[0]}, was ${before[0]}`).toBeLessThanOrEqual(3);
  expectWidths(dragged.slice(1), before.slice(1), 1.5, "other columns after the drag");
  expect(Math.abs((await tableWidth(page)) - (tableBefore + 100)), `table is ${await tableWidth(page)}, was ${tableBefore}`).toBeLessThanOrEqual(3);

  await page.reload();
  await waitReady(page, "nodes");
  await settled(page);
  await slow.poll(async () => (await headerWidths(page))[0]).toBeCloseTo(dragged[0], 0);
  const reloaded = await headerWidths(page);
  expectWidths(reloaded.slice(1), before.slice(1), 1.5, "other columns after the reload");

  await handle.dblclick();
  await slow.poll(async () => Math.abs((await headerWidths(page))[0] - before[0])).toBeLessThanOrEqual(2);
  expectWidths(await headerWidths(page), before, 2, "after the reset");
  expect(Math.abs((await tableWidth(page)) - tableBefore)).toBeLessThanOrEqual(2);
  expect(await storedMap(page, NODES_KEY)).toEqual({});
  expect(unmocked).toEqual([]);
});

test("Snapshots page: dragging Started widens it and the Snapshot column absorbs it, reload keeps it, double-click resets", async ({ page }) => {
  const { unmocked } = await openPage(page, "L", "snapshots");
  await settled(page);
  const started = headerOf(page, "Started");
  const name = headerOf(page, "Snapshot");
  const s0 = await widthOf(started);
  const n0 = await widthOf(name);

  await drag(page, handleOf(page, "Started"), 60);
  await slow.poll(async () => Math.abs((await widthOf(started)) - (s0 + 60))).toBeLessThanOrEqual(3);
  const s1 = await widthOf(started);
  const n1 = await widthOf(name);
  expect(Math.abs(s1 - (s0 + 60)), `Started is ${s1}, was ${s0}`).toBeLessThanOrEqual(3);
  expect(Math.abs(n1 - (n0 - 60)), `Snapshot is ${n1}, was ${n0}`).toBeLessThanOrEqual(3);

  await page.reload();
  await waitReady(page, "snapshots");
  await settled(page);
  await slow.poll(() => widthOf(started)).toBeCloseTo(s1, 0);
  expect(Math.abs((await widthOf(name)) - n1)).toBeLessThanOrEqual(2);

  await handleOf(page, "Started").dblclick();
  await slow.poll(async () => Math.abs((await widthOf(started)) - s0)).toBeLessThanOrEqual(3);
  expect(Math.abs((await widthOf(name)) - n0)).toBeLessThanOrEqual(3);
  expect((await storedMap(page, SNAPSHOTS_KEY)).started).toBeUndefined();
  expect(unmocked).toEqual([]);
});

test("Keyboard: ArrowRight twice on the focused Size handle makes the column 32px wider", async ({ page }) => {
  const { unmocked } = await openPage(page, "L", "overview");
  await settled(page);
  const size = headerOf(page, "Size");
  const w0 = await widthOf(size);
  await handleOf(page, "Size").focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await slow.poll(async () => Math.abs((await widthOf(size)) - (w0 + 32))).toBeLessThanOrEqual(2);
  expect((await storedMap(page, INDEX_KEY)).size).toBeCloseTo(w0 + 32, -1);
  expect(unmocked).toEqual([]);
});
