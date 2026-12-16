import { expect, test, type Page } from "@playwright/test";
import { buildScenario, featuredIndex } from "../fixtures/generator";
import { installMockApi } from "../fixtures/mockApi";
import { waitReady } from "../states";

test.use({ viewport: { width: 1920, height: 1080 } });

// Use a custom alias so protection depends on the backend flag, never a hard-coded prefix.
const service = ".ops-v1";

async function openOverview(page: Page) {
  const sc = buildScenario("S");
  const { indices, nodes, shards } = sc.overview;
  const ordinary = featuredIndex(sc);
  indices.push({
    ...indices.find((i) => i.name === ordinary)!,
    name: service, aliases: [".ops"], serviceIndex: true, storeSizeBytes: 1e12, primary: 2, replica: 0,
  });
  shards.push(
    { index: service, shard: 0, node: nodes[0].name, state: "STARTED", primary: true },
    { index: service, shard: 1, node: nodes[0].name, state: "INITIALIZING", primary: true },
  );
  await installMockApi(page, sc, []);
  await page.goto(`/${sc.host}/overview`);
  await waitReady(page, "overview");
  await page.getByRole("button", { name: "System", exact: true }).click();
  return page.locator(`button[data-index-label="${service}"]`);
}

test("Cerebra storage remains readable, even administrators cannot change it in Overview", async ({ page }) => {
  const label = await openOverview(page);
  await expect(page.getByRole("row").filter({ has: label })).toContainText("Cerebra");
  await label.click();
  const panel = page.locator('[data-e2e="details-panel"]');
  await expect(panel).toContainText("Cerebra storage is read-only");
  for (const name of ["Refresh", "Clear cache", "Close index", "Flush", "Force merge", "Delete index"]) {
    await expect(panel.getByRole("button", { name, exact: true })).toBeDisabled();
  }
  await panel.getByRole("button", { name: /View settings/ }).click();
  await expect(page.getByText("index.refresh_interval", { exact: true })).toBeVisible();
  await expect(page.getByText("5s", { exact: true })).toBeVisible();
  await expect(page.locator('input[value="5s"]')).toHaveCount(0);
});

test("service shards can be inspected but cannot be dragged, moved or cancelled", async ({ page }) => {
  await openOverview(page);
  const stack = page.locator(`[data-index-name="${service}"]`);
  const started = stack.getByRole("button", { name: /^Shard 0 / });
  await expect(started).toBeVisible();
  await expect(started).not.toHaveAttribute("data-shard-key", /.+/);
  await started.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: /Inspect shard/ })).toBeVisible();
  await expect(page.getByText("Move to node")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Matrix", exact: true }).click();
  await expect(page.locator("th[data-matrix-col]").filter({ hasText: service })).toContainText("Cerebra");
  await expect(started).toBeVisible();
  await expect(started).not.toHaveAttribute("data-shard-key", /.+/);
  await stack.getByRole("button", { name: /^Shard 1 / }).click();
  const shard = page.locator('[data-e2e="shard-details"]');
  await expect(shard).toContainText("INITIALIZING");
  await expect(shard.getByRole("button", { name: /Cancel initializing/ })).toHaveCount(0);
});

test("mobile index cards identify Cerebra storage", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(await openOverview(page)).toContainText("Cerebra");
});
