import { defineConfig } from '@playwright/test';

const PORT = Number(process.env.OPENSCADA_E2E_PORT ?? 18081);
const FIXTURE_PORT = Number(process.env.OPENSCADA_E2E_FIXTURE_PORT ?? 18082);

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
  webServer: [
    {
      // start from an empty database so runs are reproducible
      command: `node -e "require('fs').rmSync('../examples/demo/data',{recursive:true,force:true})" && node ../packages/cli/dist/bin.js start ../examples/demo --port ${PORT}`,
      url: `http://127.0.0.1:${PORT}/healthz`,
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
    },
    {
      command: `node ../packages/cli/dist/bin.js start fixture --port ${FIXTURE_PORT}`,
      url: `http://127.0.0.1:${FIXTURE_PORT}/healthz`,
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
    },
  ],
});
