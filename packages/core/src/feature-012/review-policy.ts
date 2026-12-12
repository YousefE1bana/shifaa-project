const FIVE_MINUTES = 5 * 60_000;
const THIRTY_MINUTES = 30 * 60_000;
const REASON_LIMIT = 200;
const REVIEW_TEXT_LIMIT = 4_000;
const ALTERNATIVES_LIMIT = 20;

type RequestState = 'live' | 'rejected' | 'expired' | 'cancelled' | 'invalidated';
type LaneState = 'pending' | 'approved' | 'rejected';
type FailureKind = 'invalid_input' | 'denied' | 'unavailable' | 'conflict';
type Refusal = { kind: FailureKind };
type ReviewActor = Readonly<{ personId: string; accountId: string }>;

export type ReviewEvidence =
  | Readonly<{ status: 'current'; revision: string }>
  | Readonly<{ status: 'unknown' | 'stale' | 'invalid' | 'unavailable' }>;

export type ReviewBinding = Readonly<{
  requestVersion: number;
  assignmentVersion: number;
  rosterRevision: number;
  evidenceRevision: string;
}>;

type HeldAssignment = ReviewActor &
  Readonly<{
    status: 'held';
    assignmentRef: string;
    leaseExpiresAt: number;
    /** Earlier invalidation established by the server. Unknown evidence uses its own status. */
    evidenceInvalidAt?: number;
  }>;

type AssignmentHolder = HeldAssignment | Readonly<{ status: 'unassigned' | 'invalid' | 'unknown' }>;

export type ReviewState = Readonly<{
  now: number;
  requestState: RequestState;
  requestExpiresAt: number;
  decisionState: LaneState;
  binding: ReviewBinding;
  evidence: ReviewEvidence;
  requesterPersonId: string;
  attendingPersonId: string;
  otherLanePersonId?: string;
  reviewer: ReviewActor &
    Readonly<{ authority: 'current' | 'revoked' | 'invalid' | 'unavailable' }>;
  holder: AssignmentHolder;
}>;

type NormalRequestInput = Readonly<{
  context: string;
  rationale: string;
  alternatives: readonly string[];
  monitoring: string;
  expiresAt?: number | undefined;
  evidenceRevision: string;
  predecessorRef?: string;
}>;

type NormalRequestContext = Readonly<{
  createdAt: number;
  earlierBound?: number;
  evidence: ReviewEvidence;
  history:
    | Readonly<{ kind: 'first_request' | 'live_request' | 'unavailable' }>
    | Readonly<{ kind: 'terminal_request'; ref: string; evidenceRevision: string }>;
}>;

type WarningInput = Readonly<{
  reason: string;
  justification: string;
  monitoring?: string;
  evidenceRevision: string;
}>;

type AssignmentResult =
  | Refusal
  | { kind: 'allowed'; action: 'release_own' }
  | { kind: 'allowed'; action: 'claim' | 'takeover_invalid'; assignee: ReviewActor };

/** Immutable database lease ceiling. The server supplies all three bounds. */
export function assignmentLeaseCeiling(
  bounds: Readonly<{
    claimedAt: number;
    requestExpiresAt: number;
    designationExpiresAt: number;
  }>,
): number {
  const { claimedAt, requestExpiresAt, designationExpiresAt } = bounds;
  return Math.min(claimedAt + FIVE_MINUTES, requestExpiresAt, designationExpiresAt);
}

/** Evaluate current authority against the stored ceiling and any known earlier evidence cutoff. */
export function assignmentEffectiveDeadline(
  bounds: Readonly<{ leaseExpiresAt: number; evidenceInvalidAt?: number }>,
): number {
  return Math.min(bounds.leaseExpiresAt, bounds.evidenceInvalidAt ?? Infinity);
}

function reviewText(value: string, limit: number): boolean {
  return value.trim().length > 0 && Array.from(value).length <= limit;
}

function unexpired(now: number, deadline: number): boolean {
  return Number.isFinite(now) && Number.isFinite(deadline) && now < deadline;
}

function evidenceRefusal(evidence: ReviewEvidence, expectedRevision: string): Refusal | undefined {
  if (evidence.status === 'unavailable') return { kind: 'unavailable' };
  if (evidence.status !== 'current') return { kind: 'denied' };
  if (evidence.revision !== expectedRevision) return { kind: 'conflict' };
  return undefined;
}

export function evaluateNormalRequest(
  input: NormalRequestInput,
  context: NormalRequestContext,
): Refusal | { kind: 'allowed'; expiresAt: number } {
  if (input.context !== 'N') return { kind: 'denied' };
  const refusal = evidenceRefusal(context.evidence, input.evidenceRevision);
  if (refusal) return refusal;
  const { expiresAt, predecessorRef } = input;
  const { createdAt, earlierBound, history } = context;
  const deadline = Math.min(createdAt + THIRTY_MINUTES, earlierBound ?? Infinity);
  if (
    expiresAt === undefined ||
    !unexpired(createdAt, expiresAt) ||
    !(expiresAt <= deadline) ||
    !reviewText(input.rationale, REVIEW_TEXT_LIMIT) ||
    !reviewText(input.monitoring, REVIEW_TEXT_LIMIT) ||
    input.alternatives.length === 0 ||
    input.alternatives.length > ALTERNATIVES_LIMIT ||
    !input.alternatives.every((value) => reviewText(value, REVIEW_TEXT_LIMIT))
  )
    return { kind: 'invalid_input' };

  if (history.kind === 'unavailable') return { kind: 'unavailable' };
  if (history.kind === 'first_request' && predecessorRef === undefined) {
    return { kind: 'allowed', expiresAt };
  }
  if (
    history.kind !== 'terminal_request' ||
    predecessorRef !== history.ref ||
    input.evidenceRevision === history.evidenceRevision
  ) {
    return { kind: 'denied' };
  }
  return { kind: 'allowed', expiresAt };
}

export function evaluateWarningAcknowledgement(
  boundContext: string,
  input: WarningInput,
  evidence: ReviewEvidence,
): Refusal | { kind: 'allowed' } {
  if (boundContext !== 'W-M' && boundContext !== 'W-NA') return { kind: 'denied' };
  const refusal = evidenceRefusal(evidence, input.evidenceRevision);
  if (refusal) return refusal;
  if (
    !reviewText(input.reason, REASON_LIMIT) ||
    !reviewText(input.justification, REVIEW_TEXT_LIMIT) ||
    (input.monitoring === undefined
      ? boundContext === 'W-M'
      : !reviewText(input.monitoring, REVIEW_TEXT_LIMIT))
  )
    return { kind: 'invalid_input' };
  return { kind: 'allowed' };
}

export function warningAcknowledgementCurrent(revision: string, evidence: ReviewEvidence): boolean {
  return evidenceRefusal(evidence, revision) === undefined;
}

function currentReview(state: ReviewState, expected: ReviewBinding): Refusal | undefined {
  const { reviewer, binding } = state;
  if (reviewer.authority === 'unavailable') return { kind: 'unavailable' };
  if (
    reviewer.authority !== 'current' ||
    reviewer.personId === state.requesterPersonId ||
    reviewer.personId === state.attendingPersonId ||
    reviewer.personId === state.otherLanePersonId ||
    !unexpired(state.now, state.requestExpiresAt)
  )
    return { kind: 'denied' };
  const refusal = evidenceRefusal(state.evidence, binding.evidenceRevision);
  if (refusal) return refusal;
  if (
    expected.requestVersion !== binding.requestVersion ||
    expected.assignmentVersion !== binding.assignmentVersion ||
    expected.rosterRevision !== binding.rosterRevision ||
    expected.evidenceRevision !== binding.evidenceRevision
  )
    return { kind: 'conflict' };
  return undefined;
}

function ownCurrentAssignment(state: ReviewState): HeldAssignment | undefined {
  const { holder, reviewer } = state;
  if (
    holder.status === 'held' &&
    unexpired(state.now, assignmentEffectiveDeadline(holder)) &&
    holder.personId === reviewer.personId &&
    holder.accountId === reviewer.accountId
  )
    return holder;
  return undefined;
}

function pendingLive(state: ReviewState): boolean {
  return state.requestState === 'live' && state.decisionState === 'pending';
}

export function evaluateAssignmentTransition(
  state: ReviewState,
  expected: ReviewBinding,
  action: string,
): AssignmentResult {
  if (action !== 'claim' && action !== 'release_own' && action !== 'takeover_invalid') {
    return { kind: 'invalid_input' };
  }
  const refusal = currentReview(state, expected);
  if (refusal) return refusal;
  if (state.holder.status === 'unknown') return { kind: 'unavailable' };
  if (action === 'release_own') {
    return ownCurrentAssignment(state) ? { kind: 'allowed', action } : { kind: 'denied' };
  }
  if (!pendingLive(state)) return { kind: 'denied' };

  const { holder } = state;
  const heldDeadline = holder.status === 'held' ? assignmentEffectiveDeadline(holder) : undefined;
  const invalidHolder =
    holder.status === 'invalid' ||
    (heldDeadline !== undefined && Number.isFinite(heldDeadline) && state.now >= heldDeadline);
  const canAcquire = invalidHolder || (action === 'claim' && holder.status === 'unassigned');
  if (!canAcquire) return { kind: 'denied' };
  const { personId, accountId } = state.reviewer;
  return { kind: 'allowed', action, assignee: { personId, accountId } };
}

export function evaluateReviewDecision(
  state: ReviewState,
  expected: ReviewBinding,
  assignmentRef: string,
  decision: string,
):
  | Refusal
  | { kind: 'allowed'; laneState: 'approved' | 'rejected'; requestState: 'live' | 'rejected' } {
  if (decision !== 'approve' && decision !== 'reject') return { kind: 'invalid_input' };
  const refusal = currentReview(state, expected);
  if (refusal) return refusal;
  if (state.holder.status === 'unknown') return { kind: 'unavailable' };
  const assignment = ownCurrentAssignment(state);
  if (!pendingLive(state) || !assignment || assignment.assignmentRef !== assignmentRef) {
    return { kind: 'denied' };
  }
  return decision === 'approve'
    ? { kind: 'allowed', laneState: 'approved', requestState: 'live' }
    : { kind: 'allowed', laneState: 'rejected', requestState: 'rejected' };
}

export function normalApprovalCurrent(
  state: ReviewState,
  approval: Readonly<{ evidenceRevision: string; assignmentRef: string; relianceDigest: string }>,
  currentRelianceDigest: string,
): boolean {
  return (
    state.requestState === 'live' &&
    state.decisionState === 'approved' &&
    currentReview(state, state.binding) === undefined &&
    ownCurrentAssignment(state)?.assignmentRef === approval.assignmentRef &&
    approval.evidenceRevision === state.binding.evidenceRevision &&
    approval.relianceDigest === currentRelianceDigest
  );
}
