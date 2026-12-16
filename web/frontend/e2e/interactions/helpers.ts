import type { Page } from "@playwright/test";
import { buildScenario, NOW_MS, type Scenario, type ScenarioId } from "../fixtures/generator";
import { installMockApi } from "../fixtures/mockApi";
import { waitReady, type StateDef } from "../states";

/** Mocks the API for a scenario, opens one of its pages and waits for the content. `unmocked` collects calls the mock does not know. */
export async function openPage(page: Page, id: ScenarioId, route: StateDef["route"]): Promise<{ sc: Scenario; unmocked: string[] }> {
  const sc = buildScenario(id);
  const unmocked: string[] = [];
  await installMockApi(page, sc, unmocked);
  await page.clock.setFixedTime(new Date(NOW_MS));
  await page.goto(`/${encodeURIComponent(sc.host)}/${route}`);
  await waitReady(page, route);
  await page.evaluate(() => document.fonts.ready);
  return { sc, unmocked };
}

/** Record and answer matching API requests. Register after the page mock. */
export async function spyOn(page: Page, method: string, pathRe: RegExp, response: unknown = {}): Promise<{ method: string; path: string; query: string; body: unknown }[]> {
  const seen: { method: string; path: string; query: string; body: unknown }[] = [];
  await page.route(/\/api\//, async (route) => {
    const req = route.request();
    const { pathname, search } = new URL(req.url());
    if (req.method() !== method || !pathRe.test(pathname)) return route.fallback();
    seen.push({ method, path: pathname, query: search, body: req.postDataJSON() as unknown });
    return route.fulfill({ status: 200, json: response });
  });
  return seen;
}

/** Text of an element as a person reads it: no zero-width break hints, one space between words. */
export const readable = (s: string | null | undefined) => (s ?? "").replace(/[\u200b\u00ad]/g, "").replace(/\s+/g, " ").trim();
