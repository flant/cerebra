import type { Page } from "@playwright/test";
import { assertionIssue, type Issue } from "../checks";
import type { Scenario } from "../fixtures/generator";
import { getNodeStress } from "../../src/indexPrefix";

/** The high-load, low-CPU fixture node and the badge its load per core produces (fixtures/scenarios.ts loadHot). */
const LOAD_NODE: Record<string, string | undefined> = { S: undefined, M: "os-data-05", L: "os-data-13" };
const LOAD_BADGE = "LOAD 120%";

/**
 * With Overloaded on, the Table (node column headers) and the Matrix (node rows) carry a stress-badge on
 * exactly the stressed nodes, and the load fixture's one reads "LOAD 120%" (task 2.5).
 */
export async function assertStressBadges(page: Page, scenario: Scenario): Promise<Issue[]> {
  const found = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('[data-e2e="stress-badge"]')).map((b) => {
      const th = b.closest<HTMLElement>("th[data-node]");
      const node = th?.dataset.node ?? b.closest("tr")?.querySelector("[data-identity]")?.getAttribute("aria-label") ?? "?";
      return { node, text: (b.textContent ?? "").trim() };
    }),
  );
  const sel = '[data-e2e="stress-badge"]';
  const issues: Issue[] = [];
  const stressed = scenario.overview.nodes
    .filter((n) => getNodeStress(n, scenario.overview.health).level !== "ok")
    .map((n) => n.name);
  const marked = found.map((f) => f.node).sort();
  if (JSON.stringify(marked) !== JSON.stringify([...stressed].sort())) {
    issues.push(assertionIssue(sel, marked.join(","), `badges on [${marked.join(", ")}], expected the stressed nodes [${stressed.join(", ")}]`));
  }
  const fixture = LOAD_NODE[scenario.id];
  if (fixture) {
    const badge = found.find((f) => f.node === fixture);
    if (!badge) issues.push(assertionIssue(sel, fixture, "the high-load, low-CPU fixture node has no stress badge"));
    else if (badge.text !== LOAD_BADGE) issues.push(assertionIssue(sel, badge.text, `the fixture node's badge reads "${badge.text}", expected "${LOAD_BADGE}"`));
  }
  return issues;
}
