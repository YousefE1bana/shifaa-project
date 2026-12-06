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
  await page.setViewportSize(viewports[1]);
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

  const medicine = page.getByRole('checkbox', { name: 'SYNTHETIC_PRODUCT_0001' });
  const replacement = page.getByRole('checkbox', { name: 'SYNTHETIC_PRODUCT_0002' });
  const substitution = page.getByLabel('Allow substitution in the draft');
  const save = page.getByRole('button', { name: 'Save draft locally' });
  const draft = page.getByRole('region', { name: 'Unsigned prescription draft' });
  await save.click();
  await expect(medicine).toBeFocused();
  await expect(draft.getByRole('alert')).toHaveText('Choose at least one synthetic medication.');
  await medicine.check();
  await save.click();
  await expect(substitution).toBeFocused();
  await substitution.selectOption('no');
  const producer = page.getByRole('checkbox', { name: 'Show a producer failure on save' });
  await producer.check();
  await save.click();
  await expect(draft.getByRole('alert')).toContainText('Result producer failed on creation');
  await producer.uncheck();
  await save.click();
  await expect(draft).toContainText('SYNTHETIC_PRODUCT_0001');
  const correct = page.getByRole('button', { name: 'Correct draft' });
  await expect(correct).toBeFocused();
  await correct.press('Enter');
  await expect(medicine).toBeFocused();
  const preview = draft.getByRole('region', { name: 'Correction preview' });
  const saveCorrection = draft.getByRole('button', { name: 'Save correction' });
  const history = draft.getByRole('region', { name: 'Draft version history' });
  await expect(preview).toContainText('The medications and substitution choice are the same.');
  await expect(preview).toContainText(/Unchanged synthetic medications\s*SYNTHETIC_PRODUCT_0001/);
  await expect(saveCorrection).toHaveAccessibleDescription('This correction is unsaved.');
  await page.keyboard.press('Space');
  await expect(medicine).toBeFocused();
  await substitution.selectOption('');
  await expect(preview).toContainText('No medications selected.');
  await expect(preview).toContainText(
    /Substitution allowed in the proposed correction\s*Not selected/,
  );
  await saveCorrection.click();
  await expect(medicine).toBeFocused();
  await expect(draft.getByRole('alert')).toHaveText('Choose at least one synthetic medication.');
  await expect(history).toHaveCount(0);
  await replacement.check();
  await substitution.selectOption('yes');
  await expect(preview.getByRole('heading', { name: 'Current saved revision 1' })).toBeVisible();
  await expect(preview.getByRole('heading', { name: 'Proposed correction' })).toBeVisible();
  await expect(preview).toContainText(/Synthetic medications added\s*SYNTHETIC_PRODUCT_0002/);
  await expect(preview).toContainText(/Synthetic medications removed\s*SYNTHETIC_PRODUCT_0001/);
  await expect(preview).toContainText(/Substitution allowed before correction\s*No/);
  await expect(preview).toContainText(/Substitution allowed in the proposed correction\s*Yes/);
  await expect(preview).toContainText('Substitution choice changed.');
  await page.getByRole('button', { name: 'Redisplay example' }).click();
  await expect(replacement).toBeChecked();
  await expect(history).toHaveCount(0);
  await saveCorrection.click();
  await expect(preview).toHaveCount(0);
  await expect(draft).toContainText('SYNTHETIC_PRODUCT_0002');
  await expect(history.getByLabel('Displayed revision')).toHaveValue('2');
  await history.getByLabel('Displayed revision').selectOption('1');
  const changes = history.getByRole('region', { name: 'Changes in the current revision' });
  await expect(changes).toContainText(/Synthetic medications added\s*SYNTHETIC_PRODUCT_0002/);
  await expect(changes).toContainText(/Synthetic medications removed\s*SYNTHETIC_PRODUCT_0001/);
  await expect(changes).toContainText(/Substitution allowed in the displayed revision\s*No/);
  await expect(changes).toContainText(/Substitution allowed in the current revision\s*Yes/);
  await page.getByRole('button', { name: 'العربية' }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByLabel('الإصدار المعروض')).toHaveValue('1');
  await expect(page.getByRole('region', { name: 'مقارنة بالإصدار الحالي' })).toContainText(
    /الأدوية الاصطناعية المضافة\s*SYNTHETIC_PRODUCT_0002/,
  );
  await page.getByRole('button', { name: 'English' }).click();
  await history.getByLabel('Displayed revision').selectOption('2');
  await expect(changes).toHaveCount(0);
  await correct.click();
  await medicine.check();
  await page.getByRole('button', { name: 'Cancel correction' }).click();
  await expect(draft).toContainText('SYNTHETIC_PRODUCT_0002');
  await correct.click();
  await producer.check();
  await medicine.check();
  const revisionOptions = history.getByLabel('Displayed revision').locator('option');
  await expect(revisionOptions).toHaveCount(2);
  const revisionsBeforeFailure = await revisionOptions.allTextContents();
  await saveCorrection.click();
  await expect(draft.getByRole('alert')).toContainText('Result producer failed on correction');
  await expect(preview).toContainText('This correction is unsaved.');
  await expect(preview).toContainText(/Synthetic medications added\s*SYNTHETIC_PRODUCT_0001/);
  await expect(revisionOptions).toHaveText(revisionsBeforeFailure);
  await producer.uncheck();
  await medicine.uncheck();
  await replacement.uncheck();
  await substitution.selectOption('');
  await draft.getByRole('button', { name: 'Load a newer fixture revision' }).click();
  await expect(draft.getByRole('alert')).toHaveCount(0);
  await expect(preview).toHaveCount(0);
  await expect(saveCorrection).toHaveAccessibleDescription(
    'This edit cannot be saved. Restart from the current revision to preview changes.',
  );
  const stale = draft.getByRole('region', { name: 'Compare unsaved edit with current revision' });
  const unsaved = stale.getByRole('region', { name: 'Unsaved correction' });
  const latest = stale.getByRole('region', { name: 'Current saved draft' });
  await expect(unsaved).toContainText('No medications selected.');
  await expect(unsaved).toContainText(/Editing revision\s*2/);
  await expect(unsaved).toContainText('Not selected');
  await expect(latest).toContainText(/Local draft revision\s*3/);
  await expect(latest).toContainText('SYNTHETIC_PRODUCT_0002');
  await expect(latest).toContainText(/Allow substitution in the draft\s*No/);
  await medicine.check();
  await substitution.selectOption('yes');
  await expect(unsaved).toContainText('SYNTHETIC_PRODUCT_0001');
  await expect(unsaved).toContainText(/Allow substitution in the draft\s*Yes/);
  await page.getByRole('button', { name: 'العربية' }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(
    page.getByRole('region', { name: 'التعديل غير المحفوظ', exact: true }),
  ).toContainText('SYNTHETIC_PRODUCT_0001');
  await expect(page.getByRole('button', { name: 'حفظ التصحيح' })).toHaveAccessibleDescription(
    'لا يمكن حفظ هذا التعديل. ابدأ التصحيح من الإصدار الحالي لمعاينة التغييرات.',
  );
  await page.getByRole('button', { name: 'English' }).click();
  await draft.getByRole('button', { name: 'Save correction' }).click();
  await expect(draft.getByRole('alert')).toContainText('Draft version conflict');
  await expect(unsaved).toContainText('SYNTHETIC_PRODUCT_0001');
  await expect(history.getByLabel('Displayed revision').locator('option')).toHaveCount(3);
  await draft.getByRole('button', { name: 'Discard edit and view current revision' }).click();
  await expect(history.getByLabel('Displayed revision')).toHaveValue('3');
  await expect(stale).toHaveCount(0);
  await expect(correct).toBeFocused();
  await expect(draft).not.toContainText('SYNTHETIC_PRODUCT_0001');

  await correct.click();
  await medicine.check();
  await replacement.uncheck();
  await draft.getByRole('button', { name: 'Load a newer fixture revision' }).click();
  await draft.getByRole('button', { name: 'Save correction' }).click();
  await expect(draft.getByRole('alert')).toContainText('Draft version conflict');
  await expect(
    page.getByRole('button', { name: 'Restart correction from current revision' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'العربية' }).click();
  const restart = page.getByRole('button', { name: 'ابدأ التصحيح من الإصدار الحالي' });
  await restart.focus();
  await page.keyboard.press('Enter');
  await expect(medicine).toBeFocused();
  await expect(page.getByRole('region', { name: 'التعديل السابق غير المحفوظ' })).toContainText(
    'SYNTHETIC_PRODUCT_0001',
  );
  await page.getByRole('button', { name: 'English' }).click();
  const earlierEdit = draft.getByRole('region', { name: 'Earlier unsaved edit' });
  await expect(stale).toHaveCount(0);
  await expect(draft.getByRole('alert')).toHaveCount(0);
  await expect(draft.getByRole('status')).toContainText('Editing the current revision.');
  await expect(earlierEdit).toContainText(/Editing revision\s*3/);
  await expect(earlierEdit).toContainText(/Allow substitution in the draft\s*No/);
  await expect(earlierEdit.getByRole('checkbox')).toHaveCount(0);
  await expect(draft.getByText(/Editing revision\s*4/)).toBeVisible();
  await expect(medicine).not.toBeChecked();
  await expect(replacement).toBeChecked();
  await expect(substitution).toHaveValue('yes');
  await expect(history.getByLabel('Displayed revision').locator('option')).toHaveCount(4);
  await expect(preview.getByRole('heading', { name: 'Current saved revision 4' })).toBeVisible();
  await expect(preview).toContainText('The medications and substitution choice are the same.');
  await expect(preview).toContainText(/Substitution allowed before correction\s*Yes/);

  await medicine.check();
  await expect(preview).toContainText(/Synthetic medications added\s*SYNTHETIC_PRODUCT_0001/);
  await expect(preview).toContainText(/Unchanged synthetic medications\s*SYNTHETIC_PRODUCT_0002/);
  await expect(preview).not.toContainText('The medications and substitution choice are the same.');
  await expect(history.getByLabel('Displayed revision').locator('option')).toHaveCount(4);
  await expect(earlierEdit).not.toContainText('SYNTHETIC_PRODUCT_0002');
  await draft.getByRole('button', { name: 'Save correction' }).click();
  await expect(earlierEdit).toHaveCount(0);
  await expect(history.getByLabel('Displayed revision')).toHaveValue('5');
  await expect(history.getByLabel('Displayed revision').locator('option')).toHaveCount(5);
  await expect(draft).toContainText('SYNTHETIC_PRODUCT_0001');
  await expect(draft).toContainText('SYNTHETIC_PRODUCT_0002');

  await page.reload();
  await expect(medicine).not.toBeChecked();
  expect(unexpectedRequests).toEqual([]);
});

test('shows distinct failures, practices acknowledgement, and keeps pharmacy review read-only', async ({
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
  ]) {
    await chooseSafety.selectOption(id);
    await expect(safety.getByRole('heading', { name: new RegExp(label) })).toBeVisible();
    await expect(safety.locator('[data-assessment]')).toHaveAttribute(
      'data-assessment',
      'not_fully_checked',
    );
  }
  await chooseSafety.selectOption('producer-check-failure');
  await expect(
    safety.getByRole('heading', { name: 'Result producer failed on check' }),
  ).toBeVisible();
  await expect(safety.locator('[data-assessment]')).toHaveCount(0);
  await chooseSafety.selectOption('W-M');
  const acknowledge = safety.getByRole('button', { name: 'Record practice acknowledgement' });
  await acknowledge.click();
  await expect(safety.getByRole('alert')).toHaveText('Confirm all required example fields.');
  await safety.getByRole('checkbox', { name: /Structured reason/ }).check();
  await safety.getByRole('checkbox', { name: /Justification/ }).check();
  await acknowledge.click();
  await expect(safety.getByRole('alert')).toBeVisible();
  await safety.getByRole('checkbox', { name: /Synthetic monitoring plan/ }).check();
  await acknowledge.click();
  await expect(safety).toContainText('Acknowledgement recorded for this exercise only.');
  await safety.getByRole('button', { name: 'Show changed source example' }).click();
  await expect(safety).toContainText('The earlier acknowledgement is historical');
  await expect(acknowledge).toHaveCount(0);
  await chooseSafety.selectOption('W-NA');
  await expect(safety.getByRole('checkbox')).toHaveCount(2);
  await safety.getByRole('checkbox', { name: /Structured reason/ }).check();
  await safety.getByRole('checkbox', { name: /Justification/ }).check();
  await acknowledge.click();
  await expect(safety).toContainText('Acknowledgement recorded for this exercise only.');

  await page.getByRole('button', { name: 'Pharmacy', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Unsigned prescription draft' })).toHaveCount(0);
  const review = page.getByRole('region', { name: 'Pharmacy reviewer workspace' });
  for (const [state, label] of [
    ['discovery', 'Request discovery'],
    ['assigned', 'Assigned request example'],
    ['held', 'Held by another reviewer'],
    ['conflict', 'Version conflict'],
    ['rejected', 'Rejected request'],
    ['approved', 'Approved decision example'],
    ['expired', 'Assignment expired'],
  ]) {
    await review.getByLabel('Displayed review state').selectOption(state);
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
    const first = page.getByRole('checkbox', { name: 'SYNTHETIC_PRODUCT_0001' });
    const second = page.getByRole('checkbox', { name: 'SYNTHETIC_PRODUCT_0002' });
    await first.check();
    await page.getByLabel('السماح بالاستبدال في المسودة', { exact: true }).selectOption('no');
    await page.getByRole('button', { name: 'حفظ المسودة محليًا' }).click();
    await page.getByRole('button', { name: 'تصحيح المسودة' }).press('Enter');
    await expect(first).toBeFocused();
    await page.keyboard.press('Space');
    await page.keyboard.press('Tab');
    await expect(second).toBeFocused();
    await page.keyboard.press('Space');
    await page.getByLabel('السماح بالاستبدال في المسودة', { exact: true }).selectOption('yes');

    for (const [locale, direction, title, saved, proposed, added, removed, unsaved] of [
      [
        'ar-EG',
        'rtl',
        'معاينة التصحيح',
        /السماح بالاستبدال قبل التصحيح\s*لا/,
        /السماح بالاستبدال بعد التصحيح المقترح\s*نعم/,
        /الأدوية الاصطناعية المضافة\s*SYNTHETIC_PRODUCT_0002/,
        /الأدوية الاصطناعية المحذوفة\s*SYNTHETIC_PRODUCT_0001/,
        'هذا التصحيح غير محفوظ.',
      ],
      [
        'en-EG',
        'ltr',
        'Correction preview',
        /Substitution allowed before correction\s*No/,
        /Substitution allowed in the proposed correction\s*Yes/,
        /Synthetic medications added\s*SYNTHETIC_PRODUCT_0002/,
        /Synthetic medications removed\s*SYNTHETIC_PRODUCT_0001/,
        'This correction is unsaved.',
      ],
    ] as const) {
      await expect(page.locator('html')).toHaveAttribute('lang', locale);
      await expect(page.getByRole('main')).toHaveAttribute('dir', direction);
      const preview = page.getByRole('region', { name: title });
      for (const detail of [saved, proposed, added, removed, unsaved]) {
        await expect(preview).toContainText(detail);
      }
      await expect(preview.getByRole('button')).toHaveCount(0);
      expect(
        await page.locator('html').evaluate((element) => element.scrollWidth),
      ).toBeLessThanOrEqual(viewport.width);
      await page.screenshot({ path: testInfo.outputPath(locale + '.png'), fullPage: true });
      await preview.screenshot({ path: testInfo.outputPath(locale + '-preview.png') });
      if (direction === 'rtl') await page.getByRole('button', { name: 'English' }).click();
    }
  });
}
