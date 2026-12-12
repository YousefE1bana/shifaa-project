import { createHash } from 'node:crypto';
import {
  checkFeature012WireSchema,
  Feature012DetailResultSchema,
  Feature012FixtureItemSchema,
  type Feature012DetailResult,
  type Feature012FixtureItem,
  type Feature012ItemP,
} from '@shifaa/contracts/feature-012';
import { normalOverridePayloadDigest } from '@shifaa/core/feature-012';
import type { TransactionSql } from 'postgres';
import type { ReviewDetailValidation } from '../../modules/feature-012/reviews.js';
import type { ServerVerifiedNativeContext } from '../../modules/feature-012/native-authority.js';
import type { Feature012PayloadProtection } from '../../modules/feature-012/protection.js';
import {
  admitsAssignedReview,
  type AssignedReview,
} from '../../modules/feature-012/reviewer-authorization.js';
import { openNormalOverridePayload } from './feature-012-review-payload.js';

type SelectorProof = {
  status: 'valid' | 'invalid' | 'unavailable' | 'conflict';
  binding: string | null;
};

type RequestPayload = Parameters<typeof openNormalOverridePayload>[2];
type ProtectedDetail = {
  detail: Omit<
    Feature012DetailResult,
    'items' | keyof ReturnType<typeof openNormalOverridePayload>
  >;
  request_payload: RequestPayload;
  request_digest: string;
  item_payload: RequestPayload['rationale'];
  item_row_id: string;
  item_ref: string;
  item_digest: string;
};

function admitsDetailSelector(native: ServerVerifiedNativeContext, expected: AssignedReview) {
  return (
    admitsAssignedReview(native, expected) &&
    native.action === 'getOverrideReviewCases' &&
    expected.lane === 'pharmacist' &&
    expected.assignmentId === undefined &&
    expected.rosterRevision === undefined
  );
}

// A conflict is returned only after the database validates the current
// assigned capture. No current revision is returned for a stale selector.
export async function validateReviewDetailSelector(
  tx: TransactionSql,
  native: ServerVerifiedNativeContext,
  expected: AssignedReview,
): Promise<ReviewDetailValidation> {
  if (!admitsDetailSelector(native, expected)) {
    return { status: 'invalid' };
  }
  const [row] = await tx<SelectorProof[]>`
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

function openImplicatedItem(
  protection: Feature012PayloadProtection,
  row: ProtectedDetail,
): Feature012ItemP | undefined {
  const { contractId, keyRef, nonce, ciphertext, authTag } = row.item_payload;
  let bytes: Uint8Array | undefined;
  try {
    bytes = protection.open(
      {
        field: 'prescription_item',
        resourceId: row.item_row_id,
        resourceVersion: row.detail.prescriptionVersion,
        retentionClass: 'PRESCRIPTION_DISPENSE',
      },
      {
        contractId,
        keyRef,
        nonce: Buffer.from(nonce, 'base64'),
        ciphertext: Buffer.from(ciphertext, 'base64'),
        authTag: Buffer.from(authTag, 'base64'),
      },
    );
    if (createHash('sha256').update(bytes).digest('hex') !== row.item_digest) return;
    const candidate: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!checkFeature012WireSchema(Feature012FixtureItemSchema, candidate)) return;
    const item = candidate as Feature012FixtureItem;
    if (item.itemId !== row.item_ref) return;
    const {
      productCoding,
      ingredientCoding,
      strength,
      formCoding,
      routeCoding,
      dose,
      frequency,
      duration,
      quantity,
    } = item;
    return {
      itemRef: row.item_ref,
      productCoding,
      ingredientCoding,
      strength,
      formCoding,
      routeCoding,
      dose,
      frequency,
      duration,
      quantity,
    };
  } catch {
    // Protected payload or decoding failures use the store's unavailable outcome.
    return;
  } finally {
    bytes?.fill(0);
  }
}

export async function readReviewDetail(
  tx: TransactionSql,
  native: ServerVerifiedNativeContext,
  expected: AssignedReview,
  binding: string,
  protection: Feature012PayloadProtection,
): Promise<Feature012DetailResult | undefined> {
  if (!admitsDetailSelector(native, expected) || binding !== expected.evidenceRevision) return;
  const [row] = await tx<ProtectedDetail[]>`
    SELECT detail, request_payload, request_digest, item_payload, item_row_id, item_ref, item_digest
    FROM clinical.f012_read_review_detail_v1(
      ${native.deploymentId}::uuid, ${native.admissionEpoch}::uuid, ${native.instanceId}::uuid,
      ${native.subjectId}::uuid, ${native.sessionId}::uuid, ${native.personId}::uuid,
      ${native.expiresAt}::bigint, ${native.totpAt}::bigint, ${native.facilityId}::uuid,
      ${expected.overrideId}::uuid, ${expected.requestVersion}::integer,
      ${expected.assignmentVersion}::integer, ${binding}
    )
  `;
  if (!row) return;
  const item = openImplicatedItem(protection, row);
  if (!item) return;
  const requestText = openNormalOverridePayload(
    protection,
    expected.overrideId,
    row.request_payload,
  );
  const detail: Feature012DetailResult = { ...row.detail, ...requestText, items: [item] };
  if (!checkFeature012WireSchema(Feature012DetailResultSchema, detail)) return;
  if (
    normalOverridePayloadDigest({
      context: 'N',
      expiresAt: detail.case.expiresAt,
      ...requestText,
    }) !== row.request_digest
  )
    return;
  return detail;
}
