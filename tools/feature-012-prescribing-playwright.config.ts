import { resolve } from 'node:path';
import { defineConfig } from 'playwright/test';

const baseURL = 'http://127.0.0.1:18128';
const resultPath = resolve('artifacts/feature-012/us1-clinic');

export default defineConfig({
  testDir: '../tests/e2e',
  testMatch: 'feature-012-prescribing.spec.ts',
  outputDir: resolve(resultPath, 'screenshots'),
  reporter: [['line'], ['json', { outputFile: resolve(resultPath, 'browser.json') }]],
  workers: 1,
  timeout: 60_000,
  use: {
    baseURL,
    browserName: 'chromium',
    channel: process.env['F012_CLINIC_BROWSER_CHANNEL'],
    trace: 'off',
    screenshot: 'off',
    timezoneId: 'Africa/Cairo',
  },
  webServer: {
    command: 'node node_modules/next/dist/bin/next dev --webpack --hostname 127.0.0.1 --port 18128',
    cwd: resolve('apps/clinic'),
    url: baseURL + '/prescriptions',
    env: { NEXT_PUBLIC_API_BASE_URL: baseURL, NEXT_TELEMETRY_DISABLED: '1' },
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
