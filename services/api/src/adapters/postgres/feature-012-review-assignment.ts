import type { TransactionSql } from 'postgres';

import {
  assertNativeAuthorityProfile,
  type ServerVerifiedNativeContext,
} from '../../modules/feature-012/native-authority.js';
import type {
  ReviewApplied,
  ReviewCaseState,
  ReviewEffect,
} from '../../modules/feature-012/reviews.js';
import { deny } from '../../modules/identity-onboarding/errors.js';

type AssignmentEffect = Extract<ReviewEffect, { action: 'transitionOverrideReviewAssignment' }>;
type CaseScope = Readonly<{
  encounterId: string;
  patientId: string;
  managedPatientId: string;
  facilityId: string;
  prescriptionId: string;
}>;
type CaseRow = Omit<ReviewCaseState, 'currentAssignment' | 'designation'> & {
  currentAssignment: ReviewCaseState['currentAssignment'] | null;
  designation: ReviewCaseState['designation'] | null;
};

function caseArguments(tx: TransactionSql, native: ServerVerifiedNativeContext) {
  assertNativeAuthorityProfile(native, 'workforce_sensitive');
  if (
    (native.action !== 'transitionOverrideReviewAssignment' &&
      native.action !== 'decideOverride') ||
    native.purpose !== 'care' ||
    native.aal !== 2 ||
    native.totpAt === null ||
    !native.facilityId ||
    !native.caseId
  )
    deny();
  return tx`
    ${native.deploymentId}::uuid, ${native.admissionEpoch}::uuid, ${native.instanceId}::uuid,
    ${native.subjectId}::uuid, ${native.sessionId}::uuid, ${native.personId}::uuid,
    ${native.expiresAt}::bigint, ${native.totpAt}::bigint, ${native.facilityId}::uuid, ${native.caseId}::uuid
  `;
}

export async function resolveNormalReviewCaseScope(
  tx: TransactionSql,
  native: ServerVerifiedNativeContext,
): Promise<CaseScope | undefined> {
  const args = caseArguments(tx, native);
  const [scope] = await tx<
    CaseScope[]
  >`SELECT * FROM clinical.f012_resolve_review_assignment_scope_v1(${args})`;
  return scope;
}

export async function retainNormalReviewCase(
  tx: TransactionSql,
  native: ServerVerifiedNativeContext,
): Promise<void> {
  const args = caseArguments(tx, native);
  await tx`SELECT clinical.f012_lock_review_assignment_v1(${args})`;
}

export async function readNormalReviewCase(
  tx: TransactionSql,
  native: ServerVerifiedNativeContext,
): Promise<ReviewCaseState | undefined> {
  const args = caseArguments(tx, native);
  const [row] = await tx<
    CaseRow[]
  >`SELECT * FROM clinical.f012_read_review_assignment_basis_v1(${args})`;
  if (!row) return;
  const { currentAssignment, designation, ...basis } = row;
  return {
    ...basis,
    ...(currentAssignment && { currentAssignment }),
    ...(designation && { designation }),
  };
}

export async function applyNormalReviewAssignment(
  tx: TransactionSql,
  native: ServerVerifiedNativeContext,
  requestId: string,
  effect: AssignmentEffect,
): Promise<ReviewApplied> {
  if (native.action !== effect.action) deny();
  const args = caseArguments(tx, native);
  const { action, requestVersion, assignmentVersion, rosterRevision, evidenceRevision } =
    effect.body;
  const [row] = await tx<ReviewApplied[]>`
    SELECT * FROM clinical.f012_apply_review_assignment_v1(
      ${args}, ${action}, ${requestVersion}::integer, ${assignmentVersion}::integer,
      ${rosterRevision}::integer, ${evidenceRevision}, ${effect.ref}::uuid, ${requestId}::uuid
    )
  `;
  if (!row) throw new Error('The review write did not return its action time.');
  return row;
}

export async function authorizeNormalReviewAssignmentReceipt(
  tx: TransactionSql,
  native: ServerVerifiedNativeContext,
  selection: {
    transition: AssignmentEffect['body']['action'];
    targetId: string;
    requestVersion: number;
    assignmentVersion: number;
    evidenceRevision: string;
  },
  currentRosterRevision: number,
): Promise<boolean> {
  if (native.action !== 'transitionOverrideReviewAssignment') deny();
  const args = caseArguments(tx, native);
  const [row] = await tx<{ allowed: boolean }[]>`
    SELECT clinical.f012_authorize_review_assignment_receipt_v1(
      ${args}, ${selection.transition}, ${selection.targetId}::uuid, ${selection.requestVersion}::integer,
      ${selection.assignmentVersion}::integer, ${currentRosterRevision}::integer, ${selection.evidenceRevision}
    ) AS allowed
  `;
  return row?.allowed === true;
}
