import { defineConfig } from "@playwright/test";

export default defineConfig({
  testMatch: "capture.spec.ts",
  outputDir: "../../out/demo",
  workers: 1,
  timeout: 180_000,
  use: {
    viewport: { width: 1440, height: 900 },
    colorScheme: "dark",
    reducedMotion: "reduce",
    locale: "en-US",
    timezoneId: "UTC",
    serviceWorkers: "block",
    actionTimeout: 5000,
  },
});
