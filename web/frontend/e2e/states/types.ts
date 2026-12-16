import type { Locator, Page } from "@playwright/test";
import type { Issue } from "../checks";
import type { Scenario, ScenarioId } from "../fixtures/generator";
import type { MockControl } from "../fixtures/mockApi";

export interface StateCtx {
  page: Page;
  scenario: Scenario;
  /** Mock API knobs of this render; setup() has already run. */
  mock: MockControl;
  /** State-private scratch space (e.g. which chip act() picked, for hover()). */
  memo: Record<string, string>;
}

export interface StateDef {
  /** Directory name under out/<scenario>/ and the report's page-state. */
  id: string;
  page: "overview" | "nodes" | "snapshots" | "templates" | "shell" | "dialog";
  state: string;
  /** Route under /<host>/. */
  route: "overview" | "nodes" | "snapshots" | "templates";
  /** Rendered at phone widths (below 768px) only; other viewports skip the state. */
  phoneOnly?: boolean;
  /** Not rendered at phone widths (below 768px): the control that opens the state is not offered there by design. */
  skipOnPhone?: boolean;
  /** Rendered only at viewports at least this wide: below it the page has no such layout (the snapshot table is cards under 1280px). */
  minWidth?: number;
  /** Rendered in these scenarios only; the others skip the state (it needs fixture data they do not carry). */
  scenarios?: ScenarioId[];
  /** Tunes the mock API before the page loads (failing overview, another user). */
  setup?: (mock: MockControl, scenario: Scenario) => void;
  /** Drives the page into the state. Throw to mark the state unreachable. */
  act?: (ctx: StateCtx) => Promise<void>;
  /** Leave the pointer where act() put it: the default parks it in the corner, which ends a :hover that the state shows. */
  keepPointer?: boolean;
  /** Element whose ::after tooltip is being shown; enables tooltip-clipped. */
  hover?: (ctx: StateCtx) => Locator;
  /** State-specific assertions (e.g. aria-current on the source row), run after the layout checks. Return assertionIssue(...) per failure. */
  assert?: (page: Page, ctx: StateCtx) => Promise<Issue[]>;
}

export const TIMEOUT = 8000;
/**
 * A click is done once the page has handled it. On L a toggle re-renders the whole table in one long task, which
 * takes seconds when parallel workers share the CPU: the click was dispatched but the call outlived TIMEOUT and
 * the state came out unreachable at random.
 */
export const CLICK_TIMEOUT = 40_000;

/** Reason prefix of a state whose UI hook has not landed yet; reported as unreachable, which fails a strict run like any other. */
export const HOOK_MISSING = "hook not implemented yet: ";

/** The element behind a data-e2e hook, or a HOOK_MISSING error when the UI has none yet. */
export async function requireHook(scope: Page | Locator, selector: string): Promise<Locator> {
  // Waits like any locator: the UI may still be rendering what shows the hook (the stale banner trails the failed
  // poll that the mock has already counted).
  const l = scope.locator(selector).first();
  try {
    await l.waitFor({ state: "attached", timeout: TIMEOUT });
  } catch {
    throw new Error(`${HOOK_MISSING}${selector}`);
  }
  return l;
}

export async function click(l: Locator, what: string): Promise<void> {
  if ((await l.count()) === 0) throw new Error(`control not found: ${what}`);
  await l.first().click({ timeout: CLICK_TIMEOUT });
}

export const pill = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

/** Definition controls appear only once the detail request has resolved. */
export async function openJSON(page: Page): Promise<void> {
  const toggle = pill(page, "JSON");
  await toggle.waitFor({ timeout: TIMEOUT });
  await click(toggle, "JSON view");
  await page.getByLabel("JSON definition").waitFor({ timeout: TIMEOUT });
}

/**
 * First shard chip that is on screen and actually receives the pointer. The
 * very first chip in the DOM can sit under the sticky index column or off to
 * the right of a narrow viewport, which is a harness problem, not a state to
 * report; scroll the first chip into view if nothing is hittable yet.
 */
export async function pickChip(page: Page): Promise<{ key: string; x: number; y: number }> {
  const find = () =>
    page.evaluate(() => {
      for (const el of Array.from(document.querySelectorAll<HTMLElement>("[data-shard-key]"))) {
        const r = el.getBoundingClientRect();
        const x = r.left + r.width / 2;
        const y = r.top + r.height / 2;
        if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) continue;
        const hit = document.elementFromPoint(x, y);
        if (hit && el.contains(hit)) return { key: el.dataset.shardKey ?? "", x, y };
      }
      return null;
    });
  let found = await find();
  if (!found) {
    const first = page.locator("[data-shard-key]").first();
    if ((await first.count()) === 0) throw new Error("no shard chip rendered");
    // 'center' can park the chip under the sticky index column; try the edges too.
    for (const inline of ["center", "end", "start"] as const) {
      await first.evaluate((el, i) => {
        const y = window.scrollY;
        el.scrollIntoView({ block: "center", inline: i });
        // Keep the document itself unscrolled sideways so page-overflow-x stays measurable.
        window.scrollTo(0, window.scrollY || y);
      }, inline);
      found = await find();
      if (found) break;
    }
  }
  if (!found) {
    const why = await page.evaluate(() => {
      const el = document.querySelector("[data-shard-key]");
      if (!el) return "none";
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(Math.min(Math.max(r.left + r.width / 2, 0), window.innerWidth - 1), Math.min(Math.max(r.top + r.height / 2, 0), window.innerHeight - 1));
      return `first chip at ${Math.round(r.left)},${Math.round(r.top)} hit ${hit?.tagName.toLowerCase()}.${(hit?.className ?? "").toString().split(" ")[0]}`;
    });
    throw new Error(`no shard chip is on screen and hittable after scrolling it to center/end/start (${why})`);
  }
  return found;
}
export const chipByKey = (page: Page, key: string) => page.locator(`[data-shard-key="${key}"]`).first();
