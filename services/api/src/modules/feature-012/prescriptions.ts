import { createHash, randomUUID } from 'node:crypto';
import {
  checkFeature012WireSchema,
  Feature012CancelRequestSchema,
  feature012Operations,
  feature012ResponseSchemas,
  type Feature012CancelRequest,
  type Feature012CancelResult,
  type Feature012CreatePrescription,
  type Feature012PrescriptionC,
  type Feature012PrescriptionMutation,
  type Feature012ReplacementIntent,
  type Feature012SafetyCheckRequest,
  type Feature012SafetyResult,
  type Feature012UpdatePrescriptionDraft,
} from '@shifaa/contracts/feature-012';
import {
  encodeFeature012Canonical,
  evaluateUnsignedSafety,
  matchesApprovedUnsignedInput,
  type Feature012CanonicalValue,
  type PrescribingFixtureInput,
} from '@shifaa/core/feature-012';
import { ApiPolicyError, deny } from '../identity-onboarding/errors.js';
import type {
  Feature012Effect,
  Feature012Generations,
  Feature012Mutation,
  Feature012Receipt,
} from './coordinator.js';
import {
  capturePrescribingEvidence,
  prescribingSources,
  requireCurrentPrescribingReplaySources,
  revalidatePrescribingEvidence,
  type CapturedPrescribingEvidence,
  type PrescribingEvidenceReader,
  type PrescribingSource,
} from './evidence.js';
import {
  assertNativeAuthorityProfile,
  type ServerVerifiedNativeContext,
} from './native-authority.js';

type Command =
  | { action: 'createPrescription'; body: Feature012CreatePrescription }
  | { action: 'updatePrescription'; body: Feature012UpdatePrescriptionDraft; ifMatch: string }
  | { action: 'runPrescriptionSafety'; body: Feature012SafetyCheckRequest; ifMatch: string };

type PrescribingAction = Command['action'];

export type PrescribingScope = Readonly<{
  context: ServerVerifiedNativeContext;
  encounterId: string;
  patientId: string;
  managedPatientId: string;
}>;

export type PrescribingRequest = PrescribingScope & {
  readonly resourceId: string;
  readonly key: string;
  readonly requestId: string;
  readonly language: 'ar-EG' | 'en-EG';
};

type CancellationIdentity = {
  cancellationId: string;
  version: number;
  cancelledAt: string;
};

export interface CancellationStore<Tx, Target extends { id: string; version: number }> {
  lock(tx: Tx, request: PrescribingRequest, replay: boolean): Promise<Target>;
  apply(
    tx: Tx,
    request: PrescribingRequest,
    target: Target,
    expected: number,
    reason: string,
  ): Promise<CancellationIdentity & { prescription: Feature012PrescriptionC }>;
  authorize(
    tx: Tx,
    request: PrescribingRequest,
    expected: number,
    phase: 'committing' | 'replay',
  ): Promise<CancellationIdentity>;
}

export function createCancellationService<Tx, Target extends { id: string; version: number }>({
  store,
  coordinator,
}: {
  store: CancellationStore<Tx, Target>;
  coordinator: {
    execute(mutation: Feature012Mutation<Tx, PrescribingSource>): Promise<Feature012Receipt>;
  };
}) {
  const action = 'cancelPrescription';
  const operation = feature012Operations.find((entry) => entry.operationId === action);
  if (!operation || operation.method !== 'POST') throw new Error('Missing cancellation operation');
  const method = operation.method;
  const route = '/v1' + operation.path;

  function unavailable(): never {
    throw new ApiPolicyError('vendor-unavailable', 503, 'Cancellation state is unavailable.');
  }

  return async (
    request: PrescribingRequest,
    body: Feature012CancelRequest,
    ifMatch: string,
  ): Promise<Feature012Receipt> => {
    const { context, resourceId } = request;
    assertNativeAuthorityProfile(context, 'workforce_sensitive');
    if (
      context.action !== action ||
      context.caseId !== resourceId ||
      !context.facilityId ||
      context.aal !== 2 ||
      context.totpAt === null ||
      context.purpose !== 'care'
    )
      deny();
    if (!checkFeature012WireSchema(Feature012CancelRequestSchema, body)) {
      throw new ApiPolicyError(
        'validation-failed',
        400,
        'A valid cancellation reason is required.',
      );
    }

    const expected = expectedVersion(ifMatch);
    let target: Target | undefined;
    let applied: CancellationIdentity | undefined;
    let original: CancellationIdentity | undefined;

    return coordinator.execute({
      context,
      request: { method, route, resourceId, key: request.key, action, body, ifMatch },
      sources: [],
      async retainF011() {},
      async retainAggregates(tx, replay) {
        applied = undefined;
        original = undefined;
        if (replay && replay.targetId !== resourceId) deny();
        target = await store.lock(tx, request, !!replay);
        if (target.id !== resourceId) deny();
      },
      async retainAuthority() {},
      async retainProjection() {},
      async capture() {
        return [];
      },
      async requireCurrent(tx, phase) {
        if (phase === 'effect') {
          if (target?.version !== expected || expected === 2_147_483_647) {
            throw new ApiPolicyError('version-conflict', 409, 'Refresh the current prescription.');
          }
          return;
        }
        const current = await store.authorize(
          tx,
          request,
          expected,
          phase === 'receipt' ? 'committing' : 'replay',
        );
        if (phase === 'replay') {
          original = current;
        } else if (
          !applied ||
          applied.cancellationId !== current.cancellationId ||
          applied.version !== current.version ||
          applied.cancelledAt !== current.cancelledAt
        ) {
          unavailable();
        }
      },
      async authorizeReplay(_tx, receipt) {
        if (
          !original ||
          receipt.targetId !== resourceId ||
          receipt.targetVersion !== original.version ||
          receipt.binding.admissionEpoch !== context.admissionEpoch
        )
          deny();
      },
      async apply(tx) {
        if (!target) unavailable();
        const result = await store.apply(tx, request, target, expected, body.reason);
        applied = result;
        if (
          result.version !== expected + 1 ||
          result.prescription.version !== result.version ||
          result.prescription.prescriptionRef !== resourceId ||
          result.prescription.status !== 'cancelled'
        )
          unavailable();
        const response: Feature012CancelResult = {
          prescription: result.prescription,
          cancellationRef: result.cancellationId,
          receipt: {
            receiptId: randomUUID(),
            requestId: request.requestId,
            committedAt: result.cancelledAt,
            resourceVersion: result.version,
            simulationOnly: true,
          },
        };
        if (!checkFeature012WireSchema(feature012ResponseSchemas.cancelPrescription, response))
          unavailable();
        return {
          targetId: resourceId,
          targetVersion: result.version,
          status: 200,
          requestId: request.requestId,
          language: request.language,
          etag: `"${result.version}"`,
          body: encodeFeature012Canonical(response),
          evidenceDigest: null,
          assignmentId: null,
          rosterRevision: null,
        };
      },
      // The constrained SQL transition writes audit and outbox in this transaction.
      async appendAudit() {},
      async appendOutbox() {},
    });
  };
}

type DraftContent = Pick<
  Feature012CreatePrescription,
  'items' | 'substitutionAllowed' | 'expiresAt'
>;

export type SavedPrescription = Readonly<{
  id: string;
  revisionId: string;
  version: number;
  status: Feature012PrescriptionC['status'];
  content: DraftContent;
  replacementIntent?: Feature012ReplacementIntent;
}>;

export type PrescribingOutcome = Readonly<{
  action: PrescribingAction;
  draft: SavedPrescription;
  prior?: SavedPrescription;
  check: Feature012SafetyResult;
  snapshotId: string;
  captured: CapturedPrescribingEvidence;
  technicalLevel: 'T1' | 'T2';
  evidenceDigest: string;
  actionAt: string;
}>;

export interface PrescribingStore<Tx> {
  databaseTime(tx: Tx): Promise<string>;
  // Producer ranks are retained before any prescription or local authority lock.
  retainProducers(tx: Tx, scope: PrescribingScope): Promise<void>;
  // Resolve and lock the current target plus any predecessor in UUID order.
  // For replay the authenticated original target has already been selected.
  retainDraft(
    tx: Tx,
    scope: PrescribingScope,
    target: string | undefined,
    intent: Feature012ReplacementIntent | undefined,
    replay: boolean,
  ): Promise<SavedPrescription | undefined>;
  retainAuthority(
    tx: Tx,
    scope: PrescribingScope,
    intent?: Feature012ReplacementIntent,
  ): Promise<void>;
  requireAuthority(
    tx: Tx,
    scope: PrescribingScope,
    actionAt: string,
    draft: SavedPrescription | undefined,
    intent: Feature012ReplacementIntent | undefined,
    phase: 'effect' | 'receipt' | 'replay',
  ): Promise<void>;
  evidence(scope: PrescribingScope, scenarioRef?: string): PrescribingEvidenceReader<Tx>;
  storeOutcome(tx: Tx, scope: PrescribingScope, outcome: PrescribingOutcome): Promise<void>;
  appendAudit(tx: Tx, scope: PrescribingScope, outcome: PrescribingOutcome): Promise<void>;
  appendOutbox(tx: Tx, scope: PrescribingScope, outcome: PrescribingOutcome): Promise<void>;
}

function unavailable(): never {
  throw new ApiPolicyError('vendor-unavailable', 503, 'The required current state is unavailable.');
}

function conflict(): never {
  throw new ApiPolicyError('version-conflict', 409, 'Refresh the current draft before continuing.');
}

function digest(value: Feature012CanonicalValue): string {
  return createHash('sha256').update(encodeFeature012Canonical(value)).digest('hex');
}

function isoTime(time: string): string {
  const parsed = new Date(time);
  if (!Number.isFinite(parsed.getTime())) unavailable();
  return parsed.toISOString();
}

function draftContent(body: DraftContent): DraftContent {
  return {
    items: body.items,
    substitutionAllowed: body.substitutionAllowed,
    expiresAt: new Date(body.expiresAt).toISOString(),
  };
}

function sourcesFor(captured: CapturedPrescribingEvidence): Feature012SafetyResult['sources'] {
  return captured.declarations.map((declaration) => ({
    sourceId: declaration.source.producer,
    sourceRevision: declaration.sourceRevision,
    sourceState: declaration.state,
    freshness: declaration.freshness,
    completeness: declaration.completeness,
    knownScope: declaration.projection,
    capturedAt: isoTime(captured.capturedAt),
    overallAssessment: 'not_fully_checked',
    ...(declaration.sourceUpdatedAt && { sourceUpdatedAt: isoTime(declaration.sourceUpdatedAt) }),
  }));
}

export function projectPrescriptionItems(
  items: DraftContent['items'],
): Feature012PrescriptionC['items'] {
  return items.map(({ item }) => ({
    itemRef: item.itemId,
    productCoding: item.productCoding,
    ingredientCoding: item.ingredientCoding,
    strength: item.strength,
    formCoding: item.formCoding,
    routeCoding: item.routeCoding,
    dose: item.dose,
    frequency: item.frequency,
    duration: item.duration,
    quantity: item.quantity,
  }));
}

function projectDraft(
  draft: SavedPrescription,
  captured: CapturedPrescribingEvidence,
): Feature012PrescriptionC {
  return {
    prescriptionRef: draft.id,
    status: draft.status,
    version: draft.version,
    expiresAt: draft.content.expiresAt,
    items: projectPrescriptionItems(draft.content.items),
    source: {
      sourceId: 'f012_prescription',
      sourceRevision: draft.revisionId,
      sourceState: 'present',
      freshness: 'current',
      completeness: 'complete_within_declared_scope',
      knownScope: 'prescription',
      capturedAt: isoTime(captured.capturedAt),
      overallAssessment: 'not_fully_checked',
    },
    issues: [],
  };
}

function expectedVersion(token: string): number {
  const parsed = /^"([1-9][0-9]*)"$/.exec(token);
  const version = Number(parsed?.[1]);
  if (!parsed || !Number.isInteger(version) || version > 2_147_483_647) {
    throw new ApiPolicyError('validation-failed', 400, 'A current quoted version is required.');
  }
  return version;
}

export function createPrescriptionService<Tx>({
  store,
  coordinator,
  approvedFixtures,
}: {
  store: PrescribingStore<Tx>;
  coordinator: {
    execute(mutation: Feature012Mutation<Tx, PrescribingSource>): Promise<Feature012Receipt>;
  };
  approvedFixtures: ReadonlyMap<PrescribingFixtureInput['caseId'], PrescribingFixtureInput>;
}) {
  async function execute(
    request: PrescribingRequest,
    command: Command,
  ): Promise<Feature012Receipt> {
    const { context, resourceId } = request;
    const { action, body } = command;
    if (
      context.action !== action ||
      context.caseId !== resourceId ||
      !context.facilityId ||
      context.purpose !== 'care' ||
      (action === 'createPrescription' && request.encounterId !== resourceId)
    )
      deny();

    const desiredVersion = 'ifMatch' in command ? expectedVersion(command.ifMatch) : undefined;
    const createIntent =
      command.action === 'createPrescription' ? command.body.replacementIntent : undefined;
    if (
      command.action !== 'runPrescriptionSafety' &&
      (!matchesApprovedUnsignedInput(command.body, approvedFixtures) ||
        !Number.isFinite(Date.parse(command.body.expiresAt)))
    ) {
      throw new ApiPolicyError(
        'validation-failed',
        422,
        'The draft contains unsupported synthetic input.',
      );
    }
    const subject = {
      deploymentId: context.deploymentId,
      admissionEpoch: context.admissionEpoch,
      patientId: request.patientId,
      managedPatientId: request.managedPatientId,
    };
    const reader = store.evidence(request, body.mechanismScenarioRef);
    let generations: Feature012Generations<PrescribingSource>;
    let prior: SavedPrescription | undefined;
    let draft: SavedPrescription | undefined;
    let captured: CapturedPrescribingEvidence | undefined;
    let outcome: PrescribingOutcome | undefined;
    let activeIntent: Feature012ReplacementIntent | undefined;
    const operation = feature012Operations.find(({ operationId }) => operationId === action);
    if (!operation || (operation.method !== 'POST' && operation.method !== 'PATCH')) unavailable();
    return coordinator.execute({
      context,
      request: {
        method: operation.method,
        route: '/v1' + operation.path,
        resourceId,
        key: request.key,
        action,
        body,
        ...('ifMatch' in command && { ifMatch: command.ifMatch }),
      },
      sources: prescribingSources(subject),
      async retainF011(tx, retained) {
        generations = retained;
        captured = undefined;
        outcome = undefined;
        await store.retainProducers(tx, request);
      },
      async retainAggregates(tx, replay) {
        const target =
          replay?.targetId ?? (action === 'createPrescription' ? undefined : resourceId);
        prior = await store.retainDraft(
          tx,
          request,
          target,
          replay ? undefined : createIntent,
          !!replay,
        );
        if (target && !prior) deny();
        activeIntent =
          action === 'createPrescription' && replay ? prior?.replacementIntent : createIntent;
        if (replay) {
          draft = prior;
          return;
        }
        if (command.action === 'runPrescriptionSafety') {
          draft = prior;
          return;
        }
        const replacementIntent = prior?.replacementIntent ?? activeIntent;
        draft = {
          id: prior?.id ?? randomUUID(),
          revisionId: randomUUID(),
          version: (prior?.version ?? 0) + 1,
          status: 'draft',
          content: draftContent(command.body),
          ...(replacementIntent && { replacementIntent }),
        };
      },
      retainAuthority: (tx) => store.retainAuthority(tx, request, activeIntent),
      async retainProjection() {
        // Unsigned clinical actions write no patient projection.
      },
      async capture(tx) {
        if (!draft) unavailable();
        const actionAt = await store.databaseTime(tx);
        captured = await capturePrescribingEvidence(
          tx,
          reader,
          subject,
          generations,
          draft.content,
          actionAt,
        );
        return captured.declarations.map((declaration) => ({
          source: declaration.source,
          memberCount: declaration.declaredCount,
          complete: declaration.endReached,
        }));
      },
      async requireCurrent(tx, phase, actionAt) {
        await store.requireAuthority(
          tx,
          request,
          actionAt,
          phase === 'receipt' ? draft : prior,
          activeIntent,
          phase,
        );
        if (phase === 'replay') return;
        if (!draft || !captured) unavailable();
        if (
          prior &&
          (prior.version !== desiredVersion ||
            !['draft', 'safety_review', 'signature_pending'].includes(prior.status) ||
            Date.parse(prior.content.expiresAt) <= Date.parse(actionAt))
        )
          conflict();
        if (
          draft.version > 2_147_483_647 ||
          Date.parse(draft.content.expiresAt) <= Date.parse(actionAt)
        ) {
          conflict();
        }
        if (command.action === 'runPrescriptionSafety' && command.body.contentVersion) {
          const content = captured.declarations.find(
            ({ source }) => source.producer === 'f011_content_status',
          );
          if (content?.sourceRevision !== command.body.contentVersion) conflict();
        }
        await revalidatePrescribingEvidence(
          captured,
          tx,
          reader,
          subject,
          generations,
          draft.content,
          actionAt,
        );
      },
      async authorizeReplay(tx, receipt, actionAt) {
        const { admissionEpoch, sourceSetDigest } = receipt.binding;
        if (
          !draft ||
          draft.id !== receipt.targetId ||
          receipt.targetVersion > draft.version ||
          admissionEpoch !== context.admissionEpoch ||
          !sourceSetDigest
        )
          deny();
        // Reauthorize source metadata only. Replay produces no new check or snapshot.
        await requireCurrentPrescribingReplaySources(
          sourceSetDigest,
          tx,
          reader,
          subject,
          generations,
          actionAt,
        );
      },
      async apply(tx, instant): Promise<Feature012Effect> {
        if (!captured || !draft) unavailable();
        const policy = evaluateUnsignedSafety(captured.policyEvidence);
        if (policy.kind !== 'produced') unavailable();
        const actionAt = isoTime(instant);
        const receipt = {
          receiptId: randomUUID(),
          requestId: request.requestId,
          committedAt: actionAt,
          resourceVersion: draft.version,
          simulationOnly: true,
        } as const;
        const check: Feature012SafetyResult = {
          checkRef: randomUUID(),
          prescriptionVersion: draft.version,
          evidenceRevision: captured.sourceSetRevision,
          checkDigest: digest([
            draft.revisionId,
            captured.clinicalEvidenceDigest,
            policy.mechanismOutcome,
          ]),
          mechanismOutcome: policy.mechanismOutcome,
          overallAssessment: policy.overallAssessment,
          sources: sourcesFor(captured),
          issues: [],
          receipt,
        };
        outcome = {
          action,
          draft,
          ...(prior && { prior }),
          check,
          snapshotId: randomUUID(),
          captured,
          technicalLevel: policy.technicalLevel,
          evidenceDigest: captured.clinicalEvidenceDigest,
          actionAt,
        };
        const response: Feature012PrescriptionMutation | Feature012SafetyResult =
          action === 'runPrescriptionSafety'
            ? check
            : { prescription: projectDraft(draft, captured), safetyResult: check, receipt };
        if (!checkFeature012WireSchema(feature012ResponseSchemas[action], response)) unavailable();
        await store.storeOutcome(tx, request, outcome);
        return {
          targetId: draft.id,
          targetVersion: draft.version,
          status: action === 'createPrescription' ? 201 : 200,
          requestId: request.requestId,
          language: request.language,
          etag: `"${draft.version}"`,
          body: encodeFeature012Canonical(response),
          evidenceDigest: captured.clinicalEvidenceDigest,
          sourceSetDigest: captured.sourceSetDigest,
          assignmentId: null,
          rosterRevision: null,
        };
      },
      async appendAudit(tx) {
        if (!outcome) unavailable();
        await store.appendAudit(tx, request, outcome);
      },
      async appendOutbox(tx) {
        if (!outcome) unavailable();
        await store.appendOutbox(tx, request, outcome);
      },
    });
  }

  return {
    createPrescription: (request: PrescribingRequest, body: Feature012CreatePrescription) =>
      execute(request, { action: 'createPrescription', body }),
    updatePrescription: (
      request: PrescribingRequest,
      body: Feature012UpdatePrescriptionDraft,
      ifMatch: string,
    ) => execute(request, { action: 'updatePrescription', body, ifMatch }),
    runPrescriptionSafety: (
      request: PrescribingRequest,
      body: Feature012SafetyCheckRequest,
      ifMatch: string,
    ) => execute(request, { action: 'runPrescriptionSafety', body, ifMatch }),
  };
}
