import type { TransactionSql } from 'postgres';

import type { ServerVerifiedNativeContext } from '../../modules/feature-012/native-authority.js';
import {
  admitsAssignedReview,
  type AssignedReview,
  type CapturedSetValidation,
} from '../../modules/feature-012/reviewer-authorization.js';

type Result = { status: 'valid' | 'invalid' | 'unavailable'; binding: string | null };

/**
 * The operation retains admission and sets the verified native context on
 * this transaction before calling S4. The SQL boundary resolves all rows
 * itself and returns only the validation result and the opaque case binding.
 */
export async function validateCapturedReview(
  tx: TransactionSql,
  native: ServerVerifiedNativeContext,
  expected: AssignedReview,
  committedDecisionId?: string,
): Promise<CapturedSetValidation> {
  if (!admitsAssignedReview(native, expected)) return { status: 'invalid' };
  if (
    committedDecisionId !== undefined &&
    (native.action !== 'decideOverride' || !expected.assignmentId || expected.lane !== 'pharmacist')
  ) {
    return { status: 'invalid' };
  }

  const args = tx`
    ${native.deploymentId}::uuid, ${native.admissionEpoch}::uuid, ${native.instanceId}::uuid,
    ${native.subjectId}::uuid, ${native.sessionId}::uuid, ${native.personId}::uuid,
    ${native.expiresAt}::bigint, ${native.totpAt}::bigint, ${native.action}, ${native.purpose},
    ${native.facilityId}::uuid, ${expected.overrideId}::uuid, ${expected.lane},
    ${expected.assignmentId ?? null}::uuid, ${expected.requestVersion}::integer,
    ${expected.assignmentVersion}::integer, ${expected.rosterRevision ?? null}::integer,
    ${expected.evidenceRevision}
  `;
  const [result] =
    committedDecisionId === undefined
      ? await tx<Result[]>`SELECT status, binding FROM clinical.f012_s4_validate_case_v1(${args})`
      : await tx<Result[]>`
          SELECT status, binding FROM clinical.f012_s4_validate_decision_readback_v1(
            ${args}, ${committedDecisionId}::uuid
          )
        `;
  if (result?.status === 'invalid') return { status: 'invalid' };
  if (result?.status === 'valid' && result.binding === expected.evidenceRevision)
    return { status: 'valid', binding: result.binding };
  return { status: 'unavailable' };
}
