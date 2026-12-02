import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { defineConfig } from 'playwright/test';

const baseURL = 'http://127.0.0.1:18112';

export default defineConfig({
  testDir: '../tests/e2e',
  testMatch: 'feature-012-academic.browser.spec.ts',
  outputDir: mkdtempSync(join(tmpdir(), 'shifaa-f012-academic-')),
  workers: 1,
  timeout: 40000,
  use: { baseURL, browserName: 'chromium' },
  webServer: {
    command:
      'node node_modules/next/dist/bin/next dev test/feature-012-academic --webpack --hostname 127.0.0.1 --port 18112',
    cwd: resolve(__dirname, '../apps/clinic'),
    env: { NEXT_TELEMETRY_DISABLED: '1' },
    url: baseURL,
    reuseExistingServer: false,
    timeout: 120000,
  },
});
