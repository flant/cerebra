import { expect, test, type Page } from "@playwright/test";
import { buildScenario, featuredIndex, NOW_MS } from "../fixtures/generator";
import { installMockApi, type MockControl } from "../fixtures/mockApi";
import { waitReady } from "../states";
import type { Me, Permission } from "../../src/api/types";

test.use({ viewport: { width: 1920, height: 1080 }, colorScheme: "dark" });

const VIEWER_PERMISSIONS: Permission[] = ["cluster:read", "index:template:read", "snapshot:read"];

/** Opens the details panel for a role holding exactly `permissions`. */
async function openDetailsAs(page: Page, permissions: Permission[], role: string) {
  const sc = buildScenario("S");
  const unmocked: string[] = [];
  const me: Me = { ...sc.me, username: "demo.reader", role, permissions };
  const ctl: MockControl = { me, overviewFailures: 0 };
  await installMockApi(page, sc, unmocked, ctl);
  await page.clock.setFixedTime(new Date(NOW_MS));
  await page.goto(`/${encodeURIComponent(sc.host)}/overview`);
  await waitReady(page, "overview");
  await page.locator(`button[data-index-label="${featuredIndex(sc)}"]`).click();
  const panel = page.locator('[data-e2e="details-panel"]');
  await panel.waitFor();
  return { panel, unmocked };
}

// The three the spec names, each with the permission it reports missing.
const GATED = [
  ["Delete index", "index:delete"],
  ["Close index", "index:write"],
  ["Flush", "index:write"],
] as const;

test("a viewer's destructive and disruptive index actions are disabled and say which permission is missing", async ({ page }) => {
  const { panel, unmocked } = await openDetailsAs(page, VIEWER_PERMISSIONS, "viewer");
  const actions = panel.locator('[data-e2e="index-actions"]');

  for (const [label, permission] of GATED) {
    const button = actions.getByRole("button", { name: label, exact: true });
    await expect(button, `${label} should be present, not hidden`).toHaveCount(1);
    await expect(button, `${label} should be disabled for a viewer`).toBeDisabled();
    // A disabled button with no reason is the failure this requirement guards against.
    expect(await button.getAttribute("data-tooltip") ?? "", `${label}'s tooltip should name ${permission}`).toContain(permission);
  }

  expect(unmocked).toEqual([]);
});

test("an admin's same index actions are enabled, so the viewer case is not just a disabled UI", async ({ page }) => {
  const { panel, unmocked } = await openDetailsAs(page, [...VIEWER_PERMISSIONS, "index:write", "index:delete"], "admin");
  const actions = panel.locator('[data-e2e="index-actions"]');

  for (const [label] of GATED) {
    await expect(actions.getByRole("button", { name: label, exact: true }), `${label} should be enabled for an admin`).toBeEnabled();
  }

  expect(unmocked).toEqual([]);
});

test("the selected cluster determines the role, actions and available destinations", async ({ page }) => {
  const sc = buildScenario("S");
  const unmocked: string[] = [];
  await installMockApi(page, sc, unmocked, {
    me: { ...sc.me, role: undefined, permissions: [] },
    extraHosts: ["prod"],
    hostRoles: {
      [sc.host]: { role: "admin", permissions: [...VIEWER_PERMISSIONS, "index:write", "index:delete"] },
      prod: { role: "viewer", permissions: VIEWER_PERMISSIONS },
    },
    overviewFailures: 0,
  });
  await page.goto(`/${encodeURIComponent(sc.host)}/overview`);
  const cluster = page.getByRole("combobox", { name: "Cluster" });
  await expect(cluster.getByRole("option")).toHaveText([sc.host, "prod"]);
  const index = page.locator(`button[data-index-label="${featuredIndex(sc)}"]`);
  await index.click();
  const panel = page.locator('[data-e2e="details-panel"]');
  await expect(panel.getByRole("button", { name: "Close index", exact: true })).toBeEnabled();
  await panel.getByRole("button", { name: "Close", exact: true }).click();

  await cluster.selectOption("prod");
  await expect(page.getByRole("button", { name: `Account ${sc.me.username}, role viewer` })).toBeVisible();
  await index.click();
  await expect(panel.getByRole("button", { name: "Close index", exact: true })).toBeDisabled();

  await page.goto("/restricted/overview");
  await expect(page.getByText("This cluster is unavailable to your account.")).toBeVisible();
  expect(unmocked).toEqual([]);
});

test("a snapshot-only role lands on Snapshots without querying cluster Overview", async ({ page }) => {
  const sc = buildScenario("S");
  const unmocked: string[] = [];
  await installMockApi(page, sc, unmocked, {
    hostRoles: { [sc.host]: { role: "backup", permissions: ["snapshot:read"] } },
    overviewFailures: 0,
  });
  let overviewCalls = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/overview") && request.url().includes("/api/")) overviewCalls++;
  });
  await page.goto("/");
  await expect(page).toHaveURL(/\/snapshots$/);
  await waitReady(page, "snapshots");
  await expect(page.getByRole("link", { name: "Overview" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Snapshots" })).toBeVisible();
  expect(overviewCalls).toBe(0);
  expect(unmocked).toEqual([]);
});
