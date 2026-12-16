import type { Page } from "@playwright/test";
import { assertionIssue, type Issue } from "../checks";
import { CLICK_TIMEOUT, click, requireHook, TIMEOUT, type StateCtx, type StateDef } from "./types";

const PAGE_SIZE = 25;
const TABLET_MAX = 1279;

/** 8.3: Delete is never separated from the snapshot's name, and the list is cards below 1280px. */
async function assertSnapshotList(page: Page, { scenario }: StateCtx): Promise<Issue[]> {
  const issues: Issue[] = [];
  const width = page.viewportSize()?.width ?? 0;
  const facts = await page.evaluate(() => {
    const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
    const rows = Array.from(document.querySelectorAll('[data-e2e="snapshot-row"]')).map((row) => {
      const names = row.querySelectorAll('button[data-tooltip="Show details"]');
      const deletes = Array.from(row.querySelectorAll("button")).filter((b) => clean(b.textContent) === "Delete");
      const nameRect = names[0]?.getBoundingClientRect();
      const delRect = deletes[0]?.getBoundingClientRect();
      const rowRect = row.getBoundingClientRect();
      const inside = (r: DOMRect | undefined) => !!r && r.width > 0 && r.top >= rowRect.top - 1 && r.bottom <= rowRect.bottom + 1;
      return {
        label: clean(names[0]?.textContent) || "(no name button)",
        names: names.length,
        deletes: deletes.length,
        nameInside: inside(nameRect),
        deleteInside: inside(delRect),
      };
    });
    return { rows, tables: document.querySelectorAll("table").length, outside: document.querySelectorAll('button[data-tooltip="Show details"]').length };
  });
  const repoSnapshots = Object.values(scenario.snapshots)[0]?.length ?? 0;
  const expectedRows = Math.min(PAGE_SIZE, repoSnapshots);
  if (facts.rows.length !== expectedRows) {
    issues.push(assertionIssue('[data-e2e="snapshot-row"]', `${facts.rows.length} rows`, `expected ${expectedRows} rows on the first page`));
  }
  if (facts.outside !== facts.rows.length) {
    issues.push(assertionIssue('button[data-tooltip="Show details"]', `${facts.outside} name buttons`, `${facts.rows.length} rows: a name button sits outside a row`));
  }
  for (const r of facts.rows) {
    if (r.names !== 1 || r.deletes !== 1 || !r.nameInside || !r.deleteInside) {
      issues.push(assertionIssue('[data-e2e="snapshot-row"]', r.label, `name buttons ${r.names}, Delete buttons ${r.deletes}, name inside row ${r.nameInside}, Delete inside row ${r.deleteInside}`));
    }
  }
  const cards = width <= TABLET_MAX;
  if (cards && facts.tables > 0) issues.push(assertionIssue("table", `${facts.tables} tables`, `a <table> in the list at ${width}px, below 1280px it has to be cards`));
  if (!cards && facts.tables === 0) issues.push(assertionIssue("table", "no table", `no <table> at ${width}px, from 1280px the list is a table`));
  return issues;
}

async function openRestore(page: Page): Promise<void> {
  const enabled = page.getByRole("button", { name: "Restore", exact: true }).and(page.locator(":enabled"));
  await click(enabled, "enabled Restore row action");
  await page.getByRole("dialog").waitFor({ timeout: TIMEOUT });
}

export const snapshotsStates: StateDef[] = [
  { id: "snapshots-list", page: "snapshots", state: "list", route: "snapshots", assert: assertSnapshotList },
  {
    id: "snapshots-detail-modal", page: "snapshots", state: "detail-modal", route: "snapshots",
    act: async ({ page }) => {
      await click(page.locator('button[data-tooltip="Show details"]'), "snapshot name button");
      await page.getByRole("dialog").waitFor({ timeout: TIMEOUT });
    },
  },
  {
    id: "snapshots-restore-modal", page: "snapshots", state: "restore-modal", route: "snapshots",
    act: ({ page }) => openRestore(page),
  },
  {
    id: "snapshots-filter-failed", page: "snapshots", state: "filter-failed", route: "snapshots",
    act: async ({ page }) => {
      const chip = await requireHook(page, '[data-e2e="snapshot-state-filter"][data-state="failed"]');
      await chip.click({ timeout: CLICK_TIMEOUT });
    },
  },
  {
    // Rediscovered indices get independent cancellation controls.
    id: "snapshots-restore-banner", page: "snapshots", state: "restore-banner", route: "snapshots", scenarios: ["M", "L"],
    act: async ({ page, scenario }) => {
      await page.locator('[data-e2e="restore-cancel"]').nth(scenario.activeRestores.length - 1).waitFor({ state: "visible", timeout: TIMEOUT });
    },
    assert: async (page, { scenario }) => {
      const issues: Issue[] = [];
      const buttons = await page.locator('[data-e2e="restore-cancel"]').evaluateAll((els) =>
        els.map((el) => {
          const r = el.getBoundingClientRect();
          return { text: (el.textContent ?? "").replace(/\s+/g, " ").trim(), inView: r.width > 0 && r.left >= 0 && r.right <= window.innerWidth && r.top >= 0 };
        }),
      );
      if (buttons.length !== scenario.activeRestores.length) issues.push(assertionIssue('[data-e2e="restore-cancel"]', `${buttons.length} buttons`, `expected one banner per restoring index, scenario ${scenario.id} has ${scenario.activeRestores.length} restoring indices`));
      for (const b of buttons) {
        if (b.text !== "Cancel restore") issues.push(assertionIssue('[data-e2e="restore-cancel"]', b.text, 'button text is not "Cancel restore"'));
        if (!b.inView) issues.push(assertionIssue('[data-e2e="restore-cancel"]', b.text, "button is outside the viewport"));
      }
      return issues;
    },
  },
  {
    id: "snapshots-restore-rename-off", page: "snapshots", state: "restore-rename-off", route: "snapshots",
    act: async ({ page }) => {
      await openRestore(page);
      const toggle = await requireHook(page.getByRole("dialog"), '[data-e2e="restore-rename-toggle"]');
      if ((await toggle.getAttribute("aria-pressed")) === "true") {
        await toggle.click({ timeout: CLICK_TIMEOUT });
      }
    },
  },
];
