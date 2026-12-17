import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  checkFeature012WireSchema,
  feature012RequestSchemas as requests,
  feature012ResponseSchemas as responses,
  type Feature012AssignmentRequest,
  type Feature012DecisionRequest,
  type Feature012DecisionResult,
  type Feature012EmergencyOverrideRequest,
  type Feature012OverrideResult,
  type Feature012SignRequest,
} from '@shifaa/contracts/feature-012';
import { describe, expect, it } from 'vitest';

const vectorBytes = readFileSync(
  new URL(
    '../../../specs/012-prescription-safety-governed-overrides/evidence/implementation/t003-candidate/vectors.json',
    import.meta.url,
  ),
);
const vectorsDigest = '9df5225f65b67747e32d86b1ab2f6df186a7c21f0d80c063ddaa08244ae6671b';
const vectors = JSON.parse(vectorBytes.toString('utf8')) as {
  controls: {
    E: {
      fields: Pick<
        Feature012EmergencyOverrideRequest,
        'rationale' | 'alternativesConsidered' | 'monitoringPlan' | 'expiresAt'
      >;
    };
  };
};

// Wire shape only. No isolated T003 evaluator call, actor, grant, or clinical input.
const wireRequest: Feature012EmergencyOverrideRequest = {
  ...vectors.controls.E.fields,
  context: 'E',
  emergency: true,
  syntheticPathwayConfirmation: true,
  evidenceRevision: 'a'.repeat(64),
};

describe('T045 authoring: generated emergency carriers (not installed HTTP)', () => {
  it('binds the approved E fields to the emergency branch and no other request context', () => {
    expect(createHash('sha256').update(vectorBytes).digest('hex')).toBe(vectorsDigest);
    expect(checkFeature012WireSchema(requests.requestContraindicatedOverride, wireRequest)).toBe(
      true,
    );
    for (const patch of [
      { context: 'N' },
      { emergency: false },
      { syntheticPathwayConfirmation: false },
      { alternativesConsidered: [] },
      { virtualWindowEndsAt: wireRequest.expiresAt },
      { clockVersion: 1 },
    ]) {
      expect(
        checkFeature012WireSchema(requests.requestContraindicatedOverride, {
          ...wireRequest,
          ...patch,
        }),
      ).toBe(false);
    }
  });

  it.each([
    'rationale',
    'alternativesConsidered',
    'monitoringPlan',
    'expiresAt',
    'context',
    'emergency',
    'syntheticPathwayConfirmation',
    'evidenceRevision',
  ] as const)('does not admit an emergency override missing %s', (field) => {
    const partial: Partial<Feature012EmergencyOverrideRequest> = { ...wireRequest };
    delete partial[field];
    expect(checkFeature012WireSchema(requests.requestContraindicatedOverride, partial)).toBe(false);
  });

  it.each(['second_physician', 'pharmacist'] as const)(
    'limits %s to an explicit decision, never activation time or delivery',
    (lane) => {
      const body: Feature012DecisionRequest = {
        lane,
        decision: 'approve',
        comment: 'synthetic',
        requestVersion: 3,
        assignmentVersion: 2,
        rosterRevision: 1,
        evidenceRevision: wireRequest.evidenceRevision,
        simulationConfirmation: true,
      };
      expect(checkFeature012WireSchema(requests.decideOverride, body)).toBe(true);
      for (const patch of [
        { decision: 'activate' },
        { decision: 'delivered' },
        { decision: 'sign' },
        { virtualWindowStartedAt: wireRequest.expiresAt },
        { clockVersion: 1 },
        { simulationConfirmation: false },
      ]) {
        expect(checkFeature012WireSchema(requests.decideOverride, { ...body, ...patch })).toBe(
          false,
        );
      }
    },
  );
});

type Lane = Feature012DecisionRequest['lane'];
type Actor = Lane | 'attending' | 'attendingAlias' | 'pharmacistAlias' | 'physicianAlias';
type Mutation = Readonly<{ actor: Actor; key: string; ref: string }> &
  (
    | { operation: 'requestContraindicatedOverride'; body: Feature012EmergencyOverrideRequest }
    | {
        operation: 'transitionOverrideReviewAssignment';
        body: Feature012AssignmentRequest;
        version: number;
      }
    | { operation: 'decideOverride'; body: Feature012DecisionRequest; version: number }
    | { operation: 'signPrescription'; body: Feature012SignRequest; version: number }
  );
type ResponseRecord = {
  status: number;
  headers: Record<string, string>;
  body: unknown;
  bodySha256: string;
};
type StoredWindow = { startedAt: number; endsAt: number; version: number };
type Readback = {
  prescriptionVersion: number;
  prescriptionStatus: string;
  request: {
    ref: string;
    version: number;
    state: Feature012OverrideResult['state'];
    evidenceRevision: string;
    expiresAt: string;
  } | null;
  lanes: { lane: Lane; assignmentVersion: number; decisionState: string }[];
  obligations: {
    ref: string;
    requestRef: string;
    outcome: 'pending' | 'reviewed' | 'blocked_unreviewed';
    reviewedDecisionRef: string | null;
    window: StoredWindow | null;
  }[];
  decisionRefs: string[];
  signedRevisionDigests: string[];
  audit: string[];
  outbox: string[];
  receipts: string[];
  completedKeys: string[];
};
type Fault =
  | 'lane'
  | 'obligation'
  | 'window'
  | 'decision'
  | 'signature'
  | 'audit'
  | 'outbox'
  | 'canonical-response'
  | 'idempotency';
type Change =
  | 'request-expired'
  | 'cancelled'
  | 'evidence-changed'
  | 'physician-revoked'
  | 'physician-released';

// T048/T053 bind this port to three actual current synthetic people, with
// non-owner API calls and a separate committed SQL readback, not a mock.
// Clock/fault controls are harness capabilities and never API request fields.
type Installed = {
  issueRef: string;
  prescriptionRef: string;
  rosterRevision: number;
  requestBody: Feature012EmergencyOverrideRequest;
  people: Record<Actor, string>;
  invoke(command: Mutation): Promise<ResponseRecord>;
  readback(): Promise<Readback>;
  setVirtualNow(instant: number): Promise<void>;
  change(change: Change): Promise<void>;
  deliver(event: 'failed' | 'retried' | 'acknowledged'): Promise<void>;
  discoverPharmacist(): Promise<readonly string[]>;
  faultNextWrite(fault: Fault): Promise<void>;
  observedFault(): Promise<Fault | null>;
};

function request(site: Installed): Mutation {
  return {
    operation: 'requestContraindicatedOverride',
    ref: site.issueRef,
    actor: 'attending',
    key: randomUUID(),
    body: site.requestBody,
  };
}

async function review(
  site: Installed,
  lane: Lane,
  action: 'claim' | 'approve' | 'reject',
  actor: Actor = lane,
): Promise<Mutation> {
  const { request: current, lanes } = await site.readback();
  const target = lanes.find((entry) => entry.lane === lane);
  if (!current || !target) throw new Error('Expected an installed request with both lanes');
  const binding = {
    lane,
    requestVersion: current.version,
    assignmentVersion: target.assignmentVersion,
    rosterRevision: site.rosterRevision,
    evidenceRevision: current.evidenceRevision,
  };
  const command = { ref: current.ref, actor, version: current.version, key: randomUUID() };
  return action === 'claim'
    ? { ...command, operation: 'transitionOverrideReviewAssignment', body: { ...binding, action } }
    : {
        ...command,
        operation: 'decideOverride',
        body: { ...binding, decision: action, comment: 'synthetic', simulationConfirmation: true },
      };
}

async function sign(site: Installed): Promise<Mutation> {
  const snapshot = await site.readback();
  return {
    actor: 'attending',
    operation: 'signPrescription',
    ref: site.prescriptionRef,
    key: randomUUID(),
    version: snapshot.prescriptionVersion,
    body: {
      evidenceRevision: site.requestBody.evidenceRevision,
      signatureConfirmation: true,
      simulationConfirmation: true,
    },
  };
}

async function accept(site: Installed, command: Mutation) {
  const before = await site.readback();
  const response = await site.invoke(command);
  expect(response.status).toBe(command.operation === 'requestContraindicatedOverride' ? 201 : 200);
  expect(response.headers['cache-control']).toBe('private, no-store');
  expect(checkFeature012WireSchema(responses[command.operation], response.body)).toBe(true);
  const after = await site.readback();
  for (const field of ['audit', 'outbox', 'receipts', 'completedKeys'] as const) {
    expect(after[field]).toEqual(expect.arrayContaining(before[field]));
    expect(after[field].length).toBeGreaterThan(before[field].length);
    expect(new Set(after[field]).size).toBe(after[field].length);
  }
  expect(after.receipts).toHaveLength(before.receipts.length + 1);
  expect(after.completedKeys).toHaveLength(before.completedKeys.length + 1);
  if (command.operation === 'signPrescription') {
    expect(after.prescriptionStatus).toBe('signed');
    expect(after.signedRevisionDigests).toHaveLength(before.signedRevisionDigests.length + 1);
  } else {
    expect(after.signedRevisionDigests).toEqual(before.signedRevisionDigests);
  }
  return { response, after };
}

async function deny(site: Installed, command: Mutation, statuses: readonly number[] = [403, 409]) {
  const before = await site.readback();
  const response = await site.invoke(command);
  expect(statuses).toContain(response.status);
  expect(response.headers['content-type']).toContain('application/problem+json');
  expect(response.headers['cache-control']).toBe('private, no-store');
  expect(response.body).not.toHaveProperty('signedRevisionRef');
  expect(response.body).not.toHaveProperty('receipt');
  expect(await site.readback()).toEqual(before);
}

async function openEmergency(site: Installed) {
  const { attending, pharmacist, second_physician: physician } = site.people;
  expect(new Set([attending, pharmacist, physician]).size).toBe(3);
  expect(site.requestBody).toMatchObject({
    context: 'E',
    emergency: true,
    syntheticPathwayConfirmation: true,
  });
  expect(checkFeature012WireSchema(requests.requestContraindicatedOverride, site.requestBody)).toBe(
    true,
  );
  const { response, after } = await accept(site, request(site));
  const opened = response.body as Feature012OverrideResult;
  expect(opened).toMatchObject({
    pathway: 'emergency',
    state: 'live',
    evidenceRevision: site.requestBody.evidenceRevision,
  });
  expect(opened.lanes.map((lane) => lane.lane).sort()).toEqual(['pharmacist', 'second_physician']);
  expect(after.request).toMatchObject({
    ref: opened.overrideRef,
    version: opened.requestVersion,
    state: 'live',
    evidenceRevision: opened.evidenceRevision,
  });
  expect(after.lanes).toHaveLength(2);
  for (const lane of ['pharmacist', 'second_physician']) {
    const pending = { lane, assignmentVersion: 1, decisionState: 'pending' };
    expect(opened.lanes).toContainEqual(pending);
    expect(after.lanes).toContainEqual(pending);
  }
  expect(opened.pharmacistObligationRef).toBeTruthy();
  expect(after.obligations).toEqual([
    {
      ref: opened.pharmacistObligationRef,
      requestRef: opened.overrideRef,
      outcome: 'pending',
      reviewedDecisionRef: null,
      window: null,
    },
  ]);
  expect(after.decisionRefs).toEqual([]);
  expect(after.signedRevisionDigests).toEqual([]);
  return opened;
}

async function activate(site: Installed) {
  await accept(site, await review(site, 'second_physician', 'claim'));
  const command = await review(site, 'second_physician', 'approve');
  const { response, after } = await accept(site, command);
  const decision = response.body as Feature012DecisionResult;
  const clock = after.obligations[0]?.window;
  if (!clock)
    throw new Error('The first independent physician approval must persist the virtual clock');
  expect(clock.endsAt - clock.startedAt).toBe(60_000);
  expect(clock.version).toBeGreaterThan(0);
  expect(decision).toMatchObject({
    lane: 'second_physician',
    decision: 'approve',
    clockVersion: clock.version,
  });
  expect(Date.parse(decision.virtualWindowStartedAt ?? '')).toBe(clock.startedAt);
  expect(Date.parse(decision.virtualWindowEndsAt ?? '')).toBe(clock.endsAt);
  expect(after.decisionRefs).toContain(decision.decisionRef);
  expect(after.signedRevisionDigests).toEqual([]);
  return { clock, command, response, after };
}

export function registerInstalledEmergencyCases(prepare: () => Promise<Installed>) {
  describe.sequential('T048/T053 admitted synthetic emergency routes', () => {
    it('creates one immediate obligation and replays the original activation without resetting the clock', async () => {
      const site = await prepare();
      await openEmergency(site);
      const { clock, command, response, after } = await activate(site);
      await site.setVirtualNow(clock.endsAt - 1);
      const replay = await site.invoke(command);
      expect(replay.status).toBe(response.status);
      expect(response.bodySha256).toMatch(/^[a-f0-9]{64}$/);
      expect(replay.bodySha256).toBe(response.bodySha256);
      expect(response.headers['etag']).toBeTruthy();
      expect(replay.headers['etag']).toBe(response.headers['etag']);
      expect(await site.readback()).toEqual(after);
      await deny(site, await review(site, 'second_physician', 'approve'));
      await accept(site, await sign(site));
      await deny(site, await sign(site));
      expect((await site.readback()).obligations).toEqual(after.obligations);
    });

    it('emergency-unstarted-boundary: early pharmacist approval cannot substitute for a physician', async () => {
      const site = await prepare();
      await openEmergency(site);
      await accept(site, await review(site, 'pharmacist', 'claim'));
      const { after } = await accept(site, await review(site, 'pharmacist', 'approve'));
      expect(after.obligations[0]).toMatchObject({ outcome: 'reviewed', window: null });
      await deny(site, await sign(site));
      const { clock } = await activate(site);
      await site.setVirtualNow(clock.endsAt);
      await accept(site, await sign(site));
      expect((await site.readback()).obligations[0]?.window).toEqual(clock);
    });

    it.each(['pharmacist', 'second_physician'] as const)(
      'blocks early %s rejection without starting the clock or reopening',
      async (lane) => {
        const site = await prepare();
        await openEmergency(site);
        const other = lane === 'pharmacist' ? 'second_physician' : 'pharmacist';
        await accept(site, await review(site, lane, 'claim'));
        await accept(site, await review(site, other, 'claim'));
        const { after } = await accept(site, await review(site, lane, 'reject'));
        expect(after.request?.state).toBe('rejected');
        expect(after.obligations[0]?.outcome).toBe(
          lane === 'pharmacist' ? 'reviewed' : 'blocked_unreviewed',
        );
        expect(after.obligations[0]?.window).toBeNull();
        await deny(site, await review(site, other, 'approve'));
        await deny(site, await sign(site));
      },
    );

    it('rejects stale cross-lane versions without invalidating the first approved evidence', async () => {
      const site = await prepare();
      await openEmergency(site);
      await accept(site, await review(site, 'pharmacist', 'claim'));
      const stale = await review(site, 'pharmacist', 'approve');
      const { after, clock } = await activate(site);
      await deny(site, stale, [409]);
      const committed = await accept(site, await review(site, 'pharmacist', 'approve'));
      expect(committed.after.decisionRefs).toEqual(expect.arrayContaining(after.decisionRefs));
      expect(committed.after.obligations[0]?.window).toEqual(clock);
      await accept(site, await sign(site));
    });

    it.each([0, 1])(
      'emergency-late-review: a pending lane blocks sign at expiry + %i ms, then allows only a separate current gate',
      async (offset) => {
        const site = await prepare();
        await openEmergency(site);
        const { clock } = await activate(site);
        await site.setVirtualNow(clock.endsAt + offset);
        await deny(site, await sign(site));
        await accept(site, await review(site, 'pharmacist', 'claim'));
        const { response, after } = await accept(site, await review(site, 'pharmacist', 'approve'));
        expect(after.obligations[0]).toMatchObject({
          outcome: 'reviewed',
          reviewedDecisionRef: (response.body as Feature012DecisionResult).decisionRef,
          window: clock,
        });
        await accept(site, await sign(site));
        expect((await site.readback()).obligations[0]?.window).toEqual(clock);
      },
    );

    it.each(['approve', 'reject'] as const)(
      'emergency-delivery-history: delivery cannot replace a late %s or erase a signature',
      async (decision) => {
        const site = await prepare();
        const opened = await openEmergency(site);
        const unstarted = await site.readback();
        await site.deliver('failed');
        expect(await site.discoverPharmacist()).toContain(opened.overrideRef);
        expect((await site.readback()).obligations).toEqual(unstarted.obligations);
        await deny(site, await sign(site));
        const { clock } = await activate(site);
        const { after } = await accept(site, await sign(site));
        for (const event of ['retried', 'acknowledged'] as const) {
          await site.deliver(event);
          expect(await site.discoverPharmacist()).toContain(opened.overrideRef);
          const latest = await site.readback();
          expect(latest.obligations).toEqual(after.obligations);
          expect(latest.lanes).toEqual(after.lanes);
          expect(latest.decisionRefs).toEqual(after.decisionRefs);
          expect(latest.signedRevisionDigests).toEqual(after.signedRevisionDigests);
        }
        await site.setVirtualNow(clock.endsAt);
        await accept(site, await review(site, 'pharmacist', 'claim'));
        const reviewed = await accept(site, await review(site, 'pharmacist', decision));
        expect(reviewed.after.prescriptionStatus).toBe('signed');
        if (decision === 'reject') expect(reviewed.after.request?.state).toBe('rejected');
        expect(reviewed.after.obligations[0]).toMatchObject({ outcome: 'reviewed', window: clock });
        expect(reviewed.after.signedRevisionDigests).toEqual(after.signedRevisionDigests);
        await deny(site, await sign(site));
      },
    );

    it.each(['request-expired', 'cancelled', 'evidence-changed'] as const)(
      'preserves blocked unreviewed history and rejects late claims/decisions when %s',
      async (change) => {
        const site = await prepare();
        await openEmergency(site);
        const { clock } = await activate(site);
        await accept(site, await review(site, 'pharmacist', 'claim'));
        await site.change(change);
        await deny(site, await review(site, 'pharmacist', 'approve'));
        await deny(site, await review(site, 'pharmacist', 'claim'));
        await deny(site, await sign(site));
        expect((await site.readback()).obligations[0]).toMatchObject({
          outcome: 'blocked_unreviewed',
          window: clock,
        });
      },
    );

    it.each(['physician-revoked', 'physician-released'] as const)(
      'requires current activation proof after %s',
      async (change) => {
        const site = await prepare();
        await openEmergency(site);
        const { after } = await activate(site);
        await site.change(change);
        await deny(site, await sign(site));
        expect((await site.readback()).decisionRefs).toEqual(after.decisionRefs);
      },
    );

    it.each([
      ['attendingAlias', 'attending', 'second_physician'],
      ['attendingAlias', 'attending', 'pharmacist'],
      ['pharmacistAlias', 'pharmacist', 'second_physician'],
      ['physicianAlias', 'second_physician', 'pharmacist'],
    ] as const)('refuses %s belonging to %s for %s', async (alias, owner, lane) => {
      const site = await prepare();
      await openEmergency(site);
      if (owner !== 'attending') await accept(site, await review(site, owner, 'claim'));
      expect(site.people[alias]).toBe(site.people[owner]);
      await deny(site, await review(site, lane, 'claim', alias), [403]);
    });

    const shared = ['audit', 'outbox', 'canonical-response', 'idempotency'] as const;
    const faults = [
      ...(['lane', 'obligation', ...shared] as const).map((fault) => ({ step: 'request', fault })),
      ...(['decision', 'window', ...shared] as const).map((fault) => ({
        step: 'activation',
        fault,
      })),
      ...(['signature', ...shared] as const).map((fault) => ({ step: 'sign', fault })),
    ];
    it.each(faults)(
      'rolls back every effect on $step / $fault failure and retries only once',
      async ({ step, fault }) => {
        const site = await prepare();
        let command = request(site);
        if (step !== 'request') {
          await openEmergency(site);
          if (step === 'activation') {
            await accept(site, await review(site, 'second_physician', 'claim'));
            command = await review(site, 'second_physician', 'approve');
          } else {
            await activate(site);
            command = await sign(site);
          }
        }
        await site.faultNextWrite(fault);
        await deny(site, command, [503]);
        expect(await site.observedFault()).toBe(fault);
        const { after, response } = await accept(site, command);
        const replay = await site.invoke(command);
        expect(replay.status).toBe(response.status);
        expect(response.bodySha256).toMatch(/^[a-f0-9]{64}$/);
        expect(replay.bodySha256).toBe(response.bodySha256);
        expect(await site.readback()).toEqual(after);
      },
    );
  });
}
