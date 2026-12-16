import { expect, test } from "@playwright/test";
import { openPage, spyOn } from "./helpers";

test.use({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });

const INDEX_TEMPLATE_PUT = /\/index-templates\/[^/]+$/;

/** Opens app-events-template's editor and returns its dialog. */
async function openEditor(page: Parameters<typeof spyOn>[0]) {
  await page.locator('[data-e2e="template-row"]').filter({ hasText: "app-events-template" }).getByRole("button").first().click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  return dialog;
}

test("The type list is grouped and filtered as you type, and keeps the documented categories", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "templates");
  const dialog = await openEditor(page);

  const box = dialog.getByLabel("Field type").first();
  await box.click();
  const list = dialog.locator('[data-e2e="field-type-list"]');
  await list.waitFor();

  // The docs' own categories, in the docs' own order.
  const groups = await list.locator('[class*="groupLabel"]').allTextContents();
  expect(groups.slice(0, 4)).toEqual(["Core", "String", "Numeric", "Date and time"]);

  await box.fill("geo");
  await expect.poll(() => list.getByRole("option").allTextContents()).toEqual(["geo_point", "geo_shape"]);
  // Only the surviving option's own group is left standing.
  expect(await list.locator('[class*="groupLabel"]').allTextContents()).toEqual(["Geographic"]);

  expect(unmocked).toEqual([]);
});

test("A type the list does not carry is saved as typed, not replaced by a listed one", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "templates");
  const writes = await spyOn(page, "PUT", INDEX_TEMPLATE_PUT);
  const dialog = await openEditor(page);

  // A plugin's type must survive a round trip, not be rewritten on save.
  const box = dialog.getByLabel("Field type").first();
  await box.click();
  await box.fill("my_plugin_type");
  await expect(dialog.locator('[data-e2e="field-type-list"]')).toContainText("my_plugin_type");
  await box.press("Enter");
  await expect(box).toHaveValue("my_plugin_type");

  await dialog.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => writes.length).toBe(1);
  const body = writes[0].body as { template: { mappings?: { properties?: Record<string, { type?: string }> } } };
  expect(body.template.mappings?.properties?.event_type?.type).toBe("my_plugin_type");
  expect(unmocked).toEqual([]);
});

test("Escape closes the type list without closing the editor and its unsaved edits", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "templates");
  const dialog = await openEditor(page);

  await dialog.getByLabel("Priority").fill("150");
  const box = dialog.getByLabel("Field type").first();
  await box.click();
  await dialog.locator('[data-e2e="field-type-list"]').waitFor();

  await box.press("Escape");
  await expect(dialog.locator('[data-e2e="field-type-list"]')).toHaveCount(0);
  // An unstopped Escape would close the <dialog> and the edit with it.
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Priority")).toHaveValue("150");

  expect(unmocked).toEqual([]);
});

test("Arrow keys walk the list across its group headings and Enter commits the highlighted type", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "templates");
  const dialog = await openEditor(page);

  const box = dialog.getByLabel("Field type").first();
  await box.click();
  await dialog.locator('[data-e2e="field-type-list"]').waitFor();

  // Core holds three types, so stepping past them lands in String: headings
  // are not stops of their own.
  for (let i = 0; i < 5; i++) await box.press("ArrowDown");
  await box.press("Enter");
  await expect(box).toHaveValue("keyword");

  expect(unmocked).toEqual([]);
});

test("The type list stays inside the dialog and never scrolls sideways", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "templates");
  const dialog = await openEditor(page);

  await dialog.getByLabel("Field type").first().click();
  const list = dialog.locator('[data-e2e="field-type-list"]');
  await list.waitFor();

  const box = await list.evaluate((el) => {
    const body = el.closest("dialog")!.querySelector('[class*="_body_"]')!;
    const bb = body.getBoundingClientRect();
    const cs = getComputedStyle(body);
    const lb = el.getBoundingClientRect();
    return {
      // Wider than its input is fine; past the dialog's inner edge is not.
      overflowPx: lb.right - (bb.right - parseFloat(cs.paddingRight)),
      listScrollsSideways: el.scrollWidth > el.clientWidth + 1,
      bodyScrollsSideways: body.scrollWidth > body.clientWidth + 1,
    };
  });
  expect(box.overflowPx).toBeLessThanOrEqual(0);
  expect(box.listScrollsSideways).toBe(false);
  expect(box.bodyScrollsSideways).toBe(false);

  expect(unmocked).toEqual([]);
});

test("Each field type picker uses a unique aria-controls ID and closes on Tab", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "templates");
  const dialog = await openEditor(page);

  const pickers = dialog.getByRole("combobox", { name: "Field type" });
  await expect(pickers).toHaveCount(2);
  const firstId = await pickers.nth(0).getAttribute("aria-controls");
  const secondId = await pickers.nth(1).getAttribute("aria-controls");
  expect(firstId).toBeTruthy();
  expect(secondId).toBeTruthy();
  expect(firstId).not.toBe(secondId);

  await pickers.nth(0).click();
  await expect(dialog.locator(`[id="${firstId}"]`)).toBeVisible();
  await pickers.nth(0).press("Tab");
  await expect(dialog.locator('[data-e2e="field-type-list"]')).toHaveCount(0);
  expect(unmocked).toEqual([]);
});
