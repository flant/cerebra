import type { Locator } from "@playwright/test";
import { assertionIssue, type Issue } from "../checks";
import { click, pill, TIMEOUT, type StateCtx, type StateDef } from "./types";
import { waitReady } from "./index";

const INDEX_KEY = "cerebra.indexTable.columns.v1";
const MATRIX_KEY = "cerebra.matrix.columns.v1";
const NODES_KEY = "cerebra.nodesTable.columns.v1";
const SNAPSHOTS_KEY = "cerebra.snapshotsTable.columns.v1";

/** Stores column widths the way a drag would, reloads and waits for the page: the widths are read on mount. */
async function resize({ page }: StateCtx, route: StateDef["route"], key: string, widths: Record<string, number>): Promise<void> {
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), [key, JSON.stringify(widths)]);
  await page.reload();
  await waitReady(page, route);
  await page.evaluate(() => document.fonts.ready);
}

/** Pointer on the header row, away from every handle and control, so :hover shows the faint handle lines and no tooltip opens. */
async function hoverHeaderRow(anchor: Locator): Promise<void> {
  await anchor.hover({ position: { x: 6, y: 4 }, timeout: TIMEOUT });
}

export const columnsStates: StateDef[] = [
  {
    id: "overview-columns-resized", page: "overview", state: "columns-resized", route: "overview", skipOnPhone: true, scenarios: ["L"], keepPointer: true,
    act: async (ctx) => {
      const { page } = ctx;
      const nodes = await page.locator('th[data-e2e="node-header"]').evaluateAll((els) => els.slice(0, 3).map((el) => el.getAttribute("data-node") ?? ""));
      const widths: Record<string, number> = { index: 420 };
      for (const name of nodes) widths[`node:${name}`] = 140;
      await resize(ctx, "overview", INDEX_KEY, widths);
      await hoverHeaderRow(page.locator("table thead tr th").nth(1));
    },
  },
  {
    id: "overview-matrix-columns-resized", page: "overview", state: "matrix-columns-resized", route: "overview", skipOnPhone: true, scenarios: ["L"], keepPointer: true,
    act: async (ctx) => {
      const { page } = ctx;
      await click(pill(page, "Matrix"), "Matrix view switch");
      await resize(ctx, "overview", MATRIX_KEY, { node: 200, index: 220 });
      // The view mode may or may not survive a reload.
      if ((await page.locator("th[data-matrix-col]").count()) === 0) await click(pill(page, "Matrix"), "Matrix view switch");
      await page.locator("th[data-matrix-col]").first().waitFor({ timeout: TIMEOUT });
      await hoverHeaderRow(page.locator("table thead tr th").first());
    },
    // An index name that fits its widened column stays on one line; only one that does not fit wraps its tail.
    assert: async (page) => {
      const wrapped = await page.locator("th[data-matrix-col] [data-identity]").evaluateAll((roots) =>
        roots.flatMap((root) => {
          const [head, tail] = Array.from(root.children) as HTMLElement[];
          const box = root.parentElement?.getBoundingClientRect().width ?? 0;
          if (!head || !tail) return [];
          const fits = head.scrollWidth + tail.scrollWidth <= box + 0.5;
          return fits && tail.getBoundingClientRect().top > head.getBoundingClientRect().top + 1 ? [root.getAttribute("aria-label") ?? ""] : [];
        }),
      );
      return wrapped.map((name): Issue => assertionIssue("th[data-matrix-col] [data-identity]", name, "the name fits its column but its tail wrapped to a second line"));
    },
  },
  {
    id: "nodes-columns-resized", page: "nodes", state: "columns-resized", route: "nodes", skipOnPhone: true, scenarios: ["L"], keepPointer: true,
    act: async (ctx) => {
      await resize(ctx, "nodes", NODES_KEY, { name: 340, heap: 260 });
      await hoverHeaderRow(ctx.page.locator("table thead tr th").nth(1));
    },
  },
  {
    id: "snapshots-columns-resized", page: "snapshots", state: "columns-resized", route: "snapshots", skipOnPhone: true, minWidth: 1280, scenarios: ["L"], keepPointer: true,
    act: async (ctx) => {
      await resize(ctx, "snapshots", SNAPSHOTS_KEY, { started: 230, name: 360 });
      await hoverHeaderRow(ctx.page.locator("table thead tr th").nth(1));
    },
  },
];
