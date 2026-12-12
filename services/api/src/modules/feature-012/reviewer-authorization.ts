import { assignmentEffectiveDeadline } from '@shifaa/core/feature-012';
import type { Feature012ReviewQuery } from '@shifaa/contracts/feature-012';

import { ApiPolicyError } from '../identity-onboarding/errors.js';
import {
  assertNativeAuthorityProfile,
  type ServerVerifiedNativeContext,
} from './native-authority.js';

type DetailSelector = Omit<Extract<Feature012ReviewQuery, { view: 'detail' }>, 'view'>;
// For decision, rosterRevision is the caller's expected current roster head.
export type AssignedReview = Readonly<
  DetailSelector & { assignmentId?: string; rosterRevision?: number }
>;

type RetainedAssignment = AssignedReview &
  Readonly<{
    assignmentId: string;
    facilityId: string;
    purpose: string;
    action: 'getOverrideReviewCases' | 'decideOverride';
    now: number;
    requestState: 'live' | 'rejected' | 'expired' | 'cancelled' | 'invalidated';
    requestExpiresAt: number;
    laneState: 'pending' | 'approved' | 'rejected';
    assigneePersonId: string;
    assigneeAccountId: string;
    requesterPersonId: string;
    attendingPersonId: string;
    otherLanePersonId?: string;
    leaseExpiresAt: number;
    evidenceInvalidAt?: number;
    designation: {
      id: string;
      version: number;
      rosterRevision: number;
      continuation: {
        designationId: string;
        designationVersion: number;
        originalRosterRevision: number;
        currentRosterRevision: number;
        expiresAt: number;
      } | null;
    };
    released: boolean;
    invalidated: boolean;
    decision?: { assignmentId: string; personId: string; accountId: string };
    capturedBinding: string | null;
  }>;

type NegativeValidation = Readonly<{ status: 'invalid' | 'unavailable' }>;
export type CapturedSetValidation =
  | Readonly<{ status: 'valid'; binding: string }>
  | NegativeValidation;

export interface AssignedReviewAuthorityPort<Tx> {
  // Resolve on the retained connection under the independent forced-RLS
  // predicate. Attest continuation only for the exact claim-time designation
  // with uninterrupted eligibility in the admitted roster lineage.
  retainCurrentAssignment(
    tx: Tx,
    native: ServerVerifiedNativeContext,
    expected: AssignedReview,
  ): Promise<RetainedAssignment | NegativeValidation>;

  // The producer validates this exact stored capture and rechecks current
  // authority at the disclosure boundary on the same connection.
  validateCapturedBinding(tx: Tx, assignment: RetainedAssignment): Promise<CapturedSetValidation>;
}

function matchesCase(
  native: ServerVerifiedNativeContext,
  expected: AssignedReview,
  held: RetainedAssignment,
): boolean {
  return (
    native.facilityId === held.facilityId &&
    native.action === held.action &&
    native.purpose === held.purpose &&
    held.overrideId === expected.overrideId &&
    held.lane === expected.lane &&
    (expected.assignmentId === undefined || held.assignmentId === expected.assignmentId) &&
    held.requestVersion === expected.requestVersion &&
    held.assignmentVersion === expected.assignmentVersion &&
    held.evidenceRevision === expected.evidenceRevision
  );
}

function isCurrentHolder(native: ServerVerifiedNativeContext, held: RetainedAssignment): boolean {
  const { personId, subjectId, expiresAt, totpAt } = native;
  const nowSeconds = Math.floor(held.now / 1000);
  return (
    !held.released &&
    !held.invalidated &&
    personId === held.assigneePersonId &&
    subjectId === held.assigneeAccountId &&
    ![held.requesterPersonId, held.attendingPersonId, held.otherLanePersonId].includes(personId) &&
    Number.isFinite(held.requestExpiresAt) &&
    Number.isFinite(held.leaseExpiresAt) &&
    Number.isFinite(held.now) &&
    held.now < held.requestExpiresAt &&
    held.now < assignmentEffectiveDeadline(held) &&
    nowSeconds < expiresAt &&
    totpAt !== null &&
    totpAt <= nowSeconds &&
    totpAt >= nowSeconds - 300
  );
}

function isCurrentDesignation(held: RetainedAssignment, expected: AssignedReview): boolean {
  const { id, version, rosterRevision, continuation } = held.designation;
  if (!continuation) return false;

  return (
    continuation.designationId === id &&
    continuation.designationVersion === version &&
    continuation.originalRosterRevision === rosterRevision &&
    Number.isSafeInteger(continuation.currentRosterRevision) &&
    continuation.currentRosterRevision >= rosterRevision &&
    (expected.rosterRevision === undefined ||
      continuation.currentRosterRevision === expected.rosterRevision) &&
    Number.isFinite(continuation.expiresAt) &&
    held.now < continuation.expiresAt
  );
}

function permitsUse(native: ServerVerifiedNativeContext, held: RetainedAssignment): boolean {
  if (held.requestState === 'live' && held.laneState === 'pending') return true;

  const decision = held.decision;
  return (
    held.action === 'getOverrideReviewCases' &&
    (held.requestState === 'live' || held.requestState === 'rejected') &&
    held.laneState !== 'pending' &&
    decision?.assignmentId === held.assignmentId &&
    decision.personId === native.personId &&
    decision.accountId === native.subjectId
  );
}

export function admitsAssignedReview(
  native: ServerVerifiedNativeContext,
  expected: AssignedReview,
): boolean {
  try {
    assertNativeAuthorityProfile(native, 'workforce_sensitive');
  } catch (error) {
    if (error instanceof ApiPolicyError && error.code === 'access-denied') return false;
    throw error;
  }

  return (
    native.aal === 2 &&
    native.totpAt !== null &&
    native.caseId === expected.overrideId &&
    Boolean(native.facilityId) &&
    native.purpose === 'care' &&
    (native.action === 'getOverrideReviewCases' ||
      (native.action === 'decideOverride' &&
        expected.rosterRevision !== undefined &&
        Number.isInteger(expected.rosterRevision) &&
        expected.rosterRevision > 0))
  );
}

/** For assigned detail or decision only. Discovery never calls S4. */
export async function validateCapturedSet<Tx>(
  tx: Tx,
  native: ServerVerifiedNativeContext,
  expected: AssignedReview,
  authority: AssignedReviewAuthorityPort<Tx>,
): Promise<CapturedSetValidation> {
  if (!admitsAssignedReview(native, expected)) return { status: 'invalid' };
  const held = await authority.retainCurrentAssignment(tx, native, expected);
  if ('status' in held) return { status: held.status };
  if (
    !matchesCase(native, expected, held) ||
    !isCurrentHolder(native, held) ||
    !isCurrentDesignation(held, expected) ||
    !permitsUse(native, held)
  )
    return { status: 'invalid' };
  if (!held.capturedBinding) return { status: 'unavailable' };

  const proof = await authority.validateCapturedBinding(tx, held);
  if (proof.status === 'invalid') return { status: 'invalid' };
  if (proof.status !== 'valid' || proof.binding !== held.capturedBinding)
    return { status: 'unavailable' };
  return { status: 'valid', binding: held.capturedBinding };
}
