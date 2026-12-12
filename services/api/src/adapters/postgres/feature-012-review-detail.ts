import type { TransactionSql } from 'postgres';
import type { ReviewDetailValidation } from '../../modules/feature-012/reviews.js';
import type { ServerVerifiedNativeContext } from '../../modules/feature-012/native-authority.js';
import {
  admitsAssignedReview,
  type AssignedReview,
} from '../../modules/feature-012/reviewer-authorization.js';

type Result = {
  status: 'valid' | 'invalid' | 'unavailable' | 'conflict';
  binding: string | null;
};

// A conflict is returned only after the database validates the current
// assigned capture. No current revision is returned for a stale selector.
export async function validateReviewDetailSelector(
  tx: TransactionSql,
  native: ServerVerifiedNativeContext,
  expected: AssignedReview,
): Promise<ReviewDetailValidation> {
  if (
    !admitsAssignedReview(native, expected) ||
    native.action !== 'getOverrideReviewCases' ||
    expected.lane !== 'pharmacist' ||
    expected.assignmentId !== undefined ||
    expected.rosterRevision !== undefined
  ) {
    return { status: 'invalid' };
  }
  const [row] = await tx<Result[]>`
    SELECT status, binding FROM clinical.f012_validate_review_detail_selector_v1(
      ${native.deploymentId}::uuid, ${native.admissionEpoch}::uuid, ${native.instanceId}::uuid,
      ${native.subjectId}::uuid, ${native.sessionId}::uuid, ${native.personId}::uuid,
      ${native.expiresAt}::bigint, ${native.totpAt}::bigint, ${native.facilityId}::uuid,
      ${expected.overrideId}::uuid, ${expected.requestVersion}::integer,
      ${expected.assignmentVersion}::integer, ${expected.evidenceRevision}
    )
  `;
  if (row?.status === 'conflict' || row?.status === 'invalid') return { status: row.status };
  if (row?.status === 'valid' && row.binding === expected.evidenceRevision) {
    return { status: 'valid', binding: row.binding };
  }
  return { status: 'unavailable' };
}
