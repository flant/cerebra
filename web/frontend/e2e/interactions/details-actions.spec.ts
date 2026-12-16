import { expect, test, type Page, type Request } from "@playwright/test";
import { buildScenario, featuredIndex, NOW_MS } from "../fixtures/generator";
import { installMockApi } from "../fixtures/mockApi";
import { waitReady } from "../states";

test.use({ viewport: { width: 1920, height: 1080 }, colorScheme: "dark" });

async function openDetails(page: Page, writes: Request[]) {
  const sc = buildScenario("S");
  const unmocked: string[] = [];
  await installMockApi(page, sc, unmocked);
  page.on("request", (r) => {
    if (r.method() === "POST" && /\/indices\//.test(r.url())) writes.push(r);
  });
  await page.clock.setFixedTime(new Date(NOW_MS));
  await page.goto(`/${encodeURIComponent(sc.host)}/overview`);
  await waitReady(page, "overview");
  const name = featuredIndex(sc);
  await page.locator(`button[data-index-label="${name}"]`).click();
  const panel = page.locator('[data-e2e="details-panel"]');
  await panel.waitFor();
  return { panel, name, host: sc.host, unmocked };
}

test("a stale backup requires a new typed confirmation before overriding the delete guard", async ({ page }) => {
  const { panel, name, host, unmocked } = await openDetails(page, []);
  await expect(panel.getByRole("button", { name: /^Held by \d+ snapshot/ })).toBeVisible();
  const writes: string[] = [];
  await page.route(/\/indices\/[^/?]+(\?.*)?$/, (route) => {
    const request = route.request();
    if (request.method() !== "DELETE") return route.fallback();
    const url = new URL(request.url());
    writes.push(url.pathname + url.search);
    if (writes.length === 1) {
      return route.fulfill({ status: 409, json: { code: "snapshot_unverified", error: "Snapshot no longer exists." } });
    }
    return route.fulfill({ json: { acknowledged: true } });
  });

  const remove = panel.getByRole("button", { name: "Delete index", exact: true });
  await remove.click();
  const first = page.getByRole("alertdialog", { name: "Delete index", exact: true });
  await first.getByRole("textbox").fill(name);
  await first.getByRole("button", { name: "Delete", exact: true }).click();

  const override = page.getByRole("alertdialog", { name: "Delete without a verified snapshot?" });
  const confirm = override.getByRole("button", { name: "Delete without backup", exact: true });
  await expect(override).toContainText("Snapshot no longer exists.");
  await expect(override.getByRole("textbox")).toHaveValue("");
  await expect(confirm).toBeDisabled();
  const path = `/api/${encodeURIComponent(host)}/indices/${encodeURIComponent(name)}`;
  expect(writes).toEqual([path]);
  await override.getByRole("button", { name: "Cancel" }).click();
  await expect(panel.getByText("No verified snapshot", { exact: true })).toBeVisible();
  await remove.click();
  await expect(confirm).toBeDisabled();
  await override.getByRole("textbox").fill(name);
  expect(writes).toEqual([path]);
  await confirm.click();
  await expect(panel).toHaveCount(0);
  expect(writes).toEqual([path, path + "?overrideMissingSnapshot=true"]);
  expect(unmocked).toEqual([]);
});

test("an unrelated 409 never offers a snapshot override", async ({ page }) => {
  const { panel, name, unmocked } = await openDetails(page, []);
  const writes: string[] = [];
  await page.route(/\/indices\/[^/?]+(\?.*)?$/, (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    writes.push(new URL(route.request().url()).search);
    return route.fulfill({ status: 409, json: { error: "Cluster conflict." } });
  });
  await panel.getByRole("button", { name: "Delete index", exact: true }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByRole("textbox").fill(name);
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(panel.getByRole("alert")).toContainText("Cluster conflict.");
  await expect(dialog).toHaveCount(0);
  await expect(panel.getByRole("button", { name: /^Held by \d+ snapshot/ })).toBeVisible();
  expect(writes).toEqual([""]);
  expect(unmocked).toEqual([]);
});

for (const [button, path, mentions] of [
  ["Close index", "/close", /stops? indexing and search|indexing and search on it stop/],
  ["Flush", "/flush", /I\/O/],
  ["Force merge", "/force-merge", /I\/O/],
] as const) {
  test(`${button} asks first, naming the index, and sends nothing until confirmed`, async ({ page }) => {
    const writes: Request[] = [];
    const { panel, name } = await openDetails(page, writes);

    await panel.getByRole("button", { name: button, exact: true }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText(name);
    await expect(dialog).toContainText(mentions);
    expect(writes).toEqual([]);

    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    expect(writes).toEqual([]);

    await panel.getByRole("button", { name: button, exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: button, exact: true }).click();
    await expect.poll(() => writes.length).toBe(1);
    expect(new URL(writes[0].url()).pathname).toContain(`${encodeURIComponent(name)}${path}`);
  });
}

test("no unlabelled Close among the actions; the panel's close button is the only dismiss control", async ({ page }) => {
  const { panel } = await openDetails(page, []);
  const actions = panel.locator('[data-e2e="index-actions"]');
  await expect(actions.getByRole("button", { name: "Close", exact: true })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Close", exact: true })).toHaveCount(1);
});

test("switching clusters clears the old overview while the new cluster loads", async ({ page }) => {
  const sc = buildScenario("S");
  await installMockApi(page, sc, [], { extraHosts: ["other"], overviewFailures: 0 });
  let release: () => void = () => {};
  const wait = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/other/overview", async (route) => {
    await wait;
    await route.fulfill({ json: { ...sc.overview, indices: [], shards: [] } });
  });

  await page.goto(`/${sc.host}/overview`);
  await waitReady(page, "overview");
  const oldIndex = page.locator(`[data-index-label="${featuredIndex(sc)}"]`);
  await expect(oldIndex).toBeVisible();
  try {
    await page.getByRole("combobox", { name: "Cluster" }).selectOption("other");
    await expect(page).toHaveURL(/\/other\/overview$/);
    await expect(oldIndex).toHaveCount(0);
  } finally {
    release();
  }
});
