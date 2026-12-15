import type { Feature012PrescriptionC } from '@shifaa/contracts/feature-012';
import postgres, { type TransactionSql } from 'postgres';

import {
  projectPrescriptionItems,
  type CancellationStore,
  type PrescribingRequest,
} from '../../modules/feature-012/prescriptions.js';
import type { Feature012PayloadProtection } from '../../modules/feature-012/protection.js';
import { ApiPolicyError, deny } from '../../modules/identity-onboarding/errors.js';
import { openDraft, type LockedDraft } from './feature-012-prescriptions.js';

type CancelTarget = LockedDraft & {
  patientId: string;
  managedPatientId: string;
  encounterId: string;
  revisionVersion: number;
  expiresAt: string;
  substitutionAllowed: boolean;
  signedAt?: string | null;
};

type Cancellation = {
  cancellationId: string;
  version: number;
  cancelledAt: string;
};

type RouteScope = Pick<CancelTarget, 'patientId' | 'managedPatientId' | 'encounterId'> & {
  facilityId: string;
};

function unavailable(): never {
  throw new ApiPolicyError('vendor-unavailable', 503, 'Cancellation state is unavailable.');
}

function isoTime(value: string): string {
  const instant = Date.parse(value);
  if (!Number.isFinite(instant)) unavailable();
  return new Date(instant).toISOString();
}

async function cancelQuery<T>(query: PromiseLike<{ value: T | null }[]>): Promise<T> {
  try {
    const [row] = await query;
    if (row?.value === undefined || row.value === null) unavailable();
    return row.value;
  } catch (error) {
    if (error instanceof postgres.PostgresError) {
      if (error.code === '42501') deny();
      if (error.code === 'P0412') {
        throw new ApiPolicyError('version-conflict', 409, 'Refresh the current prescription.');
      }
      if (error.code === '55000' || error.code === '22023') unavailable();
    }
    throw error;
  }
}

function nativeArguments(tx: TransactionSql, request: PrescribingRequest) {
  const native = request.context;
  return tx`
    ${native.deploymentId}::uuid, ${native.admissionEpoch}::uuid, ${native.instanceId}::uuid,
    ${native.subjectId}::uuid, ${native.sessionId}::uuid, ${native.personId}::uuid,
    ${native.expiresAt}::bigint, ${native.totpAt}::bigint, ${native.facilityId}::uuid,
    ${request.resourceId}::uuid
  `;
}

export async function resolveCancellationScope(
  tx: TransactionSql,
  admission: Readonly<{ deploymentId: string; admissionEpoch: string }>,
): Promise<RouteScope | undefined> {
  const [scope] = await tx<RouteScope[]>`
    SELECT * FROM clinical.f012_resolve_cancel_scope_v1(
      ${admission.deploymentId}::uuid, ${admission.admissionEpoch}::uuid
    )
  `;
  return scope;
}

function projectCancellation(
  protection: Feature012PayloadProtection,
  target: CancelTarget,
  result: Cancellation,
): Feature012PrescriptionC {
  if (!Number.isSafeInteger(target.revisionVersion) || target.revisionVersion < 1) unavailable();
  const draft = openDraft(protection, { ...target, version: target.revisionVersion });
  const expiresAt = isoTime(draft.content.expiresAt);
  if (
    expiresAt !== isoTime(target.expiresAt) ||
    draft.content.substitutionAllowed !== target.substitutionAllowed
  )
    unavailable();

  return {
    prescriptionRef: target.id,
    status: 'cancelled',
    version: result.version,
    items: projectPrescriptionItems(draft.content.items),
    source: {
      sourceId: 'f012_prescription',
      sourceRevision: target.revisionId,
      sourceState: 'present',
      freshness: 'current',
      completeness: 'complete_within_declared_scope',
      knownScope: 'prescription',
      capturedAt: result.cancelledAt,
      overallAssessment: 'not_fully_checked',
    },
    ...(target.signedAt && { signedAt: isoTime(target.signedAt) }),
    expiresAt,
    issues: [],
  };
}

export function postgresCancellationStore(
  protection: Feature012PayloadProtection,
): CancellationStore<TransactionSql, CancelTarget> {
  return {
    async lock(tx, request, replay) {
      const target = await cancelQuery(tx<{ value: CancelTarget | null }[]>`
        SELECT clinical.f012_lock_cancel_target_v1(${nativeArguments(tx, request)}, ${replay}::boolean) AS value
      `);
      if (
        target.patientId !== request.patientId ||
        target.managedPatientId !== request.managedPatientId ||
        target.encounterId !== request.encounterId
      )
        deny();
      return target;
    },
    async apply(tx, request, target, expected, reason) {
      const reasonBytes = Buffer.from(reason, 'utf8');
      try {
        const envelope = protection.seal(
          {
            field: 'prescription_cancellation_reason',
            resourceId: target.id,
            resourceVersion: expected + 1,
            retentionClass: 'PRESCRIPTION_DISPENSE',
          },
          reasonBytes,
        );
        const committed = await cancelQuery(tx<{ value: Cancellation | null }[]>`
          SELECT clinical.f012_apply_cancel_v1(${nativeArguments(tx, request)},
            ${expected}::integer, ${envelope.contractId}::text, ${envelope.keyRef}::text,
            ${Buffer.from(envelope.nonce)}::bytea, ${Buffer.from(envelope.ciphertext)}::bytea,
            ${Buffer.from(envelope.authTag)}::bytea, ${request.requestId}::uuid
          ) AS value
        `);
        const result = { ...committed, cancelledAt: isoTime(committed.cancelledAt) };
        return { ...result, prescription: projectCancellation(protection, target, result) };
      } finally {
        reasonBytes.fill(0);
      }
    },
    async authorize(tx, request, expected, phase) {
      const result = await cancelQuery(tx<{ value: Cancellation | null }[]>`
        SELECT clinical.f012_authorize_cancel_replay_v1(${nativeArguments(tx, request)},
          ${expected}::integer, ${phase}::text
        ) AS value
      `);
      return { ...result, cancelledAt: isoTime(result.cancelledAt) };
    },
  };
}
