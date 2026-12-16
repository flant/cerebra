import { expect, test } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { runChecks, type IssueType } from "./checks";
import { buildScenario, NOW_MS, type Scenario, type ScenarioId } from "./fixtures/generator";
import { installMockApi, type MockControl } from "./fixtures/mockApi";
import { buildMatrix, vpKey } from "./matrix";
import { OUT_DIR, PARTS_DIR } from "./paths";
import { capIssues, type RenderRecord } from "./report";
import { selectStates, waitReady } from "./states";

// E2E_STRICT=1 turns issues into failures (optionally filtered by E2E_STRICT_TYPES).
const STRICT = process.env.E2E_STRICT === "1";
const STRICT_TYPES = (process.env.E2E_STRICT_TYPES ?? "").split(",").map((s) => s.trim()).filter(Boolean);

const scenarios = new Map<ScenarioId, Scenario>();
const scenarioOf = (id: ScenarioId) => {
  let s = scenarios.get(id);
  if (!s) scenarios.set(id, (s = buildScenario(id)));
  return s;
};

async function settle(page: import("@playwright/test").Page): Promise<void> {
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  await page.waitForTimeout(300);
}

const states = selectStates();

for (const combo of buildMatrix()) {
  const { scenario: sid, viewport, theme } = combo;
  test.describe(`${sid} ${vpKey(viewport)} ${theme}`, () => {
    test.use({ viewport, colorScheme: theme });

    for (const st of states) {
      if (st.phoneOnly && viewport.width >= 768) continue;
      if (st.skipOnPhone && viewport.width < 768) continue;
      if (st.minWidth && viewport.width < st.minWidth) continue;
      if (st.scenarios && !st.scenarios.includes(sid)) continue;
      test(st.id, async ({ page }) => {
        const t0 = Date.now();
        const sc = scenarioOf(sid);
        const unmocked: string[] = [];
        const mock: MockControl = { overviewFailures: 0 };
        st.setup?.(mock, sc);
        await installMockApi(page, sc, unmocked, mock);
        await page.addInitScript((t) => localStorage.setItem("cerebra-theme", t), theme);
        await page.clock.setFixedTime(new Date(NOW_MS));

        const rel = `${sid}/${st.id}/${vpKey(viewport)}-${theme}.png`;
        const record: RenderRecord = {
          scenario: sid,
          page: st.page,
          state: st.state,
          viewport,
          theme,
          screenshot: null,
          unmockedCalls: unmocked,
          issues: [],
          durationMs: 0,
        };
        const ctx = { page, scenario: sc, mock, memo: {} as Record<string, string> };
        // Page errors for unreachable states; call log alone doesn't say what broke.
        const pageErrors: string[] = [];
        page.on("pageerror", (e) => pageErrors.push(e.message.split("\n")[0]));
        page.on("console", (m) => {
          if (m.type() === "error") pageErrors.push(m.text().split("\n")[0]);
        });
        let all = record.issues;

        try {
          await page.goto(`/${encodeURIComponent(sc.host)}/${st.route}`);
          await waitReady(page, st.route);
          await settle(page);
          if (st.act) {
            await st.act(ctx);
            await settle(page);
          }
          if (!st.hover && !st.keepPointer) await page.mouse.move(1, 1);
          await page.waitForTimeout(150);
          const file = path.join(OUT_DIR, rel);
          fs.mkdirSync(path.dirname(file), { recursive: true });
          await page.screenshot({ path: file, animations: "disabled", caret: "hide" });
          record.screenshot = rel;
          record.issues = await runChecks(page, { hover: st.hover?.(ctx) });
          if (st.assert) record.issues.push(...(await st.assert(page, ctx)));
          all = record.issues;
          Object.assign(record, capIssues(all));
        } catch (err) {
          const lines = (err instanceof Error ? err.message : String(err)).split("\n").map((l) => l.trim()).filter(Boolean);
          // Extract Playwright reasons (intercepts pointer, not visible, etc.).
          const reason = [lines[0], ...lines.slice(1).filter((l) => /intercept|not visible|outside|not stable|not enabled|waiting for|retrying/i.test(l)).slice(0, 4)].join(" | ").slice(0, 500);
          // Record what the page showed to distinguish timeouts from crashes.
          const text = await page.locator("body").innerText({ timeout: 2_000 }).then((t) => t.replace(/\s+/g, " ").trim().slice(0, 120), () => "?");
          const errors = [...new Set(pageErrors)].slice(0, 2).join(" ; ");
          record.unreachable = `${reason} | page: ${text || "(empty)"}${errors ? ` | errors: ${errors.slice(0, 240)}` : ""}`;
          const shot = path.join(OUT_DIR, "_unreachable", rel);
          fs.mkdirSync(path.dirname(shot), { recursive: true });
          await page.screenshot({ path: shot, timeout: 10_000 }).catch(() => undefined);
        }

        record.unmockedCalls = [...new Set(unmocked)];
        record.durationMs = Date.now() - t0;
        fs.mkdirSync(PARTS_DIR, { recursive: true });
        fs.writeFileSync(path.join(PARTS_DIR, `${sid}__${st.id}__${vpKey(viewport)}-${theme}.json`), JSON.stringify(record));

        if (STRICT) {
          const wanted = all.filter((i) => STRICT_TYPES.length === 0 || STRICT_TYPES.includes(i.type as IssueType));
          // Unreachable fails always (documented skips never reach here).
          expect(record.unreachable, "state unreachable").toBeUndefined();
          expect(record.unmockedCalls, "unmocked API calls").toEqual([]);
          expect(wanted, "layout issues").toEqual([]);
        }
      });
    }
  });
}
