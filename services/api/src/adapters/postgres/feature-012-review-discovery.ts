import type {
  Feature012DiscoverCase,
  Feature012DiscoverQuery,
  Feature012DiscoverResult,
} from '@shifaa/contracts/feature-012';
import { encodeFeature012Canonical } from '@shifaa/core/feature-012';
import type { TransactionSql } from 'postgres';
import { assertNativeAuthorityProfile } from '../../modules/feature-012/native-authority.js';
import type { Feature012PayloadProtection } from '../../modules/feature-012/protection.js';
import type { ReviewReadRequest } from '../../modules/feature-012/reviews.js';
import { ApiPolicyError, deny } from '../../modules/identity-onboarding/errors.js';

type Position = Readonly<{ createdAt: string; overrideId: string; rosterRevision: number }>;
type Envelope = Readonly<{
  contractId: string;
  keyRef: string;
  nonce: string;
  ciphertext: string;
  authTag: string;
}>;
type DiscoverRow = {
  status: 'valid' | 'invalid' | 'unavailable' | 'conflict';
  roster_revision: number | null;
  cases: Feature012DiscoverCase[] | null;
  next_created_at: string | null;
  next_override_id: string | null;
};

function invalidCursor(): never {
  throw new ApiPolicyError('validation-failed', 400, 'Invalid review cursor.');
}

function unavailable(): never {
  throw new ApiPolicyError('vendor-unavailable', 503, 'The required current state is unavailable.');
}

function cursorField(facility: string) {
  return {
    field: 'review_discovery_cursor',
    resourceId: facility,
    resourceVersion: 1,
    retentionClass: 'PRESCRIPTION_DISPENSE',
  } as const;
}

function validPosition(value: unknown): value is Position {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { createdAt, overrideId, rosterRevision } = value as Record<string, unknown>;
  return (
    typeof createdAt === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/.test(createdAt) &&
    Number.isFinite(Date.parse(createdAt)) &&
    typeof overrideId === 'string' &&
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(overrideId) &&
    typeof rosterRevision === 'number' &&
    Number.isInteger(rosterRevision) &&
    rosterRevision > 0 &&
    rosterRevision <= 2_147_483_647
  );
}

function encodeCursor(
  protection: Feature012PayloadProtection,
  facility: string,
  binding: string,
  position: Position,
): string {
  const plaintext = encodeFeature012Canonical({ binding, position });
  try {
    const sealed = protection.seal(cursorField(facility), plaintext);
    const envelope: Envelope = {
      contractId: sealed.contractId,
      keyRef: sealed.keyRef,
      nonce: Buffer.from(sealed.nonce).toString('base64url'),
      ciphertext: Buffer.from(sealed.ciphertext).toString('base64url'),
      authTag: Buffer.from(sealed.authTag).toString('base64url'),
    };
    return Buffer.from(JSON.stringify(envelope)).toString('base64url');
  } catch {
    return unavailable();
  } finally {
    plaintext.fill(0);
  }
}

function decodeCursor(
  protection: Feature012PayloadProtection,
  facility: string,
  binding: string,
  token: string,
): Position {
  let plaintext: Uint8Array | undefined;
  try {
    if (token.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(token)) invalidCursor();
    const envelope = JSON.parse(Buffer.from(token, 'base64url').toString('utf8')) as Envelope;
    plaintext = protection.open(cursorField(facility), {
      ...envelope,
      nonce: Buffer.from(envelope.nonce, 'base64url'),
      ciphertext: Buffer.from(envelope.ciphertext, 'base64url'),
      authTag: Buffer.from(envelope.authTag, 'base64url'),
    });
    const document = JSON.parse(Buffer.from(plaintext).toString('utf8')) as {
      binding?: unknown;
      position?: unknown;
    };
    if (document.binding !== binding || !validPosition(document.position)) invalidCursor();
    return document.position;
  } catch {
    return invalidCursor();
  } finally {
    plaintext?.fill(0);
  }
}

export async function discoverNormalReviews(
  tx: TransactionSql,
  protection: Feature012PayloadProtection,
  request: ReviewReadRequest,
  query: Feature012DiscoverQuery,
): Promise<Feature012DiscoverResult> {
  const native = request.context;
  assertNativeAuthorityProfile(native, 'workforce_sensitive');
  if (
    native.action !== 'getOverrideReviewCases' ||
    native.caseId !== null ||
    native.purpose !== 'care' ||
    native.aal !== 2 ||
    native.totpAt === null ||
    !native.facilityId ||
    query.view !== 'discover' ||
    query.lane !== 'pharmacist'
  )
    deny();
  const limit = query.limit ?? 25;
  const binding = Buffer.from(
    encodeFeature012Canonical([
      native.deploymentId,
      native.admissionEpoch,
      native.personId,
      native.subjectId,
      native.sessionId,
      native.facilityId,
      native.purpose,
      query.lane,
      query.scope,
      limit,
    ]),
  ).toString('base64url');
  const cursor =
    query.cursor === undefined
      ? undefined
      : decodeCursor(protection, native.facilityId, binding, query.cursor);
  const [page] = await tx<DiscoverRow[]>`
    SELECT * FROM clinical.f012_discover_review_cases_v1(
      ${native.deploymentId}::uuid, ${native.admissionEpoch}::uuid, ${native.instanceId}::uuid,
      ${native.subjectId}::uuid, ${native.sessionId}::uuid, ${native.personId}::uuid,
      ${native.expiresAt}::bigint, ${native.totpAt}::bigint, ${native.facilityId}::uuid,
      ${query.lane}, ${query.scope}, ${limit}::integer, ${cursor?.createdAt ?? null}::timestamptz,
      ${cursor?.overrideId ?? null}::uuid, ${cursor?.rosterRevision ?? null}::integer
    )
  `;
  if (page?.status === 'invalid') deny();
  if (page?.status === 'conflict') {
    throw new ApiPolicyError(
      'version-conflict',
      409,
      'Refresh the current review before continuing.',
    );
  }
  if (page?.status !== 'valid' || !page.roster_revision || !Array.isArray(page.cases))
    unavailable();
  const position = {
    createdAt: page.next_created_at,
    overrideId: page.next_override_id,
    rosterRevision: page.roster_revision,
  };
  const hasNext = position.createdAt !== null || position.overrideId !== null;
  let nextCursor: string | undefined;
  if (hasNext) {
    if (!validPosition(position)) unavailable();
    nextCursor = encodeCursor(protection, native.facilityId, binding, position);
  }
  return {
    data: page.cases,
    meta: {
      requestId: request.requestId,
      rosterRevision: page.roster_revision,
      ...(nextCursor && { nextCursor }),
    },
  };
}
