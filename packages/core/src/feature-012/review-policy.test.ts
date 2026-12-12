import { describe, expect, it } from 'vitest';
import {
  assignmentEffectiveDeadline,
  assignmentLeaseCeiling,
  evaluateAssignmentTransition,
  evaluateNormalRequest,
  evaluateReviewDecision,
  evaluateWarningAcknowledgement,
  normalApprovalCurrent,
  warningAcknowledgementCurrent,
} from './review-policy.js';

const now = Date.parse('2026-12-11T10:00:00.000Z');
const minute = 60_000;
const evidence = { status: 'current', revision: 'e1' } as const;
const caps = {
  claimedAt: now,
  requestExpiresAt: now + 10 * minute,
  designationExpiresAt: now + 20 * minute,
};
const requestInput = {
  context: 'N',
  rationale: 'Synthetic rationale',
  alternatives: ['Synthetic alternative'],
  monitoring: 'Synthetic monitoring',
  expiresAt: now + 8 * minute,
  evidenceRevision: 'e1',
} as const;
const firstRequest = { createdAt: now, evidence, history: { kind: 'first_request' } } as const;
const warningInput = {
  reason: 'synthetic-reason',
  justification: 'Synthetic justification',
  monitoring: 'Synthetic monitoring',
  evidenceRevision: 'e1',
};
const binding = {
  requestVersion: 4,
  assignmentVersion: 2,
  rosterRevision: 7,
  evidenceRevision: 'e1',
};
const live = {
  now,
  requestState: 'live',
  requestExpiresAt: caps.requestExpiresAt,
  decisionState: 'pending',
  binding,
  evidence,
  requesterPersonId: 'requester',
  attendingPersonId: 'attending',
  otherLanePersonId: 'physician',
  reviewer: { accountId: 'reviewer-account', personId: 'reviewer', authority: 'current' },
  holder: { status: 'unassigned' },
} as const;
const holder = {
  status: 'held',
  personId: 'reviewer',
  accountId: 'reviewer-account',
  assignmentRef: 'a1',
  leaseExpiresAt: now + minute,
} as const;

describe('P1 authoritative deadlines', () => {
  it.each([
    ['claim plus five minutes', {}, 5 * minute],
    ['request expiry', { requestExpiresAt: now + 4 * minute }, 4 * minute],
    ['designation end', { designationExpiresAt: now + 3 * minute }, 3 * minute],
    [
      'earliest of overlapping bounds',
      {
        requestExpiresAt: now + 4 * minute,
        designationExpiresAt: now + 2 * minute,
      },
      2 * minute,
    ],
  ] as const)('limits the immutable lease by %s', (_label, bounds, duration) => {
    expect(assignmentLeaseCeiling({ ...caps, ...bounds })).toBe(now + duration);
  });

  it.each([
    [undefined, 5],
    [2, 2],
    [5, 5],
    [7, 5],
  ])(
    'applies evidence cutoff %s against the same stored lease ceiling',
    (cutoffMinutes, effectiveMinutes) => {
      const leaseExpiresAt = assignmentLeaseCeiling(caps);
      const deadline =
        cutoffMinutes === undefined
          ? assignmentEffectiveDeadline({ leaseExpiresAt })
          : assignmentEffectiveDeadline({
              leaseExpiresAt,
              evidenceInvalidAt: now + cutoffMinutes * minute,
            });
      expect(deadline).toBe(now + effectiveMinutes * minute);
      expect(leaseExpiresAt).toBe(now + 5 * minute);
    },
  );

  it.each([8, 30])('keeps the explicitly selected %i minute request expiry', (minutes) => {
    const expiresAt = now + minutes * minute;
    const input = { ...requestInput, expiresAt };
    expect(evaluateNormalRequest(input, firstRequest)).toEqual({ kind: 'allowed', expiresAt });
  });

  it('accepts expiry at the earlier authoritative ceiling', () => {
    expect(
      evaluateNormalRequest(requestInput, {
        ...firstRequest,
        earlierBound: requestInput.expiresAt,
      }),
    ).toEqual({ kind: 'allowed', expiresAt: requestInput.expiresAt });
  });

  it.each([
    ['equality with creation', now, undefined],
    ['above thirty minutes', now + 30 * minute + 1, undefined],
    ['after an earlier applicable bound', now + 8 * minute, now + 8 * minute - 1],
    ['missing explicit expiry', undefined, undefined],
  ] as const)('denies request expiry %s', (_label, expiresAt, earlierBound) => {
    const context = earlierBound === undefined ? firstRequest : { ...firstRequest, earlierBound };
    expect(evaluateNormalRequest({ ...requestInput, expiresAt }, context)).toEqual({
      kind: 'invalid_input',
    });
  });

  it.each([
    ['request', { requestExpiresAt: now }],
    ['assignment lease', { holder: { ...holder, leaseExpiresAt: now } }],
    ['earlier evidence cutoff', { holder: { ...holder, evidenceInvalidAt: now } }],
  ] as const)('denies a decision exactly at %s expiry', (_label, state) => {
    expect(evaluateReviewDecision({ ...live, holder, ...state }, binding, 'a1', 'approve')).toEqual(
      {
        kind: 'denied',
      },
    );
  });

  it('allows a current holder one millisecond before the deadline', () => {
    const state = { ...live, holder: { ...holder, evidenceInvalidAt: now + 1 } };
    expect(evaluateReviewDecision(state, binding, 'a1', 'approve')).toEqual({
      kind: 'allowed',
      laneState: 'approved',
      requestState: 'live',
    });
  });
});

describe('approved W-M, W-NA and N review inputs', () => {
  it.each(['reason', 'justification', 'monitoring'] as const)('requires W-M %s', (field) => {
    expect(
      evaluateWarningAcknowledgement('W-M', { ...warningInput, [field]: '' }, evidence),
    ).toEqual({
      kind: 'invalid_input',
    });
  });

  it.each(['reason', 'justification'] as const)('requires W-NA %s', (field) => {
    expect(
      evaluateWarningAcknowledgement('W-NA', { ...warningInput, [field]: '' }, evidence),
    ).toEqual({
      kind: 'invalid_input',
    });
  });

  it('accepts a W-NA acknowledgement without invented monitoring and denies the same input for W-M', () => {
    const { monitoring: _, ...withoutMonitoring } = warningInput;
    expect(evaluateWarningAcknowledgement('W-NA', withoutMonitoring, evidence)).toEqual({
      kind: 'allowed',
    });
    expect(evaluateWarningAcknowledgement('W-M', withoutMonitoring, evidence)).toEqual({
      kind: 'invalid_input',
    });
  });

  it('denies using warning acknowledgement in the bound contraindicated context', () => {
    expect(evaluateWarningAcknowledgement('N', warningInput, evidence)).toEqual({ kind: 'denied' });
  });

  it.each([{ rationale: '' }, { alternatives: [] }, { alternatives: [' '] }, { monitoring: '' }])(
    'requires complete rationale, alternatives, and monitoring for N (%j)',
    (missing) => {
      expect(evaluateNormalRequest({ ...requestInput, ...missing }, firstRequest)).toEqual({
        kind: 'invalid_input',
      });
    },
  );

  it('requires a fresh request linked to the server-resolved terminal request using corrected evidence', () => {
    const history = { kind: 'terminal_request', ref: 'previous', evidenceRevision: 'e1' } as const;
    const input = { ...requestInput, predecessorRef: history.ref };
    expect(evaluateNormalRequest(input, { ...firstRequest, history })).toEqual({
      kind: 'denied',
    });
    const corrected = { ...requestInput, evidenceRevision: 'e2' };
    const context = {
      ...firstRequest,
      history,
      evidence: { status: 'current', revision: 'e2' },
    } as const;
    expect(evaluateNormalRequest(corrected, context)).toEqual({ kind: 'denied' });
    expect(evaluateNormalRequest({ ...corrected, predecessorRef: 'other' }, context)).toEqual({
      kind: 'denied',
    });
    expect(evaluateNormalRequest({ ...corrected, predecessorRef: history.ref }, context)).toEqual({
      kind: 'allowed',
      expiresAt: requestInput.expiresAt,
    });
  });

  it('rejects a caller-selected predecessor for a first request and denies unavailable history', () => {
    expect(
      evaluateNormalRequest({ ...requestInput, predecessorRef: 'other' }, firstRequest),
    ).toEqual({
      kind: 'denied',
    });
    expect(
      evaluateNormalRequest(requestInput, { ...firstRequest, history: { kind: 'unavailable' } }),
    ).toEqual({ kind: 'unavailable' });
  });

  it('preserves the historical acknowledgement when its evidence changes', () => {
    expect(warningAcknowledgementCurrent('e1', evidence)).toBe(true);
    expect(warningAcknowledgementCurrent('e1', { status: 'current', revision: 'e2' })).toBe(false);
  });
});

describe('current independence, CAS and reliance', () => {
  it.each(['requester', 'attending', 'physician'])(
    'denies %s acting through a second account',
    (personId) => {
      const state = { ...live, reviewer: { ...live.reviewer, personId } };
      expect(evaluateAssignmentTransition(state, binding, 'claim')).toEqual({ kind: 'denied' });
      expect(
        evaluateReviewDecision(
          { ...state, holder: { ...holder, personId } },
          binding,
          'a1',
          'approve',
        ),
      ).toEqual({ kind: 'denied' });
    },
  );

  it.each(['requestVersion', 'assignmentVersion', 'rosterRevision'] as const)(
    'conflicts on a stale %s even when evidence is unchanged',
    (key) => {
      expect(
        evaluateAssignmentTransition(live, { ...binding, [key]: binding[key] - 1 }, 'claim'),
      ).toEqual({ kind: 'conflict' });
    },
  );

  it('returns conflict with no old binding for stale evidence', () => {
    expect(
      evaluateReviewDecision(
        { ...live, holder },
        { ...binding, evidenceRevision: 'old' },
        'a1',
        'approve',
      ),
    ).toEqual({ kind: 'conflict' });
  });

  it.each(['unknown', 'stale', 'invalid', 'unavailable'] as const)(
    'denies protection relying on %s evidence',
    (status) => {
      const state = { ...live, holder, evidence: { status } };
      const kind = status === 'unavailable' ? 'unavailable' : 'denied';
      expect(evaluateReviewDecision(state, binding, 'a1', 'approve')).toEqual({ kind });
      expect(
        normalApprovalCurrent(
          { ...state, decisionState: 'approved' },
          { evidenceRevision: 'e1', assignmentRef: 'a1', relianceDigest: 'bound' },
          'bound',
        ),
      ).toBe(false);
    },
  );

  it('denies a fabricated assignment and a second account substituting for the holder', () => {
    expect(evaluateReviewDecision({ ...live, holder }, binding, 'fabricated', 'approve')).toEqual({
      kind: 'denied',
    });
    const state = { ...live, holder: { ...holder, accountId: 'different-account' } };
    expect(evaluateAssignmentTransition(state, binding, 'release_own')).toEqual({ kind: 'denied' });
  });

  it('permits a claim for the verified reviewer and no caller-selected assignee', () => {
    expect(evaluateAssignmentTransition(live, binding, 'claim')).toEqual({
      kind: 'allowed',
      action: 'claim',
      assignee: { personId: 'reviewer', accountId: 'reviewer-account' },
    });
  });

  it('protects a valid holder and permits takeover only with established invalidity', () => {
    const contender = {
      ...live,
      reviewer: { personId: 'contender', accountId: 'contender-account', authority: 'current' },
    } as const;
    const beforeCutoff = { ...contender, holder: { ...holder, evidenceInvalidAt: now + 1 } };
    expect(evaluateAssignmentTransition(beforeCutoff, binding, 'takeover_invalid')).toEqual({
      kind: 'denied',
    });
    expect(evaluateAssignmentTransition(contender, binding, 'takeover_invalid')).toEqual({
      kind: 'denied',
    });
    const atCutoff = { ...beforeCutoff, now: now + 1 };
    expect(evaluateAssignmentTransition(atCutoff, binding, 'takeover_invalid')).toEqual({
      kind: 'allowed',
      action: 'takeover_invalid',
      assignee: { personId: 'contender', accountId: 'contender-account' },
    });
    expect(
      evaluateAssignmentTransition(
        { ...contender, holder: { status: 'unknown' } },
        binding,
        'takeover_invalid',
      ),
    ).toEqual({ kind: 'unavailable' });
  });

  it('permits claim only when there is no valid holder and currentness is known', () => {
    expect(evaluateAssignmentTransition({ ...live, holder }, binding, 'claim')).toEqual({
      kind: 'denied',
    });
    expect(
      evaluateAssignmentTransition({ ...live, holder: { status: 'invalid' } }, binding, 'claim'),
    ).toMatchObject({ kind: 'allowed', action: 'claim' });
    expect(
      evaluateAssignmentTransition({ ...live, holder: { status: 'unknown' } }, binding, 'claim'),
    ).toEqual({ kind: 'unavailable' });
  });

  it.each(['heartbeat', 'renew', 'replay'] as const)(
    'rejects the %s assignment action',
    (action) => {
      expect(evaluateAssignmentTransition({ ...live, holder }, binding, action)).toEqual({
        kind: 'invalid_input',
      });
    },
  );

  it('permits own release after a terminal decision while the holder still has authority', () => {
    const rejected = {
      ...live,
      holder,
      requestState: 'rejected',
      decisionState: 'rejected',
    } as const;
    expect(evaluateAssignmentTransition(rejected, binding, 'release_own')).toEqual({
      kind: 'allowed',
      action: 'release_own',
    });
    expect(
      evaluateAssignmentTransition(
        { ...rejected, reviewer: { ...rejected.reviewer, authority: 'revoked' } },
        binding,
        'release_own',
      ),
    ).toEqual({ kind: 'denied' });
  });

  it('makes rejection terminal and denies late decisions or reliance for signing', () => {
    expect(evaluateReviewDecision({ ...live, holder }, binding, 'a1', 'reject')).toEqual({
      kind: 'allowed',
      laneState: 'rejected',
      requestState: 'rejected',
    });
    const rejected = {
      ...live,
      holder,
      requestState: 'rejected',
      decisionState: 'rejected',
    } as const;
    expect(evaluateReviewDecision(rejected, binding, 'a1', 'approve')).toEqual({ kind: 'denied' });
    expect(
      normalApprovalCurrent(
        rejected,
        { evidenceRevision: 'e1', assignmentRef: 'a1', relianceDigest: 'bound' },
        'bound',
      ),
    ).toBe(false);
  });

  it('preserves unchanged approval across aggregate CAS changes and ends reliance on release or revocation', () => {
    const state = {
      ...live,
      holder,
      decisionState: 'approved',
      binding: { ...binding, requestVersion: 5 },
    } as const;
    const approved = { evidenceRevision: 'e1', assignmentRef: 'a1', relianceDigest: 'bound' };
    expect(normalApprovalCurrent(state, approved, 'bound')).toBe(true);
    expect(normalApprovalCurrent(state, approved, 'changed')).toBe(false);
    expect(
      normalApprovalCurrent({ ...state, holder: { status: 'invalid' } }, approved, 'bound'),
    ).toBe(false);
    expect(
      normalApprovalCurrent(
        { ...state, reviewer: { ...state.reviewer, authority: 'revoked' } },
        approved,
        'bound',
      ),
    ).toBe(false);
    expect(approved.relianceDigest).toBe('bound');
  });

  it('ends own release and approval reliance at the authoritative evidence cutoff', () => {
    const beforeCutoff = {
      ...live,
      decisionState: 'approved',
      holder: { ...holder, evidenceInvalidAt: now + 1 },
    } as const;
    const atCutoff = { ...beforeCutoff, now: now + 1 };
    const approved = { evidenceRevision: 'e1', assignmentRef: 'a1', relianceDigest: 'bound' };

    expect(evaluateAssignmentTransition(beforeCutoff, binding, 'release_own')).toEqual({
      kind: 'allowed',
      action: 'release_own',
    });
    expect(evaluateAssignmentTransition(atCutoff, binding, 'release_own')).toEqual({
      kind: 'denied',
    });
    expect(normalApprovalCurrent(beforeCutoff, approved, 'bound')).toBe(true);
    expect(normalApprovalCurrent(atCutoff, approved, 'bound')).toBe(false);
  });
});
