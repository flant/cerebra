import { expect, test, type Page } from "@playwright/test";
import { buildScenario, featuredIndex } from "../fixtures/generator";
import { installMockApi } from "../fixtures/mockApi";

test.use({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });

async function setupRecovery(page: Page, permission: "index:recover" | "index:write") {
  const sc = buildScenario("S");
  const index = featuredIndex(sc);
  sc.me.permissions = ["cluster:read", permission];
  sc.unassignedPrimaries = [{ index, shard: 0, unassignedReason: "NODE_LEFT" }];
  const unmocked: string[] = [];
  await installMockApi(page, sc, unmocked);
  const indexButton = page.locator(`button[data-index-label="${index}"]`);
  const recoverIndex = page.getByRole("button", { name: "Recover as empty (data loss)" });
  const recoverCluster = page.getByRole("button", { name: /^Recover \d+ unassigned/ });
  return { sc, index, indexButton, recoverIndex, recoverCluster, unmocked };
}

for (const scope of ["cluster", "index"] as const) {
  test(`${scope} empty-primary recovery requires fresh confirmation after a 412`, async ({ page }) => {
    const { sc, index, indexButton, recoverIndex, recoverCluster, unmocked } = await setupRecovery(page, "index:recover");
    const path = scope === "cluster" ? "cluster" : `indices/${encodeURIComponent(index)}`;
    const endpoint = `/api/${sc.host}/${path}`;
    const submitted: string[] = [];
    await page.route(`**${endpoint}/unassigned-primaries`, (route) => {
      if (!submitted.length) return route.fallback();
      const shards = scope === "cluster" ? sc.unassignedPrimaries : sc.unassignedPrimaries.map(({ shard }) => ({ shard }));
      return route.fulfill({ json: { revision: "revised-plan", shards } });
    });
    await page.route(`**${endpoint}/recover-unassigned`, (route) => {
      const request = route.request();
      if (request.method() !== "POST") return route.fallback();
      submitted.push(request.headers()["if-match"]);
      if (submitted.length === 1) {
        sc.unassignedPrimaries.push({ index, shard: 1 });
        return route.fulfill({ status: 412, json: { error: "Recovery targets changed. Review the shard list again." } });
      }
      sc.unassignedPrimaries = [];
      return route.fulfill({ json: { acknowledged: true } });
    });

    await page.goto(`/${sc.host}/overview`);
    const dialog = page.getByRole("alertdialog", { name: "Recover unassigned shards" });
    const confirm = dialog.getByRole("button", { name: "Recover (accept data loss)" });
    for (const count of [1, 2]) {
      await expect(recoverCluster).toContainText(`Recover ${count} unassigned`);
      if (scope === "index") {
        await indexButton.click();
        await recoverIndex.click();
      } else {
        await recoverCluster.click();
      }
      await expect(dialog).toContainText(`${count} primary shard`);
      await expect(confirm).toBeDisabled();
      expect(submitted).toHaveLength(count - 1);
      await dialog.getByRole("textbox").fill("I understand the risks and want to continue");
      await confirm.click();
      if (count === 1) {
        await expect(page.getByRole("alert")).toContainText("Recovery targets changed");
        expect(submitted).toEqual([`"${scope}-plan"`]);
      }
    }
    await expect.poll(() => submitted).toEqual([`"${scope}-plan"`, '"revised-plan"']);
    await expect(recoverCluster).toHaveCount(0);
    expect(unmocked).toEqual([]);
  });
}

test("index:write alone cannot authorize empty-primary recovery", async ({ page }) => {
  const { sc, indexButton, recoverIndex, recoverCluster, unmocked } = await setupRecovery(page, "index:write");
  await page.goto(`/${sc.host}/overview`);
  await expect(recoverCluster).toBeDisabled();
  await expect(recoverCluster).toHaveAttribute("data-tooltip", /index:recover/);
  await indexButton.click();
  await expect(recoverIndex).toBeDisabled();
  await expect(recoverIndex).toHaveAttribute("data-tooltip", /index:recover/);
  expect(unmocked).toEqual([]);
});
