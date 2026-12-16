import { expect, test, type Page } from "@playwright/test";
import { formatBytesShort, formatDuration } from "../../src/format";
import { buildScenario, NOW_MS, type Scenario } from "../fixtures/generator";
import { installMockApi } from "../fixtures/mockApi";
import { waitReady } from "../states";
import { openPage, readable, spyOn } from "./helpers";

test.use({ viewport: { width: 1920, height: 1080 }, colorScheme: "dark" });

const rows = (page: Page) => page.locator('[data-e2e="snapshot-row"]');
const details = (page: Page) => rows(page).locator('button[data-tooltip="Show details"]');
const refresh = (page: Page) => page.getByRole("button", { name: "Refresh", exact: true });
const firstRepo = (sc: Scenario) => sc.snapshots[sc.repositories[0].name];

async function loadFixture(page: Page, sc: Scenario, pause = false) {
  const unmocked: string[] = [];
  await installMockApi(page, sc, unmocked);
  if (pause) {
    await page.clock.install({ time: new Date(NOW_MS - 60_000) });
    await page.clock.pauseAt(new Date(NOW_MS));
  } else {
    await page.clock.setFixedTime(new Date(NOW_MS));
  }
  await page.goto(`/${sc.host}/snapshots`);
  if (sc.repositories.length) await waitReady(page, "snapshots");
  return unmocked;
}

test("No repositories explains registration without offering a write", async ({ page }) => {
  const sc = buildScenario("S");
  sc.repositories = [];
  const unmocked = await loadFixture(page, sc);
  await expect(page.getByText("No snapshot repositories are registered on this cluster.")).toBeVisible();
  await expect(page.getByText("PUT _snapshot/<name>")).toBeVisible();
  await expect(page.getByRole("button", { name: "Create snapshot" })).toHaveCount(0);
  expect(unmocked).toEqual([]);
});

test("Snapshot table sorts and filters the entire repository and clamps a shrinking last page", async ({ page }) => {
  const { sc, unmocked } = await openPage(page, "L", "snapshots");
  const snaps = firstRepo(sc);
  const names = snaps.map(s => s.name);
  await expect(page.getByLabel("Repository")).toHaveValue(sc.repositories[0].name);
  await expect(page.locator("thead th")).toHaveText([
    /Snapshot/, /State/, /Indices/, /Shards/, /Size/, /Started/, /Finished/, /Duration/, /Version/, "",
  ]);
  const heading = page.getByRole("columnheader", { name: /^Started/ });
  await expect(heading).toHaveAttribute("aria-sort", "descending");
  await expect(details(page)).toHaveText(names.slice(0, 25));
  const size = page.getByLabel("Per page");
  await expect(size.locator("option")).toHaveText(["10", "25", "50", "100"]);
  await size.selectOption("10");
  const nameWidth = () => page.locator("thead th").first().evaluate(th => th.getBoundingClientRect().width);
  const width = await nameWidth();
  const next = page.getByRole("button", { name: "Next page" });
  await next.click();
  await expect(details(page)).toHaveText(names.slice(10, 20));
  await heading.getByRole("button", { name: /^Started/ }).click();
  await expect(heading).toHaveAttribute("aria-sort", "ascending");
  await expect(details(page)).toHaveText(names.toReversed().slice(0, 10));
  expect(await nameWidth()).toBe(width);
  const bySize = page.locator("thead button").filter({ hasText: /^Size/ });
  await bySize.click();
  await bySize.click();
  const sizes = snaps.map(s => s.totalBytes ?? -1).sort((a, b) => b - a).slice(0, 10);
  await expect(rows(page).locator("td:nth-child(5)")).toHaveText(sizes.map(formatBytesShort));
  const filter = page.getByPlaceholder("Filter snapshots by name…");
  await filter.fill(`  ${names[30].toUpperCase()}  `);
  await expect(details(page)).toHaveText([names[30]]);
  await filter.fill("no-such-backup");
  await expect(page.getByText("No snapshots match the filters.")).toBeVisible();
  await filter.clear();
  await next.click();
  await next.click();
  await expect(page.getByText("Snapshots 21–30 of 45")).toBeVisible();
  snaps.splice(13);
  await refresh(page).click();
  await expect(page.getByText("Snapshots 11–13 of 13")).toBeVisible();
  await expect(rows(page)).toHaveCount(3);
  await expect(next).toBeDisabled();
  expect(unmocked).toEqual([]);
});

test("Cache age crosses the configured stale threshold and Refresh forces a re-list", async ({ page }) => {
  const sc = buildScenario("S");
  sc.me.polling = { snapshotProgressSeconds: 15, snapshotListSeconds: 60 };
  sc.overview.snapshotCache = { refreshedAt: new Date(NOW_MS - 120_000).toISOString() };
  const unmocked = await loadFixture(page, sc, true);
  const stale = page.getByText(/^Stale — last refreshed/);
  await expect(refresh(page)).toHaveAttribute("data-tooltip", /Last refreshed \d/);
  await expect(stale).toHaveCount(0);
  await page.clock.fastForward(10_000);
  await expect(stale).toBeVisible();
  const calls: string[] = [];
  page.on("request", req => {
    const path = new URL(req.url()).pathname;
    if (path.endsWith("/snapshot-cache/refresh") || path.endsWith("/snapshots")) calls.push(`${req.method()} ${path}`);
  });
  const snapshots = firstRepo(sc);
  snapshots[0].name = "backup-created-elsewhere";
  sc.overview.snapshotCache.refreshedAt = new Date(NOW_MS + 10_000).toISOString();
  await refresh(page).click();
  await expect(details(page).first()).toHaveText(snapshots[0].name);
  expect(calls).toEqual([
    `POST /api/${sc.host}/snapshot-cache/refresh`,
    `GET /api/${sc.host}/snapshot-repositories/${sc.repositories[0].name}/snapshots`,
  ]);
  await page.clock.fastForward(10_000);
  await expect(stale).toHaveCount(0);
  expect(unmocked).toEqual([]);
});

test("Progress uses one configured poll for two running snapshots, then only the list timer", async ({ page }) => {
  const sc = buildScenario("L");
  sc.activeRestores = [];
  sc.me.polling = { snapshotProgressSeconds: 4, snapshotListSeconds: 30 };
  const [first, second] = firstRepo(sc);
  second.state = "IN_PROGRESS";
  second.totalBytes = undefined;
  const active = sc.activeSnapshots[0];
  sc.activeSnapshots = [
    { ...active, bytesDone: 256, bytesTotal: 1024 },
    { ...active, name: second.name, uuid: second.uuid, bytesDone: 768, bytesTotal: 1024 },
    { ...active, repository: sc.repositories[1].name, bytesDone: 1, bytesTotal: 100 },
  ];
  let progressCalls = 0;
  let listCalls = 0;
  page.on("request", req => {
    const path = new URL(req.url()).pathname;
    if (path.endsWith("/active-snapshots")) progressCalls++;
    if (/\/snapshot-repositories\/[^/]+\/snapshots$/.test(path)) listCalls++;
  });
  const unmocked = await loadFixture(page, sc, true);
  const running = rows(page).and(page.locator('[data-state="in_progress"]'));
  await expect(running).toHaveCount(2);
  await expect(running.first().locator("td").nth(4)).toHaveText("—");
  await expect(running.first().getByText("running", { exact: true })).toHaveCount(2);
  const progress = page.locator('tr[data-state="in_progress"] + tr');
  await expect(progress).toContainText([/25%.*256b \/ 1.0kb/, /75%.*768b \/ 1.0kb/]);
  await page.clock.fastForward(3999);
  expect([progressCalls, listCalls]).toEqual([1, 1]);
  sc.activeSnapshots[0].bytesDone = 512;
  await page.clock.fastForward(1);
  await expect(progress.first()).toContainText("50%");
  expect([progressCalls, listCalls]).toEqual([2, 1]);
  sc.activeSnapshots = [];
  first.state = second.state = "SUCCESS";
  await page.clock.fastForward(4000);
  await expect(running).toHaveCount(0);
  expect([progressCalls, listCalls]).toEqual([3, 2]);
  await page.clock.fastForward(29_999);
  expect([progressCalls, listCalls]).toEqual([3, 2]);
  first.name = "next-list-poll";
  await page.clock.fastForward(1);
  await expect(details(page).first()).toHaveText(first.name);
  expect([progressCalls, listCalls]).toEqual([3, 3]);
  expect(unmocked).toEqual([]);
});

test("A completed snapshot is rechecked while another repository stays active", async ({ page }) => {
  const sc = buildScenario("L");
  sc.me.permissions = ["snapshot:read"];
  sc.me.polling = { snapshotProgressSeconds: 4, snapshotListSeconds: 300 };
  sc.activeRestores = [];
  const unmocked = await loadFixture(page, sc, true);
  const first = rows(page).first();
  const progress = page.locator("tr[data-state=in_progress] + tr:not([data-e2e])");
  await expect(progress).toContainText("42%");
  await details(page).first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator('span[data-state="in_progress"]')).toBeVisible();

  // A snapshot with the same name elsewhere must not keep this row running.
  const [current, other] = sc.activeSnapshots;
  sc.activeSnapshots = [{ ...other, name: current.name }];
  const snapshot = firstRepo(sc)[0];
  let rechecks = 0;
  await page.route("**/snapshot-repositories/*/snapshots?recheck=true", route => {
    rechecks++;
    // The repository listing can lag behind the active snapshot status.
    if (rechecks === 1) snapshot.shardsSuccessful++;
    if (rechecks === 2) snapshot.state = "FAILED";
    return route.fulfill({ json: firstRepo(sc) });
  });

  const nextShards = `${snapshot.shardsSuccessful + 1}/${snapshot.shardsTotal}`;
  await page.clock.fastForward(4000);
  await expect(first.locator("td").nth(3)).toHaveText(nextShards);
  expect(rechecks).toBe(1);
  await expect(progress).toHaveCount(0);
  await expect(first).toHaveAttribute("data-state", "in_progress");
  await page.clock.fastForward(4000);
  await expect(first).toHaveAttribute("data-state", "failed");
  await expect(dialog.locator('span[data-state="failed"]')).toBeVisible();
  await page.clock.fastForward(4000);
  expect(rechecks).toBe(2);
  expect(unmocked).toEqual([]);
});

test("Create validates names and submits a filtered index selection or all indices", async ({ page }) => {
  const { sc, unmocked } = await openPage(page, "S", "snapshots");
  const writes = await spyOn(page, "PUT", /\/snapshots\/[^/]+$/, { accepted: true });
  const create = page.getByRole("button", { name: "Create snapshot", exact: true });
  await create.click();
  const dialog = page.getByRole("dialog");
  const name = dialog.getByLabel("Name", { exact: true });
  const submit = dialog.getByRole("button", { name: "Create", exact: true });
  await expect(name).toHaveValue(/^snapshot-\d{14}$/);
  await expect(dialog.getByRole("button", { name: "Include global cluster state" })).toHaveAttribute("aria-pressed", "false");
  await name.fill(firstRepo(sc)[0].name);
  await expect(submit).toBeDisabled();
  await expect(dialog).toContainText("A snapshot with this name already exists.");
  for (const invalid of ["", "BackUp", "logs/*", "_backup"]) {
    await name.fill(invalid);
    await expect(submit).toBeDisabled();
  }
  expect(writes).toEqual([]);
  const index = sc.overview.indices.find(i => i.name.startsWith("logs-app"))!.name;
  await name.fill("backup_01.2-today");
  await dialog.getByLabel("Filter indices").fill(index);
  await dialog.getByRole("button", { name: "Select all" }).click();
  await expect(dialog).toContainText("(1 selected)");
  await submit.click();
  await expect(dialog).toHaveCount(0);
  await create.click();
  await name.fill("everything");
  await submit.click();
  await expect(dialog).toHaveCount(0);
  const base = `/api/${sc.host}/snapshot-repositories/${sc.repositories[0].name}/snapshots/`;
  expect(writes.map(({ path, body }) => ({ path, body }))).toEqual([
    { path: base + "backup_01.2-today", body: { indices: [index], includeGlobalState: false } },
    { path: base + "everything", body: { indices: [], includeGlobalState: false } },
  ]);
  expect(unmocked).toEqual([]);
});

test("Delete from details requires the exact snapshot name, including case, and respects Cancel", async ({ page }) => {
  const { sc, unmocked } = await openPage(page, "S", "snapshots");
  const writes = await spyOn(page, "DELETE", /\/snapshots\/[^/]+$/, { acknowledged: true });
  const { name } = firstRepo(sc)[0];
  const repo = sc.repositories[0].name;
  await details(page).first().click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText(`"${name}" will be removed from ${repo}. This cannot be undone.`);
  const input = confirm.getByRole("textbox");
  const submit = confirm.getByRole("button", { name: "Delete", exact: true });
  await expect(submit).toBeDisabled();
  await input.fill(name.toUpperCase());
  await expect(submit).toBeDisabled();
  await input.press("Enter");
  await input.fill(name);
  await expect(submit).toBeEnabled();
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await rows(page).first().getByRole("button", { name: "Delete" }).click();
  await expect(input).toHaveValue("");
  expect(writes).toEqual([]);
  await input.fill(name);
  await submit.click();
  await expect.poll(() => writes.map(w => w.path)).toEqual([`/api/${sc.host}/snapshot-repositories/${repo}/snapshots/${name}`]);
  expect(unmocked).toEqual([]);
});

test("Snapshot reader can inspect rates, settings and failures without write or delete actions", async ({ page }) => {
  const sc = buildScenario("S");
  sc.me.permissions = ["snapshot:read", "cluster:read"];
  sc.activeRestores = ["restored-logs"];
  const unmocked = await loadFixture(page, sc);
  await expect(page.getByText("Restoring restored-logs")).toBeVisible();
  await expect(page.getByText("38%", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel restore" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Create snapshot" })).toBeDisabled();
  const dialog = page.getByRole("dialog");
  await page.getByRole("button", { name: "View repository settings" }).click();
  await expect(dialog.getByLabel("indices.recovery.max_bytes_per_sec")).toHaveValue("120mb");
  await expect(dialog.getByLabel("max_snapshot_bytes_per_sec")).toHaveValue("200mb");
  await expect(dialog.locator("input:enabled")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
  await page.keyboard.press("Escape");
  for (const action of ["Restore", "Delete"]) {
    await expect(rows(page).first().getByRole("button", { name: action })).toBeDisabled();
  }
  await details(page).first().click();
  for (const [action, permission] of [["Restore", "snapshot:write"], ["Delete", "snapshot:delete"]]) {
    const button = dialog.getByRole("button", { name: action });
    await expect(button).toBeDisabled();
    await expect(button).toHaveAttribute("data-tooltip", `Requires the ${permission} permission`);
  }
  await page.keyboard.press("Escape");
  const failed = firstRepo(sc).find(snapshot => snapshot.state === "FAILED")!;
  await details(page).filter({ hasText: failed.name }).click();
  await expect(dialog.getByText("Failures", { exact: true })).toBeVisible();
  expect(JSON.parse(await dialog.locator("pre").innerText())).toEqual(failed.failures);
  await expect(dialog).toContainText(`${failed.shardsSuccessful}/${failed.shardsTotal} · ${failed.shardsFailed} failed`);
  for (const time of [failed.startTime, failed.endTime]) {
    await expect(dialog.locator(`[data-tooltip="${time}"]`)).toBeVisible();
  }
  await expect(dialog).toContainText(formatDuration(failed.durationMillis));
  await expect(dialog).toContainText(failed.version!);
  await expect(dialog.locator("tbody tr")).toHaveCount(failed.indices.length);
  const needle = failed.indices[0];
  await dialog.getByLabel("Filter indices").fill(needle);
  await expect(dialog.locator("tbody tr")).toHaveCount(1);
  expect(readable(await dialog.locator("tbody td").first().textContent())).toBe(needle);
  const user = sc.overview.indices.filter(index => !index.name.startsWith("."));
  await expect(page.getByText(`${user.filter(i => i.hasSnapshot).length}/${user.length} user indices backed up`)).toBeAttached();
  expect(unmocked).toEqual([]);
});


test("Restore submits selected indices and options, then retries unavailable progress until completion", async ({ page }) => {
  const sc = buildScenario("S");
  const unmocked = await loadFixture(page, sc, true);
  const index = firstRepo(sc)[0].indices[0];
  const target = `copy-${index}`;
  const writes = await spyOn(page, "POST", /\/restore$/, { accepted: true, restoredIndexNames: [target] });
  const polls: string[] = [];
  await page.route(/\/restore-progress\?/, route => {
    polls.push(new URL(route.request().url()).searchParams.get("indices") ?? "");
    if (polls.length === 1) return route.fulfill({ status: 502, json: { error: "invalid recovery counters" } });
    return route.fallback();
  });
  await details(page).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Restore", exact: true }).click();
  const prefix = dialog.getByLabel("Prefix");
  await expect(prefix).toHaveValue("restored");
  const submit = dialog.getByRole("button", { name: /^Restore \d+/ });
  await dialog.getByRole("button", { name: "Clear" }).click();
  await expect(submit).toBeDisabled();
  await dialog.getByLabel("Filter indices").fill(index);
  await dialog.getByRole("button", { name: "Select shown" }).click();
  await expect(submit).toContainText("Restore 1 index (");
  await prefix.fill("copy$");
  await expect(submit).toBeDisabled();
  await prefix.fill("copy");
  await dialog.getByLabel("Replicas").fill("0");
  await dialog.getByRole("button", { name: "Include aliases" }).click();
  await submit.click();
  const banner = page.getByText(`Restoring ${target}`, { exact: true });
  const cancel = page.getByRole("button", { name: "Cancel restore" });
  await expect(page.getByText("Recovery progress unavailable. Retrying…")).toBeVisible();
  expect(writes.map(w => w.body)).toEqual([{
    indices: [index], renamePattern: "(.+)", renameReplacement: "copy-$1",
    includeAliases: false, numberOfReplicas: 0, includeGlobalState: false,
  }]);
  await expect(cancel).toHaveCount(0);
  await page.clock.fastForward(2_000);
  await expect(page.getByText("Waiting for recovery to start…")).toBeVisible();
  await expect(cancel).toHaveCount(0);
  sc.activeRestores = [target];
  await page.clock.fastForward(2_000);
  await expect(banner).toBeVisible();
  await expect(page.getByText("38%", { exact: true })).toBeVisible();
  await expect(page.getByText("36.5gb / 96.0gb")).toBeVisible();
  await expect(cancel).toBeEnabled();
  sc.activeRestores = [];
  await page.clock.fastForward(2_000);
  await expect(banner).toHaveCount(0);
  expect(polls).toEqual([target, target, target, target]);
  expect(unmocked).toEqual([]);
});

test("Overview Restored filter follows the alias registry even for ordinary index names", async ({ page }) => {
  const sc = buildScenario("S");
  const names = sc.overview.indices.filter(i => !i.name.startsWith(".")).slice(0, 2).map(i => i.name);
  sc.restoredIndices = names.map(index => ({
    index, alias: "cerebra-restored-20261215-030405", restoredAt: "2026-12-15T03:04:05Z",
  }));
  const unmocked: string[] = [];
  await installMockApi(page, sc, unmocked);
  await page.goto(`/${sc.host}/overview`);
  await waitReady(page, "overview");
  await page.getByRole("button", { name: "Restored", exact: true }).click();
  await expect(page.locator("tbody tr")).toHaveCount(names.length);
  for (const name of names) await expect(page.locator(`tbody [data-identity][aria-label="${name}"]`)).toBeVisible();
  expect(unmocked).toEqual([]);
});

for (const theme of ["dark", "light"]) {
  test(`State colours agree in the table and details in ${theme} mode`, async ({ page }) => {
    await page.addInitScript(choice => localStorage.setItem("cerebra-theme", choice), theme);
    const { unmocked } = await openPage(page, "L", "snapshots");
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    const dialog = page.getByRole("dialog");
    for (const [state, token] of Object.entries({ success: "green", failed: "red", partial: "yellow", in_progress: "text-muted" })) {
      const row = page.locator(`[data-e2e="snapshot-row"][data-state="${state}"]`).first();
      const colour = await page.evaluate(key => {
        const probe = document.createElement("span");
        probe.style.color = `var(--color-${key})`;
        document.body.append(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      }, token);
      const badge = `span[data-state="${state}"]`;
      await expect(row.locator(badge)).toHaveCSS("color", colour);
      if (state === "partial") await expect(row.getByText("(3 failed)", { exact: true })).toHaveCSS("color", colour);
      if (state === "failed") {
        const restore = row.getByRole("button", { name: "Restore" });
        await expect(restore).toBeDisabled();
        await expect(restore).toHaveAttribute("data-tooltip", "A failed snapshot cannot be restored");
      }
      await row.locator('button[data-tooltip="Show details"]').click();
      await expect(dialog.locator(badge)).toHaveCSS("color", colour);
      if (state === "partial") await expect(dialog.getByText("· 3 failed", { exact: true })).toHaveCSS("color", colour);
      if (state === "failed" || state === "in_progress") {
        await expect(dialog.getByRole("button", { name: "Restore", exact: true })).toBeDisabled();
      }
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
    }
    expect(unmocked).toEqual([]);
  });
}


test("An empty recovery stops being tracked after the one-minute grace period", async ({ page }) => {
  const sc = buildScenario("S");
  const unmocked = await loadFixture(page, sc, true);
  const name = "restored-pending-new";
  await page.route(/\/restore-progress\?/, route =>
    route.fulfill({ status: 502, json: { error: "temporary failure" } }), { times: 1 });
  await spyOn(page, "POST", /\/restore$/, { accepted: true, restoredIndexNames: [name] });
  await rows(page).first().getByRole("button", { name: "Restore" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /^Restore \d+/ }).click();
  const banner = page.getByText(`Restoring ${name}`, { exact: true });
  await expect(page.getByText("Recovery progress unavailable. Retrying…")).toBeVisible();
  await page.clock.fastForward(58_000);
  await expect(page.getByText("Waiting for recovery to start…")).toBeVisible();
  await expect(banner).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel restore" })).toHaveCount(0);
  await page.clock.fastForward(4_000);
  await expect(banner).toHaveCount(0);
  expect(unmocked).toEqual([]);
});

test("A pending cancellation cannot be submitted twice or dismissed", async ({ page }) => {
  const sc = buildScenario("S");
  sc.activeRestores = ["restored-logs"];
  const unmocked = await loadFixture(page, sc);
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  await page.route(/\/cancel-restore$/, async route => {
    calls++;
    await pending;
    await route.fulfill({ json: { acknowledged: true } });
  });
  const button = page.getByRole("button", { name: "Cancel restore" });
  await button.click();
  const dialog = page.getByRole("alertdialog");
  const input = dialog.getByRole("textbox");
  await input.fill(sc.activeRestores[0]);
  try {
    await dialog.getByRole("button", { name: "Delete & cancel" }).click();
    await expect.poll(() => calls).toBe(1);
    await expect(dialog.getByRole("button", { name: "Working…" })).toBeDisabled();
    await input.press("Enter");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
  } finally {
    release();
  }
  await expect(button).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
  expect(calls).toBe(1);
  expect(unmocked).toEqual([]);
});
