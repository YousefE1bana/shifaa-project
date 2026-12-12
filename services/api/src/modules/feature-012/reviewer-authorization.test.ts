import { describe, expect, it } from 'vitest';

import { verifyNativeAuthorityContext } from './native-authority.js';
import { validateCapturedSet, type AssignedReviewAuthorityPort } from './reviewer-authorization.js';

type Authority = AssignedReviewAuthorityPort<symbol>;
type RetainedAssignment = Exclude<
  Awaited<ReturnType<Authority['retainCurrentAssignment']>>,
  { status: string }
>;

const now = 1_800_000_000_000;
const assignment = {
  overrideId: 'assigned-case',
  lane: 'pharmacist',
  assignmentId: 'held-assignment',
  requestVersion: 3,
  assignmentVersion: 2,
  evidenceRevision: 'a'.repeat(64),
} as const;
const held = {
  ...assignment,
  facilityId: 'origin',
  action: 'getOverrideReviewCases',
  purpose: 'care',
  now,
  requestState: 'live',
  laneState: 'pending',
  requestExpiresAt: now + 120_000,
  leaseExpiresAt: now + 60_000,
  designation: {
    id: 'captured-designation',
    version: 5,
    rosterRevision: 7,
    currentId: 'captured-designation',
    currentVersion: 5,
    currentRosterRevision: 7,
    currentExpiresAt: now + 90_000,
  },
  assigneePersonId: 'reviewer',
  assigneeAccountId: 'reviewer-account',
  requesterPersonId: 'requester',
  attendingPersonId: 'attending',
  released: false,
  invalidated: false,
  capturedBinding: 'stored-case-binding',
} as const satisfies RetainedAssignment;

function native(
  action: RetainedAssignment['action'] = held.action,
  caseId: string = held.overrideId,
  totpAt = now / 1000 - 300,
  purpose: string = held.purpose,
) {
  return verifyNativeAuthorityContext(
    {
      verifyAccessToken: async () => ({
        subjectId: held.assigneeAccountId,
        sessionId: 'native-session',
        aal: 2,
        expiresAt: now / 1000 + 600,
        amr: [{ method: 'totp', timestamp: totpAt }],
      }),
    },
    'synthetic-test-token',
    {
      deploymentId: 'synthetic-deployment',
      admissionEpoch: 'admitted-epoch',
      instanceId: 'native-instance',
      personId: held.assigneePersonId,
      facilityId: held.facilityId,
      caseId,
      action,
      purpose,
    },
    'workforce_sensitive',
  );
}

const tx = Symbol('transaction');
const currentProof = { status: 'valid', binding: held.capturedBinding } as const;
function reviewAuthority(
  assignment: Awaited<ReturnType<Authority['retainCurrentAssignment']>>,
  proof: Awaited<ReturnType<Authority['validateCapturedBinding']>> = currentProof,
): Authority {
  return {
    retainCurrentAssignment: async (connection) => {
      expect(connection).toBe(tx);
      return assignment;
    },
    validateCapturedBinding: async (connection) => {
      expect(connection).toBe(tx);
      return proof;
    },
  };
}

describe('assigned reviewer S4 input and result boundary', () => {
  it('returns the stored opaque binding for an authorized case with a current proof', async () => {
    const reviewed = await validateCapturedSet(
      tx,
      await native(),
      assignment,
      reviewAuthority(held),
    );
    expect(reviewed).toEqual(currentProof);
  });

  it.each([
    ['different origin', { facilityId: 'other-origin' }],
    ['different purpose', { purpose: 'other-purpose' }],
    ['different case', { overrideId: 'different-case' }],
    ['different lane', { lane: 'second_physician' }],
    ['different assignment', { assignmentId: 'other-assignment' }],
    ['different request version', { requestVersion: 4 }],
    ['different assignment version', { assignmentVersion: 3 }],
    ['different evidence revision', { evidenceRevision: 'b'.repeat(64) }],
    ['different holder account', { assigneeAccountId: 'alternate-account' }],
    ['same person as requester', { requesterPersonId: held.assigneePersonId }],
    ['same person as attending', { attendingPersonId: held.assigneePersonId }],
    ['same person as other reviewer', { otherLanePersonId: held.assigneePersonId }],
    ['released assignment', { released: true }],
    ['invalidated assignment', { invalidated: true }],
    ['exact lease expiry', { leaseExpiresAt: now }],
    ['exact earlier evidence cutoff', { evidenceInvalidAt: now }],
    ['exact request expiry', { requestExpiresAt: now }],
    ['different designation', { designation: { ...held.designation, currentId: 'replacement' } }],
    ['changed designation version', { designation: { ...held.designation, currentVersion: 6 } }],
    ['changed roster', { designation: { ...held.designation, currentRosterRevision: 8 } }],
    ['exact designation expiry', { designation: { ...held.designation, currentExpiresAt: now } }],
  ] satisfies [string, Partial<RetainedAssignment>][])('denies %s', async (_label, change) => {
    const authority = reviewAuthority({ ...held, ...change });
    authority.validateCapturedBinding = async () => {
      throw new Error('An unauthorized assignment must not consult captured evidence');
    };
    const reviewed = await validateCapturedSet(tx, await native(), assignment, authority);
    expect(reviewed).toEqual({ status: 'invalid' });
  });

  it('checks native factor freshness separately from the still-current assignment', async () => {
    const reviewer = await native(held.action, held.overrideId, now / 1000 - 301);
    const reviewed = await validateCapturedSet(tx, reviewer, assignment, reviewAuthority(held));
    expect(reviewed).toEqual({ status: 'invalid' });
  });

  it('denies a verified context retained for a different case', async () => {
    const reviewer = await native(held.action, 'other-case');
    const reviewed = await validateCapturedSet(tx, reviewer, assignment, reviewAuthority(held));
    expect(reviewed).toEqual({ status: 'invalid' });
  });

  it.each(['', 'review', 'care,review'])('denies reviewer purpose %j', async (purpose) => {
    const reviewer = await native(held.action, held.overrideId, now / 1000, purpose);
    const reviewed = await validateCapturedSet(tx, reviewer, assignment, reviewAuthority(held));
    expect(reviewed).toEqual({ status: 'invalid' });
  });

  it('reports an unavailable binding when no capture is bound to the assignment', async () => {
    const reviewed = await validateCapturedSet(
      tx,
      await native(),
      assignment,
      reviewAuthority({ ...held, capturedBinding: null }),
    );
    expect(reviewed).toEqual({ status: 'unavailable' });
  });

  it('allows an own terminal readback and denies a second decision', async () => {
    const terminal = {
      ...held,
      requestState: 'rejected',
      laneState: 'rejected',
      decision: {
        assignmentId: held.assignmentId,
        personId: held.assigneePersonId,
        accountId: held.assigneeAccountId,
      },
    } as const;
    const read = await validateCapturedSet(
      tx,
      await native(),
      assignment,
      reviewAuthority(terminal),
    );
    expect(read).toEqual(currentProof);
    const decision = await validateCapturedSet(
      tx,
      await native('decideOverride'),
      { ...assignment, rosterRevision: held.designation.rosterRevision },
      reviewAuthority({ ...terminal, action: 'decideOverride' }),
    );
    expect(decision).toEqual({ status: 'invalid' });
  });

  it.each([undefined, 8])(
    'denies an absent or stale decision roster %j',
    async (rosterRevision) => {
      const reviewed = await validateCapturedSet(
        tx,
        await native('decideOverride'),
        { ...assignment, ...(rosterRevision === undefined ? {} : { rosterRevision }) },
        reviewAuthority({ ...held, action: 'decideOverride' }),
      );
      expect(reviewed).toEqual({ status: 'invalid' });
    },
  );

  it.each([
    [{ status: 'invalid' }, { status: 'invalid' }],
    [{ status: 'unavailable' }, { status: 'unavailable' }],
    [{ status: 'valid', binding: 'other-case-binding' }, { status: 'unavailable' }],
  ] as const)('fails closed for producer proof %j', async (proof, expected) => {
    const reviewed = await validateCapturedSet(
      tx,
      await native(),
      assignment,
      reviewAuthority(held, proof),
    );
    expect(reviewed).toEqual(expected);
  });
});
