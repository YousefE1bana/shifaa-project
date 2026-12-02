import { expect, test } from 'playwright/test';

const viewports = [
  { width: 360, height: 800 },
  { width: 412, height: 915 },
  { width: 768, height: 1024 },
  { width: 1440, height: 900 },
];

test('validates and corrects an unsigned draft without sending a request', async ({
  page,
  baseURL,
}) => {
  const unexpectedRequests: string[] = [];
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      url.origin === baseURL &&
      request.method() === 'GET' &&
      (url.pathname === '/' || url.pathname.startsWith('/_next/static/'))
    ) {
      await route.continue();
      return;
    }
    unexpectedRequests.push(request.method() + ' ' + url.origin + url.pathname);
    await route.abort();
  });

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'مساحة الوصفات الأكاديمية' })).toBeVisible();
  await page.getByRole('button', { name: 'English' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en-EG');

  const medicine = page.getByLabel('Synthetic medication');
  const substitution = page.getByLabel('Allow substitution in the draft');
  const save = page.getByRole('button', { name: 'Save draft locally' });
  const draft = page.getByRole('region', { name: 'Unsigned prescription draft' });
  await save.click();
  await expect(medicine).toBeFocused();
  await expect(draft.getByRole('alert')).toHaveText('Choose a medication from the synthetic list.');
  await medicine.selectOption('SYNTHETIC_CASE_0001');
  await save.click();
  await expect(substitution).toBeFocused();
  await substitution.selectOption('no');
  await save.click();
  await expect(draft).toContainText('SYNTHETIC_PRODUCT_0001');
  const correct = page.getByRole('button', { name: 'Correct draft' });
  await expect(correct).toBeFocused();
  await correct.press('Enter');
  await expect(medicine).toBeFocused();
  await medicine.selectOption('SYNTHETIC_CASE_0002');
  await page.getByRole('button', { name: 'Redisplay example' }).click();
  await expect(medicine).toHaveValue('SYNTHETIC_CASE_0002');
  await page.getByRole('button', { name: 'Save correction' }).click();
  await expect(draft).toContainText('SYNTHETIC_PRODUCT_0002');
  await expect(draft.locator('dd').first()).toHaveText('2');
  await correct.click();
  await medicine.selectOption('SYNTHETIC_CASE_0003');
  await page.getByRole('button', { name: 'Cancel correction' }).click();
  await expect(draft).toContainText('SYNTHETIC_PRODUCT_0002');

  await page.reload();
  await expect(page.getByLabel('دواء من البيانات الاصطناعية')).toHaveValue('');
  expect(unexpectedRequests).toEqual([]);
});

test('shows distinct fixture states without enabling review or safety actions', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'English' }).click();

  const safety = page.getByRole('region', { name: 'Safety result examples' });
  const chooseSafety = page.getByLabel('Safety result example', { exact: true });
  for (const [id, label] of [
    ['A0', 'Verified empty within scope'],
    ['A1', 'Missing'],
    ['A2', 'Stale'],
    ['A3', 'Partial'],
    ['A4', 'Unavailable'],
    ['normal-warning-required', 'Warning example'],
  ]) {
    await chooseSafety.selectOption(id);
    await expect(safety.getByRole('heading', { name: new RegExp(label) })).toBeVisible();
    await expect(safety.locator('[data-assessment]')).toHaveAttribute(
      'data-assessment',
      'not_fully_checked',
    );
  }
  await expect(safety.getByRole('button')).toHaveCount(1);

  const review = page.getByRole('region', { name: 'Normal review workspace' });
  for (const [state, label] of [
    ['discovery', 'Request discovery'],
    ['held', 'Held by another reviewer'],
    ['conflict', 'Version conflict'],
    ['rejected', 'Rejected request'],
  ]) {
    await page.getByLabel('Displayed review state').selectOption(state);
    await expect(review.getByRole('heading', { name: label })).toBeVisible();
  }
  await expect(review.getByRole('button')).toHaveCount(0);
});

for (const viewport of viewports) {
  test(`reflows in Arabic and English at ${viewport.width}×${viewport.height}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    await page.goto('/');
    for (const [locale, direction] of [
      ['ar-EG', 'rtl'],
      ['en-EG', 'ltr'],
    ]) {
      await expect(page.locator('html')).toHaveAttribute('lang', locale);
      await expect(page.getByRole('main')).toHaveAttribute('dir', direction);
      await expect(page.getByRole('combobox').first()).toBeVisible();
      expect(
        await page.locator('html').evaluate((element) => element.scrollWidth),
      ).toBeLessThanOrEqual(viewport.width);
      await page.screenshot({ path: testInfo.outputPath(locale + '.png'), fullPage: true });
      if (direction === 'rtl') await page.getByRole('button', { name: 'English' }).click();
    }
  });
}
