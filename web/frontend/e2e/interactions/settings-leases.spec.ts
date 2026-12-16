import { expect, test, type Page, type Route } from "@playwright/test";
import { featuredIndex } from "../fixtures/generator";
import { openPage, spyOn } from "./helpers";

test.use({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });

async function openSettings(page: Page, scope: "cluster" | "index") {
  const { sc, unmocked } = await openPage(page, "S", "overview");
  const cluster = scope === "cluster";
  const key = cluster ? "cluster.max_shards_per_node" : "index.refresh_interval";
  const value = cluster ? "1600" : "10s";
  const name = featuredIndex(sc);
  const path = cluster ? "/cluster/settings" : `/indices/${name}/settings`;

  if (cluster) {
    await page.getByRole("button", { name: /View & edit cluster settings/ }).click();
  } else {
    await page.locator(`button[data-index-label="${name}"]`).click();
    await page.getByRole("button", { name: /View & edit settings/ }).click();
  }
  const dialog = page.getByRole("dialog").filter({ has: page.getByLabel("Filter settings") });
  const field = dialog.getByLabel(key, { exact: true });
  return { dialog, field, key, value, path, name, unmocked };
}

async function openSnapshotSettings(page: Page) {
  const { sc, unmocked } = await openPage(page, "S", "snapshots");
  await page.getByRole("button", { name: "View & edit repository settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Snapshot settings" });
  const field = dialog.getByRole("textbox").last();
  await expect(field).toHaveValue("120mb");
  return { dialog, field, value: "80mb", sc, unmocked };
}

test("Show defaults picks up remote settings without submitting them as local edits", async ({ page }) => {
  const { dialog, field, key, value, name, unmocked } = await openSettings(page, "index");
  const replicas = dialog.getByLabel("index.number_of_replicas", { exact: true });
  await expect(replicas).toHaveValue("1");
  await replicas.fill("3");
  await replicas.fill("1");
  await page.route(/settings\?includeDefaults=true/, (route) => route.fulfill({
    json: { [name]: { settings: { "index.number_of_replicas": "2", [key]: "5s" } } },
  }));
  const writes = await spyOn(page, "PUT", /settings/);
  await dialog.getByText("Show defaults").click();
  await expect(replicas).toHaveValue("2");
  await expect(dialog.getByText(/Pending changes/)).toHaveCount(0);
  await field.fill(value);
  await dialog.getByText("Show defaults").click();
  await expect(replicas).toHaveValue("1");
  await expect(field).toHaveValue(value);
  await dialog.getByRole("button", { name: "Save 1 change" }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0].body).toEqual({ [key]: value });
  expect(unmocked).toEqual([]);
});

test("cluster settings show and edit a transient override before the persistent value", async ({ page }) => {
  const { sc, unmocked } = await openPage(page, "S", "overview");
  const key = "cluster.max_shards_per_node";
  sc.clusterSettings.transient[key] = "1800";
  await page.getByRole("button", { name: /View & edit cluster settings/ }).click();
  const field = page.getByLabel(key, { exact: true });
  await expect(field).toHaveValue("1800");
  const writes = await spyOn(page, "PUT", /cluster\/settings/);
  await field.fill("1900");
  await page.getByRole("button", { name: "Save 1 change" }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0].body).toEqual({ persistent: {}, transient: { [key]: "1900" } });
  expect(unmocked).toEqual([]);
});

test("snapshot settings cannot override a transient rate with a persistent write", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "snapshots");
  const key = "indices.recovery.max_bytes_per_sec";
  await page.route("**/snapshot-settings", (route) => route.fulfill({ json: [{ key, value: "50mb", source: "transient" }] }));
  await page.reload();
  await page.getByRole("button", { name: "View & edit repository settings" }).click();
  await expect(page.getByLabel(key, { exact: true })).toHaveValue("50mb");
  await expect(page.getByLabel(key, { exact: true })).toBeDisabled();
  await expect(page.getByText("Edit this transient override in Cluster settings.")).toBeVisible();
  expect(unmocked).toEqual([]);
});

test("snapshot settings serialize writes and retry only the failed part", async ({ page }) => {
  const { dialog, field, sc, unmocked } = await openSnapshotSettings(page);
  const repoField = dialog.getByLabel("max_snapshot_bytes_per_sec", { exact: true });
  await repoField.fill("70mb");
  await field.fill("100mb");
  const pending: Route[] = [];
  await page.route(/\/api\//, (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    pending.push(route);
  });
  await dialog.getByRole("button", { name: "Save (2)" }).click();
  await expect.poll(() => pending.length).toBe(1);
  await expect(field).toBeDisabled();
  expect(pending[0].request().postDataJSON()).toEqual({ max_snapshot_bytes_per_sec: "70mb" });
  sc.repositories[0].settings = { ...sc.repositories[0].settings, max_snapshot_bytes_per_sec: "70mb" };
  await pending[0].fulfill({ json: { acknowledged: true } });
  await expect.poll(() => pending.length).toBe(2);
  await pending[1].fulfill({ status: 409, json: { error: "Write lock busy" } });
  await expect(dialog).toContainText("Repository saved. Cluster settings failed. Write lock busy");
  await expect(repoField).toHaveValue("70mb");
  await expect(field).toHaveValue("100mb");
  await dialog.getByRole("button", { name: "Save (1)" }).click();
  await expect.poll(() => pending.length).toBe(3);
  for (const route of pending.slice(1)) {
    expect(route.request().url()).toMatch(/\/snapshot-settings$/);
    expect(route.request().postDataJSON()).toEqual({ "indices.recovery.max_bytes_per_sec": "100mb" });
  }
  await pending[2].fulfill({ json: { acknowledged: true } });
  await expect(dialog).toContainText("Saved 1 setting(s).");
  expect(unmocked).toEqual([]);
});

for (const scope of ["index", "cluster", "snapshot"] as const) {
  test(`${scope} settings keep edits until discard is confirmed`, async ({ page }) => {
    const { dialog, field, value, unmocked } = scope === "snapshot"
      ? await openSnapshotSettings(page)
      : await openSettings(page, scope);
    const writes = await spyOn(page, "PUT", /./);
    await field.fill(value);
    await page.mouse.click(5, 5);
    await expect(dialog).toBeVisible();
    const confirm = page.getByRole("alertdialog");
    await expect(confirm).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(confirm).toContainText("1 change has not been saved");
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(field).toHaveValue(value);
    await dialog.getByRole("button", { name: "Close", exact: true }).first().click();
    await confirm.getByRole("button", { name: "Discard" }).click();
    await expect(dialog).toHaveCount(0);
    expect(writes).toEqual([]);
    expect(unmocked).toEqual([]);
  });
}

for (const scope of ["index", "cluster"] as const) {
  test(`${scope} settings retain pending edits through lease conflict and storage failure`, async ({ page }) => {
    const { dialog, field, key, value, path, unmocked } = await openSettings(page, scope);
    const writes: unknown[] = [];
    await page.route(/\/settings$/, async (route) => {
      const req = route.request();
      if (req.method() !== "PUT" || !decodeURIComponent(new URL(req.url()).pathname).endsWith(path)) return route.fallback();
      writes.push(req.postDataJSON());
      if (writes.length === 1) return route.fulfill({ status: 409, json: { error: "Write lock busy" } });
      if (writes.length === 2) return route.fulfill({ status: 503, json: { error: "Write lock unavailable" } });
      return route.fulfill({ json: { acknowledged: true } });
    });

    const save = dialog.getByRole("button", { name: "Save 1 change" });
    await field.fill(value);
    for (const error of ["Write lock busy", "Write lock unavailable"]) {
      await save.click();
      await expect(dialog).toContainText(error);
      await expect(field).toHaveValue(value);
      await expect(save).toBeEnabled();
    }
    await save.click();
    await expect(dialog).toContainText("Settings saved.");
    const changes = { [key]: value };
    const expected = scope === "cluster" ? { persistent: changes, transient: {} } : changes;
    expect(writes).toEqual([expected, expected, expected]);
    expect(unmocked).toEqual([]);
  });
}
