import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  evaluateEmergencyPolicy,
  firstEmergencyClockOnApproval,
  type EmergencyState,
} from './emergency-policy.js';
import {
  evaluateAssignmentTransition,
  evaluateReviewDecision,
  type ReviewState,
} from './review-policy.js';

type Lane = 'pending' | 'approved' | 'rejected';
type Window = 'active' | 'expired';
type Request = 'live' | 'terminal-invalid';
type Priority = '1' | '2a' | '2b' | '3' | '4' | '5' | '6' | '7';

const { emergencyAxes } = JSON.parse(
  readFileSync(
    new URL(
      '../../../../specs/012-prescription-safety-governed-overrides/test-preparation/later-journeys.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  emergencyAxes: {
    window: Window[];
    request: Request[];
    pharmacist: Lane[];
    secondPhysician: Lane[];
    signing: ('not committed' | 'committed')[];
    cardinality: number;
  };
};

// Independent spec Q2 first-match oracle. Rows are pharmacist decisions;
// columns are second-physician decisions. The two entries are active, expired.
const liveRows = {
  pending: { pending: ['3', '3'], approved: ['4', '6'], rejected: ['2b', '2b'] },
  approved: { pending: ['3', '3'], approved: ['5', '7'], rejected: ['2b', '2b'] },
  rejected: { pending: ['2a', '2a'], approved: ['2a', '2a'], rejected: ['2a', '2a'] },
} as const satisfies Record<Lane, Record<Lane, readonly [Priority, Priority]>>;

function timingCases() {
  const rows = [];
  for (const window of emergencyAxes.window) {
    for (const request of emergencyAxes.request) {
      for (const pharmacist of emergencyAxes.pharmacist) {
        for (const secondPhysician of emergencyAxes.secondPhysician) {
          const priority =
            request === 'terminal-invalid'
              ? '1'
              : liveRows[pharmacist][secondPhysician][window === 'active' ? 0 : 1];
          for (const signing of emergencyAxes.signing) {
            rows.push({
              id: 'emergency-table-' + String(rows.length + 1).padStart(2, '0'),
              window,
              request,
              pharmacist,
              secondPhysician,
              signed: signing === 'committed',
              priority,
            });
          }
        }
      }
    }
  }
  return rows;
}

const matrix = timingCases();
const start = Date.parse('2030-01-01T00:00:00Z');
const end = start + 60_000;
const requestExpiry = start + 180_000;
const clock = { version: 1, startedAt: start, endsAt: end } as const;
const attending = 'SYNTHETIC_PRESCRIBER_PERSON';
const physician = 'SYNTHETIC_SECOND_PHYSICIAN_PERSON';
const pharmacistPerson = 'SYNTHETIC_PHARMACIST_PERSON';

describe('T045 authoring: Q2 oracle and existing lane guards (not emergency execution)', () => {
  it('covers every catalog tuple once with the signed column independent of priority', () => {
    const tuples = matrix.map(({ window, request, pharmacist, secondPhysician, signed }) =>
      [window, request, pharmacist, secondPhysician, signed].join(':'),
    );
    expect(emergencyAxes.cardinality).toBe(72);
    expect(matrix).toHaveLength(72);
    expect(new Set(tuples).size).toBe(72);
    for (const signed of [false, true]) {
      const column = matrix.filter((row) => row.signed === signed);
      const byPriority = Object.groupBy(column, (row) => row.priority);
      expect(
        Object.fromEntries(Object.entries(byPriority).map(([key, rows]) => [key, rows?.length])),
      ).toEqual({
        '1': 18,
        '2a': 6,
        '2b': 4,
        '3': 4,
        '4': 1,
        '5': 1,
        '6': 1,
        '7': 1,
      });
    }
    expect(
      matrix
        .filter((row) => !row.signed && ['4', '5', '7'].includes(row.priority))
        .map((row) => row.id),
    ).toEqual(['emergency-table-03', 'emergency-table-09', 'emergency-table-45']);
  });

  const binding = {
    requestVersion: 3,
    assignmentVersion: 2,
    rosterRevision: 1,
    evidenceRevision: 'e1',
  };
  const leaseExpiry = end + 60_000;
  const assigned = {
    now: end,
    requestState: 'live',
    requestExpiresAt: requestExpiry,
    decisionState: 'pending',
    binding,
    evidence: { status: 'current', revision: 'e1' },
    requesterPersonId: attending,
    attendingPersonId: attending,
    otherLanePersonId: physician,
    reviewer: { accountId: 'pharmacist', personId: pharmacistPerson, authority: 'current' },
    holder: {
      status: 'held',
      accountId: 'pharmacist',
      personId: pharmacistPerson,
      assignmentRef: 'a1',
      leaseExpiresAt: leaseExpiry,
    },
  } as const satisfies ReviewState;

  it('emergency-late-review: a live current holder can decide at virtual-window expiry', () => {
    expect(evaluateReviewDecision(assigned, binding, 'a1', 'approve')).toEqual({
      kind: 'allowed',
      requestState: 'live',
      laneState: 'approved',
    });
  });

  // A held lease cannot outlast the request. A fresh claim isolates the shared
  // request-expiry guard without relying on an already expired assignment.
  it('emergency-late-review: request expiry at equality blocks an otherwise eligible fresh claim', () => {
    const unassigned = { ...assigned, holder: { status: 'unassigned' } } as const;
    expect(
      evaluateAssignmentTransition({ ...unassigned, now: requestExpiry - 1 }, binding, 'claim'),
    ).toEqual({
      kind: 'allowed',
      action: 'claim',
      assignee: { accountId: 'pharmacist', personId: pharmacistPerson },
    });
    expect(
      evaluateAssignmentTransition({ ...unassigned, now: requestExpiry }, binding, 'claim'),
    ).toEqual({ kind: 'denied' });
  });

  it('emergency-late-review: lease expiry at equality blocks a decision on a still-live request', () => {
    expect(
      evaluateReviewDecision({ ...assigned, now: leaseExpiry - 1 }, binding, 'a1', 'approve'),
    ).toEqual({ kind: 'allowed', requestState: 'live', laneState: 'approved' });
    expect(
      evaluateReviewDecision({ ...assigned, now: leaseExpiry }, binding, 'a1', 'approve'),
    ).toEqual({ kind: 'denied' });
  });

  it.each(['expired', 'cancelled', 'invalidated', 'rejected'] as const)(
    'rejects a late decision and a fresh claim on a %s request',
    (requestState) => {
      const terminal = { ...assigned, requestState };
      expect(evaluateReviewDecision(terminal, binding, 'a1', 'reject')).toEqual({ kind: 'denied' });
      expect(
        evaluateAssignmentTransition(
          { ...terminal, holder: { status: 'unassigned' } },
          binding,
          'claim',
        ),
      ).toEqual({ kind: 'denied' });
    },
  );

  it.each([attending, physician])(
    'rejects a second account of %s despite matching holder and CAS',
    (personId) => {
      const alias = { personId, accountId: 'alternate' };
      expect(
        evaluateReviewDecision(
          {
            ...assigned,
            reviewer: { ...assigned.reviewer, ...alias },
            holder: { ...assigned.holder, ...alias },
          },
          binding,
          'a1',
          'approve',
        ),
      ).toEqual({ kind: 'denied' });
    },
  );

  it('rejects stale aggregate CAS after another lane advances but the same evidence remains valid', () => {
    const newer = { ...binding, requestVersion: binding.requestVersion + 1 };
    const latest = { ...assigned, binding: newer };
    expect(evaluateReviewDecision(latest, binding, 'a1', 'approve')).toEqual({ kind: 'conflict' });
    expect(evaluateReviewDecision(latest, newer, 'a1', 'approve').kind).toBe('allowed');
  });
});

// Test-only observation port: T047 binds the real pure policy during collection.
// No medical rules, executable T003 fixture, or substitute policy live here.
type Facts = Readonly<{
  request: Request;
  pharmacist: Lane;
  secondPhysician: Lane;
  signed: boolean;
  attendingPerson: string;
  pharmacistPerson: string;
  physicianPerson: string;
  attendingCurrent: boolean;
  physicianCurrent: boolean;
  pharmacistCurrent: boolean;
  evidenceCurrent: boolean;
  obligation: 'pending' | 'reviewed' | 'missing' | 'blocked_unreviewed';
  requestExpiresAt: number;
  actionAt: number;
  virtualNow: number;
  clock: Readonly<{ version: number; startedAt: number; endsAt: number }> | null;
}>;

type Gate = Readonly<{
  maySignSeparately: boolean;
  mayReviewPharmacist: boolean;
  mayStartOnPhysicianApproval: boolean;
  window: Window | 'unstarted' | 'invalid';
}>;

const current: Facts = {
  request: 'live',
  pharmacist: 'pending',
  secondPhysician: 'approved',
  signed: false,
  attendingPerson: attending,
  pharmacistPerson,
  physicianPerson: physician,
  attendingCurrent: true,
  physicianCurrent: true,
  pharmacistCurrent: true,
  evidenceCurrent: true,
  obligation: 'pending',
  requestExpiresAt: requestExpiry,
  actionAt: start + 1,
  virtualNow: end - 1,
  clock,
};

const unstarted: Facts = {
  ...current,
  secondPhysician: 'pending',
  virtualNow: start,
  clock: null,
};

const activationDenials = [
  ['missing obligation', { obligation: 'missing' }],
  ['inconsistent pending lane', { obligation: 'reviewed' }],
  ['expired request', { actionAt: requestExpiry }],
  ['withdrawn attending authority', { attendingCurrent: false }],
  ['revoked second physician', { physicianCurrent: false }],
  ['changed evidence', { evidenceCurrent: false }],
  ['attending as second physician', { physicianPerson: attending }],
  ['same person in both lanes', { pharmacistPerson: physician }],
  ['attending as pharmacist', { pharmacistPerson: attending }],
] as const satisfies readonly (readonly [string, Partial<Facts>])[];

export function registerEmergencyPolicyCases(evaluate: (facts: Facts) => Gate) {
  describe('T047 emergency-table: real policy under otherwise current guards', () => {
    it.each(matrix)(
      '$id Q2-$priority $request / $window / $pharmacist / $secondPhysician / signed=$signed',
      (row) => {
        const facts: Facts = {
          ...current,
          request: row.request,
          pharmacist: row.pharmacist,
          secondPhysician: row.secondPhysician,
          signed: row.signed,
          obligation:
            row.pharmacist !== 'pending'
              ? 'reviewed'
              : row.request === 'live'
                ? 'pending'
                : 'blocked_unreviewed',
          virtualNow: row.window === 'active' ? end - 1 : end,
        };
        const before = structuredClone(facts);
        const gate = evaluate(facts);
        expect(gate.maySignSeparately).toBe(!row.signed && ['4', '5', '7'].includes(row.priority));
        expect(gate.mayReviewPharmacist).toBe(['4', '6'].includes(row.priority));
        expect(gate.mayStartOnPhysicianApproval).toBe(false);
        // Apply action precedence above. An asserted clock without an approved
        // second physician is not activation evidence, even in a rejection row.
        if (row.request === 'live' && row.secondPhysician !== 'approved') {
          expect(gate.window).toBe('invalid');
        }
        if (['4', '5', '6', '7'].includes(row.priority)) expect(gate.window).toBe(row.window);
        expect(facts).toEqual(before);
      },
    );

    it('emergency-unstarted-boundary: an eligible second approval may start the first window, not sign', () => {
      expect(evaluate({ ...unstarted })).toMatchObject({
        window: 'unstarted',
        maySignSeparately: false,
        mayReviewPharmacist: true,
        mayStartOnPhysicianApproval: true,
      });
    });

    it.each(activationDenials)('blocks first activation for %s', (_reason, patch) => {
      expect(evaluate({ ...unstarted, ...patch })).toMatchObject({
        maySignSeparately: false,
        mayStartOnPhysicianApproval: false,
      });
    });

    it.each([
      ['approved', 'pending', 'reviewed', true, false],
      ['rejected', 'pending', 'reviewed', false, false],
      ['pending', 'rejected', 'blocked_unreviewed', false, false],
    ] as const)(
      'emergency-unstarted-boundary: pharmacist %s / physician %s',
      (pharmacist, secondPhysician, obligation, startAllowed, reviewAllowed) => {
        const gate = evaluate({ ...unstarted, pharmacist, secondPhysician, obligation });
        expect(gate).toMatchObject({
          window: 'unstarted',
          maySignSeparately: false,
          mayReviewPharmacist: reviewAllowed,
          mayStartOnPhysicianApproval: startAllowed,
        });
      },
    );

    it.each([
      [start, true, 'active'],
      [end - 1, true, 'active'],
      [end, false, 'expired'],
      [end + 1, false, 'expired'],
    ] as const)(
      'emergency-unstarted-boundary: virtual instant %i does not change request expiry',
      (virtualNow, allowed, window) => {
        expect(evaluate({ ...current, virtualNow })).toMatchObject({
          window,
          maySignSeparately: allowed,
          mayReviewPharmacist: true,
          mayStartOnPhysicianApproval: false,
        });
      },
    );

    it.each([
      ['missing clock', { clock: null }],
      ['future start', { virtualNow: start - 1 }],
      ['invalid clock version', { clock: { ...clock, version: 0 } }],
      ['extended end', { clock: { ...clock, endsAt: end + 1 } }],
      ['shortened end', { clock: { ...clock, endsAt: end - 1 } }],
      ['unproven time', { virtualNow: Number.NaN }],
      ...activationDenials,
    ] as const)('denies sign for %s in an already decided physician lane', (_reason, patch) => {
      expect(evaluate({ ...current, ...patch })).toMatchObject({
        maySignSeparately: false,
        mayStartOnPhysicianApproval: false,
      });
    });

    it.each([
      [end, true, true, false],
      [end + 1, true, true, false],
      [end + 1, false, false, false],
      [end + 1, true, false, true],
    ] as const)(
      'emergency-late-review: at %i, pharmacist current=%s, eligible=%s, signed=%s',
      (virtualNow, pharmacistCurrent, eligible, signed) => {
        expect(
          evaluate({
            ...current,
            pharmacist: 'approved',
            obligation: 'reviewed',
            virtualNow,
            pharmacistCurrent,
            signed,
          }),
        ).toMatchObject({
          window: 'expired',
          maySignSeparately: eligible,
          mayStartOnPhysicianApproval: false,
          mayReviewPharmacist: false,
        });
      },
    );
  });
}

registerEmergencyPolicyCases(evaluateEmergencyPolicy);

describe('T047 unclaimed lanes', () => {
  const unclaimedPharmacist = { pharmacistPerson: null, pharmacistCurrent: false } as const;
  const unclaimedPhysician = { physicianPerson: null, physicianCurrent: false } as const;
  const noNewEffects = {
    maySignSeparately: false,
    mayReviewPharmacist: false,
    mayStartOnPhysicianApproval: false,
  };

  it('permits first approval and a separate active sign with a durable unclaimed pharmacist lane', () => {
    expect(evaluateEmergencyPolicy({ ...unstarted, ...unclaimedPharmacist })).toEqual({
      ...noNewEffects,
      window: 'unstarted',
      mayStartOnPhysicianApproval: true,
    });
    expect(evaluateEmergencyPolicy({ ...current, ...unclaimedPharmacist })).toEqual({
      ...noNewEffects,
      window: 'active',
      maySignSeparately: true,
    });
    expect(
      evaluateEmergencyPolicy({ ...current, ...unclaimedPharmacist, virtualNow: end }),
    ).toEqual({ ...noNewEffects, window: 'expired' });
  });

  it('allows only an actually held pharmacist lane to review before a physician claims', () => {
    expect(
      evaluateEmergencyPolicy({ ...unstarted, ...unclaimedPhysician, ...unclaimedPharmacist }),
    ).toEqual({ ...noNewEffects, window: 'unstarted' });
    expect(evaluateEmergencyPolicy({ ...unstarted, ...unclaimedPhysician })).toEqual({
      ...noNewEffects,
      window: 'unstarted',
      mayReviewPharmacist: true,
    });
  });

  it.each([
    [
      'a purportedly current physician with no bound holder',
      { ...unstarted, physicianPerson: null },
    ],
    [
      'a purportedly current pharmacist with no bound holder',
      { ...unstarted, pharmacistPerson: null },
    ],
    ['a physician approval with no bound person', { ...current, ...unclaimedPhysician }],
    [
      'a pharmacist approval with no bound person',
      {
        ...current,
        ...unclaimedPharmacist,
        pharmacist: 'approved',
        obligation: 'reviewed',
        virtualNow: end,
      },
    ],
    [
      'an unclaimed pharmacist lane with no durable obligation',
      { ...current, ...unclaimedPharmacist, obligation: 'missing' },
    ],
    [
      'a bound but no longer current pharmacist who is also the acting physician',
      { ...unstarted, pharmacistPerson: physician, pharmacistCurrent: false },
    ],
  ] as const satisfies readonly (readonly [string, EmergencyState])[])(
    'fails closed for %s',
    (_reason, state) => {
      expect(evaluateEmergencyPolicy(state)).toMatchObject(noNewEffects);
    },
  );
});

describe('T047 immutable first virtual clock candidate', () => {
  it('uses the explicit virtual instant, not action time, without modifying the source snapshot', () => {
    const state = Object.freeze({
      ...unstarted,
      actionAt: 100_000,
      requestExpiresAt: 120_000,
      virtualNow: 300_000,
    });
    const before = structuredClone(state);
    const approvalClock = firstEmergencyClockOnApproval(state);

    expect(approvalClock).toEqual({ version: 1, startedAt: 300_000, endsAt: 360_000 });
    expect(Object.isFrozen(approvalClock)).toBe(true);
    expect(state).toEqual(before);
  });

  it.each([
    ['a persisted clock on an approved physician lane', current],
    ['an asserted clock on a pending physician lane', { ...unstarted, clock }],
    ['a terminal request', { ...unstarted, request: 'terminal-invalid' }],
    ['a pharmacist rejection', { ...unstarted, pharmacist: 'rejected', obligation: 'reviewed' }],
    [
      'a physician rejection',
      { ...unstarted, secondPhysician: 'rejected', obligation: 'blocked_unreviewed' },
    ],
    ['an already committed signature', { ...unstarted, signed: true }],
    ['a missing durable obligation', { ...unstarted, obligation: 'missing' }],
    ['request expiry at equality', { ...unstarted, actionAt: requestExpiry }],
    ['NaN virtual time', { ...unstarted, virtualNow: Number.NaN }],
    ['infinite virtual time', { ...unstarted, virtualNow: Number.POSITIVE_INFINITY }],
    ['fractional virtual time', { ...unstarted, virtualNow: start + 0.5 }],
    [
      'an unsafe integer window end',
      { ...unstarted, virtualNow: Number.MAX_SAFE_INTEGER - 59_999 },
    ],
    [
      'an unclaimed physician lane',
      { ...unstarted, physicianPerson: null, physicianCurrent: false },
    ],
  ] as const satisfies readonly (readonly [string, EmergencyState])[])(
    'does not create another clock for %s',
    (_reason, state) => {
      expect(firstEmergencyClockOnApproval(state)).toBeNull();
    },
  );
});
