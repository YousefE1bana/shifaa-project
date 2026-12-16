import type {
  Feature012PrescriberSafetyAction,
  Feature012PrescriptionCareRead,
} from '@shifaa/contracts/feature-012';
import type { TransactionSql } from 'postgres';

import {
  assertNativeAuthorityProfile,
  type ServerVerifiedNativeContext,
} from '../../modules/feature-012/native-authority.js';
import { projectPrescriptionItems } from '../../modules/feature-012/prescriptions.js';
import type { Feature012PayloadProtection } from '../../modules/feature-012/protection.js';
import { ApiPolicyError, deny } from '../../modules/identity-onboarding/errors.js';
import { openDraft, type LockedDraft } from './feature-012-prescriptions.js';

type CareSnapshot = LockedDraft & {
  revisionVersion: number;
  expiresAt: string;
  sourceUpdatedAt: string;
  capturedAt: string;
  substitutionAllowed: boolean;
};

export async function resolveCareReadFacility(
  tx: TransactionSql,
  admission: Readonly<{ deploymentId: string; admissionEpoch: string }>,
): Promise<string | undefined> {
  const [scope] = await tx<{ facility: string | null }[]>`
    SELECT clinical.f012_resolve_care_read_facility_v1(
      ${admission.deploymentId}::uuid, ${admission.admissionEpoch}::uuid
    ) AS facility
  `;
  return scope?.facility ?? undefined;
}

export async function readCarePrescription(
  tx: TransactionSql,
  context: ServerVerifiedNativeContext,
  protection: Feature012PayloadProtection,
): Promise<Feature012PrescriptionCareRead> {
  assertNativeAuthorityProfile(context, 'workforce_sensitive');
  const { caseId, facilityId } = context;
  if (context.action !== 'getPrescription' || context.purpose !== 'care' || !caseId || !facilityId)
    deny();

  // The established getPrescription RLS policy authorizes the exact root and
  // revision under this transaction's retained native context.
  const [snapshot] = await tx<CareSnapshot[]>`
    SELECT root.id, revision.id AS "revisionId", revision.prescription_version AS "revisionVersion",
      root.version, CASE WHEN root.status IN ('draft', 'safety_review', 'signature_pending', 'signed')
        AND root.expires_at <= statement_timestamp() THEN 'expired' ELSE root.status END AS status,
      root.expires_at::text AS "expiresAt", root.updated_at::text AS "sourceUpdatedAt",
      statement_timestamp()::text AS "capturedAt", root.substitution_allowed AS "substitutionAllowed",
      encode(revision.content_digest, 'hex') AS "contentHash",
      jsonb_build_object('contractId', revision.payload_contract_id, 'keyRef', revision.payload_key_ref,
        'nonce', encode(revision.payload_nonce, 'base64'),
        'ciphertext', encode(revision.payload_ciphertext, 'base64'),
        'authTag', encode(revision.payload_auth_tag, 'base64')) AS content
    FROM clinical.prescriptions root
    JOIN clinical.prescription_revisions revision
      ON (revision.prescription_id, revision.id) = (root.id, root.current_revision_id)
    WHERE root.id = ${caseId}::uuid AND root.facility_id = ${facilityId}::uuid
  `;
  if (!snapshot) deny();
  const revision = openDraft(protection, { ...snapshot, version: snapshot.revisionVersion });
  if (
    Date.parse(revision.content.expiresAt) !== Date.parse(snapshot.expiresAt) ||
    revision.content.substitutionAllowed !== snapshot.substitutionAllowed
  ) {
    throw new ApiPolicyError('vendor-unavailable', 503, 'Prescription unavailable.');
  }

  const issues = await tx<Feature012PrescriptionCareRead['issues']>`
    SELECT issue.id AS "issueRef", issue.category, issue.issue_status AS status,
      issue.source_version AS "sourceVersion", encode(issue.evidence_digest, 'hex') AS "evidenceRevision",
      latest.check_outcome AS "checkCompleteness"
    FROM (
      SELECT check_row.id, check_row.check_outcome FROM clinical.prescription_safety_checks check_row
      WHERE check_row.prescription_id = ${caseId}::uuid
        AND check_row.prescription_revision_id = ${snapshot.revisionId}::uuid
      ORDER BY check_row.created_at DESC, check_row.id DESC LIMIT 1
    ) latest
    JOIN clinical.detected_issues issue
      ON issue.prescription_id = ${caseId}::uuid AND issue.safety_check_id = latest.id
    ORDER BY issue.id
  `;
  const [links] = await tx<{ predecessorRef: string | null; successorRef: string | null }[]>`
    SELECT * FROM clinical.f012_read_care_links_v1(
      ${context.deploymentId}::uuid, ${context.admissionEpoch}::uuid, ${context.instanceId}::uuid,
      ${context.subjectId}::uuid, ${context.sessionId}::uuid, ${context.personId}::uuid,
      ${context.expiresAt}::bigint, ${context.totpAt}::bigint, ${facilityId}::uuid, ${caseId}::uuid
    )
  `;
  if (!links) deny();

  const actionRows = await tx<
    (Omit<Feature012PrescriberSafetyAction, 'requestExpiresAt' | 'replacementRequestRef'> & {
      requestExpiresAt: Date | null;
      replacementRequestRef: string | null;
    })[]
  >`
    SELECT * FROM clinical.f012_read_prescriber_safety_v1(
      ${context.deploymentId}::uuid, ${context.admissionEpoch}::uuid, ${context.instanceId}::uuid,
      ${context.subjectId}::uuid, ${context.sessionId}::uuid, ${context.personId}::uuid,
      ${context.expiresAt}::bigint, ${context.totpAt}::bigint, ${facilityId}::uuid, ${caseId}::uuid
    )
  `;
  const issueEvidence = new Map(issues.map((issue) => [issue.issueRef, issue.evidenceRevision]));
  const items = projectPrescriptionItems(revision.content.items);
  const itemRefs = new Set(items.map((item) => item.itemRef));
  const prescriberActions = actionRows
    .filter(
      (row) =>
        issueEvidence.get(row.issueRef) === row.evidenceRevision && itemRefs.has(row.itemRef),
    )
    .map(({ requestExpiresAt, replacementRequestRef, ...row }) => ({
      ...row,
      ...(requestExpiresAt && { requestExpiresAt: requestExpiresAt.toISOString() }),
      ...(replacementRequestRef && { replacementRequestRef }),
    }));

  return {
    prescriptionRef: snapshot.id,
    version: snapshot.version,
    status: snapshot.status,
    items,
    expiresAt: new Date(snapshot.expiresAt).toISOString(),
    sourceUpdatedAt: new Date(snapshot.sourceUpdatedAt).toISOString(),
    source: {
      sourceId: 'f012_prescription',
      sourceRevision: snapshot.revisionId,
      sourceState: 'present',
      freshness: 'current',
      completeness: 'complete_within_declared_scope',
      knownScope: 'prescription',
      capturedAt: new Date(snapshot.capturedAt).toISOString(),
      overallAssessment: 'not_fully_checked',
    },
    issues,
    ...(prescriberActions.length > 0 && { prescriberActions }),
    ...(links.predecessorRef && { predecessorRef: links.predecessorRef }),
    ...(links.successorRef && { successorRef: links.successorRef }),
  };
}
