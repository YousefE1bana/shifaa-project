import postgres, { type TransactionSql } from 'postgres';

import {
  createPostSignProjectionMutation,
  projectionUnavailable,
  type AppliedPostSignProjection,
  type PostSignProjectionMutation,
  type PostSignProjectionStore,
  type ProjectionGenerations,
  type ProjectionSource,
  type RetainedProjection,
} from '../../modules/feature-012/projections.js';
import { assertNativeAuthorityProfile } from '../../modules/feature-012/native-authority.js';
import type { PrescribingRequest } from '../../modules/feature-012/prescriptions.js';
import type { Feature012PayloadProtection } from '../../modules/feature-012/protection.js';
import { ApiPolicyError, deny } from '../../modules/identity-onboarding/errors.js';
import { idempotencyScopeHash } from '../../platform/idempotency.js';
import { createPostgresFeature012Coordinator } from './feature-012-receipts.js';
import type { PostgresIdentityContinuityService } from './identity-continuity-service.js';
import type { PostgresIdentityRepository } from './identity-repository.js';
import { PostgresIdempotencyStore } from './idempotency-store.js';

type Admission = Readonly<{
  kind: 'accepted_synthetic_projection';
  deploymentId: string;
  admissionEpoch: string;
}>;

export async function postProjectionSqlValue<T>(
  query: PromiseLike<{ value: T | null }[]>,
): Promise<T> {
  try {
    const rows = await query;
    const value = rows[0]?.value;
    if (rows.length !== 1 || value === undefined || value === null) projectionUnavailable();
    return value;
  } catch (error) {
    if (error instanceof postgres.PostgresError) {
      if (error.code === '42501') deny();
      if (error.code === 'P0412') {
        throw new ApiPolicyError('version-conflict', 409, 'Refresh the current projection.');
      }
      // A missing candidate installation, selected binding or invariant is an
      // unavailable operation, never a recomputation or legacy draft write.
      if (
        error.code === '42883' ||
        error.code === '55000' ||
        error.code === 'P0557' ||
        error.code === '23514' ||
        error.code === '22023'
      )
        projectionUnavailable();
    }
    throw error;
  }
}

function nativeArgs(tx: TransactionSql, request: PrescribingRequest) {
  const c = request.context;
  assertNativeAuthorityProfile(c, 'workforce_sensitive');
  if (
    c.action !== 'updatePrescription' ||
    c.caseId !== request.resourceId ||
    c.purpose !== 'care' ||
    c.aal !== 2 ||
    c.totpAt === null ||
    !c.facilityId
  )
    deny();
  return tx`
    ${c.deploymentId}::uuid, ${c.admissionEpoch}::uuid, ${c.instanceId}::uuid,
    ${c.subjectId}::uuid, ${c.sessionId}::uuid, ${c.personId}::uuid,
    ${c.expiresAt}::bigint, ${c.totpAt}::bigint, ${c.facilityId}::uuid,
    ${request.resourceId}::uuid, ${request.encounterId}::uuid,
    ${request.patientId}::uuid, ${request.managedPatientId}::uuid
  `;
}

function generation(value: unknown): bigint {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,18}$/.test(value)) projectionUnavailable();
  const n = BigInt(value);
  if (n >= 9_223_372_036_854_775_807n) projectionUnavailable();
  return n;
}

function postgresProjectionStore(): PostSignProjectionStore<TransactionSql> {
  return {
    async retain(tx, request): Promise<ProjectionGenerations> {
      const value = await postProjectionSqlValue(tx<{ value: Record<string, unknown> | null }[]>`
        SELECT clinical.f012_lock_post_sign_projection_v1(${nativeArgs(tx, request)}) AS value
      `);
      if (typeof value !== 'object' || Array.isArray(value)) projectionUnavailable();
      return {
        statements: generation(value['statements']),
        policy: generation(value['policy']),
        subject: generation(value['subject']),
      };
    },
    inspect(tx, request) {
      return postProjectionSqlValue(tx<{ value: RetainedProjection | null }[]>`
        SELECT clinical.f012_inspect_post_sign_projection_v1(${nativeArgs(tx, request)}) AS value
      `);
    },
    apply(tx, request, command, decision, generations) {
      const { body } = command;
      const p = body.action === 'release_patient_projection' && body.targets.prescription === true;
      const statements =
        body.action === 'release_patient_projection'
          ? (body.targets.medicationStatementRefs ?? [])
          : [];
      const releases = body.action === 'withdraw_patient_projection' ? body.releaseRefs : [];
      const reason = body.action === 'withdraw_patient_projection' ? body.reasonCategory : null;
      return postProjectionSqlValue(tx<{ value: AppliedPostSignProjection | null }[]>`
        SELECT clinical.f012_apply_post_sign_projection_v1(${nativeArgs(tx, request)},
          ${body.action}::text, ${body.expectedSignedRevisionRef}::uuid,
          ${body.expectedPrescriptionVersion}::integer, ${decision.priorControlVersion}::integer,
          ${decision.policyRevision}::integer, ${p}::boolean,
          ${tx.array([...statements])}::uuid[], ${tx.array([...releases])}::uuid[], ${reason}::text,
          ${generations.policy.toString()}::bigint, ${generations.statements.toString()}::bigint,
          ${generations.subject.toString()}::bigint, ${request.requestId}::uuid) AS value
      `);
    },
    async assertCurrent(tx, request, state) {
      const eventRef = state.phase === 'receipt' ? state.applied.eventRef : null;
      const ok = await postProjectionSqlValue(tx<{ value: boolean | null }[]>`
        SELECT clinical.f012_assert_post_sign_projection_v1(${nativeArgs(tx, request)},
          ${state.phase}::text, ${eventRef}::uuid) AS value
      `);
      if (ok !== true) deny();
    },
    async assertReplay(tx, request, action, version) {
      const ok = await postProjectionSqlValue(tx<{ value: boolean | null }[]>`
        SELECT clinical.f012_reauthorize_post_sign_projection_v1(${nativeArgs(tx, request)},
          ${action}::text, ${version}::integer) AS value
      `);
      if (ok !== true) deny();
    },
  };
}

/**
 * The ordinary T017 store and coordinator remain unchanged. T055's two
 * deferred obligations must run as the restricted projector after the
 * completed envelope exists, before the outer transaction can commit.
 */
class ProjectionReceiptStore extends PostgresIdempotencyStore {
  constructor(
    repository: PostgresIdentityRepository,
    key: Uint8Array,
    private readonly request: PrescribingRequest,
  ) {
    super(repository, key);
  }

  override async lockFeature012(...args: Parameters<PostgresIdempotencyStore['lockFeature012']>) {
    const [tx, scope] = args;
    if (
      scope.actor !== this.request.context.personId ||
      scope.resourceId !== this.request.resourceId ||
      scope.key !== this.request.key ||
      scope.method !== 'PATCH' ||
      scope.route !== '/v1/prescriptions/{prescriptionId}'
    )
      deny();
    const lock = await super.lockFeature012(...args);
    if (!lock) return undefined;
    const keyHash = idempotencyScopeHash('f012-key', JSON.stringify([scope.resourceId, scope.key]));
    // Still rank 1, before T017 calls NAC-1. The candidate independently
    // verifies and retains this exact original reservation, not a header/GUC.
    const ok = await postProjectionSqlValue(tx<{ value: boolean | null }[]>`
      SELECT clinical.f012_witness_post_projection_reservation_v1(${nativeArgs(tx, this.request)},
        ${lock.id}::uuid, ${keyHash}::text, ${lock.requestHash}::text) AS value
    `);
    if (ok !== true) projectionUnavailable();
    return lock;
  }

  override async completeFeature012(
    ...args: Parameters<PostgresIdempotencyStore['completeFeature012']>
  ): Promise<void> {
    const [tx, lock, targetId, status, envelope] = args;
    const version =
      envelope && typeof envelope === 'object' && 'version' in envelope
        ? envelope['version']
        : undefined;
    if (
      status !== 200 ||
      targetId !== this.request.resourceId ||
      typeof version !== 'number' ||
      !Number.isInteger(version) ||
      version < 2 ||
      version > 2_147_483_647
    )
      projectionUnavailable();
    await super.completeFeature012(...args);
    const ok = await postProjectionSqlValue(tx<{ value: boolean | null }[]>`
      SELECT clinical.f012_finalize_post_sign_projection_v1(${nativeArgs(tx, this.request)},
        ${lock.id}::uuid, ${version}::integer) AS value
    `);
    if (ok !== true) projectionUnavailable();
  }
}

export function postgresPostSignProjectionMutation(input: {
  repository: PostgresIdentityRepository;
  continuity: PostgresIdentityContinuityService;
  idempotencyKey: Uint8Array;
  protection: Feature012PayloadProtection;
  admission: Admission | null;
}): PostSignProjectionMutation | undefined {
  const { admission, repository, continuity, idempotencyKey, protection } = input;
  // A synthetic runtime flag alone or a guessed migration name does not
  // authorize this branch. The composition is deliberately unbound until an
  // exact independently verified admission is assigned to it.
  if (admission?.kind !== 'accepted_synthetic_projection') return undefined;
  return createPostSignProjectionMutation({
    store: postgresProjectionStore(),
    coordinator(request) {
      if (
        request.context.deploymentId !== admission.deploymentId ||
        request.context.admissionEpoch !== admission.admissionEpoch
      )
        deny();
      return createPostgresFeature012Coordinator<ProjectionSource>({
        repository,
        continuity,
        protection,
        role: 'CLN',
        idempotency: new ProjectionReceiptStore(repository, idempotencyKey, request),
      });
    },
  });
}
