import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 5174,
    strictPort: true,
    proxy: {
      // Preserve the browser's Host for Cerebra's same-origin checks.
      "^/(api|auth)(/|$)": {
        target: process.env.CEREBRA_API_TARGET ?? "http://127.0.0.1:5173",
        changeOrigin: false,
      },
    },
  },
  // Browser tests serve the bundle with their own API fixtures.
  preview: { proxy: {} },
  build: {
    outDir: "dist",
  },
});
