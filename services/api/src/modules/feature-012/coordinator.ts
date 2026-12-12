import { ApiPolicyError } from '../identity-onboarding/errors.js';
import { hashRequest } from '../../platform/idempotency.js';
import {
  assertNativeAuthorityProfile,
  type ServerVerifiedNativeContext,
} from './native-authority.js';

const actionBudgetMs = 5_000;
const maxAttempts = 3;
const maxScopeMembers = 10_000;

export type Feature012Source = { producer: string; scope: string };
export type Feature012Generations<Source> = readonly { source: Source; generation: bigint }[];
type ReplayTarget = Readonly<{ targetId: string }> | undefined;

export interface Feature012IdempotencyScope {
  actor: string;
  method: string;
  route: string;
  resourceId: string;
  key: string;
  requestHash: string;
}

export interface Feature012AuthorityBinding {
  personId: string;
  deploymentId: string;
  admissionEpoch: string;
  facilityId: string | null;
  caseId: string | null;
  action: string;
  purpose: string;
}

export interface Feature012ReceiptBinding extends Feature012AuthorityBinding {
  evidenceDigest: string | null;
  sourceSetDigest?: string;
  assignmentId: string | null;
  rosterRevision: number | null;
}

export interface Feature012Receipt {
  targetId: string;
  targetVersion: number;
  binding: Feature012ReceiptBinding;
  status: number;
  requestId: string;
  language: 'ar-EG' | 'en-EG';
  etag?: string;
  body: Uint8Array;
}

export type Feature012Effect = Omit<Feature012Receipt, 'binding'> & {
  evidenceDigest: string | null;
  sourceSetDigest?: string;
  assignmentId: string | null;
  rosterRevision: number | null;
};

type Capture<Source> = Readonly<{
  source: Source;
  memberCount: number;
  complete: boolean;
}>;

type Mode = 'execute' | 'reconcile';
type CurrentnessPhase = 'effect' | 'receipt' | 'replay';

export interface Feature012Mutation<Tx, Source extends Feature012Source> {
  context: ServerVerifiedNativeContext;
  request: {
    method: 'POST' | 'PATCH' | 'PUT';
    route: string;
    resourceId: string;
    key: string;
    action: string;
    body: unknown;
    ifMatch?: string;
  };
  sources: readonly Source[];
  // These ports use only the supplied transaction. The owning use case retains
  // its subranks in order and checks its own resource, source, and CAS predicates.
  // Replay uses the authenticated original target for retention. Only the
  // opaque target is exposed to these ports before disclosure is authorized.
  retainF011(
    tx: Tx,
    generations: Feature012Generations<Source>,
    replay: ReplayTarget,
  ): Promise<void>;
  retainCapturedSources?(
    tx: Tx,
    lockGeneration: (source: Source) => Promise<bigint>,
  ): Promise<void>;
  retainAggregates(tx: Tx, replay: ReplayTarget): Promise<void>;
  retainAuthority(tx: Tx, replay: ReplayTarget): Promise<void>;
  retainProjection(tx: Tx, replay: ReplayTarget): Promise<void>;
  capture(tx: Tx, generations: Feature012Generations<Source>): Promise<readonly Capture<Source>[]>;
  requireCurrent(
    tx: Tx,
    phase: CurrentnessPhase,
    actionAt: string,
    replay: ReplayTarget,
  ): Promise<void>;
  authorizeReplay(
    tx: Tx,
    receipt: Pick<Feature012Receipt, 'targetId' | 'targetVersion' | 'binding'>,
    actionAt: string,
  ): Promise<void>;
  apply(
    tx: Tx,
    actionAt: string,
    advanceGeneration: (source: Source) => Promise<bigint>,
  ): Promise<Feature012Effect>;
  appendAudit(tx: Tx, effect: Feature012Effect): Promise<void>;
  appendOutbox(tx: Tx, effect: Feature012Effect): Promise<void>;
}

export interface Feature012CoordinatorPorts<Tx, Source extends Feature012Source, Lock> {
  // Start a fresh READ COMMITTED transaction on the authoritative connection.
  // Reject only after its rollback or commit attempt settles.
  begin<T>(work: (tx: Tx) => Promise<T>, remaining: () => number): Promise<T>;
  isConfirmedRetryableAbort(error: unknown): boolean;
  limitStatement(tx: Tx, remainingMs: number): Promise<void>;
  retainAdmission(
    tx: Tx,
    context: ServerVerifiedNativeContext,
  ): Promise<{
    lockGeneration(source: Source): Promise<bigint>;
    advance(source: Source): Promise<bigint>;
  }>;
  retainNative(tx: Tx, context: ServerVerifiedNativeContext): Promise<void>;
  databaseTime(tx: Tx): Promise<string>;
  lockIdempotency(
    tx: Tx,
    scope: Feature012IdempotencyScope,
    mode: Mode,
  ): Promise<{ lock: Lock; completed: boolean } | undefined>;
  checkRequest(lock: Lock, scope: Feature012IdempotencyScope): void;
  openReceipt(lock: Lock): Feature012Receipt;
  complete(tx: Tx, lock: Lock, receipt: Feature012Receipt): Promise<void>;
}

export class Feature012DependencyChanged extends Error {}

export class Feature012CommitUncertain extends ApiPolicyError {
  constructor() {
    super(
      'vendor-unavailable',
      503,
      'Reconcile the original request with its original Idempotency-Key.',
    );
  }
}

function unavailable(): ApiPolicyError {
  return new ApiPolicyError(
    'vendor-unavailable',
    503,
    'The required current state is unavailable.',
  );
}

function sourceKey(source: Feature012Source): string {
  return source.producer + ':' + source.scope;
}

function assertCompleteCapture(
  sources: readonly Feature012Source[],
  captures: readonly Capture<Feature012Source>[],
): void {
  const remaining = new Set(sources.map(sourceKey));
  for (const capture of captures) {
    if (
      !remaining.delete(sourceKey(capture.source)) ||
      capture.complete !== true ||
      !Number.isInteger(capture.memberCount) ||
      capture.memberCount < 0 ||
      capture.memberCount > maxScopeMembers
    )
      throw unavailable();
  }
  if (remaining.size !== 0) throw unavailable();
}

export class Feature012Coordinator<Tx, Source extends Feature012Source, Lock> {
  constructor(
    private readonly ports: Feature012CoordinatorPorts<Tx, Source, Lock>,
    private readonly elapsed: () => number = () => performance.now(),
  ) {}

  execute(mutation: Feature012Mutation<Tx, Source>): Promise<Feature012Receipt> {
    return this.run(mutation, 'execute');
  }

  // A recovery probe must never reserve a missing key or rerun the effects.
  reconcile(mutation: Feature012Mutation<Tx, Source>): Promise<Feature012Receipt> {
    return this.run(mutation, 'reconcile');
  }

  private async run(
    mutation: Feature012Mutation<Tx, Source>,
    mode: Mode,
  ): Promise<Feature012Receipt> {
    const deadline = this.elapsed() + actionBudgetMs;
    const remaining = () => {
      const ms = Math.floor(deadline - this.elapsed());
      if (ms < 1) throw unavailable();
      return ms;
    };
    const { context, request } = mutation;
    assertNativeAuthorityProfile(context, 'workforce_sensitive');
    if (context.action !== request.action) {
      throw new ApiPolicyError('access-denied', 403, 'Current authority is required.');
    }
    if (request.key.length < 16 || request.key.length > 128) {
      throw new ApiPolicyError(
        'idempotency-key-invalid',
        400,
        'Idempotency-Key must contain between 16 and 128 characters.',
      );
    }
    const scope: Feature012IdempotencyScope = {
      actor: context.personId,
      method: request.method,
      route: request.route,
      resourceId: request.resourceId,
      key: request.key,
      requestHash: hashRequest([
        request.method,
        request.route,
        request.resourceId,
        request.action,
        request.ifMatch ?? null,
        request.body,
      ]),
    };
    const sources = [...mutation.sources].sort((left, right) => {
      const a = sourceKey(left);
      const b = sourceKey(right);
      return a < b ? -1 : a > b ? 1 : 0;
    });
    if (new Set(sources.map(sourceKey)).size !== sources.length) throw unavailable();

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      remaining();
      try {
        return await this.ports.begin(
          (tx) => this.attempt(tx, mutation, scope, sources, mode, remaining),
          remaining,
        );
      } catch (error) {
        if (
          !(error instanceof Feature012DependencyChanged) &&
          !this.ports.isConfirmedRetryableAbort(error)
        ) {
          throw error;
        }
        if (attempt === maxAttempts) throw unavailable();
      }
    }
    throw unavailable();
  }

  private async attempt(
    tx: Tx,
    mutation: Feature012Mutation<Tx, Source>,
    scope: Feature012IdempotencyScope,
    sources: readonly Source[],
    mode: Mode,
    remaining: () => number,
  ): Promise<Feature012Receipt> {
    const { context } = mutation;
    const limit = () => this.ports.limitStatement(tx, remaining());
    const admission = await this.ports.retainAdmission(tx, context);
    const reservation = await this.ports.lockIdempotency(tx, scope, mode);
    await limit();
    await this.ports.retainNative(tx, context);
    if (!reservation) throw unavailable();
    const { lock } = reservation;
    const prior = reservation.completed ? this.ports.openReceipt(lock) : undefined;
    const replayTarget = prior ? { targetId: prior.targetId } : undefined;
    if (prior) {
      const { binding } = prior;
      if (
        binding.personId !== context.personId ||
        binding.deploymentId !== context.deploymentId ||
        binding.facilityId !== context.facilityId ||
        binding.caseId !== context.caseId ||
        binding.purpose !== context.purpose
      )
        throw new ApiPolicyError('access-denied', 403, 'Current authority is required.');
    }
    const generations = [];
    for (const source of sources) {
      await limit();
      generations.push({ source, generation: await admission.lockGeneration(source) });
    }
    await limit();
    await mutation.retainCapturedSources?.(tx, (source) => admission.lockGeneration(source));
    await mutation.retainF011(tx, generations, replayTarget);
    await limit();
    await mutation.retainAggregates(tx, replayTarget);
    await limit();
    await mutation.retainAuthority(tx, replayTarget);
    await limit();
    await mutation.retainProjection(tx, replayTarget);

    const current = async (phase: CurrentnessPhase) => {
      await limit();
      await this.ports.retainNative(tx, context);
      const actionAt = await this.ports.databaseTime(tx);
      await mutation.requireCurrent(tx, phase, actionAt, replayTarget);
      remaining();
      return actionAt;
    };
    if (prior) {
      const actionAt = await current('replay');
      this.ports.checkRequest(lock, scope);
      const { targetId, targetVersion, binding } = prior;
      if (binding.action !== context.action)
        throw new ApiPolicyError('access-denied', 403, 'Current authority is required.');
      await mutation.authorizeReplay(tx, { targetId, targetVersion, binding }, actionAt);
      await current('replay');
      return prior;
    }
    if (mode === 'reconcile') {
      await current('replay');
      this.ports.checkRequest(lock, scope);
      throw unavailable();
    }
    this.ports.checkRequest(lock, scope);
    await limit();
    assertCompleteCapture(sources, await mutation.capture(tx, generations));

    const actionAt = await current('effect');
    await limit();
    const effect = await mutation.apply(tx, actionAt, (source) => admission.advance(source));
    await limit();
    await mutation.appendAudit(tx, effect);
    await limit();
    await mutation.appendOutbox(tx, effect);
    await current('receipt');
    const { evidenceDigest, sourceSetDigest, assignmentId, rosterRevision, ...response } = effect;
    const receipt: Feature012Receipt = {
      ...response,
      binding: {
        personId: context.personId,
        deploymentId: context.deploymentId,
        admissionEpoch: context.admissionEpoch,
        facilityId: context.facilityId,
        caseId: context.caseId,
        action: context.action,
        purpose: context.purpose,
        evidenceDigest,
        ...(sourceSetDigest && { sourceSetDigest }),
        assignmentId,
        rosterRevision,
      },
    };
    await limit();
    await this.ports.complete(tx, lock, receipt);
    remaining();
    return receipt;
  }
}
