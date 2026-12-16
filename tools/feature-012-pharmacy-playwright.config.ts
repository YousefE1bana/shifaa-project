import { resolve } from 'node:path';
import { defineConfig } from 'playwright/test';

const baseURL = 'http://127.0.0.1:18131';

export default defineConfig({
  testDir: '../tests/e2e',
  testMatch: 'feature-012-pharmacy-decisions.spec.ts',
  outputDir: resolve('artifacts/feature-012/t041-browser'),
  workers: 1,
  use: {
    baseURL,
    channel: process.env['F012_PHARMACY_BROWSER_CHANNEL'],
    viewport: { width: 412, height: 915 },
  },
  webServer: {
    command: 'node node_modules/next/dist/bin/next dev --webpack --hostname 127.0.0.1 --port 18131',
    cwd: resolve('apps/pharmacy'),
    url: baseURL + '/safety-review',
    env: { NEXT_PUBLIC_API_BASE_URL: baseURL, NEXT_TELEMETRY_DISABLED: '1' },
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
