import assert from 'node:assert/strict';

import type { ProjectionSnapshot } from '@shifaa/core/feature-012';
import postgres from 'postgres';
import { describe, it } from 'vitest';

import { postProjectionSqlValue } from '../../adapters/postgres/feature-012-projections.js';
import { ApiPolicyError } from '../identity-onboarding/errors.js';
import {
  Feature012Coordinator,
  type Feature012IdempotencyScope,
  type Feature012Receipt,
} from './coordinator.js';
import { verifyNativeAuthorityContext } from './native-authority.js';
import type { PrescribingRequest } from './prescriptions.js';
import {
  createPostSignProjectionMutation,
  projectionUnavailable,
  type AppliedPostSignProjection,
  type PostSignProjectionBody,
  type PostSignProjectionStore,
  type ProjectionSource,
  type RetainedProjection,
} from './projections.js';

const ref = (id: number) => '50570000-0000-4000-8000-' + String(id).padStart(12, '0');
const clock = '2026-11-12T10:00:00.000Z';
const now = Date.parse(clock);
const ttl = now / 1000 + 120;
const factor = now / 1000 - 5;
const binding = {
  deploymentId: ref(1),
  prescriptionRef: ref(2),
  signedRevisionRef: ref(3),
  subjectPersonId: ref(4),
  facilityId: ref(5),
};
const prescriber = { personId: ref(6), accountId: ref(7) };
const epoch = ref(8);
const actorSession = ref(9);
const policyVersion = 'F012-VP-2/0.2.0';
const window = { validFromMs: now - 20_000, validUntilMs: now + 20_000, revoked: false };
const base: ProjectionSnapshot = {
  binding,
  subject: {
    isolatedSynthetic: true,
    deploymentId: binding.deploymentId,
    admissionEpoch: epoch,
    patient: { active: true, personId: binding.subjectPersonId, accountId: ref(10) },
  },
  originalPrescriber: prescriber,
  status: 'signed',
  prescriptionVersion: 4,
  expiresAtMs: now + 15_000,
  sign: {
    binding,
    ref: ref(11),
    signedAtMs: now - 1000,
    state: 'committed',
    signedItemRefs: [ref(12)],
    prescriber,
  },
  control: { binding, version: 1 },
  policy: {
    ...window,
    version: policyVersion,
    revision: 1,
    deploymentId: binding.deploymentId,
    admissionEpoch: epoch,
  },
  grants: [
    {
      ...window,
      binding,
      admissionEpoch: epoch,
      audience: 'subject',
      policyVersion,
      policyRevision: 1,
      ref: ref(13),
      revision: 1,
      prescriber,
      permission: 'prescription.patient_projection.release',
      target: { kind: 'P' },
    },
  ],
  history: { releases: [], withdrawals: [] },
};

const canonical: PostSignProjectionBody = {
  action: 'release_patient_projection',
  policyVersion,
  audience: 'subject',
  confirmation: true,
  expectedSignedRevisionRef: binding.signedRevisionRef,
  expectedPrescriptionVersion: 4,
  expectedProjectionControlVersion: 1,
  targets: { prescription: true },
};
const precondition = (version: number) =>
  '"ppc:' + binding.prescriptionRef + ':' + binding.signedRevisionRef + ':' + version + '"';
const effect: AppliedPostSignProjection = {
  action: 'release_patient_projection',
  eventRef: ref(14),
  receiptRef: ref(15),
  resourceRef: binding.prescriptionRef,
  signedRevisionRef: binding.signedRevisionRef,
  prescriptionVersion: 4,
  priorControlVersion: 1,
  resultingControlVersion: 2,
  issuedAt: clock,
  changed: [{ kind: 'P', ref: binding.prescriptionRef, releaseRef: ref(16) }],
};
const actor: RetainedProjection['actor'] = {
  native: {
    ...prescriber,
    kind: 'current',
    profile: 'workforce_sensitive',
    role: 'CLN',
    deploymentId: binding.deploymentId,
    admissionEpoch: epoch,
    sessionId: actorSession,
    expiresAtSeconds: ttl,
    aal: 2,
    operation: 'updatePrescription',
    purpose: 'care',
    facilityId: binding.facilityId,
    caseRef: binding.prescriptionRef,
  },
  qualifyingTotpAtSeconds: factor,
  care: { kind: 'current', binding, prescriber },
};

type Cached = Readonly<{ hash: string; receipt: Feature012Receipt }>;
type Options = {
  snapshot?: ProjectionSnapshot;
  applied?: AppliedPostSignProjection;
  denyReplay?: boolean;
  denyReceiptCurrentness?: boolean;
  failFinalizationOnce?: boolean;
  deniedAtRetain?: 'P0557' | '42501';
};

async function fixture(options: Options = {}) {
  // Actual context and coordinator code with synthetic adapter boundaries;
  // no verifier keys, PostgreSQL, signed patient record or online grants.
  const context = await verifyNativeAuthorityContext(
    {
      verifyAccessToken: async () => ({
        subjectId: prescriber.accountId,
        sessionId: actorSession,
        expiresAt: ttl,
        aal: 2,
        amr: [{ method: 'totp', timestamp: factor }],
      }),
    },
    'synthetic-unit-provider-port',
    {
      deploymentId: binding.deploymentId,
      admissionEpoch: epoch,
      instanceId: ref(17),
      personId: prescriber.personId,
      action: 'updatePrescription',
      purpose: 'care',
      facilityId: binding.facilityId,
      caseId: binding.prescriptionRef,
    },
    'workforce_sensitive',
  );
  const request: PrescribingRequest = {
    context,
    encounterId: ref(18),
    patientId: binding.subjectPersonId,
    managedPatientId: ref(19),
    resourceId: binding.prescriptionRef,
    requestId: ref(20),
    key: 't057-test-original-key',
    language: 'en-EG',
  };
  const observed: string[] = [];
  const tx = { identity: 'test-transaction' };
  let cached: Cached | undefined;
  let failedFinalization = false;
  const coordinator = new Feature012Coordinator<
    typeof tx,
    ProjectionSource,
    Feature012IdempotencyScope
  >({
    async begin(work) {
      const retained = cached;
      try {
        return await work(tx);
      } catch (error) {
        // Unit transaction model, not evidence of PostgreSQL rollback/COMMIT.
        cached = retained;
        throw error;
      }
    },
    isConfirmedRetryableAbort: () => false,
    async limitStatement() {},
    async retainAdmission(t) {
      assert.equal(t, tx);
      observed.push('admission');
      return {
        lockGeneration: async () => {
          throw new Error('The rank-3 C2 SQL port, not the shared coordinator, retains the clocks');
        },
        advance: async () => {
          throw new Error('The SQL event, not T017, owns projection advance');
        },
      };
    },
    async retainNative() {
      observed.push('native');
    },
    async databaseTime() {
      return clock;
    },
    async lockIdempotency(_tx, scope) {
      observed.push('original-key');
      return { lock: scope, completed: cached !== undefined };
    },
    checkRequest(lock) {
      if (cached && cached.hash !== lock.requestHash) {
        throw new ApiPolicyError('idempotency-key-reused', 409, 'Changed command.');
      }
    },
    openReceipt() {
      assert.ok(cached);
      return cached.receipt;
    },
    async complete(t, lock, receipt) {
      assert.equal(t, tx);
      observed.push('complete');
      cached = { hash: lock.requestHash, receipt };
      if (options.failFinalizationOnce && !failedFinalization) {
        failedFinalization = true;
        observed.push('reject-finalization');
        projectionUnavailable();
      }
    },
  });
  const store: PostSignProjectionStore<typeof tx> = {
    async retain(t) {
      assert.equal(t, tx);
      observed.push('retained-case');
      if (options.deniedAtRetain)
        return postProjectionSqlValue<never>(
          Promise.reject(postgresDenial(options.deniedAtRetain)),
        );
      return { statements: 1n, policy: 1n, subject: 1n };
    },
    async inspect() {
      observed.push('inspect');
      return { snapshot: options.snapshot ?? base, actor };
    },
    async apply(t) {
      assert.equal(t, tx);
      observed.push('apply');
      return options.applied ?? effect;
    },
    async assertCurrent(_tx, _req, check) {
      observed.push(check.phase);
      if (check.phase === 'receipt' && options.denyReceiptCurrentness)
        throw new ApiPolicyError('permission-denied', 403, 'Current authority is required.');
    },
    async assertReplay(_tx, _req, action, version) {
      assert.equal(action, 'release_patient_projection');
      assert.equal(version, 2);
      observed.push('reauthorize');
      if (options.denyReplay)
        throw new ApiPolicyError('access-denied', 403, 'Current release absent.');
    },
  };
  const mutation = createPostSignProjectionMutation({ store, coordinator: () => coordinator });
  const run = (body = canonical) =>
    mutation(request, { body, ifMatch: precondition(body.expectedProjectionControlVersion) });
  return { run, observed };
}

function postgresDenial(code: 'P0557' | '42501'): Error {
  return Object.assign(Object.create(postgres.PostgresError.prototype) as Error, {
    code,
    message: 'internal repository detail',
  });
}

describe('T057 service composition on synthetic ports', () => {
  it('binds only C2 sources and seals the returned control version, not the clinical version', async () => {
    const f = await fixture();
    const receipt = await f.run();
    assert.deepEqual(f.observed, [
      'admission',
      'original-key',
      'native',
      'retained-case',
      'native',
      'inspect',
      'apply',
      'native',
      'receipt',
      'complete',
    ]);
    assert.equal(receipt.etag, precondition(2));
    assert.equal(receipt.targetVersion, 2);
    const result = JSON.parse(Buffer.from(receipt.body).toString('utf8'));
    assert.equal(result.prescriptionVersion, 4);
    assert.equal(result.projectionControlVersion, 2);
    assert.deepEqual(result.changedReleaseRefs, [effect.changed[0]!.releaseRef]);
  });

  for (const [label, state, status] of [
    ['no exact grant', { ...base, grants: [] }, 403],
    ['missing effect at advanced control', { ...base, control: { binding, version: 2 } }, 503],
    [
      'stale signed control precondition',
      {
        ...base,
        control: { binding, version: 2 },
        history: {
          releases: [
            {
              binding,
              admissionEpoch: epoch,
              audience: 'subject',
              ref: ref(16),
              target: { kind: 'P', ref: binding.prescriptionRef },
              signCommitRef: ref(11),
              prescriber,
              policyVersion,
              policyRevision: 1,
              grantRef: ref(13),
              grantRevision: 1,
              issuedAtMs: now - 1,
              resultingControlVersion: 2,
            },
          ],
          withdrawals: [],
        },
      },
      409,
    ],
  ] as const satisfies readonly [string, ProjectionSnapshot, number][]) {
    it('denies before effect and completion: ' + label, async () => {
      const f = await fixture({ snapshot: state });
      await assert.rejects(
        f.run(),
        (error) => error instanceof ApiPolicyError && error.status === status,
      );
      assert.ok(!f.observed.includes('apply') && !f.observed.includes('complete'));
    });
  }

  for (const [sqlState, status, code] of [
    ['P0557', 503, 'vendor-unavailable'],
    ['42501', 403, 'permission-denied'],
  ] as const) {
    it(
      'closes before selecting or applying on scoped repository disposition ' + status,
      async () => {
        const f = await fixture({ deniedAtRetain: sqlState });
        await assert.rejects(
          f.run(),
          (error) =>
            error instanceof ApiPolicyError &&
            error.status === status &&
            error.code === code &&
            !error.message.includes('internal repository detail'),
        );
        assert.deepEqual(f.observed, ['admission', 'original-key', 'native', 'retained-case']);
      },
    );
  }

  it('withholds success if current authority fails at the receipt boundary', async () => {
    const f = await fixture({ denyReceiptCurrentness: true });
    await assert.rejects(
      f.run(),
      (error) => error instanceof ApiPolicyError && error.status === 403,
    );
    assert.deepEqual(
      f.observed.filter((x) => ['apply', 'receipt', 'complete'].includes(x)),
      ['apply', 'receipt'],
    );
  });

  it('does not return a staged protected response when modeled precommit finalization fails', async () => {
    const f = await fixture({ failFinalizationOnce: true });
    await assert.rejects(
      f.run(),
      (error) => error instanceof ApiPolicyError && error.status === 503,
    );
    const next = await f.run();
    assert.equal(next.status, 200);
    assert.deepEqual(
      f.observed.filter((x) =>
        ['apply', 'complete', 'reject-finalization', 'reauthorize'].includes(x),
      ),
      ['apply', 'complete', 'reject-finalization', 'apply', 'complete'],
    );
  });

  it('does not accept an unexpected adapter target into a canonical receipt', async () => {
    const f = await fixture({
      applied: { ...effect, changed: [{ kind: 'M', ref: ref(22), releaseRef: ref(16) }] },
    });
    await assert.rejects(
      f.run(),
      (error) => error instanceof ApiPolicyError && error.status === 503,
    );
    assert.ok(!f.observed.includes('complete'));
  });

  it('replays original bytes after fresh authorization, never reapplies', async () => {
    const f = await fixture();
    const original = await f.run();
    const replay = await f.run();
    assert.deepEqual(replay.body, original.body);
    assert.deepEqual(
      f.observed.filter((x) => ['apply', 'complete', 'reauthorize'].includes(x)),
      ['apply', 'complete', 'reauthorize'],
    );
  });

  it('rejects original-key changed action before selected-target disclosure', async () => {
    const f = await fixture();
    await f.run();
    await assert.rejects(
      f.run({
        action: 'withdraw_patient_projection',
        policyVersion,
        audience: 'subject',
        confirmation: true,
        expectedSignedRevisionRef: binding.signedRevisionRef,
        expectedPrescriptionVersion: 4,
        expectedProjectionControlVersion: 2,
        releaseRefs: [ref(16)],
        reasonCategory: 'privacy_restriction',
      }),
      (error) => error instanceof ApiPolicyError && error.status === 409,
    );
    assert.ok(!f.observed.includes('reauthorize'));
    assert.deepEqual(
      f.observed.filter((x) => x === 'apply'),
      ['apply'],
    );
  });

  it('withholds an original receipt if current replay proof denies it', async () => {
    const f = await fixture({ denyReplay: true });
    await f.run();
    await assert.rejects(
      f.run(),
      (error) => error instanceof ApiPolicyError && error.status === 403,
    );
    assert.deepEqual(
      f.observed.filter((x) => ['apply', 'complete', 'reauthorize'].includes(x)),
      ['apply', 'complete', 'reauthorize'],
    );
  });
});
