import type { Page } from "@playwright/test";
import { assertionIssue, type Issue } from "../checks";
import type { Scenario } from "../fixtures/generator";
import { getNodeMetrics } from "../../src/nodeMetrics";
import { compareProblems, getNodeProblems } from "../../src/nodeProblems";
import { requireHook, TIMEOUT, type StateCtx, type StateDef } from "./types";

/** The node that has high load at low CPU in each scenario (fixtures/scenarios.ts loadHot); S has none. */
const WAITING_NODE: Record<string, string | undefined> = { S: undefined, M: "os-data-05", L: "os-data-13" };

const LOAD_RE = /^\d+\.\d\/\d+$/;
const TABLET_MAX = 1279;

/** What the app's own threshold rules say about each node of the scenario, worst first. */
function expectedProblems(sc: Scenario) {
  const rows = sc.overview.nodes.map((node) => {
    const metrics = getNodeMetrics(node, sc.overview.health);
    return { name: node.name, metrics, problems: getNodeProblems(metrics) };
  });
  rows.sort((a, b) => compareProblems(a.problems, b.problems) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  return rows;
}

interface RowFacts {
  name: string;
  load: string | null;
  loadVisible: boolean;
  cpuVisible: boolean;
  uptimeVisible: boolean;
  versionVisible: boolean;
  overload: string | null;
  waiting: boolean;
}

/** One entry per node row/card, in DOM order. Visible = takes space and sits inside the viewport horizontally. */
function readRows(page: Page): Promise<RowFacts[]> {
  return page.evaluate(() => {
    const visible = (el: Element | null) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return getComputedStyle(el).display !== "none" && r.width > 0 && r.height > 0 && r.left >= -1 && r.right <= window.innerWidth + 1;
    };
    const clean = (s: string | null | undefined) => (s ?? "").replace(/[\u200b\u00ad]/g, "").replace(/\s+/g, " ").trim();
    return Array.from(document.querySelectorAll("table tbody tr")).map((tr) => {
      const cell = (label: string) => tr.querySelector(`td[data-label="${label}"]`);
      const marker = tr.querySelector('[data-e2e="overload-marker"]');
      const load = cell("Load");
      return {
        name: clean(tr.querySelector("td:first-child button")?.textContent),
        load: load ? clean(load.textContent) : null,
        loadVisible: visible(load),
        cpuVisible: visible(cell("CPU")),
        uptimeVisible: visible(cell("Uptime")),
        versionVisible: visible(cell("Version")),
        overload: marker ? (marker.getAttribute("data-level") ?? "") : null,
        waiting: tr.querySelector('[data-e2e="waiting-marker"]') !== null,
      };
    });
  });
}

const sameSet = (a: Iterable<string>, b: Iterable<string>) => {
  const x = [...a].sort();
  const y = [...b].sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
};

async function assertNodesTable(page: Page, { scenario }: StateCtx): Promise<Issue[]> {
  const issues: Issue[] = [];
  const width = page.viewportSize()?.width ?? 0;
  const rows = await readRows(page);
  const expected = expectedProblems(scenario);

  if (rows.length !== scenario.overview.nodes.length) {
    issues.push(assertionIssue("table tbody tr", `${rows.length} rows`, `expected ${scenario.overview.nodes.length} node rows`));
  }

  // 8.2: a load value on every node at every width, Load and CPU kept on tablets, Uptime and Version only from 1280.
  for (const r of rows) {
    if (r.load === null || !LOAD_RE.test(r.load)) {
      issues.push(assertionIssue('td[data-label="Load"]', r.name, `load text "${r.load}" does not match \\d+\\.\\d/\\d+`));
    }
    if (!r.loadVisible) issues.push(assertionIssue('td[data-label="Load"]', r.name, "Load cell is not visible"));
    if (!r.cpuVisible) issues.push(assertionIssue('td[data-label="CPU"]', r.name, "CPU cell is not visible"));
    const wide = width > TABLET_MAX;
    if (r.uptimeVisible !== wide) issues.push(assertionIssue('td[data-label="Uptime"]', r.name, `Uptime cell is ${r.uptimeVisible ? "visible" : "hidden"} at ${width}px, expected ${wide ? "visible" : "hidden"}`));
    if (r.versionVisible !== wide) issues.push(assertionIssue('td[data-label="Version"]', r.name, `Version cell is ${r.versionVisible ? "visible" : "hidden"} at ${width}px, expected ${wide ? "visible" : "hidden"}`));
  }

  // 9.1: the overload marker sits on exactly the nodes with heap, disk, CPU or load per core at warn or above.
  const overloaded = expected.filter((e) => e.problems.level !== "ok").map((e) => e.name);
  const marked = rows.filter((r) => r.overload !== null).map((r) => r.name);
  if (!sameSet(marked, overloaded)) {
    issues.push(assertionIssue('[data-e2e="overload-marker"]', marked.join(","), `markers on [${marked.join(", ")}], expected [${overloaded.join(", ")}]`));
  }
  for (const r of rows) {
    const want = expected.find((e) => e.name === r.name)?.problems.level;
    if (r.overload !== null && r.overload !== want) {
      issues.push(assertionIssue('[data-e2e="overload-marker"]', r.name, `marker level "${r.overload}", expected "${want}"`));
    }
  }

  // 2.5 / 9.1: the waiting marker only on the high-load, low-CPU node.
  const waitingWant = WAITING_NODE[scenario.id];
  const waitingByRule = expected.filter((e) => e.metrics.waiting).map((e) => e.name);
  const waitingShown = rows.filter((r) => r.waiting).map((r) => r.name);
  if (!sameSet(waitingByRule, waitingWant ? [waitingWant] : [])) {
    issues.push(assertionIssue("fixture", waitingByRule.join(","), `fixture drifted: nodes waiting by the rules [${waitingByRule.join(", ")}], expected [${waitingWant ?? ""}]`));
  }
  if (!sameSet(waitingShown, waitingWant ? [waitingWant] : [])) {
    issues.push(assertionIssue('[data-e2e="waiting-marker"]', waitingShown.join(","), `waiting markers on [${waitingShown.join(", ")}], expected [${waitingWant ?? ""}]`));
  }
  return issues;
}

async function assertProblemsFirst(page: Page, ctx: StateCtx): Promise<Issue[]> {
  const issues = await assertNodesTable(page, ctx);
  const rows = await readRows(page);
  const expected = expectedProblems(ctx.scenario);
  const bad = expected.filter((e) => e.problems.level !== "ok");

  // 9.2: the overloaded nodes lead, worst first, and the first one is at danger.
  const lead = rows.slice(0, bad.length);
  if (!sameSet(lead.map((r) => r.name), bad.map((e) => e.name)) || lead.some((r, i) => r.name !== bad[i].name)) {
    issues.push(assertionIssue("table tbody tr", lead.map((r) => r.name).join(","), `first rows [${lead.map((r) => r.name).join(", ")}], expected the overloaded nodes in this order [${bad.map((e) => e.name).join(", ")}]`));
  }
  if (lead.some((r) => r.overload === null) || rows.slice(bad.length).some((r) => r.overload !== null)) {
    issues.push(assertionIssue('[data-e2e="overload-marker"]', "", "an overloaded node sits below a healthy one"));
  }
  if (bad.length > 0) {
    if (bad[0].problems.level !== "danger") issues.push(assertionIssue("fixture", bad[0].name, "fixture has no node at danger, the first row cannot be checked"));
    if (rows[0]?.overload !== "danger") issues.push(assertionIssue('[data-e2e="overload-marker"]', rows[0]?.name ?? "", `first row marker level "${rows[0]?.overload}", expected "danger"`));
  }
  return issues;
}

export const nodesStates: StateDef[] = [
  { id: "nodes-table", page: "nodes", state: "table", route: "nodes", assert: assertNodesTable },
  {
    id: "nodes-problems-first", page: "nodes", state: "problems-first", route: "nodes",
    act: async ({ page }) => {
      const order = await requireHook(page, '[data-e2e="nodes-order"]');
      await order.selectOption("problems", { timeout: TIMEOUT });
    },
    assert: assertProblemsFirst,
  },
  {
    id: "nodes-detail-modal", page: "nodes", state: "detail-modal", route: "nodes",
    act: async ({ page }) => {
      await page.locator("table tbody button").first().click({ timeout: TIMEOUT });
      await page.locator('[data-e2e="node-details"]').waitFor({ timeout: TIMEOUT });
    },
  },
  {
    // Every pool shown, with a classic scrollbar forced on: the dialog's widest
    // state, and the one that left the pool table scrolling sideways.
    id: "nodes-detail-modal-all-pools", page: "nodes", state: "detail-modal-all-pools", route: "nodes",
    // Below this the dialog is capped by the viewport, where the table is meant
    // to scroll; the assertion only holds where it has room to fit.
    minWidth: 1440,
    act: async ({ page }) => {
      // Headless Chromium overlays scrollbars, which take no width, so the
      // vertical bar that squeezes the table never appears on its own.
      await page.addStyleTag({ content: `dialog [class*="body"]{scrollbar-gutter:stable}
        dialog [class*="body"]::-webkit-scrollbar{width:15px}
        dialog [class*="body"]::-webkit-scrollbar-thumb{background:#888}` });
      await page.locator("table tbody button").first().click({ timeout: TIMEOUT });
      const dialog = page.locator('[data-e2e="node-details"]');
      await dialog.waitFor({ timeout: TIMEOUT });
      await dialog.getByRole("button", { name: /^Show all/ }).click({ timeout: TIMEOUT });
    },
    assert: assertNoDialogSideScroll,
  },
];

/**
 * page-overflow-x only sees the document, so a scroller inside a dialog never
 * reaches it: ask each one whether it actually scrolls.
 */
async function assertNoDialogSideScroll(page: Page): Promise<Issue[]> {
  const offenders = await page.evaluate(() => {
    const dialog = document.querySelector('[data-e2e="node-details"]');
    if (!dialog) return [{ sel: "[data-e2e=node-details]", detail: "dialog missing" }];
    const out: { sel: string; detail: string }[] = [];
    for (const el of [dialog, ...dialog.querySelectorAll("*")]) {
      const overflowX = getComputedStyle(el).overflowX;
      if (overflowX !== "auto" && overflowX !== "scroll") continue;
      const node = el as HTMLElement;
      const before = node.scrollLeft;
      node.scrollLeft = 9999;
      const scrolled = node.scrollLeft;
      node.scrollLeft = before;
      if (scrolled > 0) {
        out.push({
          sel: node.className || node.tagName.toLowerCase(),
          detail: `scrolls ${scrolled}px sideways (content ${node.scrollWidth} > box ${node.clientWidth})`,
        });
      }
    }
    return out;
  });
  return offenders.map((o) => assertionIssue(o.sel, "", o.detail));
}
