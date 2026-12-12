import type { TransactionSql } from 'postgres';
import {
  assertNativeAuthorityProfile,
  type ServerVerifiedNativeContext,
} from '../../modules/feature-012/native-authority.js';
import type { ReviewIssueState } from '../../modules/feature-012/reviews.js';
import { deny } from '../../modules/identity-onboarding/errors.js';

type Admission = Pick<ServerVerifiedNativeContext, 'deploymentId' | 'admissionEpoch'>;

type ReviewIssueScope = Readonly<{
  encounterId: string;
  patientId: string;
  managedPatientId: string;
  facilityId: string;
  prescriptionId: string;
}>;

type ReviewIssueBasis = ReviewIssueScope &
  Readonly<{
    prescriptionVersion: number;
    prescriptionRevisionId: string;
    prescriptionExpiresAt: string;
    category: 'warning' | 'contraindicated';
    mechanismContext: 'W-M' | 'W-NA' | 'N';
    evidenceId: string;
    evidenceRevision: string;
    sourceSetRevision: string;
    sourceSetDigest: string;
    reviewExpiresAt: string;
    sourceStatus: 'current' | 'stale' | 'unavailable';
  }>;

// The short routing transaction has shared admission and verified actor
// context. Recheck the returned tuple in the authoritative transaction.
export async function resolveReviewIssueScope(
  tx: TransactionSql,
  { deploymentId, admissionEpoch }: Admission,
): Promise<ReviewIssueScope | undefined> {
  const [scope] = await tx<ReviewIssueScope[]>`
    SELECT * FROM clinical.f012_resolve_review_issue_scope_v1(
      ${deploymentId}::uuid, ${admissionEpoch}::uuid
    )
  `;
  return scope;
}

export async function retainReviewIssueAggregate(
  tx: TransactionSql,
  { deploymentId, admissionEpoch }: Admission,
): Promise<void> {
  await tx`SELECT clinical.f012_lock_review_issue_v1(${deploymentId}::uuid, ${admissionEpoch}::uuid)`;
}

export async function readReviewIssueBasis(
  tx: TransactionSql,
  native: ServerVerifiedNativeContext,
): Promise<ReviewIssueBasis | undefined> {
  assertNativeAuthorityProfile(native, 'workforce_sensitive');
  if (
    (native.action !== 'acknowledgeWarning' &&
      native.action !== 'requestContraindicatedOverride') ||
    native.purpose !== 'care' ||
    native.aal !== 2 ||
    native.totpAt === null ||
    !native.facilityId ||
    !native.caseId
  ) {
    deny();
  }
  const [basis] = await tx<ReviewIssueBasis[]>`
    SELECT * FROM clinical.f012_read_review_issue_basis_v1(
      ${native.deploymentId}::uuid, ${native.admissionEpoch}::uuid, ${native.instanceId}::uuid,
      ${native.subjectId}::uuid, ${native.sessionId}::uuid, ${native.personId}::uuid,
      ${native.expiresAt}::bigint, ${native.totpAt}::bigint, ${native.action},
      ${native.facilityId}::uuid, ${native.caseId}::uuid
    )
  `;
  return basis;
}

export async function readNormalReviewHistory(
  tx: TransactionSql,
  native: ServerVerifiedNativeContext,
): Promise<ReviewIssueState['history']> {
  assertNativeAuthorityProfile(native, 'workforce_sensitive');
  if (
    native.action !== 'requestContraindicatedOverride' ||
    native.purpose !== 'care' ||
    native.aal !== 2 ||
    native.totpAt === null ||
    !native.facilityId ||
    !native.caseId
  )
    deny();
  const [row] = await tx<{ kind: string; ref: string | null; evidenceRevision: string | null }[]>`
    SELECT * FROM clinical.f012_read_review_normal_history_v1(
      ${native.deploymentId}::uuid, ${native.admissionEpoch}::uuid, ${native.instanceId}::uuid,
      ${native.subjectId}::uuid, ${native.sessionId}::uuid, ${native.personId}::uuid,
      ${native.expiresAt}::bigint, ${native.totpAt}::bigint, ${native.action},
      ${native.facilityId}::uuid, ${native.caseId}::uuid
    )
  `;
  if (row?.kind === 'first_request' || row?.kind === 'live_request') return { kind: row.kind };
  if (row?.kind === 'terminal_request' && row.ref && row.evidenceRevision) {
    return { kind: 'terminal_request', ref: row.ref, evidenceRevision: row.evidenceRevision };
  }
  return { kind: 'unavailable' };
}

export async function authorizeReviewIssueReceipt(
  tx: TransactionSql,
  native: ServerVerifiedNativeContext,
  targetId: string,
  evidenceRevision: string | null,
): Promise<boolean> {
  assertNativeAuthorityProfile(native, 'workforce_sensitive');
  if (
    (native.action !== 'acknowledgeWarning' &&
      native.action !== 'requestContraindicatedOverride') ||
    native.purpose !== 'care' ||
    native.aal !== 2 ||
    native.totpAt === null ||
    !native.facilityId ||
    !native.caseId
  )
    deny();
  const [row] = await tx<{ allowed: boolean }[]>`
    SELECT clinical.f012_authorize_review_issue_receipt_v1(
      ${native.deploymentId}::uuid, ${native.admissionEpoch}::uuid, ${native.instanceId}::uuid,
      ${native.subjectId}::uuid, ${native.sessionId}::uuid, ${native.personId}::uuid,
      ${native.expiresAt}::bigint, ${native.totpAt}::bigint, ${native.action},
      ${native.facilityId}::uuid, ${native.caseId}::uuid, ${targetId}::uuid, ${evidenceRevision}
    ) AS allowed
  `;
  return row?.allowed === true;
}
