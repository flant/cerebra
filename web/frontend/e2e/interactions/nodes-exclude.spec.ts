import { expect, test } from "@playwright/test";
import { openPage, spyOn } from "./helpers";

test.use({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });

const NODE = "os-data-07";
const EXCLUSIONS = /\/nodes\/allocation-exclusions$/;

test("Exclude asks first: no settings write before confirming or after Cancel, exactly one after confirming", async ({ page }) => {
  const { unmocked } = await openPage(page, "L", "nodes");
  const writes = await spyOn(page, "POST", EXCLUSIONS, [NODE]);
  const row = page.locator("table tbody tr").filter({ hasText: NODE });
  const exclude = row.locator('[data-e2e="node-exclude"]');
  const dialog = page.getByRole("alertdialog");
  const idle = () => page.waitForTimeout(400);

  await exclude.click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(NODE);
  await expect(dialog.getByRole("button", { name: "Exclude node" })).toBeVisible();
  await idle();
  expect(writes, "a write before confirming").toHaveLength(0);

  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toBeHidden();
  await idle();
  expect(writes, "a write after Cancel").toHaveLength(0);
  await expect(exclude).toBeVisible();

  await exclude.click();
  await expect(dialog).toContainText(NODE);
  await dialog.getByRole("button", { name: "Exclude node" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => writes.length).toBe(1);
  await idle();
  expect(writes, "more than one write after confirming").toHaveLength(1);
  expect(writes[0].body).toEqual({ action: "exclude", node: NODE });

  await expect(row.locator('[data-e2e="node-include"]')).toBeVisible();
  expect(unmocked).toEqual([]);
});

test("Allocation controls wait for exclusions after a failed load", async ({ page }) => {
  await openPage(page, "L", "nodes");
  let first = true;
  await page.route(EXCLUSIONS, async (route) => {
    if (!first) return route.fulfill({ json: [] });
    first = false;
    return route.fulfill({ status: 503, json: { error: "upstream unavailable" } });
  });

  await page.reload();
  const exclude = page.locator("table tbody tr").filter({ hasText: NODE }).locator('[data-e2e="node-exclude"]');
  await expect(page.getByText("Could not load allocation exclusions.")).toBeVisible();
  await expect(exclude).toBeDisabled();
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(exclude).toBeEnabled();
});
