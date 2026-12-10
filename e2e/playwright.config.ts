import { defineConfig } from '@playwright/test';

const PORT = Number(process.env.OPENSCADA_E2E_PORT ?? 18081);

export default defineConfig({
  testDir: '.',
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    // Set OPENSCADA_CHROMIUM to use an already installed Chromium instead of Playwright's download.
    launchOptions: process.env.OPENSCADA_CHROMIUM
      ? { executablePath: process.env.OPENSCADA_CHROMIUM }
      : {},
  },
  webServer: {
    command: `node ../packages/cli/dist/bin.js start ../examples/demo --port ${PORT}`,
    url: `http://127.0.0.1:${PORT}/healthz`,
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
});
