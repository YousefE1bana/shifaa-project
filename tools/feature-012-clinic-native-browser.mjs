import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, request as requestHttp } from 'node:http';
import { createServer as createPortProbe } from 'node:net';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { expect } from 'playwright/test';
import { prescribingCopy } from '../apps/clinic/src/app/prescriptions/prescribing-copy.ts';
import { feature012Copy } from '../packages/i18n/src/feature-012.ts';
import { exerciseClinicSafetyControls } from './feature-012-clinic-safety-browser.mjs';

export const clinicNativeOrigin = 'http://127.0.0.1:18129';
const nextOrigin = 'http://127.0.0.1:18130';
const encounter = 'f0110000-0000-4000-8400-000000000001';

async function waitForClinic(next) {
  for (let count = 0; count < 120; count++) {
    assert.equal(next.exitCode, null, 'The owned Clinic server exited during startup');
    try {
      const response = await fetch(nextOrigin + '/prescriptions', {
        signal: AbortSignal.timeout(3000),
      });
      if (response.ok) return;
    } catch {
      // Next may still be compiling the first request.
    }
    await delay(500);
  }
  assert.fail('The loopback Clinic did not become ready');
}

async function requireFreePort(port) {
  const server = createPortProbe();
  server.listen(port, '127.0.0.1', { exclusive: true });
  await once(server, 'listening');
  server.close();
  await once(server, 'close');
}

function relay(child) {
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function receive() {
    const timer = new AbortController();
    try {
      const line = await Promise.race([
        lines.next(),
        delay(45_000, undefined, { signal: timer.signal }).then(() => {
          throw new Error('The isolated Core API did not respond');
        }),
      ]);
      assert.ok(!line.done, 'The isolated Core API exited');
      try {
        return JSON.parse(line.value);
      } catch {
        throw new Error('The isolated Core API returned an invalid observation');
      }
    } finally {
      timer.abort();
    }
  }
  let pending = Promise.resolve();
  function call(request) {
    const current = pending.then(async () => {
      child.stdin.write(JSON.stringify(request) + '\n');
      const response = await receive();
      assert.ok(!response.failed, 'Core API observation: ' + response.failed);
      return response.result;
    });
    pending = current.catch(() => {});
    return current;
  }
  return { receive, call };
}

async function openBrowserGateway(call, evidence) {
  let loseCorrection = false;
  function unavailable(response) {
    if (response.headersSent) response.destroy();
    else response.writeHead(502).end();
  }

  const server = createServer(async (request, response) => {
    if (!request.url.startsWith('/v1/')) {
      const upstream = requestHttp(
        {
          hostname: '127.0.0.1',
          port: 18130,
          path: request.url,
          method: request.method,
          headers: request.headers,
        },
        (result) => {
          if (request.url.startsWith('/prescriptions')) evidence.pageHttpStatus = result.statusCode;
          if (request.url.startsWith('/_next/') && result.statusCode >= 400) {
            evidence.assetHttpError = result.statusCode;
          }
          response.writeHead(result.statusCode, result.headers);
          result.pipe(response);
        },
      );
      upstream.on('error', () => unavailable(response));
      request.pipe(upstream);
      return;
    }

    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const path = new URL(request.url, clinicNativeOrigin).pathname;
      const result = await call({
        op: 'api',
        request: {
          method: request.method,
          url: path,
          headers: request.headers,
          payload: chunks.length ? Buffer.concat(chunks).toString('utf8') : undefined,
        },
      });
      evidence.lastHttpStatus = result.status;
      if (
        loseCorrection &&
        request.method === 'PATCH' &&
        /^\/v1\/prescriptions\/[^/]+$/.test(path)
      ) {
        // Truncate the response after the real Core API has committed. Sending headers first
        // prevents Chromium from treating the closed connection as an unsent request.
        loseCorrection = false;
        evidence.lostCorrectionHttpStatus = result.status;
        response.writeHead(result.status, result.headers);
        response.write(result.body.slice(0, 1), () => response.destroy());
        return;
      }
      response.writeHead(result.status, result.headers).end(result.body);
    } catch (error) {
      evidence.transportFailed = true;
      const proof = /^Core API observation: ([a-z-]+)$/.exec(error?.message);
      if (proof) evidence.transportProof = proof[1];
      unavailable(response);
    }
  });
  server.on('upgrade', (request, socket, pending) => {
    if (!/^\/_next\/hmr(?:\?|$)/.test(request.url)) {
      socket.destroy();
      return;
    }
    // Next development hydration also uses the same-origin framework WebSocket.
    const upstream = requestHttp(nextOrigin + request.url, { headers: request.headers });
    upstream.on('upgrade', (response, nextSocket, nextPending) => {
      const headers = [];
      for (let index = 0; index < response.rawHeaders.length; index += 2) {
        headers.push(response.rawHeaders[index] + ': ' + response.rawHeaders[index + 1]);
      }
      socket.write('HTTP/1.1 101 Switching Protocols\r\n' + headers.join('\r\n') + '\r\n\r\n');
      socket.write(nextPending);
      nextSocket.write(pending);
      socket.on('close', () => nextSocket.destroy());
      nextSocket.on('close', () => socket.destroy());
      socket.on('error', () => nextSocket.destroy());
      nextSocket.on('error', () => socket.destroy());
      socket.pipe(nextSocket).pipe(socket);
    });
    upstream.on('response', () => socket.destroy());
    upstream.on('error', () => socket.destroy());
    upstream.end();
  });
  server.listen(18129, '127.0.0.1', { exclusive: true });
  await once(server, 'listening');
  return {
    loseNextCorrection: () => {
      loseCorrection = true;
    },
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}

async function browserSteps(
  page,
  rpc,
  { stopAuth, expireSession, preserveRevision, gateway, evidence },
) {
  const { cases } = evidence;
  let trial = 'initialization';
  const c = prescribingCopy['en-EG'];

  async function password(person, locale = 'en-EG') {
    trial = 'password-' + person;
    evidence.step = 'synthetic-credential';
    const { email, password } = await rpc({ op: 'credential', person });
    const copy = prescribingCopy[locale];
    evidence.step = 'navigate';
    const response = await page.goto('/prescriptions?encounterId=' + encounter + '&lang=en-EG');
    assert.ok(response?.ok());
    evidence.step = 'clinic-hydration';
    // The root layout starts in Arabic. The page's locale effect runs after hydration.
    await expect(page.locator('html')).toHaveAttribute('lang', 'en-EG');
    if (locale === 'ar-EG') {
      await page.getByRole('button', { name: 'العربية', exact: true }).click();
      await expect(page.locator('html')).toHaveAttribute('lang', 'ar-EG');
    }
    evidence.step = 'credentials-form';
    await page.getByLabel(copy.handle, { exact: true }).fill(email);
    await page.getByLabel(copy.password, { exact: true }).fill(password);
    await page.getByRole('button', { name: copy.continue, exact: true }).click();
    evidence.step = 'credentials-submitted';
  }

  async function totp(person, locale = 'en-EG', wrong = false) {
    trial = wrong ? 'incorrect-totp' : 'native-verify-' + person;
    const field = page.getByLabel(prescribingCopy[locale].otp, { exact: true });
    await expect(field).toBeFocused();
    await field.fill(await rpc({ op: 'code', person, wrong }));
    await field.press('Enter');
  }

  async function denied(locale = 'en-EG') {
    const copy = prescribingCopy[locale];
    const signIn = page.getByRole('region', { name: copy.signIn });
    await expect(signIn.getByRole('alert')).toHaveText(copy.authError);
    await expect(signIn.getByLabel(copy.handle, { exact: true })).toBeFocused();
    await expect(page.getByRole('region', { name: copy.draft })).toHaveCount(0);
  }

  try {
    for (const person of ['missing', 'unverified']) {
      await password(person);
      await denied();
      cases.push(person === 'missing' ? 'missing-owned-factor' : 'unverified-factor');
    }
    await password('prescriber', 'ar-EG');
    await totp('prescriber', 'ar-EG', true);
    await denied('ar-EG');
    cases.push('incorrect-totp-arabic');

    await password('prescriber');
    await totp('prescriber');
    await expect(page.getByText(c.empty, { exact: true })).toBeVisible();
    trial = 'unsigned-create';
    await page.getByRole('checkbox', { name: 'SYNTHETIC_PRODUCT_0001' }).check();
    const expiry = new Date(Date.now() + 86400000).toISOString().slice(0, 16);
    await page.getByLabel(c.expiry, { exact: true }).fill(expiry);
    await page.getByRole('button', { name: c.prepare }).click();
    evidence.step = 'saved-revision';
    const draft = page.getByRole('region', { name: c.draft });
    await expect(draft.getByText(new RegExp(c.version + '\\s*1$'))).toBeVisible();
    evidence.step = 'assessment-status';
    await expect(page.locator('[data-assessment="not_fully_checked"]')).toBeVisible();
    evidence.step = 'outcome-focus';
    await expect(
      page.locator(':focus:is([aria-labelledby="rx-draft"], [aria-labelledby="rx-recovery"])'),
    ).toHaveCount(1);
    cases.push('native-aal2-entry-and-unsigned-create');

    const safety = page.getByRole('region', { name: c.safety });
    const check = page.getByRole('button', { name: c.check, exact: true });
    const correction = page.getByRole('button', { name: c.correct, exact: true });
    const version = (number) => draft.getByText(new RegExp(c.version + '\\s*' + number + '$'));
    trial = 'explicit-check-of-unsigned-draft';
    const initial = await clickSafetyCheck(page, check);
    await expectSavedCheck(safety, initial, 1);
    await expect(version(1)).toBeVisible();
    cases.push(trial);
    await preserveRevision();

    trial = 'correction-response-loss';
    await draft.getByRole('checkbox', { name: c.substitution, exact: true }).check();
    await expect(draft.getByText(c.changes, { exact: true })).toBeVisible();
    await expect(check).toBeDisabled();
    gateway.loseNextCorrection();
    await correction.click();
    evidence.step = 'uncertain-outcome-focus';
    await expect(
      page.getByRole('region', {
        name: feature012Copy['en-EG'].errors.uncertain.title,
        exact: true,
      }),
    ).toBeFocused();
    assert.equal(evidence.lostCorrectionHttpStatus, 200);
    evidence.step = 'last-saved-revision-during-recovery';
    await expect(version(1)).toBeVisible();
    await expect(correction).toBeDisabled();
    evidence.step = 'previous-check-during-recovery';
    await expect(safety.getByRole('heading', { name: c.historical, exact: true })).toBeVisible();
    cases.push(trial);

    trial = 'original-correction-reconciliation';
    await page
      .getByRole('button', {
        name: feature012Copy['en-EG'].actions.reconcileOriginalKey,
        exact: true,
      })
      .click();
    await expect(version(2)).toBeVisible();
    await expect(draft.getByText(c.noChanges, { exact: true })).toBeVisible();
    await expect(correction).toBeDisabled();
    cases.push(trial);

    trial = 'corrected-draft-current-evidence';
    const recheck = page.getByRole('button', { name: c.recheck, exact: true });
    const current = await clickSafetyCheck(page, recheck);
    await expectSavedCheck(safety, current, 2);
    assert.notEqual(current.checkRef, initial.checkRef);
    assert.notEqual(current.receipt.receiptId, initial.receipt.receiptId);
    await expect(page.locator('[data-assessment="not_fully_checked"]')).toBeVisible();
    await expect(recheck).toHaveCount(0);
    cases.push(trial);

    trial = 'current-care-review-blocks-signing-with-incomplete-evidence-in-both-locales';
    const review = page.getByRole('region', { name: c.reviewTitle });
    const [careRead] = await Promise.all([
      page.waitForResponse(
        (response) =>
          /^\/v1\/prescriptions\/[^/]+$/.test(new URL(response.url()).pathname) &&
          response.request().method() === 'GET',
      ),
      review.getByRole('button', { name: c.refreshReview }).click(),
    ]);
    assert.equal(careRead.status(), 200);
    const care = await careRead.json();
    assert.equal(Object.hasOwn(care, 'prescriberActions'), false);
    await expect(review.getByText(c.reviewUnavailable)).toBeVisible();
    await expect(page.getByRole('button', { name: c.sign, exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'العربية', exact: true }).click();
    const ar = prescribingCopy['ar-EG'];
    await expect(page.locator('main[lang="ar-EG"]')).toHaveAttribute('dir', 'rtl');
    await expect(
      page.getByRole('region', { name: ar.reviewTitle }).getByText(ar.reviewUnavailable),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: ar.sign, exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'English', exact: true }).click();
    await expect(page.locator('main[lang="en-EG"]')).toHaveAttribute('dir', 'ltr');
    cases.push(trial);

    const renderedSafetyCases = [];
    await exerciseClinicSafetyControls(page, care, clinicNativeOrigin, (name) => {
      trial = name;
      renderedSafetyCases.push(name);
    });

    trial = 'aal1-denial';
    await rpc({ op: 'aal1' });
    cases.push('native-aal1-prescribing-denied');

    trial = 'logout-and-revocation';
    await page.getByRole('button', { name: c.signOut, exact: true }).click();
    await expect(page.getByRole('region', { name: c.signIn })).toBeVisible();
    await rpc({ op: 'revoked' });
    cases.push('native-logout-and-revoked-session-denied');

    await password('other', 'ar-EG');
    await totp('other', 'ar-EG');
    await expect(page.getByText(prescribingCopy['ar-EG'].empty, { exact: true })).toBeVisible();
    trial = 'substituted-account-denial';
    await rpc({ op: 'foreign' });
    cases.push('substituted-native-account-denied');

    await password('prescriber');
    await totp('prescriber');
    await expect(page.getByText(c.empty, { exact: true })).toBeVisible();
    trial = 'stale-totp-denial';
    const wait = await rpc({ op: 'remainingFreshTime' });
    await delay(wait);
    await rpc({ op: 'aged' });
    cases.push('stale-native-totp-denied');

    await password('prescriber');
    await totp('prescriber');
    await expect(page.getByText(c.empty, { exact: true })).toBeVisible();
    trial = 'expired-session-denial';
    await expireSession(await rpc({ op: 'latestSyntheticSession' }));
    await rpc({ op: 'expired' });
    cases.push('expired-native-session-denied');

    await stopAuth();
    const [outageResponse] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/v1/auth/login' &&
          response.request().method() === 'POST',
        { timeout: 45_000 },
      ),
      password('prescriber').then(() => {
        trial = 'auth-outage-denial';
      }),
    ]);
    assert.equal(outageResponse.status(), 503);
    await denied();
    cases.push('native-auth-outage-denied');
    return { cases, renderedSafetyCases, calls: await rpc({ op: 'observations' }) };
  } catch {
    // Playwright errors may include the values supplied to form controls.
    evidence.trial = trial;
    throw new Error('Installed Clinic case failed: ' + trial);
  }
}

async function clickSafetyCheck(page, button) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (item) =>
        new URL(item.url()).pathname.endsWith('/safety-checks') &&
        item.request().method() === 'POST',
    ),
    button.click(),
  ]);
  assert.equal(response.status(), 200);
  return response.json();
}

async function expectSavedCheck(safety, result, version) {
  const c = prescribingCopy['en-EG'];
  assert.equal(result.prescriptionVersion, version);
  assert.equal(result.overallAssessment, 'not_fully_checked');
  assert.equal(result.mechanismOutcome, 'not_fully_checked');
  assert.ok(result.sources.some(({ sourceState }) => sourceState === 'verified_empty'));
  await expect(safety.getByRole('heading', { name: c.result, exact: true })).toBeVisible();
  await expect(safety.getByText(c.incomplete, { exact: true })).toBeVisible();
  await expect(safety.getByText(result.evidenceRevision, { exact: true })).toBeVisible();
  await expect(safety.getByText(result.receipt.receiptId, { exact: true })).toBeVisible();
}

export async function runClinicNativeBrowser({
  root,
  startApi,
  stopAuth,
  expireSession,
  preserveRevision,
  evidence,
}) {
  evidence.phase = 'loopback-port-admission';
  await requireFreePort(18129);
  await requireFreePort(18130);
  const clinic = resolve(root, 'apps/clinic');
  const nextEnv = Object.fromEntries(
    Object.entries(process.env).filter(([name]) =>
      /^(PATH|SYSTEMROOT|WINDIR|TEMP|TMP|USERPROFILE|HOME|APPDATA|LOCALAPPDATA)$/i.test(name),
    ),
  );
  const next = spawn(
    process.execPath,
    [
      resolve(clinic, 'node_modules/next/dist/bin/next'),
      'dev',
      '--webpack',
      '--hostname',
      '127.0.0.1',
      '--port',
      '18130',
    ],
    {
      cwd: clinic,
      env: {
        ...nextEnv,
        NEXT_TELEMETRY_DISABLED: '1',
        NEXT_PUBLIC_API_BASE_URL: clinicNativeOrigin,
      },
      stdio: 'ignore',
      windowsHide: true,
    },
  );
  let api;
  let browser;
  let gateway;
  try {
    evidence.phase = 'clinic-startup';
    await waitForClinic(next);
    evidence.phase = 'core-api-startup';
    api = startApi();
    const { receive, call } = relay(api);
    assert.deepEqual(await receive(), { ready: true });
    evidence.phase = 'browser-gateway-startup';
    gateway = await openBrowserGateway(call, evidence);
    evidence.phase = 'chromium-launch';
    browser = await chromium.launch();
    const page = await browser.newPage({
      baseURL: clinicNativeOrigin,
      timezoneId: 'UTC',
      viewport: { width: 412, height: 915 },
    });
    page.on('pageerror', () => {
      evidence.pageErrors = (evidence.pageErrors ?? 0) + 1;
    });
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.pathname === '/v1/auth/login' && request.method() === 'POST') {
        evidence.browserLoginRequest = url.origin === clinicNativeOrigin ? 'admitted' : 'foreign';
      }
    });
    page.setDefaultTimeout(15_000);
    evidence.phase = 'browser-cases';
    const result = await browserSteps(page, call, {
      stopAuth,
      expireSession,
      preserveRevision,
      gateway,
      evidence,
    });
    assert.equal(evidence.transportFailed, undefined, 'The browser transport failed');
    evidence.phase = 'shutdown';
    const apiExit = once(api, 'exit');
    api.stdin.end();
    assert.deepEqual(await apiExit, [0, null]);
    evidence.phase = 'completed';
    return { ...result, apiExit: 0 };
  } finally {
    try {
      if (browser) await browser.close();
    } finally {
      gateway?.close();
      if (api?.exitCode === null) api.stdin.end();
      if (next.exitCode === null) next.kill();
    }
  }
}
