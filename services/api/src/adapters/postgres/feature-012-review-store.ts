import postgres, { type TransactionSql } from 'postgres';
import { prescribingSources } from '../../modules/feature-012/evidence.js';
import type { Feature012PayloadProtection } from '../../modules/feature-012/protection.js';
import type { ServerVerifiedNativeContext } from '../../modules/feature-012/native-authority.js';
import {
  createReviewService,
  type ReviewReadback,
  type ReviewSource,
  type ReviewStore,
} from '../../modules/feature-012/reviews.js';
import { ApiPolicyError, deny } from '../../modules/identity-onboarding/errors.js';
import {
  createPostgresFeature012Coordinator,
  postgresFeature012WorkforceRead,
} from './feature-012-receipts.js';
import { PostgresIdempotencyStore } from './idempotency-store.js';
import type { PostgresIdentityContinuityService } from './identity-continuity-service.js';
import type { PostgresIdentityRepository } from './identity-repository.js';
import { validateCapturedReview } from './feature-012-review.js';
import {
  applyNormalReviewAssignment,
  authorizeNormalReviewAssignmentReceipt,
  readNormalReviewCase,
  resolveNormalReviewCaseScope,
  retainNormalReviewCase,
} from './feature-012-review-assignment.js';
import { readReviewDetail, validateReviewDetailSelector } from './feature-012-review-detail.js';
import { discoverNormalReviews } from './feature-012-review-discovery.js';
import {
  appendReviewOutbox,
  applyNormalReviewDecision,
  applyNormalReviewRequest,
  applyReviewWarning,
  assertReviewAudit,
} from './feature-012-review-effects.js';
import {
  authorizeReviewIssueReceipt,
  readNormalReviewHistory,
  readReviewIssueBasis,
  resolveReviewIssueScope,
  retainReviewIssueAggregate,
} from './feature-012-review-issue.js';

function isPrescriber(native: ServerVerifiedNativeContext) {
  return (
    native.action === 'acknowledgeWarning' || native.action === 'requestContraindicatedOverride'
  );
}

async function authorizeCaseReceipt(
  tx: TransactionSql,
  native: ServerVerifiedNativeContext,
  targetId: string,
  receipt?: ReviewReadback,
): Promise<boolean> {
  const current = await readNormalReviewCase(tx, native);
  if (!current || current.policy.evidence.status !== 'current') return false;
  const binding = current.policy.binding;
  if (
    receipt &&
    (receipt.targetVersion !== binding.requestVersion ||
      receipt.binding.evidenceDigest !== binding.evidenceRevision)
  )
    return false;

  if (native.action === 'decideOverride') {
    const assignment = current.currentAssignment;
    if (!assignment || (receipt && receipt.binding.assignmentId !== assignment.id)) return false;
    const proof = await validateCapturedReview(
      tx,
      native,
      {
        ...binding,
        overrideId: current.overrideId,
        lane: current.lane,
        assignmentId: assignment.id,
      },
      targetId,
    );
    return proof.status === 'valid';
  }

  const selector = {
    targetId,
    requestVersion: binding.requestVersion,
    assignmentVersion: binding.assignmentVersion,
    evidenceRevision: binding.evidenceRevision,
  };
  // Both acquisition transitions have the same exact current-holder proof.
  // The original action and body hash are checked by the coordinator.
  const transition = current.currentAssignment?.id === targetId ? 'claim' : 'release_own';
  return authorizeNormalReviewAssignmentReceipt(
    tx,
    native,
    { ...selector, transition },
    binding.rosterRevision,
  );
}

function mapWriteFailure(error: unknown): never {
  if (error instanceof postgres.PostgresError) {
    if (
      error.code === '40001' &&
      [
        'Review evidence changed',
        'Review reliance binding changed',
        'Review lane changed',
        'Review request changed',
      ].includes(error.message)
    ) {
      throw new ApiPolicyError(
        'version-conflict',
        409,
        'Refresh the current review before continuing.',
      );
    }
    if (error.code === '22023') {
      throw new ApiPolicyError('validation-failed', 422, 'The review input cannot be applied.');
    }
  }
  throw error;
}

export function postgresReviewStore({
  protection,
  read,
}: {
  protection: Feature012PayloadProtection;
  read: ReviewStore<TransactionSql>['read'];
}): ReviewStore<TransactionSql> {
  return {
    async retainSources(tx, { context }, _command, lockGeneration) {
      const scope = await (isPrescriber(context)
        ? resolveReviewIssueScope(tx, context)
        : resolveNormalReviewCaseScope(tx, context));
      if (!scope || scope.facilityId !== context.facilityId) deny();
      for (const source of prescribingSources(scope)) await lockGeneration(source);
      if (!isPrescriber(context)) {
        await lockGeneration({ producer: 'f012_reviewer_roster', scope: 'deployment' });
      }
    },

    async retainAggregates(tx, { context }) {
      if (isPrescriber(context)) await retainReviewIssueAggregate(tx, context);
      else await retainNormalReviewCase(tx, context);
    },

    async retainAuthority() {
      // Scope and aggregate helpers retain native/current authority and
      // origin ranks, and the exact effect rechecks them after any waits.
    },

    async readIssue(tx, { context, resourceId }, command) {
      const basis = await readReviewIssueBasis(tx, context);
      if (!basis) return;
      const evidence =
        basis.sourceStatus === 'current'
          ? { status: 'current' as const, revision: basis.evidenceRevision }
          : { status: basis.sourceStatus };
      return {
        issueId: resourceId,
        facilityId: basis.facilityId,
        prescriptionId: basis.prescriptionId,
        patientId: basis.patientId,
        context: basis.mechanismContext,
        category: basis.category,
        evidence,
        earlierBound: Date.parse(basis.reviewExpiresAt),
        history:
          command.action === 'requestContraindicatedOverride' && basis.sourceStatus === 'current'
            ? await readNormalReviewHistory(tx, context)
            : { kind: 'unavailable' },
      };
    },

    readCase: (tx, { context }) => readNormalReviewCase(tx, context),
    validateDetailSelector: validateReviewDetailSelector,
    validateAssignedEvidence(tx, native, expected, use) {
      return validateCapturedReview(
        tx,
        native,
        expected,
        typeof use === 'object' ? use.decisionId : undefined,
      );
    },

    async apply(tx, { context, requestId }, effect) {
      try {
        switch (effect.action) {
          case 'acknowledgeWarning':
            return await applyReviewWarning(tx, context, protection, requestId, effect);
          case 'requestContraindicatedOverride':
            return await applyNormalReviewRequest(tx, context, protection, requestId, effect);
          case 'transitionOverrideReviewAssignment':
            return await applyNormalReviewAssignment(tx, context, requestId, effect);
          case 'decideOverride':
            return await applyNormalReviewDecision(tx, context, protection, requestId, effect);
        }
      } catch (error) {
        return mapWriteFailure(error);
      }
    },

    appendAudit: (tx, { context }, effect) => assertReviewAudit(tx, context, effect),
    appendOutbox: (tx, { context }, effect) => appendReviewOutbox(tx, context, effect),

    authorizeReplayTarget(tx, { context }, targetId) {
      if (isPrescriber(context)) return authorizeReviewIssueReceipt(tx, context, targetId, null);
      return authorizeCaseReceipt(tx, context, targetId);
    },

    authorizeReadback(tx, { context }, _command, receipt) {
      if (isPrescriber(context)) {
        return authorizeReviewIssueReceipt(
          tx,
          context,
          receipt.targetId,
          receipt.binding.evidenceDigest,
        );
      }
      return authorizeCaseReceipt(tx, context, receipt.targetId, receipt);
    },

    read,
    discover: (tx, request, query) => discoverNormalReviews(tx, protection, request, query),
    detail: (tx, native, expected, binding) =>
      readReviewDetail(tx, native, expected, binding, protection),
  };
}

export function createPostgresReviewService({
  repository,
  continuity,
  idempotencyKey,
  protection,
}: {
  repository: PostgresIdentityRepository;
  continuity: PostgresIdentityContinuityService;
  idempotencyKey: Buffer;
  protection: Feature012PayloadProtection;
}) {
  const idempotency = new PostgresIdempotencyStore(repository, idempotencyKey);
  const prescriber = createPostgresFeature012Coordinator<ReviewSource>({
    repository,
    continuity,
    idempotency,
    protection,
    role: 'CLN',
  });
  const reviewer = createPostgresFeature012Coordinator<ReviewSource>({
    repository,
    continuity,
    idempotency,
    protection,
    role: 'PHA',
  });
  return createReviewService({
    store: postgresReviewStore({
      protection,
      read: postgresFeature012WorkforceRead(repository, continuity, 'PHA'),
    }),
    coordinator: {
      execute: (mutation) =>
        isPrescriber(mutation.context) ? prescriber.execute(mutation) : reviewer.execute(mutation),
    },
  });
}
