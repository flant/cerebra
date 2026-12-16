import { expect, test, type Page, type Route } from "@playwright/test";
import type { Scenario } from "../fixtures/generator";
import { openPage, readable } from "./helpers";

test.use({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });

const CHIPS = [
  { key: "all", label: "All", state: undefined },
  { key: "failed", label: "Failed", state: "FAILED" },
  { key: "partial", label: "Partial", state: "PARTIAL" },
  { key: "in_progress", label: "In progress", state: "IN_PROGRESS" },
] as const;

const chip = (page: Page, key: string) => page.locator(`[data-e2e="snapshot-state-filter"][data-state="${key}"]`);
const countOf = (sc: Scenario, repo: string, state?: string) => sc.snapshots[repo].filter((s) => !state || s.state === state).length;

test("switching repositories immediately removes old actions, including when the new list fails", async ({ page }) => {
  const { sc, unmocked } = await openPage(page, "L", "snapshots");
  const [first, second] = sc.repositories;
  const rows = page.locator('[data-e2e="snapshot-row"]');
  await expect(rows.first()).toBeVisible();
  const requests: Route[] = [];
  await page.route(`**/${second.name}/snapshots`, (route) => { requests.push(route); });
  const picker = page.getByLabel("Repository");
  await picker.selectOption(second.name);
  await expect.poll(() => requests.length).toBe(1);
  await expect(rows).toHaveCount(0);
  await requests[0].fulfill({ status: 503, json: { error: "Repository unavailable" } });
  await expect(page.getByText("Repository unavailable", { exact: true })).toBeVisible();
  await expect(rows).toHaveCount(0);
  await picker.selectOption(first.name);
  await expect(rows.first()).toBeVisible();
  expect(unmocked).toEqual([]);
});

test("manual refresh cancels the previous snapshot list request", async ({ page }) => {
  const { sc, unmocked } = await openPage(page, "S", "snapshots");
  const pending: Route[] = [];
  await page.route("**/snapshot-repositories/*/snapshots", (route) => { pending.push(route); });
  const refresh = page.getByRole("button", { name: "Refresh", exact: true });
  await refresh.click();
  await expect.poll(() => pending.length).toBe(1);
  const aborted = page.waitForEvent("requestfailed", (request) => request === pending[0].request());
  await refresh.click();
  await expect.poll(() => pending.length).toBe(2);
  await pending[1].fulfill({ json: [] });
  await expect(page.getByText("This repository holds no snapshots yet.")).toBeVisible();
  await pending[0].fulfill({ json: sc.snapshots[sc.repositories[0].name] });
  await aborted;
  await expect(page.locator('[data-e2e="snapshot-row"]')).toHaveCount(0);
  expect(unmocked).toEqual([]);
});

async function expectChips(page: Page, sc: Scenario, repo: string): Promise<void> {
  const chips = page.locator('[data-e2e="snapshot-state-filter"]');
  await expect(chips).toHaveCount(CHIPS.length);
  for (const [i, c] of CHIPS.entries()) {
    await expect(chips.nth(i)).toHaveAttribute("data-state", c.key);
    await expect.poll(async () => readable(await chips.nth(i).textContent())).toBe(`${c.label} ${countOf(sc, repo, c.state)}`);
  }
}

test("State chips on the 60-snapshot fixture: counts per repository, Failed keeps only FAILED rows, uncovered warning", async ({ page }) => {
  const { sc, unmocked } = await openPage(page, "L", "snapshots");
  const repos = sc.repositories.map((r) => r.name);
  expect(repos.reduce((n, r) => n + sc.snapshots[r].length, 0)).toBe(60);

  // Counts are the fixture's: the fixture has to hold every state, or a chip would be tested at zero.
  const [first, second] = repos;
  for (const repo of repos) for (const c of CHIPS.slice(1)) expect(countOf(sc, repo, c.state), `${repo} ${c.label}`).toBeGreaterThan(0);

  await expectChips(page, sc, first);

  const rows = page.locator('[data-e2e="snapshot-row"]');
  await expect(rows).toHaveCount(Math.min(25, countOf(sc, first)));
  await chip(page, "failed").click();
  await expect(chip(page, "failed")).toHaveAttribute("aria-pressed", "true");
  await expect(rows).toHaveCount(countOf(sc, first, "FAILED"));
  expect(await rows.evaluateAll((els) => els.map((e) => e.getAttribute("data-state")))).toEqual(Array(countOf(sc, first, "FAILED")).fill("failed"));
  await expectChips(page, sc, first);

  await chip(page, "partial").click();
  await expect(rows).toHaveCount(countOf(sc, first, "PARTIAL"));
  expect(await rows.evaluateAll((els) => els.map((e) => e.getAttribute("data-state")))).toEqual(Array(countOf(sc, first, "PARTIAL")).fill("partial"));

  await chip(page, "all").click();
  await expect(rows).toHaveCount(Math.min(25, countOf(sc, first)));

  // The second repository has its own counts; switching resets the filter.
  await page.getByLabel("Repository").selectOption(second);
  await expectChips(page, sc, second);
  await expect(chip(page, "all")).toHaveAttribute("aria-pressed", "true");

  const uncovered = sc.overview.indices.filter((i) => !i.name.startsWith(".") && !i.hasSnapshot).length;
  expect(uncovered).toBeGreaterThan(0);
  const warning = page.locator('[data-e2e="snapshot-uncovered-warning"]');
  await expect(warning).toBeVisible();
  expect(readable(await warning.textContent())).toBe(`! ${uncovered} user indices not covered`);
  expect(unmocked).toEqual([]);
});
