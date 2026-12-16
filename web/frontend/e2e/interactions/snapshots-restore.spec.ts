import { expect, test, type Page } from "@playwright/test";
import { buildScenario, NOW_MS, type Scenario, type ScenarioId } from "../fixtures/generator";
import { formatBytesShort } from "../../src/format";
import { installMockApi } from "../fixtures/mockApi";
import { waitReady } from "../states";
import { openPage, readable, spyOn } from "./helpers";

test.use({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });

const marks = (page: Page) => page.getByRole("dialog").locator('[data-e2e="restore-exists-mark"]');
const markedNames = (page: Page) =>
  marks(page).evaluateAll((els) =>
    els.map((e) =>
      (e.closest("button")?.querySelector('[data-e2e="restore-index-name"]')?.textContent ?? "")
        .replace(/[\u200b\u00ad]/g, "")
        .trim(),
    ),
  );

/** Size the dialog sums up: the mock splits a snapshot's bytes evenly over its indices. */
function expectedLabel(sc: Scenario, snapshot: { indices: string[]; totalBytes?: number }): string {
  const n = snapshot.indices.length;
  const per = Math.round((snapshot.totalBytes ?? 0) / n);
  return `Restore ${n} ${n === 1 ? "index" : "indices"} (${formatBytesShort(per * n)})`;
}

for (const id of ["S", "L"] as ScenarioId[]) {
  test(`Restore dialog ${id}: renaming marks only real collisions, renaming off marks every existing index`, async ({ page }) => {
    const { sc, unmocked } = await openPage(page, id, "snapshots");
    const repo = sc.repositories[0].name;
    const snapshot = sc.snapshots[repo].find((s) => s.state === "SUCCESS");
    if (!snapshot) throw new Error("fixture has no SUCCESS snapshot");
    const existing = new Set(sc.overview.indices.map((i) => i.name));
    const collisions = snapshot.indices.filter((i) => existing.has(`restored-${i}`));
    const label = expectedLabel(sc, snapshot);
    if (id === "L") expect(collisions.length, "L must hold a real collision").toBeGreaterThan(0);
    expect(collisions.length).toBeLessThan(snapshot.indices.length);

    await page.locator('[data-e2e="snapshot-row"]').filter({ hasText: snapshot.name }).getByRole("button", { name: "Restore", exact: true }).click();
    const dialog = page.getByRole("dialog");
    const restore = dialog.getByRole("button", { name: /^Restore \d+ (index|indices)/ });
    const toggle = dialog.locator('[data-e2e="restore-rename-toggle"]');

    // Renaming on: the original names exist too, but only a name that would be restored under an existing one counts.
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(restore).toHaveText(label);
    await expect(marks(page)).toHaveCount(collisions.length);
    expect((await markedNames(page)).sort()).toEqual([...collisions].sort());
    if (collisions.length === 0) await expect(restore).toBeEnabled();
    else {
      await expect(restore).toBeDisabled();
      await expect(dialog).toContainText("Choose a different prefix.");
    }
    expect(readable(await toggle.textContent())).toBe("Restore under a new name");

    // Renaming off: every index of the snapshot is on the cluster under its own name.
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(marks(page)).toHaveCount(snapshot.indices.length);
    await expect(dialog).toContainText("Enable renaming to use a new name.");
    expect((await markedNames(page)).sort()).toEqual([...snapshot.indices].sort());
    await expect(restore).toHaveText(label);
    await expect(restore).toBeDisabled();

    // And back: the marks fall to the real collisions again.
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(marks(page)).toHaveCount(collisions.length);
    expect(unmocked).toEqual([]);
  });
}

for (const allowed of [true, false]) {
  test(`Global cluster state is ${allowed ? "selectable by an authorized user" : "disabled without the permission"}`, async ({ page }) => {
    const sc = buildScenario("S");
    if (!allowed) {
      sc.me.permissions = sc.me.permissions.filter((permission) => permission !== "snapshot:restore:global-state");
    }
    const unmocked: string[] = [];
    await installMockApi(page, sc, unmocked);
    await page.goto(`/${sc.host}/snapshots`);
    await waitReady(page, "snapshots");
    const writes = await spyOn(page, "POST", /\/restore$/);
    const repo = sc.repositories[0].name;
    const snapshot = sc.snapshots[repo].find((item) => item.state === "SUCCESS")!;
    await page.locator('[data-e2e="snapshot-row"]').filter({ hasText: snapshot.name })
      .getByRole("button", { name: "Restore", exact: true }).click();

    const dialog = page.getByRole("dialog");
    const toggle = dialog.getByRole("button", { name: "Restore global cluster state" });
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(dialog).toContainText("Can replace cluster settings, templates, pipelines, and policies.");
    await expect(dialog).toContainText("Elasticsearch may also restore security settings.");
    if (allowed) {
      await expect(toggle).toBeEnabled();
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-pressed", "true");
    } else {
      await expect(toggle).toBeDisabled();
      await expect(dialog).toContainText("Requires the snapshot:restore:global-state permission");
    }
    await dialog.getByRole("button", { name: /^Restore \d+ (index|indices)/ }).click();
    await expect.poll(() => writes.length).toBe(1);
    expect(writes[0].body).toMatchObject({ includeGlobalState: allowed });
    expect(writes[0].body).not.toHaveProperty("restoredIndexNames");
    expect(unmocked).toEqual([]);
  });
}

test("A pending restore cannot be submitted twice", async ({ page }) => {
  const { sc, unmocked } = await openPage(page, "S", "snapshots");
  const snapshot = sc.snapshots[sc.repositories[0].name].find(item => item.state === "SUCCESS")!;
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  await page.route(/\/restore$/, async route => {
    calls++;
    await wait;
    await route.fulfill({ json: { accepted: true, restoredIndexNames: [] } });
  });
  await page.locator('[data-e2e="snapshot-row"]').filter({ hasText: snapshot.name })
    .getByRole("button", { name: "Restore", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const submit = dialog.getByRole("button", { name: /^Restore \d+ (index|indices)/ });
  try {
    await submit.click();
    await expect.poll(() => calls).toBe(1);
    await expect(submit).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    await submit.evaluate(button => (button as HTMLButtonElement).click());
  } finally {
    release();
  }
  await expect(dialog).toHaveCount(0);
  expect(calls).toBe(1);
  expect(unmocked).toEqual([]);
});

test("Reload keeps restore cancellation independent for each active index", async ({ page }) => {
  const progress: string[] = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname.endsWith("/restore-progress")) progress.push(url.searchParams.get("indices") ?? "");
  });
  const { sc, unmocked } = await openPage(page, "L", "snapshots");
  const cancels = await spyOn(page, "POST", /\/cancel-restore$/, { acknowledged: true });
  const controls = page.getByRole("button", { name: "Cancel restore" });
  await expect(controls).toHaveCount(2);
  expect(progress[0]).toBe(sc.activeRestores.join(","));
  await controls.first().click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText(sc.activeRestores[0]);
  await dialog.getByRole("textbox").fill(sc.activeRestores[0]);
  await dialog.getByRole("button", { name: "Delete & cancel" }).click();
  await expect(controls).toHaveCount(1);
  expect(cancels.map(call => call.path)).toEqual([`/api/${sc.host}/indices/${sc.activeRestores[0]}/cancel-restore`]);
  expect(unmocked).toEqual([]);
});

test("A refused cancellation never merges independent restores", async ({ page }) => {
  const { sc, unmocked } = await openPage(page, "L", "snapshots");
  await page.route(/\/cancel-restore$/, route =>
    route.fulfill({ status: 409, json: { error: "No active restore" } }),
  );
  const controls = page.getByRole("button", { name: "Cancel restore" });
  await expect(controls).toHaveCount(2);
  await controls.first().click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByRole("textbox").fill(sc.activeRestores[0]);
  await dialog.getByRole("button", { name: "Delete & cancel" }).click();
  await expect(page.getByRole("alert")).toContainText("Cancelled 0 of 1");
  await expect(controls).toHaveCount(2);
  await controls.last().click();
  await expect(dialog).toContainText(sc.activeRestores[1]);
  await expect(dialog).not.toContainText(sc.activeRestores[0]);
  expect(unmocked).toEqual([]);
});

test("Restore cancellation reports partial failure and keeps the remaining target", async ({ page }) => {
  const { sc, unmocked } = await openPage(page, "S", "snapshots");
  const snapshot = sc.snapshots[sc.repositories[0].name].find(item => item.state === "SUCCESS")!;
  const names = snapshot.indices.slice(0, 2).map(index => `restored-${index}`);
  sc.activeRestores.push(...names);
  await spyOn(page, "POST", /\/restore$/, { accepted: true, restoredIndexNames: names });
  await page.route(/\/cancel-restore$/, route => {
    const failed = route.request().url().includes(`/${names[1]}/`);
    return route.fulfill(failed
      ? { status: 409, json: { error: "No active restore" } }
      : { status: 200, json: { acknowledged: true } });
  });
  await page.locator('[data-e2e="snapshot-row"]').filter({ hasText: snapshot.name })
    .getByRole("button", { name: "Restore", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: /^Restore \d+ (index|indices)/ }).click();
  await page.getByRole("button", { name: "Cancel restore" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText(names[0]);
  await expect(dialog).toContainText(names[1]);
  await dialog.getByRole("textbox").fill("Delete 2 indices");
  await dialog.getByRole("button", { name: "Delete & cancel" }).click();
  await expect(page.getByRole("alert")).toContainText("Cancelled 1 of 2");
  await expect(page.getByRole("alert")).toContainText(names[1]);
  await expect(page.getByText(`Restoring ${names[1]}`)).toBeVisible();
  expect(unmocked).toEqual([]);
});

test("Caps restore progress polling to restoreProgressLimit and explains truncation on submit and reload", async ({ page }) => {
  const sc = buildScenario("S");
  sc.me.polling = { ...sc.me.polling, restoreProgressLimit: 3 };
  const repo = sc.repositories[0].name;
  const snapshot = sc.snapshots[repo].find(item => item.state === "SUCCESS")!;
  snapshot.indices = ["idx-1", "idx-2", "idx-3", "idx-4", "idx-5"];
  const restored = snapshot.indices.map(index => `restored-${index}`);

  const polls: string[] = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname.endsWith("/restore-progress")) polls.push(url.searchParams.get("indices") ?? "");
  });

  const unmocked: string[] = [];
  await installMockApi(page, sc, unmocked);
  await page.route(/\/restore$/, route => {
    sc.activeRestores = [...restored];
    return route.fulfill({ json: { accepted: true, restoredIndexNames: restored } });
  });
  await page.goto(`/${sc.host}/snapshots`);
  await waitReady(page, "snapshots");

  await page.locator('[data-e2e="snapshot-row"]').filter({ hasText: snapshot.name })
    .getByRole("button", { name: "Restore", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("status")).toContainText("This page tracks up to 3 indices across all restores. The restore includes all selected indices.");

  await dialog.getByRole("button", { name: /^Restore 5 indices/ }).click();
  await expect(page.getByText("Restoring 5 indices")).toBeVisible();
  await expect(page.getByRole("status")).toContainText("Showing progress for 3 of 5 indices.");
  await expect.poll(() => polls.length).toBeGreaterThan(0);
  expect(polls[0]).toBe("restored-idx-1,restored-idx-2,restored-idx-3");

  // Reload rediscovers the 5 active restores and still caps polling and shows the truncation notice.
  polls.length = 0;
  await page.reload();
  await waitReady(page, "snapshots");
  await expect.poll(() => polls.length).toBeGreaterThan(0);
  expect(polls[0]).toBe("restored-idx-1,restored-idx-2,restored-idx-3");
  await expect(page.getByRole("status")).toContainText("Showing progress for 3 of 5 indices.");
  await expect(page.getByRole("button", { name: "Cancel restore" })).toHaveCount(3);
  expect(unmocked).toEqual([]);
});

test("Stops polling restore progress and shows the server message on HTTP 4xx", async ({ page }) => {
  await page.clock.install({ time: new Date(NOW_MS - 60_000) });
  await page.clock.pauseAt(new Date(NOW_MS));
  const sc = buildScenario("S");
  sc.activeRestores = ["restored-a", "restored-b"];
  const unmocked: string[] = [];
  await installMockApi(page, sc, unmocked);
  let polls = 0;
  await page.route(/\/restore-progress\?/, route => {
    polls += 1;
    return route.fulfill({ status: 400, json: { error: "too many indices to track at once (max 32)" } });
  });
  await page.goto(`/${sc.host}/snapshots`);
  await waitReady(page, "snapshots");

  await expect(page.getByRole("alert")).toHaveText("too many indices to track at once (max 32)");
  expect(polls).toBe(1);
  await page.clock.fastForward(6_000);
  expect(polls).toBe(1);
  expect(unmocked).toEqual([]);
});

async function observeTracking(page: Page, active: string[], limit = 2, sc = buildScenario("S")) {
  await page.clock.install({ time: new Date(NOW_MS - 60_000) });
  await page.clock.pauseAt(new Date(NOW_MS));
  sc.me.polling = { ...sc.me.polling, restoreProgressLimit: limit };
  sc.activeRestores = active;
  const unmocked: string[] = [];
  await installMockApi(page, sc, unmocked);
  const polls: string[] = [];
  let discoveries = 0;
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname.endsWith("/active-restores")) discoveries++;
    if (url.pathname.endsWith("/restore-progress")) polls.push(url.searchParams.get("indices")!);
  });
  await page.goto(`/${sc.host}/snapshots`);
  await waitReady(page, "snapshots");
  const controls = page.getByRole("button", { name: "Cancel restore" });
  await expect(controls).toHaveCount(Math.min(active.length, limit));
  expect(discoveries).toBe(1);
  return { sc, unmocked, controls, polls, discoveries: () => discoveries };
}

test("Five restores of 32 indices share one page-wide poll for 32 of 160 targets", async ({ page }) => {
  const sc = buildScenario("S");
  const snapshot = sc.snapshots[sc.repositories[0].name].find(item => item.state === "SUCCESS")!;
  snapshot.indices = Array.from({ length: 32 }, (_, i) => `logs-${i}`);
  const { polls, discoveries, unmocked } = await observeTracking(page, [], 32, sc);
  const batches: string[][] = [];
  await page.route(/\/restore$/, route => {
    const body = route.request().postDataJSON();
    expect(body.indices).toEqual(snapshot.indices);
    const names = snapshot.indices.map(name => body.renameReplacement.replace("$1", name));
    batches.push(names);
    sc.activeRestores.push(...names);
    return route.fulfill({ json: { accepted: true, restoredIndexNames: names } });
  });

  const row = page.locator('[data-e2e="snapshot-row"]').filter({ hasText: snapshot.name });
  const dialog = page.getByRole("dialog");
  for (let i = 0; i < 5; i++) {
    await row.getByRole("button", { name: "Restore", exact: true }).click();
    await dialog.getByLabel("Prefix").fill(`batch-${i}`);
    if (i === 0) await expect(dialog.getByRole("status")).toHaveCount(0);
    else await expect(dialog.getByRole("status")).toContainText("Currently tracking 32 of 32.");
    await dialog.getByRole("button", { name: /^Restore 32 indices/ }).click();
    await expect(dialog).toHaveCount(0);
  }
  await expect(page.getByRole("status")).toContainText("Showing progress for 32 of 160 indices");
  expect(batches).toHaveLength(5);
  expect(polls).toEqual([batches[0].join(",")]);
  await page.clock.fastForward(2_000);
  await expect.poll(() => polls.length).toBe(2);
  expect(polls[1]).toBe(batches[0].join(","));
  expect(discoveries()).toBe(1);
  expect(unmocked).toEqual([]);
});

test("A quiet page skips discovery and a later departure refreshes immediately", async ({ page }) => {
  const { sc, discoveries, polls, unmocked } = await observeTracking(page, ["b", "c"]);
  await page.clock.fastForward(60_000);
  await expect.poll(() => polls.length).toBe(2);
  expect(discoveries()).toBe(1);
  sc.activeRestores = ["a", "c", "d"];
  await page.clock.fastForward(2_000);
  await expect(page.getByText("Restoring a", { exact: true })).toBeVisible();
  expect(polls.at(-1)).toBe("c,a");
  expect(discoveries()).toBe(2);
  await expect(page.getByRole("status")).toContainText("2 of 3");
  expect(unmocked).toEqual([]);
});

test("An empty progress window still triggers a single deferred discovery", async ({ page }) => {
  const { sc, controls, discoveries, polls, unmocked } = await observeTracking(page, ["b", "c"]);
  sc.activeRestores = ["c"];
  await page.clock.fastForward(2_000);
  await expect(controls).toHaveCount(1);
  await expect.poll(() => polls.at(-1)).toBe("c");
  sc.activeRestores = [];
  await page.clock.fastForward(2_000);
  await expect(controls).toHaveCount(0);
  sc.activeRestores = ["e"];
  await page.clock.fastForward(25_999);
  expect(discoveries()).toBe(1);
  await page.clock.fastForward(1);
  await expect(page.getByText("Restoring e", { exact: true })).toBeVisible();
  expect(discoveries()).toBe(2);
  await page.clock.fastForward(60_000);
  expect(discoveries()).toBe(2);
  expect(unmocked).toEqual([]);
});

test("Only a fresh list supplies replacements, even when the previous list had more indices", async ({ page }) => {
  const { sc, controls, discoveries, polls, unmocked } = await observeTracking(page, ["b", "c", "d", "e"]);
  // d finished outside the visible set. a started in another session.
  sc.activeRestores = ["a", "c", "e"];
  await page.clock.fastForward(2_000);
  await expect(controls).toHaveCount(1);
  await expect(page.getByText("Restoring c", { exact: true })).toBeVisible();
  await expect(page.getByRole("status")).toContainText("1 of 3");
  await page.clock.fastForward(27_999);
  expect(discoveries()).toBe(1);
  expect(polls.every(poll => poll === "b,c" || poll === "c")).toBe(true);
  await page.clock.fastForward(1);
  await expect(controls).toHaveCount(2);
  expect(polls.at(-1)).toBe("c,a");
  await expect(page.getByRole("status")).toContainText("2 of 3");
  expect(discoveries()).toBe(2);
  expect(unmocked).toEqual([]);
});

test("Rediscovery retries a transient error without losing progress or immediately retrying", async ({ page }) => {
  const { sc, controls, discoveries, unmocked } = await observeTracking(page, ["b", "c"]);
  await page.route(/\/active-restores$/, route => route.fulfill({ status: 503, json: { error: "busy" } }), { times: 1 });
  sc.activeRestores = ["c", "d"];
  await page.clock.fastForward(2_000);
  await expect(controls).toHaveCount(1);
  await page.clock.fastForward(28_000);
  await expect(page.getByRole("alert")).toContainText("Could not refresh active restores");
  await expect(page.getByText("Restoring c", { exact: true })).toBeVisible();
  await page.clock.fastForward(29_999);
  expect(discoveries()).toBe(2);
  await page.clock.fastForward(1);
  await expect(controls).toHaveCount(2);
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(discoveries()).toBe(3);
  expect(unmocked).toEqual([]);
});

test("Local and discovered restores share the limit and retain separate cancellation targets after refill", async ({ page }) => {
  const { sc, controls, polls, unmocked } = await observeTracking(page, ["external"]);
  const snapshot = sc.snapshots[sc.repositories[0].name].find(item => item.state === "SUCCESS")!;
  const names = snapshot.indices.slice(0, 3).map(index => `restored-${index}`);
  await page.route(/\/restore$/, route => {
    sc.activeRestores.push(...names);
    return route.fulfill({ json: { accepted: true, restoredIndexNames: names } });
  });
  await page.locator('[data-e2e="snapshot-row"]').filter({ hasText: snapshot.name })
    .getByRole("button", { name: "Restore", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: /^Restore \d+/ }).click();
  await expect(controls).toHaveCount(2);
  expect(polls.at(-1)).toBe(`external,${names[0]}`);
  await expect(page.getByRole("status")).toContainText("2 of 4");
  sc.activeRestores = names.slice(1);
  await page.clock.fastForward(2_000);
  await expect(controls).toHaveCount(0);
  await page.clock.fastForward(28_000);
  await expect(controls).toHaveCount(1);
  expect(polls.at(-1)).toBe(names.slice(1).join(","));
  await controls.click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByRole("listitem")).toHaveText(names.slice(1));
  expect(polls.every(poll => poll.split(",").length <= 2)).toBe(true);
  expect(unmocked).toEqual([]);
});

test("Cancelling the last visible restore refills its slot after the discovery interval", async ({ page }) => {
  const { sc, controls, polls, discoveries, unmocked } = await observeTracking(page, ["one", "two"], 1);
  await page.route(/\/indices\/one\/cancel-restore$/, route => {
    sc.activeRestores = ["two"];
    return route.fulfill({ json: { acknowledged: true } });
  });
  await controls.click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByRole("textbox").fill("one");
  await dialog.getByRole("button", { name: "Delete & cancel" }).click();
  await expect(controls).toHaveCount(0);
  await expect(page.getByRole("status")).toContainText("Restoring 1 index");
  expect(discoveries()).toBe(1);
  await page.clock.fastForward(30_000);
  await expect(controls).toHaveCount(1);
  await expect(page.getByText("Restoring two", { exact: true })).toBeVisible();
  expect(polls).toEqual(["one", "two"]);
  expect(discoveries()).toBe(2);
  expect(unmocked).toEqual([]);
});

test("Waits for /api/me before polling so a configured limit below 32 never triggers HTTP 400", async ({ page }) => {
  const sc = buildScenario("S");
  sc.me.polling = { ...sc.me.polling, restoreProgressLimit: 2 };
  sc.activeRestores = ["a", "b", "c", "d", "e"];
  const unmocked: string[] = [];
  await installMockApi(page, sc, unmocked);

  let releaseMe!: () => void;
  const meGate = new Promise<void>(resolve => { releaseMe = resolve; });
  let hostsResolved = false;
  let meRequested = false;
  const polls: string[] = [];

  await page.route(/\/api\/hosts$/, async route => {
    hostsResolved = true;
    await route.fallback();
  });
  await page.route(/\/api\/me$/, async route => {
    meRequested = true;
    await meGate;
    await route.fallback();
  });
  await page.route(/\/restore-progress\?/, async route => {
    const indices = new URL(route.request().url()).searchParams.get("indices") ?? "";
    polls.push(indices);
    if (indices.split(",").length > 2) {
      return route.fulfill({ status: 400, json: { error: "too many indices to track at once (max 2)" } });
    }
    return route.fallback();
  });

  await page.goto(`/${sc.host}/snapshots`);
  await expect.poll(() => hostsResolved && meRequested).toBe(true);
  await waitReady(page, "snapshots");
  expect(polls).toEqual([]);

  releaseMe();
  await expect(page.getByRole("button", { name: "Cancel restore" })).toHaveCount(2);
  await expect(page.getByRole("status")).toContainText("Showing progress for 2 of 5 indices.");
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(polls.length).toBeGreaterThan(0);
  expect(polls.every(poll => poll === "a,b")).toBe(true);
  expect(unmocked).toEqual([]);
});

test("A cancellation while discovery is in flight does not abort the lookup or add a 30s delay", async ({ page }) => {
  const { sc, controls, polls, discoveries, unmocked } = await observeTracking(page, ["a", "b", "c", "d"], 2);

  let releaseDiscovery!: () => void;
  const discoveryGate = new Promise<void>(resolve => { releaseDiscovery = resolve; });
  let inFlight = false;
  await page.route(/\/active-restores$/, async route => {
    inFlight = true;
    await discoveryGate;
    return route.fulfill({ json: ["c", "d"] });
  }, { times: 1 });
  await page.route(/\/indices\/b\/cancel-restore$/, route => {
    sc.activeRestores = ["c", "d"];
    return route.fulfill({ json: { acknowledged: true } });
  });

  // Advance once past the discovery cooldown. An intermediate poll would
  // schedule its next timer only after its asynchronous response arrives.
  sc.activeRestores = ["b", "c", "d"];
  await page.clock.fastForward(32_000);
  await expect.poll(() => inFlight).toBe(true);
  expect(discoveries()).toBe(2);

  await controls.click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByRole("textbox").fill("b");
  await dialog.getByRole("button", { name: "Delete & cancel" }).click();
  await expect(controls).toHaveCount(0);

  releaseDiscovery();
  await expect(page.getByText("Restoring c", { exact: true })).toBeVisible();
  await expect(page.getByText("Restoring d", { exact: true })).toBeVisible();
  await expect(controls).toHaveCount(2);
  expect(polls.at(-1)).toBe("c,d");
  expect(discoveries()).toBe(2);
  expect(unmocked).toEqual([]);
});

test("An early discovery preserves pending overflow counts and operation grouping for a new restore", async ({ page }) => {
  const sc = buildScenario("S");
  const snapshot = sc.snapshots[sc.repositories[0].name].find(item => item.state === "SUCCESS")!;
  snapshot.indices = ["x1", "x2", "x3"];
  const { controls, polls, discoveries, unmocked } = await observeTracking(page, ["old-1", "old-2"], 2, sc);
  const names = snapshot.indices.map(index => `restored-${index}`);

  // Free one slot early to arm the 30s deferred discovery timer.
  sc.activeRestores = ["old-2"];
  await page.clock.fastForward(2_000);
  await expect(controls).toHaveCount(1);

  // Submit a 3-index restore right before the deferred discovery fires, before ES lists its shards.
  await page.route(/\/restore$/, route =>
    route.fulfill({ json: { accepted: true, restoredIndexNames: names } }),
  );
  await page.clock.fastForward(27_000);
  await page.locator('[data-e2e="snapshot-row"]').filter({ hasText: snapshot.name })
    .getByRole("button", { name: "Restore", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: /^Restore 3 indices/ }).click();
  await expect(page.getByRole("status")).toContainText("Showing progress for 2 of 4 indices.");

  // Deferred discovery returns only old-2 (new restore not in _cat/recovery yet): total stays 4 and grouping survives.
  await page.clock.fastForward(1_000);
  await expect.poll(() => discoveries()).toBe(2);
  await expect(page.getByRole("status")).toContainText("Showing progress for 2 of 4 indices.");

  // Once old-2 finishes and ES reports the new restore, refilling keeps r1 and r2 grouped in one cancel target.
  sc.activeRestores = [...names];
  await page.clock.fastForward(2_000);
  await expect(controls).toHaveCount(1);
  await page.clock.fastForward(28_000);
  await expect.poll(() => discoveries()).toBe(3);
  await expect(page.getByRole("status")).toContainText("Showing progress for 2 of 3 indices.");
  await expect.poll(() => polls.at(-1)).toBe(`${names[0]},${names[1]}`);
  await expect(controls).toHaveCount(1);
  await controls.click();
  await expect(page.getByRole("alertdialog").getByRole("listitem")).toHaveText([names[0], names[1]]);
  expect(unmocked).toEqual([]);
});
