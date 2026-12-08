import { defineConfig } from "@playwright/test";

/**
 * UI-Tests gegen den Produktionsbuild. Der Server wird automatisch gestartet;
 * vorher `npm run build` ausfuehren (die Action macht das).
 */
export default defineConfig({
  testDir: "tests/ui",
  timeout: 30000,
  expect: { timeout: 8000 },
  fullyParallel: true,
  reporter: process.env.CI ? "line" : "list",
  use: {
    baseURL: "http://127.0.0.1:4173",
    trace: "retain-on-failure",
  },
  webServer: {
    command: "npm run preview -- --port 4173 --strictPort --host 127.0.0.1",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: !process.env.CI,
    timeout: 60000,
  },
});
