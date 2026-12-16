import { defineConfig } from "@playwright/test";
import path from "node:path";
import { E2E_DIR } from "./paths";

const PORT = Number(process.env.E2E_PORT ?? 4173);
const root = path.resolve(E2E_DIR, "..");

// E2E_SKIP_BUILD=1 reuses existing dist/; default builds.
const build = process.env.E2E_SKIP_BUILD === "1" ? "" : "npm run build && ";

export default defineConfig({
  testDir: E2E_DIR,
  testMatch: [
    "render.spec.ts",
    "checks.spec.ts",
    "name-tail.spec.ts",
    "mappings.spec.ts",
    "templateMatch.spec.ts",
    "indexPrefix.spec.ts",
    "interactions/**/*.spec.ts",
  ],
  outputDir: path.join(E2E_DIR, ".pw-artifacts", "results"),
  globalSetup: "./global-setup.ts",
  globalTeardown: "./global-teardown.ts",
  workers: Number(process.env.E2E_WORKERS ?? 3),
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0, // CI runner stalls sometimes; real failures fail twice

  timeout: 120_000,
  reporter: [["line"]],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    browserName: "chromium",
    deviceScaleFactor: 1,
    locale: "en-US",
    timezoneId: "UTC",
    reducedMotion: "reduce",
  },
  webServer: {
    command: `${build}npx vite preview --host 127.0.0.1 --port ${PORT} --strictPort`,
    cwd: root,
    url: `http://127.0.0.1:${PORT}/`,
    reuseExistingServer: false,
    timeout: 240_000,
  },
});
