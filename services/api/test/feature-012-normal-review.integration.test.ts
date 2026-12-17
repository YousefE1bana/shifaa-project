import { beforeEach, describe, expect, it } from 'vitest';
import { createAdmittedReviewScenario } from './support/feature-012-review-routes-scenario.js';

type ReviewAction =
  | 'acknowledge'
  | 'request'
  | 'discover'
  | 'detail'
  | 'claim'
  | 'release_own'
  | 'takeover'
  | 'sign'
  | 'decide';
type Actor = 'prescriber' | 'reviewer' | 'otherReviewer' | 'prescriberSecondAccount';
type ScenarioInput = {
  actor: Actor;
  action: ReviewAction;
  patch?: Record<string, unknown>;
  omit?: readonly string[];
  key?: string;
};
type Effects = {
  requests: number;
  assignments: number;
  decisions: number;
  acknowledgements: number;
  reviewSignatures: number;
  prescriptionSignatures: number;
  audit: number;
  outbox: number;
  receipts: number;
};

type ReviewReadback = {
  requestVersion: number;
  assignmentVersion: number;
  laneState: 'pending' | 'approved' | 'rejected';
  currentAssignmentRef: string | null;
  assignment: {
    ref: string;
    claimedAt: string;
    leaseExpiresAt: string;
    releasedAt: string | null;
  };
  decision: Readonly<{
    ref: string;
    evidenceRevision: string;
    signatureEvidenceRef: string;
  }> | null;
};
type ScenarioResponse = {
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
};

// T034–T036 supply the admitted identities, installed API driver, and independent SQL readback.
type AdmittedReviewScenario = {
  prepare(
    context: 'W-M' | 'W-NA' | 'N',
    options?: { requestTtlMs?: number; includeSecondAccount?: boolean },
  ): Promise<void>;
  invoke(input: ScenarioInput): Promise<ScenarioResponse>;
  effects(): Promise<Effects>;
  request(): Promise<{ createdAt: string; expiresAt: string; state: string }>;
  reviewReadback(): Promise<ReviewReadback>;
  setActionClock(boundary: 'requestExpiry' | 'assignmentExpiry'): Promise<void>;
  setNativeFactorAge(milliseconds: number): Promise<void>;
  invalidateEvidence(): Promise<void>;
  revokeHolder(): Promise<void>;
};

const admitted = process.env['F012_T036_ROUTE_CASES'] === '1';
const context = process.env['F012_T036_CONTEXT'] ?? 'ALL';
const routeDescribe = admitted ? describe : describe.skip;

routeDescribe('installed normal review routes (T036 admitted mode)', () => {
  let scenario: AdmittedReviewScenario;
  beforeEach(() => {
    scenario = createAdmittedReviewScenario();
  });

  async function accept(input: ScenarioInput, status: 200 | 201) {
    const response = await scenario.invoke(input);
    expect(response.status).toBe(status);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('content-language')).toBe('en-EG');
    return response;
  }

  async function deny(input: ScenarioInput, status: 400 | 403 | 409 | 422) {
    const before = await scenario.effects();
    const response = await scenario.invoke(input);
    expect(response.status).toBe(status);
    expect(response.headers.get('content-type')).toContain('application/problem+json');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('content-language')).toBe('en-EG');
    expect(response.headers.get('x-request-id')).toBeTruthy();
    expect(await scenario.effects()).toEqual(before);
    return response;
  }

  async function openRequest(requestTtlMs?: number) {
    await scenario.prepare('N', requestTtlMs ? { requestTtlMs } : undefined);
    await accept({ actor: 'prescriber', action: 'request' }, 201);
  }

  async function claim(requestTtlMs?: number) {
    await openRequest(requestTtlMs);
    await accept({ actor: 'reviewer', action: 'claim' }, 200);
  }

  async function denySign(status: 403 | 409 = 403) {
    const before = await scenario.reviewReadback();
    const request = await scenario.request();
    const denied = await deny({ actor: 'prescriber', action: 'sign' }, status);
    const problem = await denied.json();
    expect(problem).toMatchObject({ status });
    if (status === 403) expect(problem).toMatchObject({ code: 'forbidden' });
    expect(problem).not.toHaveProperty('prescription');
    expect(await scenario.reviewReadback()).toEqual(before);
    expect(await scenario.request()).toEqual(request);
  }

  async function releaseOwn() {
    const before = await scenario.reviewReadback();
    const request = await scenario.request();
    const effects = await scenario.effects();
    expect(before.assignment.releasedAt).toBeNull();
    expect(before.currentAssignmentRef).toBe(before.assignment.ref);
    await accept({ actor: 'reviewer', action: 'release_own' }, 200);
    const after = await scenario.reviewReadback();
    expect(after).toEqual({
      ...before,
      requestVersion: before.requestVersion + 1,
      assignmentVersion: before.assignmentVersion + 1,
      currentAssignmentRef: null,
      assignment: { ...before.assignment, releasedAt: expect.any(String) },
    });
    expect(Date.parse(after.assignment.releasedAt ?? '')).toBeGreaterThanOrEqual(
      Date.parse(before.assignment.claimedAt),
    );
    // Releasing an approval invalidates reliance, not its decision history.
    if (before.laneState === 'approved') {
      expect(request.state).toBe('live');
      expect(await scenario.request()).toEqual({ ...request, state: 'invalidated' });
    } else {
      expect(await scenario.request()).toEqual(request);
    }
    expect(await scenario.effects()).toEqual({
      ...effects,
      audit: effects.audit + 1,
      outbox: effects.outbox + 1,
      receipts: effects.receipts + 1,
    });
  }

  const warningCases =
    context === 'ALL'
      ? ([
          ['W-M', 'structuredReason'],
          ['W-M', 'justification'],
          ['W-M', 'monitoringPlan'],
          ['W-NA', 'structuredReason'],
          ['W-NA', 'justification'],
        ] as const)
      : context === 'W-M'
        ? ([
            ['W-M', 'structuredReason'],
            ['W-M', 'justification'],
            ['W-M', 'monitoringPlan'],
          ] as const)
        : context === 'W-NA'
          ? ([
              ['W-NA', 'structuredReason'],
              ['W-NA', 'justification'],
            ] as const)
          : ([] as const);
  if (warningCases.length > 0)
    it.each(warningCases)(
      '%s denies acknowledgement missing %s',
      async (mechanismContext, field) => {
        await scenario.prepare(mechanismContext);
        await deny({ actor: 'prescriber', action: 'acknowledge', omit: [field] }, 400);
      },
    );

  if (context === 'W-NA' || context === 'ALL') {
    it('accepts W-NA without monitoring and creates no review or signature', async () => {
      await scenario.prepare('W-NA');
      const before = await scenario.effects();
      await accept({ actor: 'prescriber', action: 'acknowledge', omit: ['monitoringPlan'] }, 201);
      const after = await scenario.effects();
      expect(after.acknowledgements).toBe(before.acknowledgements + 1);
      expect(after.requests).toBe(before.requests);
      expect(after.reviewSignatures).toBe(before.reviewSignatures);
      expect(after.prescriptionSignatures).toBe(before.prescriptionSignatures);
    });
  }

  if (context === 'N' || context === 'ALL') {
    it.each(['rationale', 'alternativesConsidered', 'monitoringPlan', 'expiresAt'])(
      'denies a normal request missing %s',
      async (field) => {
        await scenario.prepare('N');
        await deny({ actor: 'prescriber', action: 'request', omit: [field] }, 400);
      },
    );

    it('returns only discovery metadata before current own claim and permits separate review afterwards', async () => {
      await openRequest();
      const found = await accept({ actor: 'reviewer', action: 'discover' }, 200);
      const { data } = (await found.json()) as { data: Record<string, unknown>[] };
      expect(data).toHaveLength(1);
      for (const withheld of ['patientRef', 'medications', 'issue', 'rationale', 'contact']) {
        expect(data[0]).not.toHaveProperty(withheld);
      }
      await deny({ actor: 'reviewer', action: 'detail' }, 403);
      await accept({ actor: 'reviewer', action: 'claim' }, 200);
      await accept({ actor: 'reviewer', action: 'detail' }, 200);
      await denySign();
      const before = await scenario.effects();
      await accept({ actor: 'reviewer', action: 'decide', patch: { decision: 'approve' } }, 200);
      const after = await scenario.effects();
      expect(after.decisions).toBe(before.decisions + 1);
      expect(after.reviewSignatures).toBe(before.reviewSignatures + 1);
      expect(after.prescriptionSignatures).toBe(before.prescriptionSignatures);
    });

    it('denies the requester acting through a second account', async () => {
      await scenario.prepare('N', { includeSecondAccount: true });
      await accept({ actor: 'prescriber', action: 'request' }, 201);
      await deny({ actor: 'prescriberSecondAccount', action: 'claim' }, 403);
      await accept({ actor: 'reviewer', action: 'claim' }, 200);
      await deny({ actor: 'prescriberSecondAccount', action: 'decide' }, 403);
    });

    it('conflicts on a fabricated assignment revision', async () => {
      await claim();
      await deny(
        { actor: 'reviewer', action: 'decide', patch: { assignmentVersion: 2147483647 } },
        409,
      );
    });

    it('denies mixed discovery and detail selectors', async () => {
      await openRequest();
      await deny(
        {
          actor: 'reviewer',
          action: 'discover',
          patch: {
            overrideId: '00000000-0000-4000-8000-000000000999',
          },
        },
        400,
      );
    });

    it('denies caller-selected assignee and clock input', async () => {
      await openRequest();
      for (const patch of [
        { assigneePersonId: '00000000-0000-4000-8000-000000000999' },
        { claimedAt: '2026-12-11T12:00:00Z' },
      ]) {
        await deny({ actor: 'reviewer', action: 'claim', patch }, 400);
      }
    });

    it('denies valid-holder takeover and allows a new holder after confirmed revocation', async () => {
      await claim();
      await deny({ actor: 'otherReviewer', action: 'takeover' }, 409);
      await scenario.revokeHolder();
      await accept({ actor: 'otherReviewer', action: 'takeover' }, 200);
      await deny({ actor: 'reviewer', action: 'detail' }, 403);
    });

    it('releases a current own assignment and ends detail access', async () => {
      await claim();
      await accept({ actor: 'reviewer', action: 'detail' }, 200);
      await releaseOwn();
      await deny({ actor: 'reviewer', action: 'detail' }, 403);
      await accept({ actor: 'otherReviewer', action: 'claim' }, 200);
    });

    it.each([
      ['a different reviewer', 'otherReviewer', false],
      ['a revoked holder', 'reviewer', true],
    ] as const)(
      'denies release_own by %s with no assignment change',
      async (_label, actor, revoke) => {
        await claim();
        if (revoke) await scenario.revokeHolder();
        const before = await scenario.reviewReadback();
        await deny({ actor, action: 'release_own' }, 403);
        expect(await scenario.reviewReadback()).toEqual(before);
      },
    );

    it('releases a still-current terminal readback without altering its rejection or signature', async () => {
      await claim();
      await accept({ actor: 'reviewer', action: 'decide', patch: { decision: 'reject' } }, 200);
      expect((await scenario.request()).state).toBe('rejected');
      expect((await scenario.reviewReadback()).decision).not.toBeNull();
      await accept({ actor: 'reviewer', action: 'detail' }, 200);
      await releaseOwn();
      await deny({ actor: 'reviewer', action: 'detail' }, 403);
      await deny({ actor: 'otherReviewer', action: 'claim' }, 409);
    });

    it('conflicts on changed evidence and returns no old case payload', async () => {
      await claim();
      await scenario.invalidateEvidence();
      const denied = await deny({ actor: 'reviewer', action: 'decide' }, 409);
      const problem: unknown = await denied.json();
      expect(problem).not.toHaveProperty('case');
      expect(problem).not.toHaveProperty('rationale');
    });

    it('records rejection once and denies a late decision', async () => {
      await claim();
      const before = await scenario.effects();
      await accept({ actor: 'reviewer', action: 'decide', patch: { decision: 'reject' } }, 200);
      expect((await scenario.request()).state).toBe('rejected');
      const after = await scenario.effects();
      expect(after.decisions).toBe(before.decisions + 1);
      expect(after.reviewSignatures).toBe(before.reviewSignatures + 1);
      expect(after.prescriptionSignatures).toBe(before.prescriptionSignatures);
      await denySign();
      await deny({ actor: 'reviewer', action: 'decide', patch: { decision: 'approve' } }, 409);
    });

    it.each(['released', 'revoked', 'changedEvidence', 'requestExpiry'] as const)(
      'denies separate prescriber signing without effects after approval: %s',
      async (reason) => {
        await claim(reason === 'requestExpiry' ? 30_000 : undefined);
        await accept({ actor: 'reviewer', action: 'decide', patch: { decision: 'approve' } }, 200);
        expect((await scenario.reviewReadback()).laneState).toBe('approved');
        if (reason === 'released') await releaseOwn();
        if (reason === 'revoked') await scenario.revokeHolder();
        if (reason === 'changedEvidence') await scenario.invalidateEvidence();
        if (reason === 'requestExpiry') await scenario.setActionClock('requestExpiry');
        await denySign(reason === 'changedEvidence' ? 409 : 403);
      },
    );

    it.each(['requestExpiry', 'assignmentExpiry'] as const)(
      'denies decision when the database clock reaches %s',
      async (boundary) => {
        await claim(boundary === 'requestExpiry' ? 30_000 : undefined);
        await accept({ actor: 'reviewer', action: 'detail' }, 200);
        const before = await scenario.reviewReadback();
        await scenario.setActionClock(boundary);
        const denied = await deny({ actor: 'reviewer', action: 'decide' }, 403);
        const problem = await denied.json();
        expect(problem).toMatchObject({ code: 'forbidden', status: 403 });
        expect(problem).not.toHaveProperty('case');
        expect(await scenario.reviewReadback()).toEqual(before);
        await denySign();
      },
    );

    it('keeps both deadlines on authorized replay and rejects a heartbeat transition', async () => {
      await scenario.prepare('N');
      const request = { actor: 'prescriber', action: 'request', key: 'original-request' } as const;
      await accept(request, 201);
      const originalRequest = await scenario.request();
      await accept(request, 201);
      expect(await scenario.request()).toEqual(originalRequest);
      const assignment = { actor: 'reviewer', action: 'claim', key: 'original-claim-key' } as const;
      await accept(assignment, 200);
      const originalAssignment = await scenario.reviewReadback();
      const committed = await scenario.effects();
      await accept(assignment, 200);
      expect(await scenario.reviewReadback()).toEqual(originalAssignment);
      expect(await scenario.effects()).toEqual(committed);
      await deny({ actor: 'reviewer', action: 'claim', patch: { action: 'heartbeat' } }, 400);
    });

    it('exercises native factor freshness independently of an otherwise current assignment', async () => {
      await claim();
      await scenario.setNativeFactorAge(300_000);
      await accept({ actor: 'reviewer', action: 'detail' }, 200);
      await scenario.setNativeFactorAge(301_000);
      await deny({ actor: 'reviewer', action: 'detail' }, 403);
    });
  }
});
