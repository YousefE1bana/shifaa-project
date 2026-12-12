import { createHash, randomUUID } from 'node:crypto';
import {
  checkFeature012WireSchema,
  Feature012AcknowledgeRequestSchema,
  Feature012AssignmentRequestSchema,
  Feature012DecisionRequestSchema,
  Feature012NormalOverrideRequestSchema,
  Feature012ReviewQuerySchema,
  feature012Operations,
  feature012ResponseSchemas,
  type Feature012AcknowledgeRequest,
  type Feature012Acknowledgement,
  type Feature012AssignmentRequest,
  type Feature012AssignmentResult,
  type Feature012DecisionRequest,
  type Feature012DecisionResult,
  type Feature012DetailResult,
  type Feature012DiscoverQuery,
  type Feature012DiscoverResult,
  type Feature012NormalOverrideRequest,
  type Feature012OverrideResult,
  type Feature012ReviewQuery,
  type Feature012ReviewResult,
} from '@shifaa/contracts/feature-012';
import {
  assignmentEffectiveDeadline,
  encodeFeature012Canonical,
  evaluateAssignmentTransition,
  evaluateNormalRequest,
  evaluateReviewDecision,
  evaluateWarningAcknowledgement,
  normalOverridePayloadDigest,
  relianceDigest,
  type Feature012CanonicalValue,
  type ReviewEvidence,
  type ReviewState,
} from '@shifaa/core/feature-012';

import { ApiPolicyError, deny } from '../identity-onboarding/errors.js';
import type { Feature012Effect, Feature012Mutation, Feature012Receipt } from './coordinator.js';
import {
  assertNativeAuthorityProfile,
  type ServerVerifiedNativeContext,
} from './native-authority.js';
import type { PrescribingSource } from './evidence.js';
import type { AssignedReview, CapturedSetValidation } from './reviewer-authorization.js';

export type ReviewSource =
  | PrescribingSource
  | { producer: 'f012_reviewer_roster'; scope: 'deployment' };

export type ReviewReadRequest = Readonly<{
  context: ServerVerifiedNativeContext;
  requestId: string;
}>;

export type ReviewMutationRequest = ReviewReadRequest &
  Readonly<{
    resourceId: string;
    key: string;
    language: 'ar-EG' | 'en-EG';
  }>;

export type ReviewCommand =
  | { action: 'acknowledgeWarning'; body: Feature012AcknowledgeRequest }
  | { action: 'requestContraindicatedOverride'; body: Feature012NormalOverrideRequest }
  | {
      action: 'transitionOverrideReviewAssignment';
      body: Feature012AssignmentRequest;
      ifMatch: string;
    }
  | { action: 'decideOverride'; body: Feature012DecisionRequest; ifMatch: string };

type IssueCommand = Extract<
  ReviewCommand,
  { action: 'acknowledgeWarning' | 'requestContraindicatedOverride' }
>;
type CaseCommand = Exclude<ReviewCommand, IssueCommand>;
type ReviewLane = Feature012AssignmentRequest['lane'];

export type ReviewIssueState = Readonly<{
  issueId: string;
  facilityId: string;
  prescriptionId: string;
  patientId: string;
  context: string | null;
  category: 'warning' | 'contraindicated' | 'informational';
  evidence: ReviewEvidence;
  earlierBound?: number;
  history: Parameters<typeof evaluateNormalRequest>[1]['history'];
}>;

export type ReviewCaseState = Readonly<{
  overrideId: string;
  facilityId: string;
  lane: ReviewLane;
  laneId: string;
  pathway: 'normal' | 'emergency';
  policy: ReviewState;
  requestPayloadDigest: string;
  currentAssignment?: {
    id: string;
    version: number;
    designationId: string;
    designationVersion: number;
    originalRosterRevision: number;
    expiresAt: string;
  };
  designation?: { id: string; version: number; rosterRevision: number; expiresAt: string };
}>;

type EffectBinding = Readonly<{
  ref: string;
  resourceVersion: number;
  evidenceRevision: string;
}>;

export type ReviewEffect = EffectBinding &
  (
    | (Extract<IssueCommand, { action: 'acknowledgeWarning' }> & {
        issue: ReviewIssueState;
        acknowledgementDigest: string;
      })
    | (Extract<IssueCommand, { action: 'requestContraindicatedOverride' }> & {
        issue: ReviewIssueState;
        laneId: string;
        payloadDigest: string;
      })
    | (Omit<Extract<CaseCommand, { action: 'transitionOverrideReviewAssignment' }>, 'ifMatch'> & {
        reviewCase: ReviewCaseState;
        assignmentVersion: number;
      })
    | (Omit<Extract<CaseCommand, { action: 'decideOverride' }>, 'ifMatch'> & {
        reviewCase: ReviewCaseState;
        assignmentVersion: number;
        signatureRef: string;
        relianceDigest: string;
        laneState: 'approved' | 'rejected';
        requestState: 'live' | 'rejected';
      })
  );

export type ReviewApplied = Readonly<{ actionAt: string; assignmentExpiresAt?: string }>;
export type ReviewReadback = Pick<Feature012Receipt, 'targetId' | 'targetVersion' | 'binding'>;
type ReadbackPhase = 'receipt' | 'replay';
export type ReviewDetailValidation = CapturedSetValidation | Readonly<{ status: 'conflict' }>;
type EvidenceUse = 'decision-effect' | Readonly<{ kind: 'decision-readback'; decisionId: string }>;

export interface ReviewStore<Tx> {
  // These ports use the retained connection and follow the coordinator's
  // source → aggregate → authority lock order. Replay target is opaque.
  retainSources(
    tx: Tx,
    request: ReviewMutationRequest,
    command: ReviewCommand,
    lockGeneration: (source: ReviewSource) => Promise<bigint>,
  ): Promise<void>;
  retainAggregates(
    tx: Tx,
    request: ReviewMutationRequest,
    command: ReviewCommand,
    replayTarget?: string,
  ): Promise<void>;
  retainAuthority(
    tx: Tx,
    request: ReviewMutationRequest,
    command: ReviewCommand,
    replayTarget?: string,
  ): Promise<void>;
  readIssue(
    tx: Tx,
    request: ReviewMutationRequest,
    command: IssueCommand,
    actionAt: string,
  ): Promise<ReviewIssueState | undefined>;
  readCase(
    tx: Tx,
    request: ReviewMutationRequest,
    command: CaseCommand,
    actionAt: string,
  ): Promise<ReviewCaseState | undefined>;
  validateDetailSelector(
    tx: Tx,
    native: ServerVerifiedNativeContext,
    expected: AssignedReview,
  ): Promise<ReviewDetailValidation>;
  validateAssignedEvidence(
    tx: Tx,
    native: ServerVerifiedNativeContext,
    expected: AssignedReview,
    use: EvidenceUse,
  ): Promise<CapturedSetValidation>;
  apply(tx: Tx, request: ReviewMutationRequest, effect: ReviewEffect): Promise<ReviewApplied>;
  appendAudit(
    tx: Tx,
    request: ReviewMutationRequest,
    effect: ReviewEffect,
    applied: ReviewApplied,
  ): Promise<void>;
  appendOutbox(
    tx: Tx,
    request: ReviewMutationRequest,
    effect: ReviewEffect,
    applied: ReviewApplied,
  ): Promise<void>;
  // Runs before checking the submitted body hash, without selecting on that body.
  authorizeReplayTarget(
    tx: Tx,
    request: ReviewMutationRequest,
    targetId: string,
    actionAt: string,
  ): Promise<boolean>;
  authorizeReadback(
    tx: Tx,
    request: ReviewMutationRequest,
    command: ReviewCommand,
    receipt: ReviewReadback,
    actionAt: string,
    phase: ReadbackPhase,
  ): Promise<boolean>;
  // Shared admission, exact native authority and a bounded READ COMMITTED read.
  read<T>(native: ServerVerifiedNativeContext, work: (tx: Tx) => Promise<T>): Promise<T>;
  discover(
    tx: Tx,
    request: ReviewReadRequest,
    query: Feature012DiscoverQuery,
  ): Promise<Feature012DiscoverResult>;
  detail(
    tx: Tx,
    native: ServerVerifiedNativeContext,
    expected: AssignedReview,
    validatedBinding: string,
  ): Promise<Feature012DetailResult | undefined>;
}

const mutationSchemas = {
  acknowledgeWarning: Feature012AcknowledgeRequestSchema,
  requestContraindicatedOverride: Feature012NormalOverrideRequestSchema,
  transitionOverrideReviewAssignment: Feature012AssignmentRequestSchema,
  decideOverride: Feature012DecisionRequestSchema,
};

function unavailable(): never {
  throw new ApiPolicyError('vendor-unavailable', 503, 'The required current state is unavailable.');
}

function conflict(): never {
  throw new ApiPolicyError(
    'version-conflict',
    409,
    'Refresh the current review before continuing.',
  );
}

function invalidRequest(): never {
  throw new ApiPolicyError('validation-failed', 400, 'Invalid review request.');
}

function transitionInvalid(): never {
  throw new ApiPolicyError(
    'state-transition-invalid',
    409,
    'The current review cannot make this transition.',
  );
}

function databaseMilliseconds(actionAt: string): number {
  const milliseconds = Date.parse(actionAt);
  if (!Number.isFinite(milliseconds)) unavailable();
  return milliseconds;
}

function databaseTime(actionAt: string): string {
  return new Date(databaseMilliseconds(actionAt)).toISOString();
}

function requireWorkforce(
  native: ServerVerifiedNativeContext,
  action: ReviewCommand['action'] | 'getOverrideReviewCases',
  caseId: string | null,
): void {
  assertNativeAuthorityProfile(native, 'workforce_sensitive');
  if (
    native.action !== action ||
    native.caseId !== caseId ||
    !native.facilityId ||
    native.purpose !== 'care'
  )
    deny();
  if (native.aal !== 2 || native.totpAt === null) {
    throw new ApiPolicyError('mfa-required', 403, 'Complete the required verification.');
  }
}

type Refusal = { kind: 'denied' | 'unavailable' | 'conflict' | 'invalid_input' };

function refuse(refusal: Refusal): never {
  switch (refusal.kind) {
    case 'unavailable':
      return unavailable();
    case 'conflict':
      return conflict();
    case 'invalid_input':
      throw new ApiPolicyError('validation-failed', 422, 'The review input cannot be applied.');
    case 'denied':
      return deny();
  }
}

function prepareIssueEffect(
  native: ServerVerifiedNativeContext,
  command: IssueCommand,
  issue: ReviewIssueState,
  actionAt: string,
): ReviewEffect {
  if (issue.facilityId !== native.facilityId || issue.issueId !== native.caseId) deny();
  if (issue.evidence.status === 'stale') conflict();
  const common = {
    ref: randomUUID(),
    resourceVersion: 1,
    evidenceRevision: command.body.evidenceRevision,
    issue,
  };
  if (command.action === 'acknowledgeWarning') {
    const { body } = command;
    if (issue.category !== 'warning' || issue.context !== body.context) deny();
    const evaluation = evaluateWarningAcknowledgement(
      issue.context,
      {
        reason: body.structuredReason,
        justification: body.justification,
        evidenceRevision: body.evidenceRevision,
        ...(body.monitoringPlan !== undefined && { monitoring: body.monitoringPlan }),
      },
      issue.evidence,
    );
    if (evaluation.kind !== 'allowed') refuse(evaluation);
    const acknowledgementDigest = createHash('sha256')
      .update(
        encodeFeature012Canonical([
          issue.issueId,
          native.personId,
          native.subjectId,
          body.context,
          body.evidenceRevision,
          body.structuredReason,
          body.justification,
          body.monitoringPlan ?? null,
        ]),
      )
      .digest('hex');
    return { ...common, ...command, acknowledgementDigest };
  }

  if (issue.category !== 'contraindicated' || issue.context !== 'N') deny();
  const { body } = command;
  const evaluation = evaluateNormalRequest(
    {
      context: body.context,
      rationale: body.rationale,
      alternatives: body.alternativesConsidered,
      monitoring: body.monitoringPlan,
      expiresAt: Date.parse(body.expiresAt),
      evidenceRevision: body.evidenceRevision,
      ...(body.predecessorRequestRef !== undefined && {
        predecessorRef: body.predecessorRequestRef,
      }),
    },
    {
      createdAt: databaseMilliseconds(actionAt),
      evidence: issue.evidence,
      history: issue.history,
      ...(issue.earlierBound !== undefined && { earlierBound: issue.earlierBound }),
    },
  );
  if (evaluation.kind !== 'allowed') refuse(evaluation);
  return {
    ...common,
    ...command,
    laneId: randomUUID(),
    payloadDigest: normalOverridePayloadDigest(body),
  };
}

function caseAuthority(
  native: ServerVerifiedNativeContext,
  reviewCase: ReviewCaseState,
  actionAt: string,
): ReviewState {
  const { policy } = reviewCase;
  if (
    reviewCase.pathway !== 'normal' ||
    reviewCase.lane !== 'pharmacist' ||
    reviewCase.overrideId !== native.caseId ||
    reviewCase.facilityId !== native.facilityId ||
    policy.reviewer.personId !== native.personId ||
    policy.reviewer.accountId !== native.subjectId ||
    [policy.requesterPersonId, policy.attendingPersonId, policy.otherLanePersonId].includes(
      native.personId,
    )
  )
    deny();
  if (policy.reviewer.authority === 'unavailable') unavailable();
  if (policy.reviewer.authority !== 'current') deny();
  return { ...policy, now: databaseMilliseconds(actionAt) };
}

function assignmentOwner(state: ReviewState, reviewCase: ReviewCaseState) {
  const { currentAssignment } = reviewCase;
  if (state.holder.status === 'unknown') unavailable();
  if (
    !currentAssignment ||
    state.holder.status !== 'held' ||
    state.holder.assignmentRef !== currentAssignment.id ||
    state.holder.personId !== state.reviewer.personId ||
    state.holder.accountId !== state.reviewer.accountId
  )
    deny();
  return currentAssignment;
}

function verifyReviewEvidence(state: ReviewState): void {
  if (state.evidence.status === 'unavailable' || state.evidence.status === 'unknown') unavailable();
  if (
    state.evidence.status !== 'current' ||
    state.evidence.revision !== state.binding.evidenceRevision
  ) {
    conflict();
  }
}

function pending(state: ReviewState): boolean {
  return state.requestState === 'live' && state.decisionState === 'pending';
}

function nextVersion(version: number): number {
  if (version >= 2_147_483_647) conflict();
  return version + 1;
}

function prepareCaseEffect(
  native: ServerVerifiedNativeContext,
  command: CaseCommand,
  reviewCase: ReviewCaseState,
  actionAt: string,
): ReviewEffect {
  const state = caseAuthority(native, reviewCase, actionAt);
  const { body } = command;
  const assignment =
    command.action === 'decideOverride' || command.body.action === 'release_own'
      ? assignmentOwner(state, reviewCase)
      : undefined;
  if (state.now >= state.requestExpiresAt) transitionInvalid();
  if (
    assignment &&
    state.holder.status === 'held' &&
    state.now >= assignmentEffectiveDeadline(state.holder)
  ) {
    transitionInvalid();
  }
  verifyReviewEvidence(state);
  const common = {
    body,
    reviewCase,
    resourceVersion: nextVersion(state.binding.requestVersion),
    assignmentVersion: nextVersion(state.binding.assignmentVersion),
    evidenceRevision: body.evidenceRevision,
  };
  if (command.action === 'transitionOverrideReviewAssignment') {
    if (command.body.action === 'release_own') {
      if (!assignment) deny();
      if (state.requestState !== 'live' && state.requestState !== 'rejected') transitionInvalid();
    } else if (!pending(state)) {
      transitionInvalid();
    }
    const evaluation = evaluateAssignmentTransition(state, command.body, command.body.action);
    if (evaluation.kind === 'denied') transitionInvalid();
    if (evaluation.kind !== 'allowed') refuse(evaluation);
    if (!assignment) {
      const { designation } = reviewCase;
      if (!designation || designation.rosterRevision !== state.binding.rosterRevision)
        unavailable();
      if (databaseMilliseconds(designation.expiresAt) <= state.now) deny();
    }
    return {
      ...common,
      action: command.action,
      body: command.body,
      ref: assignment?.id ?? randomUUID(),
    };
  }

  if (!assignment) deny();
  if (!pending(state)) transitionInvalid();
  if (command.body.comment.trim().length === 0) {
    throw new ApiPolicyError('validation-failed', 422, 'The review input cannot be applied.');
  }
  const evaluation = evaluateReviewDecision(
    state,
    command.body,
    assignment.id,
    command.body.decision,
  );
  if (evaluation.kind !== 'allowed') refuse(evaluation);
  if (!/^[a-f0-9]{64}$/.test(reviewCase.requestPayloadDigest)) unavailable();
  return {
    ...common,
    action: command.action,
    body: command.body,
    ref: randomUUID(),
    signatureRef: randomUUID(),
    relianceDigest: relianceDigest({
      clinicalEvidenceDigest: state.binding.evidenceRevision,
      requestId: reviewCase.overrideId,
      requestPayloadDigest: reviewCase.requestPayloadDigest,
      lane: reviewCase.lane,
      assignmentId: assignment.id,
      assignmentVersion: assignment.version,
      designationId: assignment.designationId,
      designationVersion: assignment.designationVersion,
      rosterRevision: assignment.originalRosterRevision,
    }),
    laneState: evaluation.laneState,
    requestState: evaluation.requestState,
  };
}

function effectResponse(
  request: ReviewMutationRequest,
  effect: ReviewEffect,
  applied: ReviewApplied,
) {
  const actionAt = databaseTime(applied.actionAt);
  const receipt = {
    receiptId: randomUUID(),
    requestId: request.requestId,
    committedAt: actionAt,
    resourceVersion: effect.resourceVersion,
    simulationOnly: true,
  } as const;

  switch (effect.action) {
    case 'acknowledgeWarning':
      return {
        acknowledgementRef: effect.ref,
        issueRef: effect.issue.issueId,
        evidenceRevision: effect.evidenceRevision,
        acknowledgedAt: actionAt,
        receipt,
      } satisfies Feature012Acknowledgement;
    case 'requestContraindicatedOverride':
      return {
        overrideRef: effect.ref,
        requestVersion: effect.resourceVersion,
        evidenceRevision: effect.evidenceRevision,
        pathway: 'normal',
        state: 'live',
        expiresAt: databaseTime(effect.body.expiresAt),
        lanes: [{ lane: 'pharmacist', assignmentVersion: 1, decisionState: 'pending' }],
        receipt,
      } satisfies Feature012OverrideResult;
    case 'transitionOverrideReviewAssignment': {
      if (!applied.assignmentExpiresAt) unavailable();
      const releasing = effect.body.action === 'release_own';
      return {
        assignmentRef: effect.ref,
        requestVersion: effect.resourceVersion,
        assignmentVersion: effect.assignmentVersion,
        evidenceRevision: effect.evidenceRevision,
        expiresAt: databaseTime(applied.assignmentExpiresAt),
        transition: effect.body.action,
        allowedActions: releasing
          ? pending(effect.reviewCase.policy)
            ? ['claim']
            : []
          : ['detail', 'release_own', 'approve', 'reject'],
        receipt,
      } satisfies Feature012AssignmentResult;
    }
    case 'decideOverride':
      return {
        decisionRef: effect.ref,
        overrideRef: effect.reviewCase.overrideId,
        lane: effect.reviewCase.lane,
        decision: effect.body.decision,
        requestVersion: effect.resourceVersion,
        assignmentVersion: effect.assignmentVersion,
        evidenceRevision: effect.evidenceRevision,
        decidedAt: actionAt,
        receipt,
      } satisfies Feature012DecisionResult;
  }
}

function effectReceiptBinding(
  native: ServerVerifiedNativeContext,
  effect: ReviewEffect,
): ReviewReadback {
  return {
    targetId: effect.ref,
    targetVersion: effect.resourceVersion,
    binding: {
      personId: native.personId,
      deploymentId: native.deploymentId,
      admissionEpoch: native.admissionEpoch,
      facilityId: native.facilityId,
      caseId: native.caseId,
      action: native.action,
      purpose: native.purpose,
      evidenceDigest: effect.evidenceRevision,
      assignmentId:
        effect.action === 'transitionOverrideReviewAssignment'
          ? effect.ref
          : effect.action === 'decideOverride'
            ? (effect.reviewCase.currentAssignment?.id ?? null)
            : null,
      rosterRevision: 'reviewCase' in effect ? effect.body.rosterRevision : null,
    },
  };
}

function assignedSelector(reviewCase: ReviewCaseState, assignmentId: string): AssignedReview {
  return {
    overrideId: reviewCase.overrideId,
    lane: reviewCase.lane,
    assignmentId,
    ...reviewCase.policy.binding,
  };
}

function requireValidBinding(proof: ReviewDetailValidation, expected: AssignedReview): string {
  if (proof.status === 'conflict') conflict();
  if (proof.status === 'invalid') deny();
  if (proof.status !== 'valid' || proof.binding !== expected.evidenceRevision) unavailable();
  return proof.binding;
}

function isCaseCommand(command: ReviewCommand): command is CaseCommand {
  return (
    command.action === 'transitionOverrideReviewAssignment' || command.action === 'decideOverride'
  );
}

export function createReviewService<Tx>({
  store,
  coordinator,
}: {
  store: ReviewStore<Tx>;
  coordinator: {
    execute(mutation: Feature012Mutation<Tx, ReviewSource>): Promise<Feature012Receipt>;
  };
}) {
  async function reauthorizeReadback(
    tx: Tx,
    request: ReviewMutationRequest,
    command: ReviewCommand,
    receipt: ReviewReadback,
    actionAt: string,
    phase: ReadbackPhase,
  ): Promise<void> {
    const native = request.context;
    if (
      receipt.binding.admissionEpoch !== native.admissionEpoch ||
      receipt.binding.action !== command.action ||
      !receipt.binding.evidenceDigest ||
      !(await store.authorizeReadback(tx, request, command, receipt, actionAt, phase))
    )
      deny();
    if (command.action !== 'decideOverride') return;
    const reviewCase = await store.readCase(tx, request, command, actionAt);
    if (!reviewCase) deny();
    const state = caseAuthority(native, reviewCase, actionAt);
    const assignment = assignmentOwner(state, reviewCase);
    if (
      state.decisionState === 'pending' ||
      receipt.binding.assignmentId !== assignment.id ||
      receipt.binding.evidenceDigest !== state.binding.evidenceRevision
    )
      deny();
    verifyReviewEvidence(state);
    const expected = assignedSelector(reviewCase, assignment.id);
    requireValidBinding(
      await store.validateAssignedEvidence(tx, native, expected, {
        kind: 'decision-readback',
        decisionId: receipt.targetId,
      }),
      expected,
    );
  }

  async function prepareMutation(
    tx: Tx,
    request: ReviewMutationRequest,
    command: ReviewCommand,
    actionAt: string,
  ): Promise<ReviewEffect> {
    const native = request.context;
    if (!isCaseCommand(command)) {
      const issue = await store.readIssue(tx, request, command, actionAt);
      if (!issue) deny();
      return prepareIssueEffect(native, command, issue, actionAt);
    }

    const reviewCase = await store.readCase(tx, request, command, actionAt);
    if (!reviewCase) deny();
    const prepared = prepareCaseEffect(native, command, reviewCase, actionAt);
    if (prepared.action === 'decideOverride') {
      const assignmentId = reviewCase.currentAssignment?.id;
      if (!assignmentId) deny();
      const expected = assignedSelector(reviewCase, assignmentId);
      requireValidBinding(
        await store.validateAssignedEvidence(tx, native, expected, 'decision-effect'),
        expected,
      );
    }
    return prepared;
  }

  async function execute(
    request: ReviewMutationRequest,
    command: ReviewCommand,
  ): Promise<Feature012Receipt> {
    const { context, resourceId } = request;
    requireWorkforce(context, command.action, resourceId);
    if (!checkFeature012WireSchema(mutationSchemas[command.action], command.body)) invalidRequest();
    const ifMatch = isCaseCommand(command) ? command.ifMatch : undefined;
    if (isCaseCommand(command)) {
      if (command.body.lane !== 'pharmacist') deny();
      if (ifMatch !== `"${command.body.requestVersion}"`) invalidRequest();
    }
    const operation = feature012Operations.find(
      ({ operationId }) => operationId === command.action,
    );
    if (!operation || operation.method !== 'POST') unavailable();

    let planned: ReviewEffect | undefined;
    let applied: ReviewApplied | undefined;
    let priorReceipt: ReviewReadback | undefined;
    return coordinator.execute({
      context,
      request: {
        method: operation.method,
        route: '/v1' + operation.path,
        resourceId,
        key: request.key,
        action: command.action,
        body: command.body,
        ...(ifMatch !== undefined && { ifMatch }),
      },
      // Review revalidates a previously captured set. Case-derived source
      // generations are retained in their original order by the store.
      sources: [],
      async retainCapturedSources(tx, lockGeneration) {
        await store.retainSources(tx, request, command, lockGeneration);
      },
      async retainF011() {
        planned = undefined;
        applied = undefined;
        priorReceipt = undefined;
      },
      retainAggregates: (tx, replay) =>
        store.retainAggregates(tx, request, command, replay?.targetId),
      retainAuthority: (tx, replay) =>
        store.retainAuthority(tx, request, command, replay?.targetId),
      async retainProjection() {
        // Review grants no patient projection or statement effect.
      },
      async capture() {
        return [];
      },
      async requireCurrent(tx, phase, actionAt, replay) {
        switch (phase) {
          case 'effect':
            planned = await prepareMutation(tx, request, command, actionAt);
            return;
          case 'receipt':
            if (!planned || !applied) unavailable();
            await reauthorizeReadback(
              tx,
              request,
              command,
              effectReceiptBinding(context, planned),
              actionAt,
              phase,
            );
            return;
          case 'replay':
            if (!replay) unavailable();
            if (!priorReceipt) {
              if (!(await store.authorizeReplayTarget(tx, request, replay.targetId, actionAt)))
                deny();
              return;
            }
            await reauthorizeReadback(tx, request, command, priorReceipt, actionAt, phase);
        }
      },
      async authorizeReplay(tx, receipt, actionAt) {
        await reauthorizeReadback(tx, request, command, receipt, actionAt, 'replay');
        priorReceipt = receipt;
      },
      async apply(tx): Promise<Feature012Effect> {
        if (!planned) unavailable();
        applied = await store.apply(tx, request, planned);
        const response = effectResponse(request, planned, applied);
        if (!checkFeature012WireSchema(feature012ResponseSchemas[command.action], response))
          unavailable();
        const { targetId, targetVersion, binding } = effectReceiptBinding(context, planned);
        return {
          targetId,
          targetVersion,
          status: operation.successStatus,
          requestId: request.requestId,
          language: request.language,
          ...(operation.etag && { etag: `"${targetVersion}"` }),
          body: encodeFeature012Canonical(response),
          evidenceDigest: binding.evidenceDigest,
          assignmentId: binding.assignmentId,
          rosterRevision: binding.rosterRevision,
        };
      },
      async appendAudit(tx) {
        if (!planned || !applied) unavailable();
        await store.appendAudit(tx, request, planned, applied);
      },
      async appendOutbox(tx) {
        if (!planned || !applied) unavailable();
        await store.appendOutbox(tx, request, planned, applied);
      },
    });
  }

  async function getOverrideReviewCases(
    request: ReviewReadRequest,
    query: Feature012ReviewQuery,
  ): Promise<Feature012ReviewResult> {
    if (!checkFeature012WireSchema(Feature012ReviewQuerySchema, query)) invalidRequest();
    const native = request.context;
    requireWorkforce(
      native,
      'getOverrideReviewCases',
      query.view === 'detail' ? query.overrideId : null,
    );
    if (query.lane !== 'pharmacist') deny();
    return store.read(native, async (tx) => {
      if (query.view === 'discover') {
        const found = await store.discover(tx, request, query);
        if (
          !checkFeature012WireSchema(feature012ResponseSchemas.getOverrideReviewCases, found) ||
          found.meta.requestId !== request.requestId ||
          found.data.length > (query.limit ?? 25) ||
          found.data.some(
            (row) =>
              row.pathway !== 'normal' ||
              row.lane !== query.lane ||
              row.originatingFacilityRef !== native.facilityId,
          )
        )
          unavailable();
        return found;
      }

      const { overrideId, lane, requestVersion, assignmentVersion, evidenceRevision } = query;
      const expected = { overrideId, lane, requestVersion, assignmentVersion, evidenceRevision };
      const binding = requireValidBinding(
        await store.validateDetailSelector(tx, native, expected),
        expected,
      );
      const detail = await store.detail(tx, native, expected, binding);
      if (
        !detail ||
        !checkFeature012WireSchema(feature012ResponseSchemas.getOverrideReviewCases, detail) ||
        detail.case.overrideRef !== overrideId ||
        detail.case.lane !== lane ||
        detail.case.originatingFacilityRef !== native.facilityId ||
        detail.case.pathway !== 'normal' ||
        detail.case.requestVersion !== requestVersion ||
        detail.case.assignmentVersion !== assignmentVersion ||
        detail.case.evidenceRevision !== binding ||
        detail.reviewerPersonRef !== native.personId
      )
        unavailable();
      requireValidBinding(await store.validateDetailSelector(tx, native, expected), expected);
      return detail;
    });
  }

  return {
    acknowledgeWarning: (request: ReviewMutationRequest, body: Feature012AcknowledgeRequest) =>
      execute(request, { action: 'acknowledgeWarning', body }),
    requestContraindicatedOverride: (
      request: ReviewMutationRequest,
      body: Feature012NormalOverrideRequest,
    ) => execute(request, { action: 'requestContraindicatedOverride', body }),
    transitionOverrideReviewAssignment: (
      request: ReviewMutationRequest,
      body: Feature012AssignmentRequest,
      ifMatch: string,
    ) => execute(request, { action: 'transitionOverrideReviewAssignment', body, ifMatch }),
    decideOverride: (
      request: ReviewMutationRequest,
      body: Feature012DecisionRequest,
      ifMatch: string,
    ) => execute(request, { action: 'decideOverride', body, ifMatch }),
    getOverrideReviewCases,
  };
}
