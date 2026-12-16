import { expect, test } from "@playwright/test";
import { buildScenario } from "../fixtures/generator";
import { installMockApi } from "../fixtures/mockApi";
import { waitReady } from "../states";

test.use({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });

for (const view of ["overview", "nodes", "snapshots"] as const) {
  test(`${view} replaces the static loading skeleton after the first response`, async ({ page }) => {
    const sc = buildScenario("S");
    const unmocked: string[] = [];
    await installMockApi(page, sc, unmocked);
    const endpoint = view === "snapshots" ? "snapshot-repositories" : "overview";
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    await page.route(`**/api/*/${endpoint}`, async (route) => {
      await pending;
      await route.fallback();
    });

    const placeholders = view === "overview"
      ? page.locator("div > span:empty + span:empty")
      : page.locator("tbody td > span:empty");
    try {
      await page.goto(`/${sc.host}/${view}`);
      if (view !== "overview") {
        const [rows, columns] = view === "nodes" ? [3, 8] : [4, 5];
        await expect(page.locator("thead th")).toHaveCount(columns);
        await expect(page.locator("tbody tr")).toHaveCount(rows);
        await expect(placeholders).toHaveCount(rows * columns);
      }
      await expect(placeholders.first()).toBeVisible();
      await expect(placeholders.first()).toHaveCSS("background-image", /linear-gradient/);
      await expect(placeholders.first()).toHaveCSS("animation-name", "none");
    } finally {
      release();
    }

    await waitReady(page, view);
    expect(unmocked).toEqual([]);
  });
}
