import postgres, { type TransactionSql } from 'postgres';

import type { PrescribingSource } from '../../modules/feature-012/evidence.js';
import { assertNativeAuthorityProfile } from '../../modules/feature-012/native-authority.js';
import {
  projectPrescriptionItems,
  type PrescribingRequest,
} from '../../modules/feature-012/prescriptions.js';
import type { Feature012PayloadProtection } from '../../modules/feature-012/protection.js';
import {
  createSigningService,
  type SignedBasis,
  type SigningEvidence,
  type SigningStore,
} from '../../modules/feature-012/signing.js';
import { ApiPolicyError, deny } from '../../modules/identity-onboarding/errors.js';
import { openDraft, type LockedDraft } from './feature-012-prescriptions.js';
import { createPostgresFeature012Coordinator } from './feature-012-receipts.js';
import type { PostgresIdentityContinuityService } from './identity-continuity-service.js';
import type { PostgresIdentityRepository } from './identity-repository.js';
import type { PostgresIdempotencyStore } from './idempotency-store.js';

type LockedSigningTarget = LockedDraft &
  Readonly<{
    revisionVersion: number;
    expiresAt: string;
    substitutionAllowed: boolean;
    patientId: string;
    managedPatientId: string;
    encounterId: string;
  }>;

type AppliedSigning = SigningEvidence &
  Readonly<{ signedRevisionId: string; signatureId: string; version: number; signedAt: string }>;

type RouteScope = Readonly<{
  encounterId: string;
  patientId: string;
  managedPatientId: string;
  facilityId: string;
}>;

function unavailable(): never {
  throw new ApiPolicyError('vendor-unavailable', 503, 'The required current state is unavailable.');
}

async function signedQuery<T>(query: PromiseLike<{ value: T | null }[]>): Promise<T> {
  try {
    const [row] = await query;
    if (row?.value === undefined || row.value === null) unavailable();
    return row.value;
  } catch (error) {
    if (error instanceof postgres.PostgresError) {
      if (error.code === '42501') deny();
      if (error.code === 'P0412') {
        throw new ApiPolicyError(
          'version-conflict',
          409,
          'Refresh the current prescription before signing.',
        );
      }
      if (error.code === '55000' || error.code === '22023') unavailable();
    }
    throw error;
  }
}

function nativeArguments(tx: TransactionSql, request: PrescribingRequest) {
  const native = request.context;
  assertNativeAuthorityProfile(native, 'workforce_sensitive');
  if (
    native.aal !== 2 ||
    native.totpAt === null ||
    !native.facilityId ||
    native.caseId !== request.resourceId ||
    native.action !== 'signPrescription' ||
    native.purpose !== 'care'
  )
    deny();
  return tx`
    ${native.deploymentId}::uuid, ${native.admissionEpoch}::uuid, ${native.instanceId}::uuid,
    ${native.subjectId}::uuid, ${native.sessionId}::uuid, ${native.personId}::uuid,
    ${native.expiresAt}::bigint, ${native.totpAt}::bigint, ${native.facilityId}::uuid, ${request.resourceId}::uuid
  `;
}

// The route composition supplies trusted actor/action/root settings and shared
// admission before this routing lookup. The signing transaction verifies them.
export async function resolveSigningScope(
  tx: TransactionSql,
  admission: Readonly<{ deploymentId: string; admissionEpoch: string }>,
): Promise<RouteScope | undefined> {
  const [scope] = await tx<RouteScope[]>`
    SELECT * FROM clinical.f012_resolve_signing_scope_v1(
      ${admission.deploymentId}::uuid, ${admission.admissionEpoch}::uuid
    )
  `;
  return scope;
}

export function postgresSigningStore(
  protection: Feature012PayloadProtection,
): SigningStore<TransactionSql, LockedSigningTarget> {
  return {
    async lockTarget(tx, request, replay) {
      const target = await signedQuery(tx<{ value: LockedSigningTarget | null }[]>`
        SELECT clinical.f012_lock_signing_target_v1(${nativeArguments(tx, request)}, ${replay}::boolean) AS value
      `);
      if (
        target.patientId !== request.patientId ||
        target.managedPatientId !== request.managedPatientId ||
        target.encounterId !== request.encounterId
      )
        deny();
      return target;
    },
    inspectEffect(tx, request, preconditions) {
      return signedQuery(tx<{ value: SigningEvidence | null }[]>`
        SELECT clinical.f012_inspect_signing_v1(${nativeArguments(tx, request)},
          ${preconditions.version}::integer, ${preconditions.evidenceRevision}::text, 'effect'::text) AS value
      `);
    },
    inspectSigned(tx, request, preconditions, phase) {
      return signedQuery(tx<{ value: SignedBasis | null }[]>`
        SELECT clinical.f012_inspect_signing_v1(${nativeArguments(tx, request)},
          ${preconditions.version}::integer, ${preconditions.evidenceRevision}::text, ${phase}::text) AS value
      `);
    },
    async apply(tx, request, operation) {
      const { target } = operation;
      const effect = await signedQuery(tx<{ value: AppliedSigning | null }[]>`
        SELECT clinical.f012_apply_signing_v1(${nativeArguments(tx, request)},
          ${operation.version}::integer, ${operation.evidenceRevision}::text,
          ${operation.expectedStatementGeneration.toString()}::bigint, ${operation.signatureId}::uuid,
          ${request.requestId}::uuid
        ) AS value
      `);

      if (
        target.revisionId !== effect.signedRevisionId ||
        !Number.isSafeInteger(target.revisionVersion) ||
        target.revisionVersion < 1
      )
        unavailable();
      const draft = openDraft(protection, { ...target, version: target.revisionVersion });
      const expiry = Date.parse(draft.content.expiresAt);
      const instant = Date.parse(effect.signedAt);
      if (
        !Number.isFinite(expiry) ||
        !Number.isFinite(instant) ||
        expiry !== Date.parse(target.expiresAt) ||
        target.substitutionAllowed !== draft.content.substitutionAllowed
      )
        unavailable();
      const signedAt = new Date(instant).toISOString();
      return {
        ...effect,
        signedAt,
        prescription: {
          prescriptionRef: target.id,
          status: 'signed',
          version: effect.version,
          items: projectPrescriptionItems(draft.content.items),
          source: {
            sourceId: 'f012_prescription',
            sourceRevision: effect.signedRevisionId,
            sourceState: 'present',
            freshness: 'current',
            completeness: 'complete_within_declared_scope',
            knownScope: 'prescription',
            capturedAt: signedAt,
            overallAssessment: 'not_fully_checked',
          },
          signedAt,
          expiresAt: new Date(expiry).toISOString(),
          issues: [],
        },
      };
    },
  };
}

export function createPostgresSigningService(input: {
  repository: PostgresIdentityRepository;
  continuity: PostgresIdentityContinuityService;
  idempotency: PostgresIdempotencyStore;
  protection: Feature012PayloadProtection;
}) {
  return createSigningService({
    store: postgresSigningStore(input.protection),
    coordinator: createPostgresFeature012Coordinator<PrescribingSource>({ ...input, role: 'CLN' }),
  });
}
