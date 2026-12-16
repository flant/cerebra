import type { ScenarioId } from "./fixtures/generator";

export type Theme = "dark" | "light";
export interface Viewport {
  width: number;
  height: number;
}
export interface Combo {
  scenario: ScenarioId;
  viewport: Viewport;
  theme: Theme;
}

export const ALL_VIEWPORTS: Viewport[] = [
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
  { width: 1920, height: 1200 },
  { width: 2560, height: 1440 },
  { width: 2560, height: 1270 },
];
const LIGHT_VIEWPORTS = ["1920x1080", "2560x1440"];
const M_VIEWPORTS = ["1440x900", "1920x1080"];

export const vpKey = (v: Viewport) => `${v.width}x${v.height}`;

function list(value: string | undefined): string[] | null {
  const items = (value ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return items.length > 0 ? items : null;
}

// Env vars E2E_SCENARIOS/VIEWPORTS/THEMES narrow the render matrix.
export function buildMatrix(env: NodeJS.ProcessEnv = process.env): Combo[] {
  const scenarios = (list(env.E2E_SCENARIOS)?.map((s) => s.toUpperCase()) ?? ["S", "M", "L"]) as ScenarioId[];
  const vpFilter = list(env.E2E_VIEWPORTS);
  const themeFilter = list(env.E2E_THEMES) as Theme[] | null;

  const viewports: Viewport[] = vpFilter
    ? vpFilter.map((k) => {
        const [w, h] = k.split("x").map(Number);
        if (!w || !h) throw new Error(`E2E_VIEWPORTS: bad entry "${k}", expected WxH`);
        return { width: w, height: h };
      })
    : ALL_VIEWPORTS;

  const out: Combo[] = [];
  for (const scenario of scenarios) {
    for (const viewport of viewports) {
      if (scenario === "M" && !vpFilter && !M_VIEWPORTS.includes(vpKey(viewport))) continue;
      const themes: Theme[] = themeFilter ?? (LIGHT_VIEWPORTS.includes(vpKey(viewport)) ? ["dark", "light"] : ["dark"]);
      for (const theme of themes) out.push({ scenario, viewport, theme });
    }
  }
  return out;
}
