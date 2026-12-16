// Assertions for the Overview toolbar and the Matrix (tasks 6.4, 6.5, 7.1, 7.2, 7.4), merged
// onto the state definitions of overview.ts by id so that file stays untouched.
import type { Page } from "@playwright/test";
import { assertionIssue, type Issue } from "../checks";
import { assertStressBadges } from "./stress";
import { click, pill, type StateCtx, type StateDef } from "./types";

type Assert = NonNullable<StateDef["assert"]>;

const TOOLBAR = '[data-e2e="overview-toolbar"]';
const PAGER = '[data-e2e="matrix-pager"]';
const MIN_ROWS_1920 = 12;
/** The fixture node whose load is high while its CPU idles, per scenario (see fixtures/scenarios.ts loadHot). */
const WAITING_NODE: Record<string, string[]> = { S: [], M: ["os-data-05"], L: ["os-data-13"] };

const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) < 768;

async function sortX(page: Page): Promise<number | null> {
  const box = await page.locator(`${TOOLBAR} select[aria-label="Indices"]`).first().boundingBox();
  return box ? Math.round(box.x * 10) / 10 : null;
}

const phoneAndTable: Assert = async (page) => {
  const issues: Issue[] = [];
  const toggle = await page.getByRole("group", { name: "Layout view" }).count();
  if (isPhone(page)) {
    if (toggle > 0) issues.push(assertionIssue("[aria-label='Layout view']", "", "phone: the Table/Matrix toggle must not be offered (7.4)"));
    if ((await page.locator(PAGER).count()) > 0) issues.push(assertionIssue(PAGER, "", "phone: the Matrix pager must not render (7.4)"));
  } else if (toggle !== 1) {
    issues.push(assertionIssue("[aria-label='Layout view']", "", `expected one Table/Matrix toggle, found ${toggle}`));
  }
  if ((await page.locator(`${TOOLBAR} [aria-label='Layout view']`).count()) !== toggle) {
    issues.push(assertionIssue(TOOLBAR, "", "the Table/Matrix toggle must sit inside the overview toolbar"));
  }
  return issues;
};

const matrix: Assert = async (page: Page, ctx: StateCtx) => {
  const issues: Issue[] = [];
  const vp = page.viewportSize();
  if (!vp || isPhone(page)) return issues;

  // 7.2: the pager lives in the toolbar.
  if ((await page.locator(`${TOOLBAR} ${PAGER}`).count()) !== 1) {
    issues.push(assertionIssue(PAGER, "", "the Matrix pager must be inside the overview toolbar (7.2)"));
  }

  // 7.1: node rows about 48px, at least 12 within the first screen at 1920x1080 on L.
  const rows = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>("table tbody tr")).map((tr) => {
      const r = tr.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, height: r.height };
    }),
  );
  const visible = rows.filter((r) => r.top >= 0 && r.bottom <= vp.height).length;
  if (vp.width === 1920 && vp.height === 1080 && ctx.scenario.id === "L" && visible < MIN_ROWS_1920) {
    issues.push(assertionIssue("table tbody tr", "", `${visible} Matrix node rows fit in 1920x1080, expected at least ${MIN_ROWS_1920} (7.1)`));
  }
  const tall = rows.filter((r) => r.height > 64).length;
  if (tall > 0) issues.push(assertionIssue("table tbody tr", "", `${tall} Matrix node rows are taller than 64px; expected about 48px (7.1)`));

  // 7.1: the waiting marker sits on exactly the fixture's node row.
  const waiting = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>("table tbody tr"))
      .filter((tr) => tr.querySelector('[data-e2e="waiting-marker"]'))
      .map((tr) => tr.querySelector<HTMLElement>("[data-identity]")?.getAttribute("aria-label") ?? "?"),
  );
  const want = WAITING_NODE[ctx.scenario.id] ?? [];
  if (JSON.stringify(waiting.sort()) !== JSON.stringify([...want].sort())) {
    issues.push(assertionIssue('[data-e2e="waiting-marker"]', "", `waiting marker on [${waiting.join(", ")}], expected [${want.join(", ")}] (7.1)`));
  }

  // 6.4: the sort controls keep their place when Overloaded turns the Reset control on.
  const before = await sortX(page);
  const overloaded = page.getByRole("button", { name: /^Overloaded/ });
  await click(overloaded, "Overloaded toggle");
  const during = await sortX(page);
  issues.push(...(await assertStressBadges(page, ctx.scenario)));
  await click(overloaded, "Overloaded toggle");
  if (before === null || during === null || before !== during) {
    issues.push(assertionIssue(`${TOOLBAR} select`, "", `sort controls moved from x=${before} to x=${during} with Overloaded on (6.4)`));
  }

  // 6.5: header cells share one background, in the Matrix and in the Table.
  const bg = (sel: string) =>
    page.evaluate((q) => {
      const el = document.querySelector(q);
      return el ? getComputedStyle(el).backgroundColor : null;
    }, sel);
  const corner = await bg("table thead th");
  const indexHeader = await bg("table thead th:nth-child(2)");
  await click(pill(page, "Table"), "Table view switch");
  await page.locator("table thead th").first().waitFor();
  const tableHeader = await bg("table thead th");
  await click(pill(page, "Matrix"), "Matrix view switch");
  if (!corner || corner === "rgba(0, 0, 0, 0)" || corner !== tableHeader || corner !== indexHeader) {
    issues.push(assertionIssue("table thead th", "", `header backgrounds differ: Matrix corner ${corner}, Matrix index header ${indexHeader}, Table header ${tableHeader} (6.5)`));
  }
  return issues;
};

const BY_ID: Record<string, Assert> = {
  "overview-table": phoneAndTable,
  "overview-matrix": matrix,
};

/** Adds the Matrix and toolbar assertions to the states they belong to, after any the state already has. */
export function withMatrixAsserts(states: StateDef[]): StateDef[] {
  return states.map((st) => {
    const extra = BY_ID[st.id];
    if (!extra) return st;
    const own = st.assert;
    return { ...st, assert: async (page, ctx) => [...(own ? await own(page, ctx) : []), ...(await extra(page, ctx))] };
  });
}
