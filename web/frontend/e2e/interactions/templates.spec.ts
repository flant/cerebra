import { expect, test, type Locator } from "@playwright/test";
import type { IndexTemplateDetail } from "../../src/api/types";
import { featuredIndex } from "../fixtures/generator";
import { openPage, spyOn } from "./helpers";

test.use({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });

const INDEX_TEMPLATE_PUT = /\/index-templates\/[^/]+$/;
const INDEX_TEMPLATE_DELETE = /\/index-templates\/[^/]+$/;
const COMPONENT_TEMPLATE_PUT = /\/component-templates\/[^/]+$/;
const COMPONENT_TEMPLATE_DELETE = /\/component-templates\/[^/]+$/;

test("template lists and matching retain adjacent priorities beyond Number precision", async ({ page }) => {
  const { sc, unmocked } = await openPage(page, "S", "overview");
  await page.route("**/index-templates", (route) => route.fulfill({
    contentType: "application/json",
    body: `[{"name":"lower","indexPatterns":["*"],"priority":9007199254740992},
            {"name":"higher","indexPatterns":["*"],"priority":9007199254740993}]`,
  }));
  await page.route("**/component-templates", (route) => route.fulfill({
    contentType: "application/json",
    body: '[{"name":"component","version":9223372036854775807}]',
  }));
  await page.locator(`button[data-index-label="${featuredIndex(sc)}"]`).click();
  await expect(page.getByRole("dialog")).toContainText("higher");
  await page.goto(`/${sc.host}/templates`);
  await expect(page.locator('[data-e2e="template-row"]').filter({ hasText: "higher" })).toContainText("9007199254740993");
  await page.getByRole("button", { name: "Component templates", exact: true }).click();
  await expect(page.locator('[data-e2e="component-template-row"]')).toContainText("9223372036854775807");
  expect(unmocked).toEqual([]);
});

test("Save on an existing index template sends PUT to that template's own name with the edited body", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "templates");
  const writes = await spyOn(page, "PUT", INDEX_TEMPLATE_PUT);

  await page.locator('[data-e2e="template-row"]').filter({ hasText: "app-events-template" }).getByRole("button").first().click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();

  // Edit the priority and add a brand-new setting row, then save - both
  // should reach the backend in the PUT body.
  await dialog.getByLabel("Priority").fill("150");
  await dialog.getByRole("button", { name: "+ Add setting" }).click();
  await dialog.getByLabel("Setting key").last().fill("index.codec");
  // index.codec has a closed enum (see templateSettings.ts), so its value
  // cell is a <select>, not a free-text input.
  await dialog.getByLabel("Setting value").last().selectOption("best_compression");

  await dialog.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0].path).toContain("/index-templates/app-events-template");
  expect(writes[0].query).toBe("?revision=fixture-revision");
  const body = writes[0].body as IndexTemplateDetail;
  expect(body.priority).toBe(150);
  expect(body.template.settings?.["index.codec"]).toBe("best_compression");
  expect(body.version).toBe(7);
  expect(body.meta).toEqual({ owner: "platform" });
  expect(body.extra).toEqual({ data_stream: {} });
  expect(body.template.aliases).toEqual({ "app-events-current": {} });
  expect(body.template.mappings?.dynamic).toBe("strict");
  expect(unmocked).toEqual([]);
});

test("+ Add setting and + Add field move focus straight to the new row's own input", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "templates");

  await page.locator('[data-e2e="template-row"]').filter({ hasText: "app-events-template" }).getByRole("button").first().click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();

  await dialog.getByRole("button", { name: "+ Add setting" }).click();
  await expect(dialog.getByLabel("Setting key").last()).toBeFocused();

  await dialog.getByRole("button", { name: "+ Add field" }).click();
  await expect(dialog.getByLabel("Field path").last()).toBeFocused();

  // Removing a row (not adding one) must not re-trigger the same
  // focus-the-new-row effect - the count shrank, so it has nothing to do.
  // The browser's own focus-the-clicked-button behavior is what's expected
  // here, not any row's input.
  await dialog.getByRole("button", { name: "Remove field field1" }).click();
  await expect(dialog.getByLabel("Field path").first()).not.toBeFocused();

  expect(unmocked).toEqual([]);
});

test("Composed of offers a picker over the cluster's real component templates, not free text", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "templates");
  const writes = await spyOn(page, "PUT", INDEX_TEMPLATE_PUT);

  await page.locator('[data-e2e="template-row"]').filter({ hasText: "app-events-template" }).getByRole("button").first().click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();

  const picker = dialog.getByLabel("Add component");
  await picker.click();
  const dropdown = dialog.getByRole("listbox");
  // The real component templates from the cluster, not typed-in text.
  await expect(dropdown.getByRole("option")).toHaveText(["bare-component", "logs-mappings"]);
  await dropdown.getByRole("option", { name: "logs-mappings" }).click();

  await expect(dialog.getByRole("button", { name: "Remove component logs-mappings" })).toBeVisible();
  // Chosen once, it drops out of the dropdown - nothing to pick it again with.
  await picker.click();
  await expect(dialog.getByRole("listbox").getByRole("option", { name: "logs-mappings" })).toHaveCount(0);

  await dialog.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => writes.length).toBe(1);
  const body = writes[0].body as { composedOf?: string[] };
  expect(body.composedOf).toEqual(["logs-mappings"]);
  expect(unmocked).toEqual([]);
});

test("Composed of chips keep selection order and a chip's × removes only that one", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "templates");
  const writes = await spyOn(page, "PUT", INDEX_TEMPLATE_PUT);

  await page.locator('[data-e2e="template-row"]').filter({ hasText: "app-events-template" }).getByRole("button").first().click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();

  const picker = dialog.getByLabel("Add component");
  await picker.click();
  await dialog.getByRole("listbox").getByRole("option", { name: "logs-mappings" }).click();
  await picker.click();
  await dialog.getByRole("listbox").getByRole("option", { name: "bare-component" }).click();

  await dialog.getByRole("button", { name: "Remove component logs-mappings" }).click();

  await dialog.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => writes.length).toBe(1);
  const body = writes[0].body as { composedOf?: string[] };
  expect(body.composedOf).toEqual(["bare-component"]);
  expect(unmocked).toEqual([]);
});

test("Removing a mapping object field drops its descendants from the saved body too", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "templates");
  const writes = await spyOn(page, "PUT", INDEX_TEMPLATE_PUT);

  await page.locator('[data-e2e="template-row"]').filter({ hasText: "logs-template" }).getByRole("button").first().click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();

  // "host" is an object field with "host.name"/"host.ip" beneath it (see
  // e2e/fixtures/templates.ts) - removing the parent row must not leave the
  // children as orphaned paths that would recreate it on save.
  await dialog.getByRole("button", { name: "Add field under host", exact: true }).click();
  const child = dialog.locator('[data-path="host.field1"]');
  await expect(child).toBeFocused();
  await expect(child).toBeInViewport({ ratio: 1 });
  await dialog.getByRole("button", { name: "Remove field host", exact: true }).click();

  await dialog.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => writes.length).toBe(1);
  const body = writes[0].body as { template: { mappings?: { properties?: Record<string, unknown> } } };
  const props = body.template.mappings?.properties ?? {};
  expect(Object.keys(props)).not.toContain("host");
  expect(Object.keys(props)).toContain("message");
  expect(unmocked).toEqual([]);
});

test("Delete on an index template sends DELETE to that template's own name, only after typed confirmation", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "templates");
  const writes = await spyOn(page, "DELETE", INDEX_TEMPLATE_DELETE);

  const row = page.locator('[data-e2e="template-row"]').filter({ hasText: "bare-template" });
  await row.locator('[data-e2e="template-delete"]').click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  const confirmButton = dialog.getByRole("button", { name: "Delete template" });

  // The typed-confirmation input gates the button; nothing sent until it
  // matches the template's own name exactly (see TemplatesPage.tsx's
  // confirmText - this is the fix for the accidental-deletion incident).
  await expect(confirmButton).toBeDisabled();
  await dialog.getByRole("textbox").fill("bare-template");
  await expect(confirmButton).toBeEnabled();
  await confirmButton.click();

  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0].path).toContain("/index-templates/bare-template");
  expect(unmocked).toEqual([]);
});

test("Save on a new component template sends PUT to the typed name with its settings/mappings", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "templates");
  const writes = await spyOn(page, "PUT", COMPONENT_TEMPLATE_PUT);

  await page.getByRole("button", { name: "Component templates" }).click();
  await page.locator('[data-e2e="component-template-row"]').first().waitFor();
  await page.getByRole("button", { name: "New component template" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();

  await dialog.getByLabel("Name").fill("new-component");
  await dialog.getByRole("button", { name: "+ Add setting" }).click();
  await dialog.getByLabel("Setting key").last().fill("index.refresh_interval");
  await dialog.getByLabel("Setting value").last().fill("10s");

  await dialog.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0].path).toContain("/component-templates/new-component");
  expect(writes[0].query).toBe("?create=true");
  const body = writes[0].body as { template: { settings?: Record<string, string> } };
  expect(body.template.settings?.["index.refresh_interval"]).toBe("10s");
  expect(unmocked).toEqual([]);
});

test("Preview simulates the in-editor draft, including unsaved edits, without saving anything", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "templates");
  const writes = await spyOn(page, "PUT", INDEX_TEMPLATE_PUT);

  await page.locator('[data-e2e="template-row"]').filter({ hasText: "app-events-template" }).getByRole("button").first().click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();

  // An edit made but not yet saved should still show up in the preview - it
  // simulates the draft, not what's on the cluster.
  await dialog.getByRole("button", { name: "+ Add setting" }).click();
  await dialog.getByLabel("Setting key").last().fill("index.codec");
  await dialog.getByLabel("Setting value").last().selectOption("best_compression");

  await dialog.getByRole("button", { name: "Preview effective settings" }).click();
  const previewRow = dialog.locator("div").filter({ hasText: /^index\.codecbest_compression$/ });
  await expect(previewRow).toBeVisible();

  // Nothing saved by previewing.
  expect(writes).toEqual([]);
  expect(unmocked).toEqual([]);
});

test("Preview lists overlapping templates whose patterns also match the draft", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "templates");

  await page.locator('[data-e2e="template-row"]').filter({ hasText: "app-events-template" }).getByRole("button").first().click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();

  // Editing the pattern to overlap with the fixture's own logs-template
  // (logs-*, filebeat-*) without saving - the draft, not the cluster, is
  // what's simulated.
  await dialog.getByRole("button", { name: "Remove pattern app-events-*" }).click();
  await dialog.getByLabel("Add index pattern").fill("logs-*");
  await dialog.getByLabel("Add index pattern").press("Enter");

  await dialog.getByRole("button", { name: "Preview effective settings" }).click();
  await expect(dialog.getByText("Overlapping templates")).toBeVisible();
  const overlapRow = dialog.locator("div").filter({ hasText: /^logs-templatelogs-\*, filebeat-\*$/ }).last();
  await expect(overlapRow).toBeVisible();
  expect(unmocked).toEqual([]);
});

/** Clicks the ::backdrop, which lands on the dialog element itself, left of its box. */
async function clickBackdrop(dialog: Locator) {
  const box = await dialog.boundingBox();
  if (!box) throw new Error("dialog has no box");
  await dialog.click({ position: { x: -box.x / 2, y: box.height / 2 }, force: true });
}

test("A backdrop click is ignored while the editor holds unsaved edits", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "templates");

  await page.locator('[data-e2e="template-row"]').filter({ hasText: "app-events-template" }).getByRole("button").first().click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();

  await dialog.getByLabel("Priority").fill("150");
  await clickBackdrop(dialog);

  // Ignored outright, not deflected into the discard prompt: without this the
  // test would also pass when the click reaches onClose and only dirty stops it.
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Priority")).toHaveValue("150");
  expect(unmocked).toEqual([]);
});

test("A backdrop click closes the editor while it is clean", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "templates");

  await page.locator('[data-e2e="template-row"]').filter({ hasText: "app-events-template" }).getByRole("button").first().click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();

  await clickBackdrop(dialog);

  // Without this half, a dialog that never closes on a backdrop click would
  // pass the dirty case too.
  await expect(dialog).toHaveCount(0);
  expect(unmocked).toEqual([]);
});

test("Closing a dirty editor asks first, and cancelling keeps the edits", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "templates");

  await page.locator('[data-e2e="template-row"]').filter({ hasText: "app-events-template" }).getByRole("button").first().click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();

  await dialog.getByLabel("Priority").fill("150");
  await dialog.getByRole("button", { name: "Close" }).click();

  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "Cancel" }).click();

  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Priority")).toHaveValue("150");
  expect(unmocked).toEqual([]);
});

test("Delete on a component template sends DELETE to that template's own name, only after typed confirmation", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "templates");
  const writes = await spyOn(page, "DELETE", COMPONENT_TEMPLATE_DELETE);

  await page.getByRole("button", { name: "Component templates" }).click();
  await page.locator('[data-e2e="component-template-row"]').first().waitFor();
  const row = page.locator('[data-e2e="component-template-row"]').filter({ hasText: "bare-component" });
  await row.locator('[data-e2e="component-template-delete"]').click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  const confirmButton = dialog.getByRole("button", { name: "Delete component template" });

  await expect(confirmButton).toBeDisabled();
  await dialog.getByRole("textbox").fill("bare-component");
  await expect(confirmButton).toBeEnabled();
  await confirmButton.click();

  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0].path).toContain("/component-templates/bare-component");
  expect(unmocked).toEqual([]);
});

test("Preview uses a valid fallback name before naming a new template, disables on invalid name, and formats object settings", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "templates");
  const simulated: string[] = [];
  await page.route(/\/index-templates\/[^/]+\/_simulate$/, async (route) => {
    simulated.push(new URL(route.request().url()).pathname);
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        template: {
          settings: {
            "index.analysis.filter.custom": { type: "stop" },
            "index.number_of_shards": "1",
          },
        },
      }),
    });
  });

  await page.getByRole("button", { name: "New template" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Add index pattern").fill("logs-*");
  await dialog.getByLabel("Add index pattern").press("Enter");

  const previewBtn = dialog.getByRole("button", { name: "Preview effective settings" });
  await expect(previewBtn).toBeEnabled();
  await previewBtn.click();
  await expect.poll(() => simulated.length).toBe(1);
  expect(simulated[0]).toMatch(/\/index-templates\/preview-template\/_simulate$/);
  const result = dialog.locator('[data-e2e="simulate-preview-result"]');
  await expect(result).toContainText('{"type":"stop"}');
  await expect(result).not.toContainText("[object Object]");

  await dialog.getByLabel("Name").fill("_invalid");
  await expect(dialog.getByRole("button", { name: "Re-run preview" })).toBeDisabled();
  expect(unmocked).toEqual([]);
});

test("Enum setting Other… opens a custom value input, keeps it open when cleared, and saves the custom value", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "templates");
  const writes = await spyOn(page, "PUT", INDEX_TEMPLATE_PUT);

  await page.locator('[data-e2e="template-row"]').filter({ hasText: "app-events-template" }).getByRole("button").first().click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();

  await dialog.getByRole("button", { name: "+ Add setting" }).click();
  await dialog.getByLabel("Setting key").last().fill("index.codec");
  const select = dialog.getByLabel("Setting value").last();
  await select.selectOption("__other__");

  const customInput = dialog.getByLabel("Custom setting value");
  await expect(customInput).toBeVisible();
  await customInput.fill("zstd");
  await customInput.fill("");
  await expect(customInput).toBeVisible();
  await customInput.fill("zstd_no_dict");

  await dialog.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => writes.length).toBe(1);
  const body = writes[0].body as IndexTemplateDetail;
  expect(body.template.settings?.["index.codec"]).toBe("zstd_no_dict");
  expect(unmocked).toEqual([]);
});

test("Composed of dropdown stacks above the sticky Settings header and Escape closes only the dropdown", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "templates");
  await page.route(/\/component-templates$/, (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify([
      { name: "comp-1" },
      { name: "comp-2" },
      { name: "comp-3" },
      { name: "comp-4" },
      { name: "comp-5" },
    ]),
  }));

  await page.locator('[data-e2e="template-row"]').filter({ hasText: "app-events-template" }).getByRole("button").first().click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();

  await dialog.getByLabel("Priority").fill("150");
  await dialog.getByLabel("Add component").click();
  const dropdown = dialog.getByRole("listbox");
  await expect(dropdown).toBeVisible();

  // Every visible option center must hit the option itself, not the sticky Settings header underneath.
  const hitResults = await dropdown.getByRole("option").evaluateAll((opts) =>
    opts.map((opt) => {
      const r = opt.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return Boolean(hit && opt.contains(hit));
    }),
  );
  expect(hitResults).toEqual([true, true, true, true, true]);

  await page.keyboard.press("Escape");
  await expect(dropdown).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Priority")).toHaveValue("150");
  expect(unmocked).toEqual([]);
});

test("PatternChipsEditor deduplicates comma-separated pastes and Priority preserves int64 precision", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "templates");
  let rawPut = "";
  await page.route(INDEX_TEMPLATE_PUT, async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    rawPut = route.request().postData() ?? "";
    await route.fulfill({ contentType: "application/json", body: '{"acknowledged":true}' });
  });

  await page.getByRole("button", { name: "New template" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("dedup-int64");
  await dialog.getByLabel("Add index pattern").fill("logs-*, logs-*, metrics-*, ");
  await expect(dialog.getByRole("button", { name: "Remove pattern logs-*" })).toHaveCount(1);
  await expect(dialog.getByRole("button", { name: "Remove pattern metrics-*" })).toHaveCount(1);

  const priority = dialog.getByLabel("Priority");
  await expect(priority).toHaveAttribute("type", "text");
  await priority.fill("9007199254740993");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => rawPut.length).toBeGreaterThan(0);
  expect(rawPut).toContain('"priority":9007199254740993');
  expect(unmocked).toEqual([]);
});
