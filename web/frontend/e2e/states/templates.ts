import { expect, type Page } from "@playwright/test";
import { assertionIssue, type Issue } from "../checks";
import { CLICK_TIMEOUT, click, openJSON, requireHook, TIMEOUT, type StateCtx, type StateDef } from "./types";

function assertTemplateList(kind: "template" | "component-template") {
  return async (page: Page, { scenario }: StateCtx): Promise<Issue[]> => {
    const selector = `[data-e2e="${kind}-row"]`;
    const expected = kind === "template" ? scenario.indexTemplates : scenario.componentTemplates;
    const rows = await page.locator(selector).evaluateAll((rows, del) => rows.map((row) => {
      const names = row.querySelectorAll(`button:not(${del})`);
      const label = names[0]?.textContent?.trim() || "(no name button)";
      return { label, names: names.length, deletes: row.querySelectorAll(del).length };
    }), `button[data-e2e="${kind}-delete"]`);

    const issues: Issue[] = [];
    if (rows.length !== expected.length) {
      issues.push(assertionIssue(selector, `${rows.length} rows`, `expected one row per fixture template (${expected.length})`));
    }
    for (const { label, names, deletes } of rows) {
      if (names !== 1) issues.push(assertionIssue(selector, label, `${names} name buttons in row, want 1`));
      if (deletes !== 1) issues.push(assertionIssue(selector, label, `${deletes} delete buttons in row, want 1`));
    }
    return issues;
  };
}

// Wide layouts show both sections without a switcher.
async function openComponentSection(page: Page): Promise<void> {
  const switcherButton = page.getByRole("button", { name: "Component templates" });
  if (await switcherButton.isVisible().catch(() => false)) {
    await click(switcherButton, "Component templates section button");
  }
  await page.locator('[data-e2e="component-template-row"]').first().waitFor({ timeout: TIMEOUT });
}

export const templatesStates: StateDef[] = [
  { id: "templates-list", page: "templates", state: "list", route: "templates", assert: assertTemplateList("template") },
  {
    id: "templates-json", page: "templates", state: "json", route: "templates",
    act: async ({ page }) => {
      await click(page.locator('[data-e2e="template-row"] button').first(), "template name button");
      await openJSON(page);
    },
  },
  {
    id: "templates-edit-modal", page: "templates", state: "edit-modal", route: "templates",
    act: async ({ page }) => {
      await click(page.locator('[data-e2e="template-row"] button').first(), "template name button");
      await page.getByRole("dialog").waitFor({ timeout: TIMEOUT });
    },
  },
  {
    id: "templates-composed-of-dropdown", page: "templates", state: "composed-of-dropdown", route: "templates", scenarios: ["S"],
    act: async ({ page }) => {
      await page.route(/\/component-templates$/, (route) => route.fulfill({
        contentType: "application/json",
        body: JSON.stringify([
          { name: "bare-component" },
          { name: "logs-mappings" },
          { name: "metrics-mappings" },
          { name: "security-settings" },
          { name: "tracing-mappings" },
        ]),
      }));
      await click(page.locator('[data-e2e="template-row"] button').first(), "template name button");
      const dialog = page.getByRole("dialog");
      await dialog.waitFor({ timeout: TIMEOUT });
      await click(dialog.getByLabel("Add component"), "Add component input");
      await dialog.getByRole("listbox").waitFor({ timeout: TIMEOUT });
    },
    assert: async (page) => {
      const covered = await page.getByRole("dialog").getByRole("listbox").getByRole("option").evaluateAll((opts) =>
        opts
          .filter((opt) => {
            const r = opt.getBoundingClientRect();
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return !hit || !opt.contains(hit);
          })
          .map((opt) => opt.textContent?.trim() ?? ""),
      );
      return covered.length
        ? [assertionIssue('[role="listbox"] [role="option"]', covered.join(", "), "option covered by another layer")]
        : [];
    },
  },
  {
    id: "templates-create-modal", page: "templates", state: "create-modal", route: "templates",
    act: async ({ page }) => {
      await click(page.getByRole("button", { name: "New template" }), "New template button");
      await page.getByRole("dialog").waitFor({ timeout: TIMEOUT });
    },
  },
  {
    id: "templates-preview", page: "templates", state: "preview", route: "templates",
    act: async ({ page }) => {
      await click(page.locator('[data-e2e="template-row"] button').first(), "template name button");
      const dialog = page.getByRole("dialog");
      const previewButton = dialog.getByRole("button", { name: "Preview effective settings" });
      await previewButton.waitFor({ timeout: TIMEOUT });
      await click(previewButton, "Preview button");

      // The result container opens before the simulation returns.
      const result = dialog.locator('[data-e2e="simulate-preview-result"]');
      const mappings = result.getByText("Mappings", { exact: true });
      await mappings.waitFor({ timeout: TIMEOUT });
      await result.scrollIntoViewIfNeeded({ timeout: TIMEOUT });
      await expect(mappings).toBeInViewport();
    },
  },
  {
    id: "templates-delete-confirm", page: "templates", state: "delete-confirm", route: "templates",
    act: async ({ page }) => {
      const del = await requireHook(page, '[data-e2e="template-delete"]');
      await del.click({ timeout: CLICK_TIMEOUT });
      await page.getByRole("alertdialog").waitFor({ timeout: TIMEOUT });
    },
  },
  {
    id: "component-templates-list", page: "templates", state: "component-list", route: "templates",
    act: async ({ page }) => openComponentSection(page),
    assert: assertTemplateList("component-template"),
  },
  {
    id: "component-templates-edit-modal", page: "templates", state: "component-edit-modal", route: "templates",
    act: async ({ page }) => {
      await openComponentSection(page);
      await click(page.locator('[data-e2e="component-template-row"] button').first(), "component template name button");
      await page.getByRole("dialog").waitFor({ timeout: TIMEOUT });
    },
  },
  {
    id: "component-templates-json", page: "templates", state: "component-json", route: "templates",
    act: async ({ page }) => {
      await openComponentSection(page);
      await click(page.locator('[data-e2e="component-template-row"] button').first(), "component template name button");
      await openJSON(page);
    },
  },
  {
    id: "component-templates-create-modal", page: "templates", state: "component-create-modal", route: "templates",
    act: async ({ page }) => {
      await openComponentSection(page);
      await click(page.getByRole("button", { name: "New component template" }), "New component template button");
      await page.getByRole("dialog").waitFor({ timeout: TIMEOUT });
    },
  },
  {
    id: "component-templates-delete-confirm", page: "templates", state: "component-delete-confirm", route: "templates",
    act: async ({ page }) => {
      await openComponentSection(page);
      const del = await requireHook(page, '[data-e2e="component-template-delete"]');
      await del.click({ timeout: CLICK_TIMEOUT });
      await page.getByRole("alertdialog").waitFor({ timeout: TIMEOUT });
    },
  },
];
