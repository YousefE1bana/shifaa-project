import assert from 'node:assert/strict';
import { describe, it, type TestContext } from 'node:test';

import { retryDecision } from '@shifaa/core/privacy-dsr-notifications/policy';

import { FEATURE_010_REALTIME_HINT_LEASE_SECONDS } from './feature-010-realtime.ts';

// F012 data-model §7 and accepted C1/S4. Keep the expectation independent of the
// existing policy implementation and of the eventual F012 worker constants.
const RETRY_DELAYS_MS = [60_000, 300_000, 1_800_000, 7_200_000, 43_200_000] as const;
const LEASE_MS = 30_000;
const REVIEW_AGE_MS = 300_000;
const FAIL_IMMEDIATELY = ['permanent', 'schema', 'auth'] as const;
const POISON = 'SYNTHETIC_F012_PRIVATE_DELIVERY_CANARY';

describe('T049 existing transport policy anchors (not installed F012 delivery)', () => {
  for (const [index, delay] of RETRY_DELAYS_MS.entries()) {
    it(`allows retry ${index + 1} at its contracted delay with bounded jitter`, () => {
      for (const failure of ['transient', 'timeout'] as const) {
        for (const jitter of [-2, -1, 0, 1, 2]) {
          const expected = jitter < 0 ? delay * 0.9 : jitter > 0 ? delay * 1.1 : delay;
          assert.deepEqual(retryDecision(failure, index + 1, jitter), {
            state: 'retry',
            delayMs: Math.round(expected),
          });
        }
      }
    });
  }

  it('dead-letters transient failure and timeout after the fifth retry delay', () => {
    for (const failure of ['transient', 'timeout'] as const) {
      assert.deepEqual(retryDecision(failure, 6), { state: 'dead_letter' });
    }
  });

  for (const failure of FAIL_IMMEDIATELY) {
    it(`dead-letters ${failure} on the first attempt`, () => {
      assert.deepEqual(retryDecision(failure, 1), { state: 'dead_letter' });
    });
  }

  it('has a 30-second lease in the existing transport precedent', () => {
    assert.equal(FEATURE_010_REALTIME_HINT_LEASE_SECONDS * 1_000, LEASE_MS);
  });
});

type Seed = 'pending' | 'ordered' | 'signed-pending' | 'blocked-unreviewed';
type Worker = 'first' | 'replacement';
type Crash = 'after_claim' | 'after_publish';
type Failure = 'transient' | 'timeout' | (typeof FAIL_IMMEDIATELY)[number];

type Job = Readonly<{
  eventId: string;
  aggregateRef: string;
  sequence: number;
  attempts: number;
  state: 'pending' | 'leased' | 'retry' | 'delivered' | 'dead_letter';
  leaseExpiresAt: number | null;
  retryAt: number | null;
  safeErrorCode: string | null;
}>;

// Read through a second connection after commit. Include immutable source
// producer rows, not mutable transport attempts or counters, in these digests.
type DomainReadback = Readonly<{
  requestRef: string;
  facilityRef: string;
  createdAt: number;
  expiresAt: number;
  requestFingerprint: string;
  lanes: readonly Readonly<{
    lane: 'pharmacist' | 'second_physician';
    assignmentRef: string | null;
    decisionRef: string | null;
  }>[];
  obligations: readonly Readonly<{
    ref: string;
    state: 'pending' | 'reviewed' | 'blocked_unreviewed';
    reviewedDecisionRef: string | null;
    fingerprint: string;
  }>[];
  signedRevisionHashes: readonly string[];
  auditHashes: readonly string[];
  outboxSourceHashes: readonly string[];
  receiptHashes: readonly string[];
  completedIdempotencyRefs: readonly string[];
}>;

type Publication = Readonly<{
  eventId: string;
  idempotencyKey: string;
  metadata: unknown;
}>;
type Observation = Readonly<{
  eventId: string | null;
  requestRef: string;
  at: number;
  metadata: unknown;
}> &
  (
    | Readonly<{ kind: 'delivery_failure'; failure: Failure | 'exhausted' }>
    | Readonly<{ kind: 'pending_review_age' | 'request_expiry' }>
  );

type Readback = Readonly<{
  domain: DomainReadback;
  jobs: readonly Job[];
  attemptsAtSink: readonly Publication[];
  visibleAtSink: readonly Publication[];
  observations: readonly Observation[];
  externalProviderAttempts: number;
}>;

type Discovery = Readonly<{
  status: number;
  body: Readonly<{
    data?: readonly Readonly<{
      overrideRef: string;
      originatingFacilityRef: string;
      lane: string;
      pathway: string;
      state: string;
      allowedActions: readonly string[];
    }>[];
  }>;
}>;

// Test-only observation port, not a worker API. T050 must bind this to the
// installed worker, disposable transports and independent raw SQL and R1
// readback. A synthetic sink observes delivery; it is not a substitute for
// durable claims, leases, attempts, domain state or current R1 authorization.
// Capture unfiltered sink/observation metadata and classify failures from the
// recorded output, not the injected input. The transport clock is isolated
// from the emergency window and from API authority/request-expiry checks.
export type Feature012WorkerDeliveryDriver = Readonly<{
  transportNow: number;
  readback(): Promise<Readback>;
  discover(
    actor: 'current-pharmacist' | 'other-facility' | 'revoked-pharmacist',
  ): Promise<Discovery>;
  setTransportTime(at: number): Promise<void>;
  run(worker: Worker): Promise<void>;
  crashNext(worker: Worker, point: Crash): Promise<void>;
  // Schema/auth drive the real validator and recipient gate. The authorized
  // discovery session and all committed domain evidence stay independent.
  failNext(eventId: string, failure: Failure, privateCanary: string): Promise<void>;
  releasePredecessor(): Promise<void>;
  observe(): Promise<void>;
}>;

function singleJob(readback: Readback): Job {
  assert.equal(readback.jobs.length, 1);
  const job = readback.jobs[0];
  assert.ok(job);
  return job;
}

function initialObligation(domain: DomainReadback, state: 'pending' | 'blocked_unreviewed') {
  assert.equal(domain.obligations.length, 1);
  assert.ok(domain.obligations[0]?.ref);
  assert.match(domain.requestFingerprint, /^[a-f0-9]{64}$/);
  assert.match(domain.obligations[0].fingerprint, /^[a-f0-9]{64}$/);
  assert.equal(domain.obligations[0].state, state);
  assert.equal(domain.obligations[0].reviewedDecisionRef, null);
  assert.deepEqual(domain.lanes.map(({ lane }) => lane).toSorted(), [
    'pharmacist',
    'second_physician',
  ]);
  for (const evidence of [
    domain.auditHashes,
    domain.outboxSourceHashes,
    domain.receiptHashes,
    domain.completedIdempotencyRefs,
  ]) {
    assert.ok(evidence.length > 0, 'Require actual committed request effects before worker work');
  }
}

async function assertDurableDiscovery(
  driver: Feature012WorkerDeliveryDriver,
  domain: DomainReadback,
  state: 'eligible' | 'blocked_unreviewed',
) {
  const response = await driver.discover('current-pharmacist');
  assert.equal(response.status, 200);
  const scope = response.body.data?.find(({ overrideRef }) => overrideRef === domain.requestRef);
  assert.ok(scope, 'R1 must read the durable case even without a notification');
  assert.equal(scope.originatingFacilityRef, domain.facilityRef);
  assert.equal(scope.lane, 'pharmacist');
  assert.equal(scope.pathway, 'emergency');
  assert.equal(scope.state, state);
  if (state === 'blocked_unreviewed') {
    assert.equal(
      scope.allowedActions.some((action) =>
        ['claim', 'takeover_invalid', 'approve', 'reject'].includes(action),
      ),
      false,
    );
  }
}

const markerFields = new Set([
  'eventid',
  'eventref',
  'eventtype',
  'aggregateid',
  'aggregateref',
  'aggregatetype',
  'aggregateversion',
  'recordref',
  'prescriptionref',
  'caseref',
  'overrideref',
  'facilityref',
  'originatingfacilityref',
  'obligationref',
  'lane',
  'state',
  'status',
  'sequence',
  'revision',
  'requestversion',
]);
const observationFields = new Set([
  ...markerFields,
  'code',
  'reason',
  'safeerrorcode',
  'attemptcount',
  'observedat',
  'timestamp',
  'requestid',
  'traceid',
]);

// These are the semantic metadata bounds, not a new DTO: snake_case and
// camelCase are equivalent, and every raw field must be within the bound.
function metadataOnly(raw: unknown, fields: ReadonlySet<string>) {
  assert.ok(raw && typeof raw === 'object' && !Array.isArray(raw));
  for (const [name, value] of Object.entries(raw)) {
    assert.ok(
      fields.has(name.toLowerCase().replaceAll('_', '')),
      `Unexpected metadata field: ${name}`,
    );
    assert.ok(value === null || ['string', 'number', 'boolean'].includes(typeof value));
    assert.equal(
      typeof value === 'string' && value.toLowerCase().includes(POISON.toLowerCase()),
      false,
    );
  }
}

function assertNoDomainEffect(after: Readback, before: Readback) {
  assert.deepEqual(after.domain, before.domain);
  assert.equal(after.externalProviderAttempts, 0);
  for (const batch of [after.attemptsAtSink, after.visibleAtSink]) {
    for (const publication of batch) metadataOnly(publication.metadata, markerFields);
  }
  for (const entry of after.observations) metadataOnly(entry.metadata, observationFields);
}

function assertOneVisibleDelivery(result: Readback, eventId: string) {
  assert.equal(result.visibleAtSink.length, 1);
  assert.equal(result.visibleAtSink[0]?.eventId, eventId);
  assert.ok(result.visibleAtSink.every(({ idempotencyKey }) => idempotencyKey.length > 0));
  assert.ok(result.attemptsAtSink.length > 0);
  for (const attempt of result.attemptsAtSink) {
    assert.equal(attempt.eventId, eventId);
    assert.equal(attempt.idempotencyKey, result.visibleAtSink[0]?.idempotencyKey);
    assert.deepEqual(attempt.metadata, result.visibleAtSink[0]?.metadata);
  }
}

function assertDeadLetter(job: Job, attempts: number) {
  assert.equal(job.state, 'dead_letter');
  assert.equal(job.attempts, attempts);
  assert.equal(job.retryAt, null);
  assert.equal(job.leaseExpiresAt, null);
  assert.match(job.safeErrorCode ?? '', /^[a-z0-9._-]{1,64}$/);
  assert.equal(job.safeErrorCode?.toLowerCase().includes(POISON.toLowerCase()), false);
}

function assertFailureObservation(
  readback: Readback,
  eventId: string,
  at: number,
  failure: Failure | 'exhausted',
) {
  assert.ok(
    readback.observations.some(
      (entry) =>
        entry.kind === 'delivery_failure' &&
        entry.failure === failure &&
        entry.eventId === eventId &&
        entry.requestRef === readback.domain.requestRef &&
        entry.at === at,
    ),
    'Expected the classified failure in metadata-only observation at the failed attempt',
  );
}

// Keep unbound until T050 can collect these cases against the real installed
// synthetic worker/R1. Ordinary Node executes only the precedent anchors above.
export function registerFeature012WorkerDeliveryCases(
  prepare: (test: TestContext, seed: Seed) => Promise<Feature012WorkerDeliveryDriver>,
) {
  describe('T050 installed F012 worker delivery, ordering and recovery (AC-07/11/12)', () => {
    it('preserves the immediately committed obligation across delivery and a repeated poll', async (t) => {
      const driver = await prepare(t, 'pending');
      const before = await driver.readback();
      const { eventId } = singleJob(before);
      initialObligation(before.domain, 'pending');
      assert.equal(before.visibleAtSink.length, 0);
      await assertDurableDiscovery(driver, before.domain, 'eligible');

      // Competing polls run with independent worker/DB sessions against the same marker.
      await Promise.all([driver.run('first'), driver.run('replacement')]);
      await driver.run('first');

      const after = await driver.readback();
      const job = singleJob(after);
      assert.equal(job.eventId, eventId);
      assert.equal(job.state, 'delivered');
      assert.equal(job.attempts, 1);
      assert.equal(after.attemptsAtSink.length, 1);
      assertOneVisibleDelivery(after, eventId);
      assertNoDomainEffect(after, before);
      await assertDurableDiscovery(driver, before.domain, 'eligible');
    });

    for (const point of ['after_claim', 'after_publish'] as const) {
      it(`recovers a crash ${point} at the lease boundary without a duplicate visible delivery`, async (t) => {
        const driver = await prepare(t, point === 'after_publish' ? 'signed-pending' : 'pending');
        const before = await driver.readback();
        const { eventId } = singleJob(before);
        initialObligation(before.domain, 'pending');
        assert.equal(before.domain.signedRevisionHashes.length, point === 'after_publish' ? 1 : 0);
        await driver.crashNext('first', point);
        await driver.run('first');

        const interrupted = await driver.readback();
        const lease = singleJob(interrupted);
        assert.equal(lease.state, 'leased');
        assert.equal(lease.attempts, 1);
        assert.equal(lease.leaseExpiresAt, driver.transportNow + LEASE_MS);
        assert.ok(lease.leaseExpiresAt !== null);
        assert.equal(interrupted.visibleAtSink.length, point === 'after_publish' ? 1 : 0);
        assertNoDomainEffect(interrupted, before);
        await assertDurableDiscovery(driver, before.domain, 'eligible');

        await driver.setTransportTime(lease.leaseExpiresAt - 1);
        await driver.run('replacement');
        const tooEarly = await driver.readback();
        assert.deepEqual(singleJob(tooEarly), lease);
        assert.deepEqual(tooEarly.attemptsAtSink, interrupted.attemptsAtSink);

        await driver.setTransportTime(lease.leaseExpiresAt);
        await driver.run('replacement');
        const recovered = await driver.readback();
        assert.equal(singleJob(recovered).state, 'delivered');
        assert.equal(singleJob(recovered).attempts, 2);
        assertOneVisibleDelivery(recovered, eventId);
        assertNoDomainEffect(recovered, before);
        await assertDurableDiscovery(driver, before.domain, 'eligible');
      });
    }

    it('defers a sequence gap until the earlier committed event is offered', async (t) => {
      // The harness gates transport offer order only, not domain commits or outbox source rows.
      const driver = await prepare(t, 'ordered');
      const before = await driver.readback();
      const [earlier, later] = before.jobs.toSorted((a, b) => a.sequence - b.sequence);
      assert.equal(before.jobs.length, 2);
      assert.ok(earlier && later);
      assert.equal(earlier.aggregateRef, later.aggregateRef);
      assert.equal(earlier.sequence + 1, later.sequence);
      assert.notEqual(earlier.eventId, later.eventId);

      await driver.run('first');
      const gap = await driver.readback();
      assert.equal(gap.attemptsAtSink.length, 0);
      assert.equal(gap.visibleAtSink.length, 0);
      const deferred = gap.jobs.find(({ eventId }) => eventId === later.eventId);
      assert.ok(deferred && deferred.state !== 'delivered' && deferred.state !== 'dead_letter');
      assertNoDomainEffect(gap, before);

      await driver.releasePredecessor();
      await driver.run('replacement');
      await driver.run('replacement');
      const after = await driver.readback();
      assert.deepEqual(
        after.visibleAtSink.map(({ eventId }) => eventId),
        [earlier.eventId, later.eventId],
      );
      assert.deepEqual(
        after.jobs.map(({ state }) => state),
        ['delivered', 'delivered'],
      );
      assert.equal(
        new Set(after.visibleAtSink.map(({ idempotencyKey }) => idempotencyKey)).size,
        2,
      );
      assertNoDomainEffect(after, before);
    });

    for (const failure of ['transient', 'timeout'] as const) {
      it(`persists every bounded ${failure} retry and dead-letters exhausted delivery`, async (t) => {
        const driver = await prepare(t, 'pending');
        const before = await driver.readback();
        const { eventId } = singleJob(before);
        let at = driver.transportNow;
        for (const [index, delay] of RETRY_DELAYS_MS.entries()) {
          await driver.failNext(eventId, failure, POISON);
          await driver.run('first');
          const snapshot = await driver.readback();
          const job = singleJob(snapshot);
          assert.equal(job.state, 'retry');
          assert.equal(job.attempts, index + 1);
          assert.ok(job.retryAt !== null);
          const actualDelay = job.retryAt - at;
          assert.ok(
            actualDelay >= Math.round(delay * 0.9) && actualDelay <= Math.round(delay * 1.1),
          );
          assert.equal(snapshot.visibleAtSink.length, 0);
          assertNoDomainEffect(snapshot, before);
          assertFailureObservation(snapshot, eventId, at, failure);

          await driver.setTransportTime(job.retryAt - 1);
          await driver.run('replacement');
          assert.deepEqual(singleJob(await driver.readback()), job);
          at = job.retryAt;
          await driver.setTransportTime(at);
        }

        await driver.failNext(eventId, failure, POISON);
        await driver.run('replacement');
        const exhausted = await driver.readback();
        assertDeadLetter(singleJob(exhausted), RETRY_DELAYS_MS.length + 1);
        assertFailureObservation(exhausted, eventId, at, 'exhausted');
        assert.equal(exhausted.visibleAtSink.length, 0);
        assertNoDomainEffect(exhausted, before);
        await assertDurableDiscovery(driver, before.domain, 'eligible');
      });
    }

    for (const failure of FAIL_IMMEDIATELY) {
      it(`dead-letters ${failure} immediately with metadata-only observation and intact R1 work`, async (t) => {
        const driver = await prepare(t, 'pending');
        const before = await driver.readback();
        const { eventId } = singleJob(before);
        await driver.failNext(eventId, failure, POISON);
        await driver.run('first');
        const after = await driver.readback();
        assertDeadLetter(singleJob(after), 1);
        assert.equal(after.visibleAtSink.length, 0);
        if (failure !== 'permanent') assert.equal(after.attemptsAtSink.length, 0);
        assertFailureObservation(after, eventId, driver.transportNow, failure);
        assertNoDomainEffect(after, before);
        await assertDurableDiscovery(driver, before.domain, 'eligible');
      });
    }

    it('retains blocked unreviewed history without reopening after terminal delivery fails', async (t) => {
      const driver = await prepare(t, 'blocked-unreviewed');
      const before = await driver.readback();
      const { eventId } = singleJob(before);
      initialObligation(before.domain, 'blocked_unreviewed');
      await driver.failNext(eventId, 'permanent', POISON);
      await driver.run('first');
      const after = await driver.readback();
      assertDeadLetter(singleJob(after), 1);
      assertNoDomainEffect(after, before);
      await assertDurableDiscovery(driver, before.domain, 'blocked_unreviewed');
    });

    it('does not turn recovery or delivery into R1 authority for a different facility or revoked reviewer', async (t) => {
      const driver = await prepare(t, 'pending');
      const before = await driver.readback();
      await driver.run('first');
      assertOneVisibleDelivery(await driver.readback(), singleJob(before).eventId);
      await assertDurableDiscovery(driver, before.domain, 'eligible');
      for (const actor of ['other-facility', 'revoked-pharmacist'] as const) {
        const response = await driver.discover(actor);
        assert.ok(response.status === 403 || response.status === 200);
        assert.ok(
          !response.body.data?.some(({ overrideRef }) => overrideRef === before.domain.requestRef),
        );
      }
    });

    it('observes pending review at five minutes and request expiry, not at delivery success', async (t) => {
      const driver = await prepare(t, 'pending');
      const before = await driver.readback();
      const ageAt = before.domain.createdAt + REVIEW_AGE_MS;
      const expiry = before.domain.expiresAt;
      assert.ok(ageAt + 1 < expiry, 'Aging fixture must distinguish the two boundaries');
      await driver.run('first');
      const delivered = await driver.readback();
      assertOneVisibleDelivery(delivered, singleJob(before).eventId);

      for (const [at, present] of [
        [ageAt - 1, []],
        [ageAt, ['pending_review_age']],
        [expiry - 1, ['pending_review_age']],
        [expiry, ['pending_review_age', 'request_expiry']],
      ] as const) {
        await driver.setTransportTime(at);
        await driver.observe();
        const snapshot = await driver.readback();
        assertNoDomainEffect(snapshot, before);
        const entries = snapshot.observations.filter(
          ({ requestRef, kind }) =>
            requestRef === before.domain.requestRef && kind !== 'delivery_failure',
        );
        assert.deepEqual(
          [...new Set(entries.map(({ kind }) => kind))].toSorted(),
          [...present].toSorted(),
        );
        for (const entry of entries) {
          assert.ok(entry.at >= (entry.kind === 'request_expiry' ? expiry : ageAt));
        }
      }
    });
  });
}
