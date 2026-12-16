import type { Page } from "@playwright/test";
import { columnsStates } from "./columns";
import { shardSizesStates } from "./shardSizes";
import { withMatrixAsserts } from "./matrix";
import { nodesStates } from "./nodes";
import { overviewStates } from "./overview";
import { shellStates } from "./shell";
import { snapshotsStates } from "./snapshots";
import { templatesStates } from "./templates";
import type { StateDef } from "./types";

export type { StateCtx, StateDef } from "./types";

export const STATES: StateDef[] = withMatrixAsserts([...overviewStates, ...nodesStates, ...snapshotsStates, ...templatesStates, ...columnsStates, ...shardSizesStates, ...shellStates]);

/** Per-page "content is really there" probe; a miss means the mocks or the page broke. */
/** Generous for a loaded shared CI runner, where the L overview once took over 20s to show; locally it takes ~1s. */
const READY_TIMEOUT = 45_000;

export async function waitReady(page: Page, route: StateDef["route"]): Promise<void> {
  if (route === "overview") {
    await page.locator('[data-e2e="overview-toolbar"]').waitFor({ timeout: READY_TIMEOUT });
    // Phones get the index card list instead of the table.
    await page.locator('table tbody tr, [data-e2e="index-cards"] li').first().waitFor({ timeout: READY_TIMEOUT });
  } else if (route === "nodes") {
    await page.locator('table tbody td[data-label="Load"]').first().waitFor({ timeout: READY_TIMEOUT });
  } else if (route === "templates") {
    await page.locator('[data-e2e="template-row"]').first().waitFor({ timeout: READY_TIMEOUT });
  } else {
    await page.locator('button[data-tooltip="Show details"]').first().waitFor({ timeout: READY_TIMEOUT });
  }
}

export function selectStates(env: NodeJS.ProcessEnv = process.env): StateDef[] {
  const tokens = (env.E2E_STATES ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (tokens.length === 0) return STATES;
  return STATES.filter((s) => tokens.some((t) => s.id === t || s.id.startsWith(t)));
}
