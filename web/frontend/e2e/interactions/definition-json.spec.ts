import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { decodeComponentTemplate, decodeIndexTemplate, encodeIndexTemplate } from "../../src/templateDefinition";
import { buildScenario } from "../fixtures/generator";
import { installMockApi } from "../fixtures/mockApi";
import { openPage, spyOn } from "./helpers";

test.use({
  viewport: { width: 1440, height: 900 },
  colorScheme: "dark",
  // Headless Chromium hides classic scrollbars, masking horizontal shifts.
  launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] },
});

const button = (scope: Page | Locator, name: string) => scope.getByRole("button", { name, exact: true });

async function importFile(dialog: Locator, text: string) {
  const chooser = dialog.page().waitForEvent("filechooser");
  await button(dialog, "Import JSON").click();
  await (await chooser).setFiles({ name: "source.json", mimeType: "application/json", buffer: Buffer.from(text) });
}

async function exportFile(dialog: Locator, name: string) {
  const pending = dialog.page().waitForEvent("download");
  await button(dialog, "Export JSON").click();
  const file = await pending;
  expect(file.suggestedFilename()).toBe(`${name}.json`);
  return readFile(await file.path(), "utf8");
}

test("template conversion flattens nested settings, keeps int64 values and rejects ambiguous input", () => {
  const parsed = decodeIndexTemplate(`{
    "index_patterns":["events-*"], "priority":9223372036854775807,
    "template":{"settings":{"index":{"refresh_interval":"4s"}}}
  }`);
  expect(parsed.template.settings).toEqual({ "index.refresh_interval": "4s" });
  expect(encodeIndexTemplate(parsed)).toContain("9223372036854775807");
  expect(() => decodeIndexTemplate('{"index_patterns":["*"],"priority":9223372036854775808}')).toThrow();
  expect(() => decodeIndexTemplate('{"index_patterns":["*"],"revision":"other"}')).toThrow();
  expect(() => decodeComponentTemplate('{"template":{"settings":{"a.b":1,"a":{"b":2}}}}')).toThrow();
  expect(() => decodeComponentTemplate('{"component_templates":[]}')).toThrow();
});

test("new index template imports a native definition, previews JSON edits and saves with create", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "templates");
  const writes = await spyOn(page, "PUT", /\/index-templates\/new-index$/);
  await expect(button(page, "Transfer templates")).toHaveCount(0);
  await button(page, "New template").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("new-index");
  await button(dialog, "JSON").click();
  const text = dialog.getByLabel("JSON definition");
  const input = {
    index_patterns: ["new-*"], composed_of: ["logs-mappings"], priority: 27,
    template: { settings: { "index.refresh_interval": "42s" }, aliases: { current: {} } },
    _meta: { owner: "example" }, data_stream: {},
  };
  await importFile(dialog, JSON.stringify(input));
  await expect(text).toHaveValue(/new-\*/);
  await button(dialog, "Form").click();
  await expect(dialog.getByLabel("Priority")).toHaveValue("27");
  await dialog.getByLabel("Priority").fill("123");
  await button(dialog, "JSON").click();
  expect(JSON.parse(await text.inputValue())).toMatchObject({ ...input, priority: 123 });
  await text.fill((await text.inputValue()).replace("42s", "31s"));
  await button(dialog, "Preview effective settings").click();
  await expect(dialog.locator('[data-e2e="simulate-preview-result"]')).toContainText("31s");
  expect(writes).toEqual([]);
  await button(dialog, "Save").click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({ query: "?create=true", body: {
    indexPatterns: ["new-*"], composedOf: ["logs-mappings"], priority: 123,
    template: { settings: { "index.refresh_interval": "31s" }, aliases: { current: {} } },
    meta: input._meta, extra: { data_stream: {} },
  } });
  expect(unmocked).toEqual([]);
});

test("index template rejects a broken file without losing the draft and keeps the loaded revision after import", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "templates");
  const writes = await spyOn(page, "PUT", /\/index-templates\/app-events-template$/);
  await button(page, "app-events-template").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Priority").fill("17");
  await importFile(dialog, "{");
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(dialog.getByLabel("Priority")).toHaveValue("17");
  const exported = JSON.parse(await exportFile(dialog, "app-events-template"));
  expect(exported).toMatchObject({
    index_patterns: ["app-events-*"], priority: 17, version: 7, data_stream: {},
    template: { aliases: { "app-events-current": {} } }, _meta: { owner: "platform" },
  });
  for (const key of ["revision", "name", "extra", "indexPatterns", "meta"]) expect(exported).not.toHaveProperty(key);
  await importFile(dialog, JSON.stringify({ ...exported, priority: 42 }));
  await expect(dialog.getByLabel("Priority")).toHaveValue("42");
  expect(writes).toEqual([]);
  await button(dialog, "Save").click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({ query: "?revision=fixture-revision", body: { priority: 42 } });
  expect(unmocked).toEqual([]);
});

test("new component template preserves exact numbers and extra fields through import, form edits, export and save", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "templates");
  const writes = await spyOn(page, "PUT", /\/component-templates\/new-component$/);
  await button(page, "Component templates").click();
  await button(page, "New component template").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("new-component");
  await importFile(dialog, '{"template":{"settings":{"index.refresh_interval":"5s"},"vendor_option":true},"_meta":{"id":9007199254740993}}');
  await expect(dialog.getByLabel("Setting value")).toHaveValue("5s");
  await dialog.getByLabel("Setting value").fill("10s");
  await button(dialog, "JSON").click();
  const exported = await exportFile(dialog, "new-component");
  expect(exported).toMatch(/"id":\s*9007199254740993/);
  expect(JSON.parse(exported).template).toEqual({ settings: { "index.refresh_interval": "10s" }, vendor_option: true });
  const put = page.waitForRequest((req) => req.method() === "PUT");
  await button(dialog, "Save").click();
  // postDataJSON would already have rounded the large integer.
  expect((await put).postData()).toMatch(/"id":\s*9007199254740993/);
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({ query: "?create=true", body: { template: { extra: { vendor_option: true } } } });
  expect(unmocked).toEqual([]);
});

test("component JSON validates the body, handles unsaved edits and updates the existing template", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "templates");
  const writes = await spyOn(page, "PUT", /\/component-templates\/logs-mappings$/);
  await button(page, "Component templates").click();
  await button(page, "logs-mappings").click();
  const dialog = page.getByRole("dialog");
  await button(dialog, "JSON").click();
  const text = dialog.getByLabel("JSON definition");
  const original = await text.inputValue();
  await text.fill('{"template":{"settings":[]}}');
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(button(dialog, "Form")).toBeDisabled();
  await expect(button(dialog, "Save")).toBeDisabled();
  await expect(button(dialog, "Export JSON")).toBeDisabled();
  await button(dialog, "Cancel").click();
  await button(page.getByRole("alertdialog"), "Cancel").click();
  await expect(text).toHaveValue('{"template":{"settings":[]}}');
  await text.fill(original.replace("30s", "9s"));
  await button(dialog, "Form").click();
  await expect(dialog.getByLabel("Setting value")).toHaveValue("9s");
  await button(dialog, "Save").click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({ query: "?revision=fixture-revision", body: {
    version: 3, template: { settings: { "index.refresh_interval": "9s" }, mappings: { properties: { message: { type: "text" } } } },
  } });
  expect(unmocked).toEqual([]);
});

for (const name of ["app-events-template", "logs-mappings"]) {
  test(`mobile readers can inspect and export ${name} without importing or editing JSON`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const sc = buildScenario("S");
    const unmocked: string[] = [];
    await installMockApi(page, sc, unmocked, {
      overviewFailures: 0,
      hostRoles: { [sc.host]: { role: "reader", permissions: ["index:template:read"] } },
    });
    await page.goto(`/${sc.host}/templates`);
    if (name === "logs-mappings") await button(page, "Component templates").click();
    await button(page, name).click();
    const dialog = page.getByRole("dialog");
    await button(dialog, "JSON").click();
    await expect(button(dialog, "JSON")).toHaveAttribute("aria-pressed", "true");
    const text = dialog.getByLabel("JSON definition");
    await expect(text).not.toBeEditable();
    await expect(button(dialog, "Import JSON")).toHaveCount(0);
    expect(JSON.parse(await exportFile(dialog, name))).toEqual(JSON.parse(await text.inputValue()));
    expect(await text.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await button(dialog, "Form").click();
    await button(dialog, "Close").click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    expect(unmocked).toEqual([]);
  });
}

test.describe("wide definition editors", () => {
  for (const name of [
    "New template",
    "New component template",
    "app-events-template",
    "logs-mappings",
  ] as const) {
    test(`${name} stays in place when switching views`, async ({ page }) => {
      await page.setViewportSize({ width: 2560, height: 1270 });
      await openPage(page, "S", "templates");
      await button(page, name).click();
      const dialog = page.getByRole("dialog");
      const json = button(dialog, "JSON");
      await expect(json).toBeVisible();
      const bounds = () => Promise.all([
        dialog.boundingBox(), json.boundingBox(),
        button(dialog, "Export JSON").boundingBox(), button(dialog, "Cancel").boundingBox(),
      ]);

      for (const width of [2560, 2200]) {
        await page.setViewportSize({ width, height: 1270 });
        await expect(dialog).toHaveAttribute("data-presentation", "popup");
        const before = await bounds();
        await json.click();
        const field = dialog.getByLabel("JSON definition");
        await expect(field).toBeVisible();
        expect(await bounds()).toEqual(before);
        const area = await field.boundingBox();
        const action = await button(dialog, "Export JSON").boundingBox();
        if (!area || !action) throw new Error("Missing JSON controls");
        expect(area.x + area.width - (action.x + action.width)).toBe(36);
        await button(dialog, "Form").click();
        expect(await bounds()).toEqual(before);
      }

      for (const width of [2199, 1920]) {
        await page.setViewportSize({ width, height: 1080 });
        await expect(dialog).toHaveAttribute("data-presentation", "drawer");
        // The drawer slides in after crossing the breakpoint.
        await expect.poll(() => dialog.boundingBox()).toMatchObject({ x: width - 760, y: 0, height: 1080 });
      }
    });
  }
});

for (const component of [false, true]) {
  const name = component ? "New component template" : "New template";
  test(`${name} keeps add actions above long settings and mappings`, async ({ page }) => {
    if (component) await page.setViewportSize({ width: 390, height: 844 });
    await openPage(page, "S", "templates");
    if (component) await button(page, "Component templates").click();
    await button(page, name).click();
    const dialog = page.getByRole("dialog");
    const settings = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`index.custom_${i}`, "1"]));
    const properties = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`key_${i}`, { type: "keyword" }]));
    await importFile(dialog, JSON.stringify({
      ...(!component && { index_patterns: ["logs-*"] }), template: { settings, mappings: { properties } },
    }));
    for (const [label, action] of [["Setting key", "+ Add setting"], ["Field path", "+ Add field"]]) {
      const rows = dialog.getByLabel(label, { exact: true });
      await rows.nth(30).scrollIntoViewIfNeeded();
      const add = button(dialog, action);
      await expect(add).toBeInViewport({ ratio: 1 });
      await add.click();
      await expect(rows).toHaveCount(41);
      await expect(rows.last()).toBeFocused();
      await expect(rows.last()).toBeInViewport({ ratio: 1 });
      await expect(add).toBeInViewport({ ratio: 1 });
      expect((await rows.last().boundingBox())!.y).toBeGreaterThan(await add.evaluate(el => el.getBoundingClientRect().bottom));
    }
  });
}

test("import JSON rejects files exceeding editor size limits without losing the draft", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "templates");
  await button(page, "app-events-template").click();
  const templateDialog = page.getByRole("dialog");
  await templateDialog.getByLabel("Priority").fill("17");
  const templateChooser = page.waitForEvent("filechooser");
  await button(templateDialog, "Import JSON").click();
  await (await templateChooser).setFiles({
    name: "too-big.json",
    mimeType: "application/json",
    buffer: Buffer.alloc(1024 * 1024 + 1, " "),
  });
  await expect(templateDialog.getByRole("alert")).toContainText("1 MiB size limit");
  await expect(templateDialog.getByLabel("Priority")).toHaveValue("17");
  await button(templateDialog, "Cancel").click();
  await button(page.getByRole("alertdialog"), "Discard").click();
  expect(unmocked).toEqual([]);
});
