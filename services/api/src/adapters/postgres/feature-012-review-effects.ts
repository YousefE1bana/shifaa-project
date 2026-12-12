import type { TransactionSql } from 'postgres';
import {
  assertNativeAuthorityProfile,
  type ServerVerifiedNativeContext,
} from '../../modules/feature-012/native-authority.js';
import type { Feature012PayloadProtection } from '../../modules/feature-012/protection.js';
import type { ReviewApplied, ReviewEffect } from '../../modules/feature-012/reviews.js';
import { deny } from '../../modules/identity-onboarding/errors.js';
import { sealWarningPayload } from './feature-012-review-payload.js';

type Warning = Extract<ReviewEffect, { action: 'acknowledgeWarning' }>;
type CommitBinding = Pick<ReviewEffect, 'ref' | 'resourceVersion'>;
type Admission = Pick<ServerVerifiedNativeContext, 'deploymentId' | 'admissionEpoch'>;

export async function applyReviewWarning(
  tx: TransactionSql,
  native: ServerVerifiedNativeContext,
  protection: Feature012PayloadProtection,
  requestId: string,
  warning: Warning,
): Promise<ReviewApplied> {
  assertNativeAuthorityProfile(native, 'workforce_sensitive');
  if (
    native.action !== warning.action ||
    native.purpose !== 'care' ||
    native.caseId !== warning.issue.issueId ||
    native.facilityId !== warning.issue.facilityId ||
    native.aal !== 2 ||
    native.totpAt === null
  )
    deny();
  const payload = sealWarningPayload(protection, warning.ref, warning.body);
  const [row] = await tx<ReviewApplied[]>`
    SELECT clinical.f012_apply_review_warning_v1(
      ${native.deploymentId}::uuid, ${native.admissionEpoch}::uuid, ${native.instanceId}::uuid,
      ${native.subjectId}::uuid, ${native.sessionId}::uuid, ${native.personId}::uuid,
      ${native.expiresAt}::bigint, ${native.totpAt}::bigint, ${native.facilityId}::uuid,
      ${native.caseId}::uuid, ${requestId}::uuid, ${warning.ref}::uuid, ${warning.evidenceRevision},
      ${warning.body.context}, ${warning.body.structuredReason},
      ${Buffer.from(warning.acknowledgementDigest, 'hex')}::bytea, ${tx.json(payload)}::jsonb
    ) AS "actionAt"
  `;
  if (!row) throw new Error('The review write did not return its action time.');
  return row;
}

export async function assertReviewAudit(
  tx: TransactionSql,
  native: Admission,
  { ref, resourceVersion }: CommitBinding,
): Promise<void> {
  await tx`
    SELECT clinical.f012_assert_review_audit_v1(
      ${native.deploymentId}::uuid, ${native.admissionEpoch}::uuid, ${ref}::uuid, ${resourceVersion}::integer
    )
  `;
}

export async function appendReviewOutbox(
  tx: TransactionSql,
  native: Admission,
  { ref, resourceVersion }: CommitBinding,
): Promise<void> {
  await tx`
    SELECT platform.f012_append_review_outbox_v1(
      ${native.deploymentId}::uuid, ${native.admissionEpoch}::uuid, ${ref}::uuid, ${resourceVersion}::integer
    )
  `;
}
