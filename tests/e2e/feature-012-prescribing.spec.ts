import { createHash } from 'node:crypto';
import { encodeFeature012Canonical } from '../../packages/core/src/feature-012/digests';
import { expect, test, type Page } from 'playwright/test';
import { feature012Copy } from '../../packages/i18n/src/feature-012';
import {
  prescribingCopy,
  type Locale,
} from '../../apps/clinic/src/app/prescriptions/prescribing-copy';
import type { DraftInput } from '../../apps/clinic/src/app/prescriptions/prescribing-session';
import fixtures from '../../specs/012-prescription-safety-governed-overrides/readiness/engineering-fixtures.candidate.json';
import { exerciseClinicSafetyControls } from '../../tools/feature-012-clinic-safety-browser.mjs';

const syntheticId = (number: number) =>
  'f0120000-0000-4000-8000-' + String(number).padStart(12, '0');
const encounterId = syntheticId(1);
const prescriptionId = syntheticId(2);
const challenge = syntheticId(3);
const expectedFixtures = fixtures.cases.map(({ caseId, item }) => ({
  caseId,
  item,
  inputSha256: createHash('sha256').update(encodeFeature012Canonical(item)).digest('hex'),
}));
const sampleTime = '2026-12-09T10:30:00.000Z';
const expiration = '2099-01-01T12:00:00.000Z';
const path = '/v1/prescriptions/' + prescriptionId;
const token = (subject: string) =>
  'synthetic.' + Buffer.from(JSON.stringify({ sub: subject })).toString('base64url') + '.test';
const locales = ['ar-EG', 'en-EG'] as const;
const sizes = [
  { width: 360, height: 800 },
  { width: 412, height: 915 },
  { width: 768, height: 1024 },
  { width: 1440, height: 900 },
];
type Mode = 'ok' | 'stale' | 'conflict' | 'producer' | 'lost' | 'denied';
type CapturedRequest = {
  method: string;
  path: string;
  key: string;
  ifMatch?: string;
  body: object;
};
type SourceState = 'present' | 'verified_empty' | 'partial' | 'stale';

function source(sourceId: string, sourceState: SourceState) {
  return {
    sourceId,
    sourceRevision: 'synthetic-v1',
    sourceState,
    freshness: sourceState === 'stale' ? 'stale' : 'current',
    completeness: sourceState === 'partial' ? 'partial' : 'complete_within_declared_scope',
    knownScope: sourceId,
    sourceUpdatedAt: sampleTime,
    capturedAt: sampleTime,
    overallAssessment: 'not_fully_checked',
  };
}

async function boundary(page: Page, locale: Locale) {
  const observed: CapturedRequest[] = [];
  let revision = 0;
  let mode: Mode = 'ok';
  let loginSubject = 'synthetic-prescriber';
  let loginAssurance = 2;
  let pending: { request: CapturedRequest; result: object } | undefined;
  await page.route('**/v1/**', async (route) => {
    const request = route.request();
    const address = new URL(request.url()).pathname;
    const headers = request.headers();
    const fulfill = (status: number, json: object, version?: number) =>
      route.fulfill({
        status,
        json,
        headers: {
          'cache-control': 'private, no-store',
          ...(version === undefined ? {} : { etag: '"' + version + '"' }),
        },
      });
    if (address === '/v1/auth/login')
      return fulfill(200, { kind: 'challenge', challenge_id: challenge });
    if (address === '/v1/auth/otp/verify')
      return fulfill(200, {
        kind: 'session',
        aal: loginAssurance,
        access_token: token(loginSubject),
      });
    if (address === '/v1/auth/logout') {
      expect(request.method()).toBe('POST');
      expect(headers['authorization']).toBe('Bearer ' + token(loginSubject));
      expect(request.postDataJSON()).toEqual({ allSessions: false });
      return fulfill(200, { scope: 'current', revokedAt: sampleTime });
    }
    expect(headers['authorization']).toBe('Bearer ' + token('synthetic-prescriber'));
    expect(headers['x-purpose']).toBe('care');
    expect(headers['accept-language']).toBe(locale);
    expect(request.method()).not.toBe('GET');
    const carrier = {
      method: request.method(),
      path: address,
      key: headers['idempotency-key']!,
      ifMatch: headers['if-match'],
      body: request.postDataJSON() as object,
    };
    expect(carrier.key).toMatch(/^[\da-f-]{36}$/);
    observed.push(carrier);
    const code =
      mode === 'conflict'
        ? 'version-conflict'
        : mode === 'denied'
          ? 'forbidden'
          : 'vendor-unavailable';
    if (mode === 'conflict' || mode === 'denied' || mode === 'producer') {
      return fulfill(mode === 'conflict' ? 412 : mode === 'denied' ? 403 : 503, {
        code,
        detail:
          locale === 'ar-EG'
            ? 'الحالة الحالية المطلوبة غير متاحة.'
            : 'The required current state is unavailable.',
      });
    }
    if (pending?.request.key === carrier.key) {
      expect(carrier).toEqual(pending.request);
      return fulfill(200, pending.result, revision);
    }
    const isCheck = address.endsWith('/safety-checks');
    const create = address === '/v1/encounters/' + encounterId + '/prescriptions';
    if (create) {
      expect(revision).toBe(0);
      expect(carrier.method).toBe('POST');
    } else {
      expect(address).toBe(isCheck ? path + '/safety-checks' : path);
      expect(carrier.method).toBe(isCheck ? 'POST' : 'PATCH');
      expect(carrier.ifMatch).toBe('"' + revision + '"');
    }
    if (!isCheck) revision++;
    const receipt = {
      receiptId: syntheticId(10 + revision),
      requestId: syntheticId(11 + revision),
      committedAt: sampleTime,
      resourceVersion: revision,
      simulationOnly: true,
    };
    const check = {
      checkRef: syntheticId(20 + revision),
      prescriptionVersion: revision,
      evidenceRevision: 'a'.repeat(64),
      checkDigest: 'b'.repeat(64),
      mechanismOutcome: 'not_fully_checked',
      overallAssessment: 'not_fully_checked',
      receipt,
      sources: [
        source('f011_allergy', 'verified_empty'),
        source('f011_content_status', mode === 'stale' ? 'stale' : 'partial'),
      ],
      issues: [],
    };
    const result = isCheck
      ? check
      : {
          safetyResult: check,
          prescription: {
            prescriptionRef: prescriptionId,
            status: 'draft',
            version: revision,
            expiresAt: expiration,
            source: source('f012_prescription', 'present'),
            issues: [],
            items: (carrier.body as DraftInput).items.map(({ item }) => ({
              itemRef: item.itemId,
              productCoding: item.productCoding,
            })),
          },
          receipt,
        };
    if (mode === 'lost') {
      pending = { request: carrier, result };
      mode = 'ok';
      return route.abort('connectionreset');
    }
    return fulfill(create ? 201 : 200, result, revision);
  });
  return {
    observed,
    setMode: (next: Mode) => {
      mode = next;
    },
    setLoginSubject: (subject: string) => {
      loginSubject = subject;
    },
    setLoginAssurance: (assurance: number) => {
      loginAssurance = assurance;
    },
    version: () => revision,
  };
}

async function signIn(page: Page, locale: Locale) {
  const c = prescribingCopy[locale];
  await page.getByLabel(c.handle, { exact: true }).fill('synthetic-prescriber');
  await page.getByLabel(c.password, { exact: true }).fill('synthetic-password-test-only');
  await page.getByRole('button', { name: c.continue, exact: true }).click();
  const otp = page.getByLabel(c.otp, { exact: true });
  await expect(otp).toBeFocused();
  await otp.fill('123456');
  await otp.press('Enter');
}

async function openDraft(page: Page, locale: Locale) {
  await page.goto('/prescriptions?encounterId=' + encounterId + '&lang=' + locale);
  await signIn(page, locale);
  await expect(page.getByText(prescribingCopy[locale].empty)).toBeVisible();
}
async function prepare(page: Page, locale: Locale) {
  const c = prescribingCopy[locale];
  const product = page.getByRole('checkbox', { name: 'SYNTHETIC_PRODUCT_0001' });
  await product.focus();
  await expect(product).toBeFocused();
  await page.keyboard.press('Space');
  await expect(product).toBeChecked();
  await page.getByLabel(c.expiry, { exact: true }).fill('2099-01-01T14:00');
  await page.getByRole('button', { name: c.prepare }).click();
}
async function saved(page: Page, locale: Locale, revision: number) {
  const c = prescribingCopy[locale];
  const draft = page.getByRole('region', { name: c.draft });
  await expect(draft.getByText(new RegExp(c.version + '\\s*' + revision + '$'))).toBeVisible();
  await expect(
    page.getByText(feature012Copy[locale].safety.assessment, { exact: true }),
  ).toBeVisible();
}

for (const locale of locales) {
  const c = prescribingCopy[locale];
  const copy = feature012Copy[locale];
  for (const size of sizes) {
    test(
      locale +
        ' recovers a rejected review and signs separately at ' +
        size.width +
        'x' +
        size.height,
      async ({ page }, info) => {
        await page.setViewportSize(size);
        await boundary(page, 'en-EG');
        await openDraft(page, 'en-EG');
        const created = page.waitForResponse(
          (response) => response.request().method() === 'POST' && response.status() === 201,
        );
        await prepare(page, 'en-EG');
        const { prescription } = await (await created).json();
        await saved(page, 'en-EG', 1);
        await exerciseClinicSafetyControls(
          page,
          prescription,
          new URL(page.url()).origin,
          (name: string) => {
            info.annotations.push({ type: 'synthetic scenario', description: name });
          },
          locale,
        );
      },
    );
  }
  test(locale + ' an AAL1 session leaves prescribing unavailable', async ({ page }) => {
    const api = await boundary(page, locale);
    api.setLoginAssurance(1);
    await page.goto('/prescriptions?encounterId=' + encounterId + '&lang=' + locale);
    await signIn(page, locale);
    const access = page.getByRole('region', { name: c.signIn });
    await expect(access.getByRole('alert')).toHaveText(c.authError);
    await expect(access.getByLabel(c.password, { exact: true })).toBeEmpty();
    await expect(page.getByRole('region', { name: c.draft })).toHaveCount(0);
    expect(api.observed).toHaveLength(0);
    expect(api.version()).toBe(0);
  });

  for (const size of sizes) {
    test(
      locale + ' prepare, check and correct at ' + size.width + '×' + size.height,
      async ({ page }, info) => {
        await page.setViewportSize(size);
        await page.emulateMedia({ colorScheme: 'dark' });
        const api = await boundary(page, locale);
        await openDraft(page, locale);
        const main = page.getByRole('main');
        await expect(main).toHaveAttribute('dir', locale === 'ar-EG' ? 'rtl' : 'ltr');
        await expect(page.locator('html')).toHaveAttribute('lang', locale);
        await expect(main).toHaveCSS('background-color', 'rgb(12, 20, 19)');
        await expect(page.getByRole('button', { name: c.prepare })).toBeDisabled();
        await expect(main.locator('[data-assessment]')).toBeInViewport();
        await prepare(page, locale);
        await saved(page, locale, 1);
        await expect(page.getByRole('region', { name: c.draft })).toBeFocused();
        await expect(
          page.getByText(copy.sources.verified_empty.label, { exact: true }),
        ).toBeVisible();
        await expect(page.getByText(c.incomplete, { exact: true })).toBeVisible();
        const first = api.observed[0]!;
        expect((first.body as DraftInput).items[0]).toEqual(expectedFixtures[0]);
        await page.getByRole('button', { name: c.check, exact: true }).click();
        await expect.poll(() => api.observed.length).toBe(2);
        await expect(page.getByRole('button', { name: c.check, exact: true })).toBeEnabled();
        const second = page.getByRole('checkbox', { name: 'SYNTHETIC_PRODUCT_0002' });
        await second.focus();
        await page.keyboard.press('Space');
        await page.getByLabel(c.substitution, { exact: true }).check();
        await expect(page.getByText(c.changes, { exact: true })).toBeVisible();
        expect(api.version()).toBe(1);
        await page.getByRole('button', { name: c.correct, exact: true }).press('Enter');
        await saved(page, locale, 2);
        expect(api.observed[2]).toMatchObject({
          method: 'PATCH',
          ifMatch: '"1"',
          body: { substitutionAllowed: true, items: expectedFixtures.slice(0, 2) },
        });
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(size.width);
        await page.screenshot({
          path: info.outputPath('saved-dark.png'),
          fullPage: true,
          style: 'nextjs-portal { display: none; }',
        });
        await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(size.width);
        await expect(page.getByRole('button', { name: c.check, exact: true })).toBeVisible();
      },
    );
  }

  test(
    locale + ' stale evidence blocks editing until a current check returns',
    async ({ page }, info) => {
      const api = await boundary(page, locale);
      await openDraft(page, locale);
      api.setMode('stale');
      await prepare(page, locale);
      await expect(page.getByText(c.historical, { exact: true })).toBeVisible();
      await expect(page.getByRole('region', { name: c.recheck })).toBeFocused();
      await expect(page.getByRole('button', { name: c.correct })).toBeDisabled();
      await page.screenshot({
        path: info.outputPath('stale.png'),
        fullPage: true,
        style: 'nextjs-portal { display: none; }',
      });
      api.setMode('ok');
      await page.getByRole('button', { name: c.recheck, exact: true }).click();
      await expect(page.getByRole('button', { name: c.check, exact: true })).toBeEnabled();
      await expect(page.getByText(c.historical, { exact: true })).toHaveCount(0);
      expect(api.version()).toBe(1);
    },
  );

  test(
    locale + ' producer failure preserves the committed revision and permits explicit recovery',
    async ({ page }) => {
      const api = await boundary(page, locale);
      await openDraft(page, locale);
      await prepare(page, locale);
      await saved(page, locale, 1);
      await page.getByRole('checkbox', { name: 'SYNTHETIC_PRODUCT_0002' }).check();
      api.setMode('producer');
      await page.getByRole('button', { name: c.correct }).click();
      await expect(
        page.getByRole('region', { name: copy.errors.producer_failure.title }),
      ).toBeFocused();
      await saved(page, locale, 1);
      await expect(page.getByRole('button', { name: c.correct })).toBeDisabled();
      await expect(page.getByRole('button', { name: c.check, exact: true })).toBeDisabled();
      api.setMode('ok');
      await page.getByRole('button', { name: c.tryOriginal }).click();
      await saved(page, locale, 2);
      expect(api.observed[2]).toEqual(api.observed[1]);
    },
  );

  test(
    locale + ' uncertain update keeps original carriers through reauthentication and revalidation',
    async ({ page }, info) => {
      const api = await boundary(page, locale);
      await openDraft(page, locale);
      await prepare(page, locale);
      await saved(page, locale, 1);
      await page.getByLabel(c.substitution, { exact: true }).check();
      api.setMode('lost');
      await page.getByRole('button', { name: c.correct }).click();
      await expect(page.getByRole('region', { name: copy.errors.uncertain.title })).toBeFocused();
      await page.screenshot({
        path: info.outputPath('uncertain.png'),
        fullPage: true,
        style: 'nextjs-portal { display: none; }',
      });
      await expect(page.getByRole('button', { name: c.correct })).toBeDisabled();
      await expect(page.getByRole('button', { name: c.signOut })).toBeDisabled();
      await saved(page, locale, 1);
      api.setMode('denied');
      await page.getByRole('button', { name: copy.actions.reconcileOriginalKey }).click();
      await expect(page.getByRole('region', { name: c.draft })).toHaveCount(0);
      api.setLoginSubject('different-account');
      await signIn(page, locale);
      await expect(page.getByRole('region', { name: c.signIn }).getByRole('alert')).toHaveText(
        c.authError,
      );
      expect(api.observed).toHaveLength(3);
      api.setLoginSubject('synthetic-prescriber');
      await signIn(page, locale);
      api.setMode('ok');
      await page.getByRole('button', { name: copy.actions.reconcileOriginalKey }).click();
      await saved(page, locale, 2);
      expect(api.observed[3]).toEqual(api.observed[1]);
      await expect(page.getByRole('button', { name: c.check, exact: true })).toBeDisabled();
      await page.getByRole('button', { name: c.recheck, exact: true }).click();
      await expect(page.getByRole('button', { name: c.check, exact: true })).toBeEnabled();
      expect(api.observed[4]).toMatchObject({ ifMatch: '"2"', path: path + '/safety-checks' });
      expect(api.observed[4]?.key).not.toBe(api.observed[1]?.key);
    },
  );

  test(
    locale + ' conflict and offline recovery never enable a stale correction',
    async ({ page, context }) => {
      const api = await boundary(page, locale);
      await openDraft(page, locale);
      await prepare(page, locale);
      await saved(page, locale, 1);
      await context.setOffline(true);
      await expect(page.getByRole('heading', { name: copy.errors.offline.title })).toBeVisible();
      await expect(page.getByRole('button', { name: c.check, exact: true })).toBeDisabled();
      expect(api.version()).toBe(1);
      await context.setOffline(false);
      await page.getByRole('button', { name: c.recheck, exact: true }).click();
      await expect(page.getByRole('button', { name: c.check, exact: true })).toBeEnabled();
      await page.getByRole('checkbox', { name: 'SYNTHETIC_PRODUCT_0001' }).uncheck();
      await expect(page.getByRole('button', { name: c.correct })).toBeDisabled();
      await page.getByRole('checkbox', { name: 'SYNTHETIC_PRODUCT_0002' }).check();
      api.setMode('conflict');
      await page.getByRole('button', { name: c.correct }).click();
      await expect(page.getByRole('region', { name: copy.errors.conflict.title })).toBeFocused();
      await expect(page.getByRole('button', { name: c.correct })).toBeDisabled();
      await expect(page.getByRole('button', { name: c.check, exact: true })).toBeDisabled();
      await expect(page.getByRole('link', { name: c.back })).toHaveAttribute(
        'href',
        '/encounters/' + encounterId,
      );
      expect(api.observed).toHaveLength(3);
      expect(api.version()).toBe(1);
    },
  );
}
