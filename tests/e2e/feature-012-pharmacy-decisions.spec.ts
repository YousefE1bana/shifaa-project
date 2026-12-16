import { randomUUID } from 'node:crypto';
import { expect, test } from 'playwright/test';

// Synthetic responses isolate rendered behavior. Installed review cases verify
// native authority, persistence and replay independently.
for (const locale of [
  {
    lang: 'en-EG',
    dir: 'ltr',
    choice: 'approve',
    account: 'Account',
    password: 'Password',
    next: 'Continue',
    code: 'Verification code',
    own: 'My assignments',
    refresh: 'Refresh',
    open: 'Open assigned detail',
    detail: 'Authorized review detail',
    close: 'Close detail',
    rationale: 'Review rationale',
    confirm: 'I confirm this synthetic review decision.',
    action: 'Approve review',
    recover: 'Check original transition',
  },
  {
    lang: 'ar-EG',
    dir: 'rtl',
    choice: 'reject',
    account: 'الحساب',
    password: 'كلمة المرور',
    next: 'متابعة',
    code: 'رمز التحقق',
    own: 'الحالات المسندة إليّ',
    refresh: 'تحديث',
    open: 'فتح تفاصيل الحالة المسندة',
    detail: 'تفاصيل المراجعة المصرح بها',
    close: 'إغلاق التفاصيل',
    rationale: 'مبررات المراجعة',
    confirm: 'أؤكد قرار المراجعة الاصطناعي هذا.',
    action: 'رفض المراجعة',
    recover: 'التحقق من الإجراء الأصلي',
  },
] as const) {
  for (const size of [
    { width: 360, height: 800 },
    { width: 412, height: 915 },
    { width: 768, height: 1024 },
    { width: 1440, height: 900 },
  ]) {
    test(`Pharmacy ${locale.choice} in ${locale.lang} recovers the original decision at ${size.width}x${size.height}`, async ({
      page,
    }) => {
      await page.setViewportSize(size);
      const now = new Date().toISOString();
      const later = new Date(Date.now() + 600_000).toISOString();
      const evidenceRevision = 'a'.repeat(64);
      const reviewCase = {
        overrideRef: randomUUID(),
        originatingFacilityRef: randomUUID(),
        lane: 'pharmacist',
        pathway: 'normal',
        requestVersion: 2,
        assignmentVersion: 2,
        evidenceRevision,
        state: 'held_own',
        createdAt: now,
        expiresAt: later,
        assignmentExpiresAt: later,
        allowedActions: ['detail', 'approve', 'reject', 'release_own'],
      };
      const issue = {
        issueRef: randomUUID(),
        category: 'contraindicated',
        status: 'open',
        sourceVersion: 'synthetic-v1',
        evidenceRevision,
        checkCompleteness: 'mechanism_complete',
      };
      const decisionRef = randomUUID();
      let staleDetail = true;
      const submissions: { body: unknown; key: string | undefined; trace: string | undefined }[] =
        [];
      await page.route('**/v1/**', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        const reply = (json: unknown, etag?: string) =>
          route.fulfill({
            json,
            headers: { 'cache-control': 'private, no-store', ...(etag ? { etag } : {}) },
          });
        if (url.pathname.endsWith('/auth/login'))
          return reply({ kind: 'challenge', challenge_id: randomUUID() });
        if (url.pathname.endsWith('/auth/otp/verify')) {
          const sub = Buffer.from(JSON.stringify({ sub: randomUUID() })).toString('base64url');
          return reply({ kind: 'session', access_token: `test.${sub}.test`, aal: 2 });
        }
        if (url.pathname.endsWith('/decisions')) {
          const headers = request.headers();
          expect(headers['if-match']).toBe('"2"');
          submissions.push({
            body: request.postDataJSON(),
            key: headers['idempotency-key'],
            trace: headers['x-request-id'],
          });
          if (submissions.length === 1) return route.abort('failed');
          return reply(
            {
              decisionRef,
              overrideRef: reviewCase.overrideRef,
              lane: 'pharmacist',
              decision: locale.choice,
              requestVersion: 3,
              assignmentVersion: 3,
              evidenceRevision,
              decidedAt: now,
              receipt: {
                receiptId: randomUUID(),
                requestId: randomUUID(),
                committedAt: now,
                resourceVersion: 3,
                simulationOnly: true,
              },
            },
            '"3"',
          );
        }
        if (url.searchParams.get('view') === 'discover')
          return reply({
            data: [reviewCase],
            meta: { rosterRevision: 3, requestId: randomUUID() },
          });
        expect(url.searchParams.get('view')).toBe('detail');
        if (staleDetail) {
          staleDetail = false;
          return route.fulfill({
            status: 409,
            json: { status: 409, code: 'version-conflict' },
          });
        }
        return reply({
          case: reviewCase,
          syntheticPatientRef: randomUUID(),
          prescriptionRef: randomUUID(),
          prescriptionVersion: 1,
          items: [
            {
              itemRef: randomUUID(),
              productCoding: {
                system: 'https://synthetic.invalid/products',
                code: 'SYNTHETIC-1',
                version: '1',
              },
            },
          ],
          evidence: [],
          issue,
          rationale: 'Synthetic request rationale',
          alternativesConsidered: ['Synthetic alternative'],
          monitoringPlan: 'Synthetic monitoring',
          requesterPersonRef: randomUUID(),
          reviewerPersonRef: randomUUID(),
          decisionProvenance: [],
          overallAssessment: 'not_fully_checked',
          rosterRevision: 3,
        });
      });
      await page.goto('/safety-review?lang=' + locale.lang);
      await expect(page.locator('main')).toHaveAttribute('dir', locale.dir);
      await page.getByLabel(locale.account, { exact: true }).fill('synthetic-reviewer');
      await page.getByLabel(locale.password, { exact: true }).fill('synthetic-browser-password');
      await page.getByRole('button', { name: locale.next, exact: true }).click();
      await page.getByLabel(locale.code, { exact: true }).fill('123456');
      await page.getByRole('button', { name: locale.next, exact: true }).click();
      await page.getByRole('button', { name: locale.own }).click();
      await expect(page.getByText('Synthetic request rationale')).toHaveCount(0);
      const open = page.getByRole('button', { name: locale.open });
      await open.focus();
      await open.press('Enter');
      await expect(page.getByRole('main').getByRole('alert')).toBeVisible();
      await expect(page.getByText('Synthetic request rationale')).toHaveCount(0);
      await expect(open).toHaveCount(0);
      const refresh = page.getByRole('button', { name: locale.refresh, exact: true });
      await expect(refresh).toBeFocused();
      await refresh.press('Enter');
      await open.press('Enter');
      await expect(page.getByRole('heading', { name: locale.detail })).toBeFocused();
      await page.getByRole('button', { name: locale.close, exact: true }).press('Enter');
      await expect(open).toBeFocused();
      await expect(page.getByText('Synthetic request rationale')).toHaveCount(0);
      await open.press('Enter');
      const action = page.getByRole('button', { name: locale.action, exact: true });
      await page.getByLabel(locale.rationale).fill('Synthetic review comment');
      await action.press('Enter');
      expect(submissions).toHaveLength(0);
      await page.getByLabel(locale.confirm).check();
      await action.press('Enter');
      await page.getByRole('button', { name: locale.recover }).click();
      await expect(page.getByRole('status').filter({ hasText: decisionRef })).toBeVisible();
      expect(submissions).toHaveLength(2);
      expect(submissions[1]).toEqual(submissions[0]);
      expect(submissions[0]?.key).toBeTruthy();
      expect(submissions[0]?.body).toEqual({
        lane: 'pharmacist',
        decision: locale.choice,
        comment: 'Synthetic review comment',
        simulationConfirmation: true,
        evidenceRevision,
        requestVersion: 2,
        assignmentVersion: 2,
        rosterRevision: 3,
      });
    });
  }
}
