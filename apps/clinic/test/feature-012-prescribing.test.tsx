import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Feature012ApiError, Feature012Client } from '@shifaa/api-client/feature-012';
import {
  checkFeature012WireSchema,
  feature012Schemas,
  type Feature012PrescriptionCareRead,
} from '@shifaa/contracts/feature-012';
import {
  classifyFailure,
  sendOriginal,
  sessionSubject,
  signingEvidence,
} from '../src/app/prescriptions/prescribing-session';

test('required dependency outage and uncertain outcome remain distinct in both languages', () => {
  for (const detail of [
    'The required current state is unavailable.',
    'الحالة الحالية المطلوبة غير متاحة.',
  ]) {
    assert.equal(
      classifyFailure(new Feature012ApiError(503, { code: 'vendor-unavailable', detail })),
      'producer_failure',
    );
  }
  for (const detail of [
    'Reconcile the original request using its original Idempotency-Key.',
    'تحقّق من نتيجة الطلب الأصلي باستخدام مفتاح الطلب نفسه.',
    undefined,
  ]) {
    assert.equal(
      classifyFailure(new Feature012ApiError(503, { code: 'vendor-unavailable', detail })),
      'uncertain',
    );
  }
  assert.equal(classifyFailure(new TypeError('connection lost')), 'uncertain');
  assert.equal(
    classifyFailure(new Feature012ApiError(412, { code: 'version-conflict' })),
    'conflict',
  );
  assert.equal(classifyFailure(new Feature012ApiError(403, { code: 'forbidden' })), 'denied');
  assert.equal(classifyFailure(new Feature012ApiError(403, { code: 'mfa-required' })), 'step_up');
});

for (const { request, route } of [
  { request: { kind: 'check', body: {} }, route: '/safety-checks' },
  { request: { kind: 'cancel', body: { reason: 'Synthetic correction' } }, route: '/cancel' },
  {
    request: {
      kind: 'sign',
      body: {
        evidenceRevision: 'a'.repeat(64),
        signatureConfirmation: true,
        simulationConfirmation: true,
      },
    },
    route: '/sign',
  },
] as const)
  test(`recovering the original ${request.kind} request keeps the same key, action, body and version`, async () => {
    const key = '00000000-0000-4000-8000-000000000009';
    const resource = '00000000-0000-4000-8000-000000000010';
    const observed: {
      url: string;
      method: string | undefined;
      key: string | null;
      version: string | null;
      body: unknown;
    }[] = [];
    const client = new Feature012Client({
      baseUrl: 'http://synthetic.test',
      purpose: 'care',
      accessToken: () => 'synthetic',
      fetch: async (url, init) => {
        const headers = new Headers(init?.headers);
        observed.push({
          url: String(url),
          method: init?.method,
          key: headers.get('Idempotency-Key'),
          version: headers.get('If-Match'),
          body: JSON.parse(String(init?.body)),
        });
        throw new TypeError('response lost');
      },
    });
    const original = { ...request, resource, key, version: 2 };
    await assert.rejects(sendOriginal(client, original), TypeError);
    await assert.rejects(sendOriginal(client, original), TypeError);
    assert.deepEqual(
      observed,
      Array.from({ length: 2 }, () => ({
        url: 'http://synthetic.test/v1/prescriptions/' + resource + route,
        method: 'POST',
        key,
        version: '"2"',
        body: request.body,
      })),
    );
  });

test('a malformed success body cannot be treated as a current safety result', async () => {
  const client = new Feature012Client({
    baseUrl: 'http://synthetic.test',
    purpose: 'care',
    accessToken: () => 'synthetic',
    fetch: async () =>
      new Response(JSON.stringify({ prescriptionVersion: 2 }), {
        headers: { 'cache-control': 'private, no-store', etag: '"2"' },
      }),
  });
  await assert.rejects(
    sendOriginal(client, {
      kind: 'check',
      body: {},
      version: 2,
      key: '00000000-0000-4000-8000-000000000009',
      resource: '00000000-0000-4000-8000-000000000010',
    }),
    /Unexpected safety response/,
  );
});

test('reauthentication can compare subjects without confusing a malformed token with an account', () => {
  const token = (sub: string) =>
    'test.' + Buffer.from(JSON.stringify({ sub })).toString('base64url') + '.signature';
  assert.equal(sessionSubject(token('account-a')), 'account-a');
  assert.notEqual(sessionSubject(token('account-a')), sessionSubject(token('account-b')));
  assert.equal(sessionSubject('test.@@@.signature'), undefined);
});

test('only the care GET contract admits the minimized prescriber action', () => {
  const action = {
    issueRef: '00000000-0000-4000-8000-000000000009',
    itemRef: '00000000-0000-4000-8000-000000000010',
    evidenceRevision: 'a'.repeat(64),
    context: 'N',
    state: 'approval_recorded',
  } as const;
  assert.equal(checkFeature012WireSchema(feature012Schemas.PrescriberSafetyAction, action), true);
  assert.equal(
    checkFeature012WireSchema(feature012Schemas.PrescriberSafetyAction, {
      ...action,
      reviewerPersonId: action.issueRef,
    }),
    false,
  );
  for (const schema of [feature012Schemas.PrescriptionC, feature012Schemas.PrescriptionP]) {
    assert.equal(Object.hasOwn(schema.properties ?? {}, 'prescriberActions'), false);
  }
  assert.equal('prescriberActions' in feature012Schemas.PrescriptionCareRead.properties, true);
});

test('signature controls require all current issue bindings and a live recorded review', () => {
  const issueRef = '00000000-0000-4000-8000-000000000009';
  const evidenceRevision = 'a'.repeat(64);
  const action = {
    issueRef,
    itemRef: '00000000-0000-4000-8000-000000000010',
    evidenceRevision,
    context: 'N',
    state: 'approval_recorded',
    requestExpiresAt: new Date(Date.now() + 60_000).toISOString(),
  } as const;
  const current = {
    items: [{ itemRef: action.itemRef }],
    issues: [{ issueRef, evidenceRevision, status: 'open', category: 'contraindicated' }],
    prescriberActions: [action],
  } as Feature012PrescriptionCareRead;
  assert.equal(signingEvidence(current), evidenceRevision);
  assert.equal(signingEvidence({ ...current, items: [] }), undefined);
  for (const denial of [
    { ...action, requestExpiresAt: '2020-01-01T00:00:00.000Z' },
    { ...action, evidenceRevision: 'b'.repeat(64) },
    { ...action, state: 'review_pending' as const },
    { ...action, state: 'unavailable' as const },
  ]) {
    assert.equal(signingEvidence({ ...current, prescriberActions: [denial] }), undefined);
  }
});
