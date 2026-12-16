import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import { assertionIssue, PHONE_MAX_WIDTH, type Issue } from "../checks";
import { featuredIndex } from "../fixtures/generator";
import { getNodeMetrics } from "../../src/nodeMetrics";
import { NAV_ITEMS } from "../../src/components/navItems";
import { assertStressBadges } from "./stress";
import { chipByKey, click, pickChip, pill, requireHook, TIMEOUT, type StateCtx, type StateDef } from "./types";

const isPhone = (page: Page) => (page.viewportSize()?.width ?? Infinity) < PHONE_MAX_WIDTH;

/** Node columns whose header lies fully inside the table's scroll area. */
const fullyVisibleNodeColumns = (page: Page) =>
  page.evaluate(() => {
    const box = document.querySelector('[data-e2e="node-header"]')?.closest("div")?.getBoundingClientRect();
    return Array.from(document.querySelectorAll('[data-e2e="node-header"]')).filter((th) => {
      const b = th.getBoundingClientRect();
      return box && b.left >= box.left + 1 && b.right <= box.right + 1;
    }).length;
  });

/** Compact node headers: four labelled readings each, and the waiting marker on exactly the nodes the thresholds single out. */
async function assertNodeHeaders(page: Page, { scenario }: StateCtx): Promise<Issue[]> {
  if (isPhone(page)) return [];
  const headers = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('[data-e2e="node-header"]')).map((th) => ({
      node: th.dataset.node ?? "",
      metrics: Array.from(th.querySelectorAll<HTMLElement>("[data-metric]")).map((m) => ({
        label: m.dataset.metric ?? "",
        text: (m.textContent ?? "").replace(/\s+/g, " ").trim(),
      })),
      waiting: th.querySelectorAll('[data-e2e="waiting-marker"]').length,
    })),
  );
  const issues: Issue[] = [];
  if (headers.length === 0) return [assertionIssue('[data-e2e="node-header"]', "node headers", "no node header rendered")];
  const expected = new Set(
    scenario.overview.nodes.filter((n) => getNodeMetrics(n, scenario.overview.health).waiting).map((n) => n.name),
  );
  for (const h of headers) {
    for (const label of ["disk", "heap", "cpu", "load"]) {
      const m = h.metrics.find((x) => x.label === label);
      if (!m || !m.text.startsWith(label) || m.text.length <= label.length) {
        issues.push(assertionIssue(`[data-node="${h.node}"] [data-metric=${label}]`, h.node, `label "${label}" or its value is missing (${m?.text ?? "no element"})`));
      }
    }
    const want = expected.has(h.node) ? 1 : 0;
    if (h.waiting !== want) {
      issues.push(assertionIssue(`[data-node="${h.node}"] [data-e2e="waiting-marker"]`, h.node, `waiting markers: ${h.waiting}, expected ${want}`));
    }
  }
  const width = page.viewportSize()?.width ?? 0;
  if (width >= 768 && width < 1280) {
    const visible = await fullyVisibleNodeColumns(page);
    if (visible < 2) issues.push(assertionIssue('[data-e2e="node-header"]', "node columns", `${visible} node columns fully visible at ${width}px, expected at least 2`));
  }
  if (scenario.id === "L" && width >= 1920) {
    const fit = await fullyVisibleNodeColumns(page);
    if (fit < 10) {
      const geo = await page.evaluate(() => {
        const ths = document.querySelectorAll<HTMLElement>("table thead th");
        const area = ths[0]?.closest("div")?.getBoundingClientRect().width ?? 0;
        return `scroll area ${Math.round(area)}px, Index ${Math.round(ths[0]?.getBoundingClientRect().width ?? 0)}px, node column ${Math.round(document.querySelector('[data-e2e="node-header"]')?.getBoundingClientRect().width ?? 0)}px`;
      });
      issues.push(assertionIssue('[data-e2e="node-header"]', "node columns", `${fit} node columns fully visible at ${width}px, expected at least 10 (${geo})`));
    }
  }
  const fixtureNode = scenario.id === "L" ? "os-data-13" : null;
  if (fixtureNode && !headers.some((h) => h.node === fixtureNode && h.waiting === 1)) {
    issues.push(assertionIssue(`[data-node="${fixtureNode}"]`, fixtureNode, "the fixture's high-load, low-CPU node has no waiting marker"));
  }
  return issues;
}

/** The index whose details are open is the one marked aria-current in the list behind the panel. */
async function assertSourceRow(page: Page, { scenario }: StateCtx): Promise<Issue[]> {
  const name = featuredIndex(scenario);
  const ok = await page.evaluate(
    (n) =>
      Array.from(document.querySelectorAll('[aria-current="true"]')).some((el) =>
        Array.from(el.querySelectorAll<HTMLElement>("[data-index-label]")).some((l) => l.dataset.indexLabel === n),
      ),
    name,
  );
  return ok ? [] : [assertionIssue('[aria-current="true"]', name, "the source row of the open details is not marked aria-current")];
}

/** Risk groups, no loose "Close" action, and on phones the shards per node. */
async function assertDetailsActions(page: Page, ctx: StateCtx): Promise<Issue[]> {
  const issues = await assertSourceRow(page, ctx);
  const info = await page.evaluate(() => {
    const panel = document.querySelector('[data-e2e="details-panel"]');
    const actions = panel?.querySelector('[data-e2e="index-actions"]');
    return {
      groups: Array.from(actions?.querySelectorAll<HTMLElement>("[data-risk]") ?? []).map((g) => g.dataset.risk ?? ""),
      bareClose: Array.from(actions?.querySelectorAll("button") ?? []).filter((b) => (b.textContent ?? "").trim() === "Close").length,
      dismiss: Array.from(panel?.querySelectorAll("button") ?? []).filter((b) => b.getAttribute("aria-label") === "Close" && !actions?.contains(b)).length,
      shardRows: panel?.querySelectorAll('[data-e2e="details-shards"] li').length ?? 0,
    };
  });
  const closed = info.groups.length === 2;
  if (!info.groups.includes("destructive") || (!closed && info.groups.join() !== "safe,heavy,disruptive,destructive")) {
    issues.push(assertionIssue('[data-e2e="index-actions"]', "action groups", `groups: ${info.groups.join(",") || "none"}`));
  }
  if (info.bareClose !== 0) issues.push(assertionIssue('[data-e2e="index-actions"] button', "Close", "an unlabelled Close action sits among the index actions"));
  if (info.dismiss !== 1) issues.push(assertionIssue('[data-e2e="details-panel"]', "Close", `the panel's own close button count is ${info.dismiss}, expected 1`));
  if (isPhone(page) && info.shardRows === 0) issues.push(assertionIssue('[data-e2e="details-shards"]', "shards by node", "the phone details list no shards per node"));
  return issues;
}

export const overviewStates: StateDef[] = [
  { id: "overview-table", page: "overview", state: "table", route: "overview", assert: assertNodeHeaders },
  {
    id: "overview-matrix", page: "overview", state: "matrix", route: "overview", skipOnPhone: true,
    act: ({ page }) => click(pill(page, "Matrix"), "Matrix view switch"),
  },
  {
    id: "overview-overloaded", page: "overview", state: "overloaded", route: "overview",
    // Phones have no node headers: the Table is a card list there.
    assert: async (page, ctx) => [...(await assertNodeHeaders(page, ctx)), ...(isPhone(page) ? [] : await assertStressBadges(page, ctx.scenario))],
    act: ({ page }) => click(page.getByRole("button", { name: /^Overloaded/ }), "Overloaded toggle"),
  },
  {
    id: "overview-group", page: "overview", state: "group", route: "overview", assert: assertNodeHeaders,
    act: ({ page }) => click(pill(page, "Group"), "Group toggle (table view only)"),
  },
  {
    id: "overview-index-drawer", page: "overview", state: "index-drawer", route: "overview", assert: assertDetailsActions,
    act: async ({ page, scenario }) => {
      // Table rows and phone cards both carry the name on a button[data-index-label].
      await click(page.locator(`button[data-index-label="${featuredIndex(scenario)}"]`), "index name button");
      await page.getByRole("dialog").waitFor({ timeout: TIMEOUT });
    },
  },
  {
    // Phones have no shard chips: shards are reached through the details panel.
    id: "overview-shard-context-menu", page: "overview", state: "shard-context-menu", route: "overview", skipOnPhone: true,
    act: async ({ page }) => {
      const { x, y } = await pickChip(page);
      await page.mouse.click(x, y, { button: "right" });
      await page.getByRole("menu").waitFor({ timeout: TIMEOUT });
    },
  },
  {
    // Phones have no shard chips: shards are reached through the details panel.
    id: "overview-shard-details", page: "overview", state: "shard-details", route: "overview", skipOnPhone: true,
    act: async ({ page }) => {
      const { x, y } = await pickChip(page);
      await page.mouse.click(x, y);
      await page.locator('[data-e2e="shard-details"]').waitFor({ timeout: TIMEOUT });
    },
  },
  {
    id: "overview-command-palette", page: "overview", state: "command-palette", route: "overview",
    act: async ({ page }) => {
      await page.keyboard.press("Meta+k");
      await page.getByRole("dialog").waitFor({ timeout: TIMEOUT });
    },
    // Templates was missing from Jump for as long as the page existed, since
    // nothing checked that every nav page is reachable here.
    assert: async (page) => {
      const text = (await page.getByRole("dialog").textContent()) ?? "";
      return NAV_ITEMS.filter((item) => !text.includes(`Go to ${item.label}`)).map((item) =>
        assertionIssue("[role=dialog]", item.label, `the palette offers no "Go to ${item.label}"`),
      );
    },
  },
  {
    id: "overview-index-filter-dropdown", page: "overview", state: "index-filter-dropdown", route: "overview",
    assert: async (page) => {
      if (!isPhone(page)) return [];
      const r = await page.evaluate(() => {
        const sheet = document.querySelector<HTMLElement>('[data-e2e="filter-sheet"]');
        const box = sheet?.getBoundingClientRect();
        const visible = Array.from(sheet?.querySelectorAll("button[aria-pressed]") ?? []).filter((l) => {
          const b = l.getBoundingClientRect();
          return box && b.height > 0 && b.top >= box.top && b.bottom <= box.bottom && b.bottom <= window.innerHeight;
        }).length;
        return { sheet: sheet?.dataset.presentation ?? null, visible };
      });
      const issues: Issue[] = [];
      if (r.sheet !== "sheet") issues.push(assertionIssue('[data-e2e="filter-sheet"]', "filter", `presentation is ${r.sheet ?? "missing"}, expected a bottom sheet`));
      else if (r.visible < 5) issues.push(assertionIssue('[data-e2e="filter-sheet"] button[aria-pressed]', "options", `${r.visible} options visible, expected at least 5`));
      return issues;
    },
    act: async ({ page }) => {
      const trigger = page.locator('button[aria-haspopup="listbox"]').filter({ hasText: "Filter indices" });
      await click(trigger, "Filter indices… trigger");
      await page.getByPlaceholder("Type to filter…").waitFor({ timeout: TIMEOUT });
    },
  },
  {
    id: "overview-tooltip-snapshot-coverage", page: "overview", state: "tooltip-snapshot-coverage", route: "overview",
    act: async ({ page }) => {
      const t = page.locator('[data-tooltip^="Backed up"]').first();
      if ((await t.count()) === 0) throw new Error("no backed-up indicator in the index list");
      await t.hover({ timeout: TIMEOUT });
    },
    hover: ({ page }) => page.locator('[data-tooltip^="Backed up"]').first(),
  },
  {
    // Phones have no shard chips: shards are reached through the details panel.
    id: "overview-tooltip-shard", page: "overview", state: "tooltip-shard", route: "overview", skipOnPhone: true,
    act: async ({ page, memo }) => {
      const { key, x, y } = await pickChip(page);
      memo.chipKey = key;
      await page.mouse.move(x, y);
    },
    hover: ({ page, memo }) => chipByKey(page, memo.chipKey),
  },
  {
    id: "overview-cluster-settings", page: "overview", state: "cluster-settings", route: "overview",
    act: async ({ page }) => {
      await click(page.getByRole("button", { name: /View & edit cluster settings/ }), "cluster settings link");
      await page.getByRole("dialog").waitFor({ timeout: TIMEOUT });
    },
  },
  {
    // First poll answers, the next gets a 503: the table must stay and the stale bar must say so.
    id: "overview-stale", page: "overview", state: "stale", route: "overview",
    setup: (mock) => { mock.overviewOkCount = 1; },
    act: async ({ page, mock }) => {
      await expect.poll(() => mock.overviewFailures, { timeout: 30_000, message: "overview poll never failed" }).toBeGreaterThan(0);
      await requireHook(page, '[data-e2e="stale-banner"]');
      await page.locator('table tbody tr, [data-e2e="index-cards"] li').first().waitFor({ timeout: TIMEOUT });
    },
    assert: async (page) => {
      const text = (await page.locator('[data-e2e="stale-banner"]').first().textContent()) ?? "";
      return /stale/i.test(text) ? [] : [assertionIssue('[data-e2e="stale-banner"]', text, 'the banner does not say the data is stale')];
    },
  },
];
