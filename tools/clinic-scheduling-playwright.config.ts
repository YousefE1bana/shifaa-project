import { mkdtempSync } from 'node:fs';
import { defineConfig } from 'playwright/test';
import os from 'node:os';
import path from 'node:path';

const port = 18089;
const baseURL = `http://127.0.0.1:${port}`;
const runDirectory = process.env['TEST_WORKER_INDEX']
  ? process.env['SHIFAA_F009_BROWSER_RUN_DIRECTORY']
  : mkdtempSync(path.join(os.tmpdir(), 'shifaa-f009-browser-'));
if (!runDirectory) throw new Error('The F009 browser run directory was not inherited.');
process.env['SHIFAA_F009_BROWSER_RUN_DIRECTORY'] = runDirectory;
const captureDirectory = path.join(runDirectory, 'captures');
if (!process.env['TEST_WORKER_INDEX']) console.log(`F009 captures: ${captureDirectory}`);

export default defineConfig({
  testDir: '../tests/e2e',
  testMatch: 'clinic-scheduling-patient.browser.spec.ts',
  workers: 1,
  retries: 0,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: 'line',
  metadata: { captureDirectory },
  use: {
    baseURL,
    browserName: 'chromium',
    serviceWorkers: 'block',
    trace: 'off',
    screenshot: 'off',
  },
  outputDir: path.join(runDirectory, 'test-results'),
  webServer: {
    command: `pnpm --filter @shifaa/patient exec expo start --web --localhost --port ${port}`,
    url: baseURL,
    timeout: 120_000,
    reuseExistingServer: false,
    env: {
      CI: '1',
      EXPO_NO_DOTENV: '1',
      EXPO_NO_TELEMETRY: '1',
      EXPO_OFFLINE: '1',
      EXPO_PUBLIC_API_BASE_URL: baseURL,
      SHIFAA_DISABLE_PATIENT_API_PROXY: '1',
    },
  },
});
