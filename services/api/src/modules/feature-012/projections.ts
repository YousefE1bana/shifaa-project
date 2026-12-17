import {
  checkFeature012WireSchema,
  feature012HeaderSchemas,
  feature012Operations,
  Feature012PostSignProjectionReleaseSchema,
  Feature012PostSignProjectionWithdrawalSchema,
  Feature012ProjectionControlResultSchema,
  type Feature012PostSignProjectionRelease,
  type Feature012PostSignProjectionWithdrawal,
  type Feature012ProjectionControlResult,
} from '@shifaa/contracts/feature-012';
import {
  encodeFeature012Canonical,
  evaluateProjectionMutation,
  type ProjectionMutation,
  type ProjectionSnapshot,
  type ProjectionWorkforce,
} from '@shifaa/core/feature-012';

import { ApiPolicyError, deny } from '../identity-onboarding/errors.js';
import type { Feature012Mutation, Feature012Receipt } from './coordinator.js';
import { assertNativeAuthorityProfile } from './native-authority.js';
import type { PrescribingRequest } from './prescriptions.js';

export type PostSignProjectionBody =
  | Feature012PostSignProjectionRelease
  | Feature012PostSignProjectionWithdrawal;

const operation = 'updatePrescription';
const carrier = feature012Operations.find(({ operationId }) => operationId === operation);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
type ProjectionCommand = Readonly<{ body: PostSignProjectionBody; ifMatch: string }>;

export type PostSignProjectionMutation = (
  request: PrescribingRequest,
  command: ProjectionCommand,
) => Promise<Feature012Receipt>;

export function projectionUnavailable(): never {
  throw new ApiPolicyError('vendor-unavailable', 503, 'The required current state is unavailable.');
}

export function parseProjectionBody(body: unknown): PostSignProjectionBody | undefined {
  if (checkFeature012WireSchema(Feature012PostSignProjectionReleaseSchema, body))
    return body as Feature012PostSignProjectionRelease;
  if (checkFeature012WireSchema(Feature012PostSignProjectionWithdrawalSchema, body))
    return body as Feature012PostSignProjectionWithdrawal;
  return undefined;
}

function controlTag(resource: string, revision: string, version: number): string {
  return '"ppc:' + resource + ':' + revision + ':' + version + '"';
}

/** The wire allows both token shapes on PATCH; this branch permits only its exact strong ppc. */
export function requireProjectionCommand(
  resourceId: string,
  body: PostSignProjectionBody,
  ifMatch: unknown,
): ProjectionCommand {
  if (
    !uuid.test(resourceId) ||
    !uuid.test(body.expectedSignedRevisionRef) ||
    typeof ifMatch !== 'string' ||
    !checkFeature012WireSchema(feature012HeaderSchemas.UpdateIfMatch, ifMatch) ||
    ifMatch !==
      controlTag(resourceId, body.expectedSignedRevisionRef, body.expectedProjectionControlVersion)
  ) {
    throw new ApiPolicyError('validation-failed', 400, 'Invalid projection precondition.');
  }
  return { body, ifMatch };
}

function policyCommand(body: PostSignProjectionBody, ifMatch: string): ProjectionMutation {
  if (body.action === 'withdraw_patient_projection') return { ...body, ifMatch };
  const refs = body.targets.medicationStatementRefs;
  // TypeBox's closed union permits only the generated shape, but its static
  // intersection uses unknown for one optional branch. Narrow explicitly.
  if (
    refs !== undefined &&
    (!Array.isArray(refs) || !refs.every((ref: unknown) => typeof ref === 'string'))
  ) {
    throw new ApiPolicyError('validation-failed', 400, 'Invalid projection selection.');
  }
  return {
    ...body,
    ifMatch,
    targets: {
      ...(body.targets.prescription === true ? { prescription: true } : {}),
      ...(refs !== undefined ? { medicationStatementRefs: refs } : {}),
    },
  };
}

export type ProjectionSource =
  | Readonly<{ producer: 'f012_projection_policy'; scope: 'deployment' }>
  | Readonly<{
      producer: 'f012_prescribed_statements' | 'f012_subject_projection';
      scope: string;
    }>;

export type ProjectionGenerations = Readonly<{
  policy: bigint;
  statements: bigint;
  subject: bigint;
}>;

type Decision = Extract<ReturnType<typeof evaluateProjectionMutation>, { kind: 'allowed' }>;

export type RetainedProjection = Readonly<{
  snapshot: ProjectionSnapshot;
  actor: ProjectionWorkforce;
}>;
type ChangedTarget = Readonly<{ kind: 'P' | 'M'; ref: string; releaseRef: string }>;

export type AppliedPostSignProjection = Readonly<{
  eventRef: string;
  receiptRef: string;
  resourceRef: string;
  signedRevisionRef: string;
  prescriptionVersion: number;
  priorControlVersion: number;
  resultingControlVersion: number;
  action: PostSignProjectionBody['action'];
  issuedAt: string;
  changed: readonly ChangedTarget[];
}>;

export interface PostSignProjectionStore<Tx> {
  /** Retains C2-specific generations first, then exact signed case, local authority and control. */
  retain(tx: Tx, request: PrescribingRequest): Promise<ProjectionGenerations>;
  /** Complete guarded case, committed sign/P3, control and exact selected-effect histories. */
  inspect(tx: Tx, request: PrescribingRequest): Promise<RetainedProjection>;
  apply(
    tx: Tx,
    request: PrescribingRequest,
    command: ProjectionCommand,
    decision: Decision,
    generations: ProjectionGenerations,
  ): Promise<AppliedPostSignProjection>;
  assertCurrent(
    tx: Tx,
    request: PrescribingRequest,
    intent: { phase: 'receipt'; applied: AppliedPostSignProjection } | { phase: 'replay' },
  ): Promise<void>;
  /** Independent current disclosure authorization for the exact completed original key. */
  assertReplay(
    tx: Tx,
    request: PrescribingRequest,
    action: PostSignProjectionBody['action'],
    receiptVersion: number,
  ): Promise<void>;
}

function requireCurrentContext(request: PrescribingRequest): void {
  const { context } = request;
  assertNativeAuthorityProfile(context, 'workforce_sensitive');
  if (
    context.action !== operation ||
    context.caseId !== request.resourceId ||
    context.purpose !== 'care' ||
    !context.facilityId ||
    context.aal !== 2 ||
    context.totpAt === null ||
    !uuid.test(request.patientId) ||
    !uuid.test(request.managedPatientId) ||
    !uuid.test(request.encounterId)
  )
    deny();
}

function refuse(decision: Exclude<ReturnType<typeof evaluateProjectionMutation>, Decision>): never {
  switch (decision.kind) {
    case 'invalid_input':
      throw new ApiPolicyError('validation-failed', 400, 'Invalid projection request.');
    case 'unauthenticated':
      throw new ApiPolicyError('authentication-required', 401, 'Sign in to continue.');
    case 'conflict':
      throw new ApiPolicyError('version-conflict', 409, 'Refresh the current projection.');
    case 'denied':
      return deny();
    case 'unavailable':
      return projectionUnavailable();
  }
}

function assertSnapshot(request: PrescribingRequest, retained: RetainedProjection): void {
  const { context, resourceId, patientId } = request;
  const { snapshot, actor } = retained;
  // Corresponds to the RLS projection, never copied from the request body.
  if (
    snapshot.binding.deploymentId !== context.deploymentId ||
    snapshot.binding.prescriptionRef !== resourceId ||
    snapshot.binding.subjectPersonId !== patientId ||
    snapshot.binding.facilityId !== context.facilityId ||
    snapshot.subject.admissionEpoch !== context.admissionEpoch ||
    actor.native.kind !== 'current' ||
    actor.native.personId !== context.personId ||
    actor.native.accountId !== context.subjectId ||
    actor.native.sessionId !== context.sessionId ||
    actor.native.expiresAtSeconds !== context.expiresAt ||
    actor.qualifyingTotpAtSeconds !== context.totpAt
  )
    deny();
}

function response(
  request: PrescribingRequest,
  command: ProjectionCommand,
  decision: Decision,
  applied: AppliedPostSignProjection,
): Feature012ProjectionControlResult {
  const { body } = command;
  if (
    applied.action !== body.action ||
    applied.resourceRef !== request.resourceId ||
    applied.signedRevisionRef !== body.expectedSignedRevisionRef ||
    applied.prescriptionVersion !== body.expectedPrescriptionVersion ||
    applied.priorControlVersion !== decision.priorControlVersion ||
    applied.resultingControlVersion !== decision.nextControlVersion ||
    !uuid.test(applied.eventRef) ||
    !uuid.test(applied.receiptRef) ||
    !Number.isFinite(Date.parse(applied.issuedAt)) ||
    applied.changed.length !== decision.targets.length
  )
    projectionUnavailable();
  const changes = new Map(applied.changed.map((row) => [row.kind + ':' + row.ref, row]));
  const refs: string[] = [];
  for (const target of decision.targets) {
    const row = changes.get(target.kind + ':' + target.ref);
    if (
      !row ||
      !uuid.test(row.releaseRef) ||
      (body.action === 'withdraw_patient_projection' && target.releaseRef !== row.releaseRef)
    ) {
      projectionUnavailable();
    }
    refs.push(row.releaseRef);
  }
  const version = applied.resultingControlVersion;
  const result: Feature012ProjectionControlResult = {
    kind: 'projection_control',
    action: applied.action,
    prescriptionRef: applied.resourceRef,
    signedRevisionRef: applied.signedRevisionRef,
    prescriptionVersion: applied.prescriptionVersion,
    projectionControlVersion: version,
    changedReleaseRefs: refs,
    receipt: {
      receiptId: applied.receiptRef,
      requestId: request.requestId,
      committedAt: new Date(applied.issuedAt).toISOString(),
      resourceVersion: version,
      simulationOnly: true,
    },
  };
  if (!checkFeature012WireSchema(Feature012ProjectionControlResultSchema, result))
    projectionUnavailable();
  return result;
}

export function createPostSignProjectionMutation<Tx>(input: {
  store: PostSignProjectionStore<Tx>;
  coordinator: (request: PrescribingRequest) => {
    execute(mutation: Feature012Mutation<Tx, ProjectionSource>): Promise<Feature012Receipt>;
  };
}): PostSignProjectionMutation {
  if (!carrier || carrier.method !== 'PATCH') throw new Error('Missing approved C2 PATCH');
  const { store } = input;
  const requestPath = '/v1' + carrier.path;
  return (request, command) => {
    requireCurrentContext(request);
    // Defensive check for non-HTTP composition; never reinterpret a failed shape as a draft.
    const body = parseProjectionBody(command.body);
    if (!body) throw new ApiPolicyError('validation-failed', 400, 'Invalid projection request.');
    requireProjectionCommand(request.resourceId, body, command.ifMatch);

    let generations: ProjectionGenerations | undefined;
    let decision: Decision | undefined;
    let applied: AppliedPostSignProjection | undefined;
    return input.coordinator(request).execute({
      context: request.context,
      request: {
        method: 'PATCH',
        action: operation,
        route: requestPath,
        resourceId: request.resourceId,
        key: request.key,
        ifMatch: command.ifMatch,
        body,
      },
      sources: [],
      // Existing committed sign/P3 is inspected, not rederived. There is no
      // F011 content, allergy, review or clinical evidence capture on this branch.
      async retainF011() {},
      async retainAggregates(tx, replay) {
        if (replay && replay.targetId !== request.resourceId) deny();
        decision = undefined;
        applied = undefined;
        generations = undefined;
        // C2 retains rank 3 itself: exact authorization is established before
        // classifying an absent subject clock. Shared generation errors remain unchanged.
        generations = await store.retain(tx, request);
      },
      async retainAuthority() {
        // The projection SQL already retains ranks 3, 5, 6 and 7, in that order.
      },
      async retainProjection() {},
      async capture() {
        return [];
      },
      async requireCurrent(tx, phase, actionAt) {
        if (phase === 'effect') {
          const retained = await store.inspect(tx, request);
          assertSnapshot(request, retained);
          const choice = evaluateProjectionMutation(
            Date.parse(actionAt),
            retained.snapshot,
            retained.actor,
            policyCommand(body, command.ifMatch),
          );
          if (choice.kind !== 'allowed') refuse(choice);
          decision = choice;
        } else if (phase === 'receipt') {
          if (!applied) projectionUnavailable();
          await store.assertCurrent(tx, request, { phase, applied });
        } else {
          // Called before original-key hash equality is checked. Recheck only
          // trusted context here, never select targets from a changed request.
          await store.assertCurrent(tx, request, { phase });
        }
      },
      async authorizeReplay(tx, receipt) {
        if (
          receipt.targetId !== request.resourceId ||
          receipt.binding.admissionEpoch !== request.context.admissionEpoch ||
          receipt.binding.evidenceDigest !== null ||
          receipt.binding.assignmentId !== null ||
          receipt.binding.rosterRevision !== null
        )
          deny();
        await store.assertReplay(tx, request, body.action, receipt.targetVersion);
      },
      async apply(tx) {
        if (!decision || !generations) projectionUnavailable();
        applied = await store.apply(tx, request, command, decision, generations);
        const document = response(request, command, decision, applied);
        return {
          targetId: document.prescriptionRef,
          targetVersion: document.projectionControlVersion,
          requestId: request.requestId,
          status: 200,
          language: request.language,
          etag: controlTag(
            document.prescriptionRef,
            document.signedRevisionRef,
            document.projectionControlVersion,
          ),
          body: encodeFeature012Canonical(document),
          evidenceDigest: null,
          assignmentId: null,
          rosterRevision: null,
        };
      },
      // SQL owns the exact rank-8 audit/outbox/event binding. Its event trigger
      // advances subject generation; do not advance it again in the coordinator.
      async appendAudit() {},
      async appendOutbox() {},
    });
  };
}
