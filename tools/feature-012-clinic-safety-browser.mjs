import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { expect } from 'playwright/test';
import { prescribingCopy } from '../apps/clinic/src/app/prescriptions/prescribing-copy.ts';
import { feature012Copy } from '../packages/i18n/src/feature-012.ts';

// Only this rendered interaction test substitutes responses. The installed
// F012 scenarios exercise the same contracts against native auth and PostgreSQL.
export async function exerciseClinicSafetyControls(
  page,
  care,
  origin,
  observe,
  normalLocale = 'en-EG',
) {
  const [item] = care.items;
  assert.ok(item);
  const issueRef = randomUUID();
  const evidenceRevision = 'b'.repeat(64);
  const prescriptionPath = '/v1/prescriptions/' + care.prescriptionRef;
  const issuePath = '/v1/detected-issues/' + issueRef;
  const matches = (url) =>
    url.origin === origin &&
    [
      prescriptionPath,
      prescriptionPath + '/sign',
      issuePath + '/acknowledgements',
      issuePath + '/override-requests',
    ].includes(url.pathname);
  const fallback = 'en-EG';
  let scenario = { context: 'W-M', state: 'warning_required' };
  let warning;
  let review;
  let signature;
  const receipt = (resourceVersion) => ({
    receiptId: randomUUID(),
    requestId: randomUUID(),
    committedAt: new Date().toISOString(),
    resourceVersion,
    simulationOnly: true,
  });
  const handler = async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const headers = request.headers();
    assert.equal(headers['x-purpose'], 'care');
    const reply = (json, status = 200, version = care.version) =>
      route.fulfill({
        status,
        json,
        headers: {
          'cache-control': 'private, no-store',
          'content-language': headers['accept-language'] ?? fallback,
          etag: '"' + version + '"',
        },
      });
    if (request.method() === 'GET') {
      const issue = {
        issueRef,
        evidenceRevision,
        category: scenario.context === 'N' ? 'contraindicated' : 'warning',
        status: 'open',
        sourceVersion: 'synthetic-browser-source',
        checkCompleteness: 'mechanism_complete',
      };
      await reply({
        ...care,
        issues: [issue],
        prescriberActions: [{ ...scenario, issueRef, itemRef: item.itemRef, evidenceRevision }],
      });
      return;
    }
    const key = headers['idempotency-key'];
    assert.ok(key);
    const body = request.postDataJSON();
    assert.equal(body.evidenceRevision, evidenceRevision);
    if (path.endsWith('/acknowledgements')) {
      assert.equal(body.context, scenario.context);
      assert.equal(body.structuredReason, 'Synthetic reason');
      assert.equal(body.justification, 'Synthetic justification');
      if (scenario.context === 'W-M') assert.equal(body.monitoringPlan, 'Synthetic monitoring');
      else assert.equal(Object.hasOwn(body, 'monitoringPlan'), false);
      if (scenario.context === 'W-M' && !warning) {
        const recorded = receipt(1);
        warning = {
          key,
          body,
          result: {
            acknowledgementRef: randomUUID(),
            issueRef,
            evidenceRevision,
            acknowledgedAt: recorded.committedAt,
            receipt: recorded,
          },
        };
        scenario.state = 'acknowledged';
        await route.abort('failed');
        return;
      }
      if (scenario.context === 'W-M') {
        assert.equal(key, warning.key);
        assert.deepEqual(body, warning.body);
        await reply(warning.result, 201);
        return;
      }
      const recorded = receipt(1);
      scenario.state = 'acknowledged';
      await reply(
        {
          acknowledgementRef: randomUUID(),
          issueRef,
          evidenceRevision,
          acknowledgedAt: recorded.committedAt,
          receipt: recorded,
        },
        201,
      );
    } else if (path.endsWith('/override-requests')) {
      assert.equal(body.context, 'N');
      assert.equal(body.emergency, false);
      assert.equal(body.rationale, 'Synthetic justification');
      assert.deepEqual(body.alternativesConsidered, ['Synthetic alternative']);
      assert.equal(body.monitoringPlan, 'Synthetic monitoring');
      assert.equal(body.predecessorRequestRef, scenario.replacementRequestRef);
      assert.ok(Date.parse(body.expiresAt) > Date.now());
      review = randomUUID();
      scenario = { context: 'N', state: 'review_pending', requestExpiresAt: body.expiresAt };
      await reply(
        {
          overrideRef: review,
          requestVersion: 1,
          evidenceRevision,
          pathway: 'normal',
          state: 'live',
          expiresAt: body.expiresAt,
          lanes: [{ lane: 'pharmacist', assignmentVersion: 1, decisionState: 'pending' }],
          receipt: receipt(1),
        },
        201,
      );
    } else {
      assert.equal(path, prescriptionPath + '/sign');
      assert.equal(headers['if-match'], '"' + care.version + '"');
      assert.deepEqual(body, {
        evidenceRevision,
        signatureConfirmation: true,
        simulationConfirmation: true,
      });
      assert.equal(scenario.state, 'approval_recorded');
      const version = care.version + 1;
      signature = randomUUID();
      await reply(
        {
          prescription: { ...care, status: 'signed', version },
          signedRevisionRef: randomUUID(),
          signatureReceiptRef: signature,
          receipt: receipt(version),
        },
        200,
        version,
      );
    }
  };
  await page.route(matches, handler);
  const refresh = async (copy) => {
    const region = page.getByRole('region', { name: copy.reviewTitle });
    await region.getByRole('button', { name: copy.refreshReview }).click();
    return region;
  };
  const en = prescribingCopy[fallback];
  const ar = prescribingCopy['ar-EG'];

  async function writeIssue(copy, label, text, monitoring) {
    await page.getByLabel(label, { exact: true }).fill(text);
    await page.getByLabel(copy.justification, { exact: true }).fill('Synthetic justification');
    if (monitoring)
      await page.getByLabel(copy.monitoringPlan, { exact: true }).fill('Synthetic monitoring');
  }

  try {
    observe('rendered-warning-monitoring-and-original-key-recovery');
    const warningRegion = await refresh(en);
    const alert = warningRegion.getByRole('article', { name: en.warning });
    await expect(alert.getByText(en.affectedItem)).toBeVisible();
    await expect(
      alert.getByText(item.productCoding.display ?? item.productCoding.code),
    ).toBeVisible();
    await expect(alert.getByText(en.consequenceDetails)).toBeVisible();
    await expect(alert.getByText(en.syntheticFactsUnavailable)).toHaveCount(2);
    await expect(alert.getByLabel(en.monitoringPlan)).toHaveAttribute('required', '');
    await writeIssue(en, en.structuredReason, 'Synthetic reason', true);
    await page.getByRole('button', { name: en.acknowledge }).click();
    const recovery = page.getByRole('region', {
      name: feature012Copy[fallback].errors.uncertain.title,
    });
    await expect(recovery).toBeFocused();
    await recovery
      .getByRole('button', { name: feature012Copy[fallback].actions.reconcileOriginalKey })
      .click();
    await expect(warningRegion.getByText(warning.result.receipt.receiptId)).toBeVisible();
    await refresh(en);
    await expect(warningRegion.getByText(en.reviewState.acknowledged)).toBeVisible();

    observe('rendered-warning-optional-monitoring-in-arabic');
    scenario = { context: 'W-NA', state: 'warning_required' };
    await page.getByRole('button', { name: 'العربية', exact: true }).click();
    const arabicReview = await refresh(ar);
    await expect(arabicReview.getByLabel(ar.monitoringPlan)).not.toHaveAttribute('required');
    await writeIssue(ar, ar.structuredReason, 'Synthetic reason', false);
    await page.getByRole('button', { name: ar.acknowledge }).click();
    await expect(arabicReview.getByText(ar.reviewUpdated)).toBeVisible();
    await refresh(ar);
    await expect(arabicReview.getByText(ar.reviewState.acknowledged)).toBeVisible();

    observe('rendered-normal-request-rejection-and-linked-recovery');
    scenario = { context: 'N', state: 'review_required' };
    if (normalLocale === 'en-EG')
      await page.getByRole('button', { name: 'English', exact: true }).click();
    const copy = prescribingCopy[normalLocale];
    await expect(page.getByRole('main')).toHaveAttribute(
      'dir',
      normalLocale === 'ar-EG' ? 'rtl' : 'ltr',
    );
    const normal = await refresh(copy);
    await expect(normal.getByRole('article', { name: copy.contraindicated })).toBeVisible();
    await writeIssue(copy, copy.alternatives, 'Synthetic alternative', true);
    await page.getByLabel(copy.reviewDuration).selectOption('5');
    await normal.getByRole('button', { name: copy.requestReview, exact: true }).press('Enter');
    await expect(normal.getByText(copy.reviewUpdated)).toBeVisible();
    await refresh(copy);
    await expect(normal.getByText(copy.reviewState.review_pending)).toBeVisible();
    await expect(page.getByRole('button', { name: copy.sign, exact: true })).toHaveCount(0);

    scenario.state = 'rejected';
    await refresh(copy);
    await expect(normal.getByText(copy.reviewState.rejected)).toBeVisible();
    await expect(normal.getByRole('button', { name: copy.requestReview, exact: true })).toHaveCount(
      0,
    );
    scenario = { context: 'N', state: 'review_required', replacementRequestRef: review };
    await refresh(copy);
    await writeIssue(copy, copy.alternatives, 'Synthetic alternative', true);
    await page.getByLabel(copy.reviewDuration).selectOption('5');
    await normal.getByRole('button', { name: copy.requestSuccessor }).press('Enter');
    await expect(normal.getByText(copy.reviewUpdated)).toBeVisible();

    observe('rendered-separate-confirmed-signing-after-recorded-approval');
    scenario.state = 'approval_recorded';
    await refresh(copy);
    await expect(normal.getByText(copy.reviewState.approval_recorded)).toBeVisible();
    const sign = page.getByRole('region', { name: copy.signTitle });
    await expect(sign.getByLabel(copy.signConfirmation)).not.toBeChecked();
    await expect(sign.getByLabel(copy.simulationConfirmation)).not.toBeChecked();
    await sign.getByLabel(copy.signConfirmation).check();
    await sign.getByLabel(copy.simulationConfirmation).check();
    await sign.getByRole('button', { name: copy.sign, exact: true }).press('Enter');
    await expect(
      page.getByRole('region', { name: copy.signed }).filter({ hasText: copy.receipt }),
    ).toBeFocused();
    await expect(page.getByText(signature, { exact: true })).toBeVisible();
  } finally {
    await page.unroute(matches, handler);
  }
}
