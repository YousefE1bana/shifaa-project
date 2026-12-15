import { randomUUID } from 'node:crypto';
import {
  checkFeature012WireSchema,
  Feature012SignRequestSchema,
  Feature012SignResultSchema,
  feature012Operations,
  type Feature012PrescriptionC,
  type Feature012SignRequest,
  type Feature012SignResult,
} from '@shifaa/contracts/feature-012';
import { encodeFeature012Canonical } from '@shifaa/core/feature-012';

import { ApiPolicyError, deny } from '../identity-onboarding/errors.js';
import type { Feature012Mutation, Feature012Receipt } from './coordinator.js';
import { prescribingSources, type PrescribingSource } from './evidence.js';
import { assertNativeAuthorityProfile } from './native-authority.js';
import type { PrescribingRequest } from './prescriptions.js';

const action = 'signPrescription';
const operation = feature012Operations.find(({ operationId }) => operationId === action);
const digest = /^[a-f0-9]{64}$/;

export type SigningEvidence = Readonly<{
  evidenceDigest: string;
  sourceSetDigest: string;
  assignmentId: string | null;
  rosterRevision: number | null;
}>;

type SignedIdentity = Readonly<{
  signedRevisionId: string;
  signatureId: string;
  signedVersion: number;
}>;

export type SignedBasis = SigningEvidence & SignedIdentity;

export type SigningEffect = SigningEvidence &
  Readonly<{
    signedRevisionId: string;
    signatureId: string;
    version: number;
    signedAt: string;
    prescription: Feature012PrescriptionC;
  }>;

type TargetIdentity = Readonly<{ id: string; revisionId: string; version: number }>;
type Preconditions = Readonly<{ version: number; evidenceRevision: string }>;

export interface SigningStore<Tx, Target extends TargetIdentity> {
  lockTarget(tx: Tx, request: PrescribingRequest, replay: boolean): Promise<Target>;
  inspectEffect(
    tx: Tx,
    request: PrescribingRequest,
    preconditions: Preconditions,
  ): Promise<SigningEvidence>;
  inspectSigned(
    tx: Tx,
    request: PrescribingRequest,
    preconditions: Preconditions,
    phase: 'receipt' | 'replay',
  ): Promise<SignedBasis>;
  // The SQL effect owns signature, P2/P3, generation, audit and outbox writes.
  // The same transaction must complete the coordinator's protected receipt.
  apply(
    tx: Tx,
    request: PrescribingRequest,
    operation: Preconditions & {
      target: Target;
      expectedStatementGeneration: bigint;
      signatureId: string;
    },
  ): Promise<SigningEffect>;
}

function unavailable(): never {
  throw new ApiPolicyError('vendor-unavailable', 503, 'The required current state is unavailable.');
}

function expectedVersion(token: string): number {
  const parsed = /^"([1-9][0-9]*)"$/.exec(token);
  const version = Number(parsed?.[1]);
  if (!Number.isSafeInteger(version) || version > 2_147_483_647) {
    throw new ApiPolicyError('validation-failed', 400, 'A current quoted version is required.');
  }
  return version;
}

function sameEvidence(left: SigningEvidence, right: SigningEvidence): boolean {
  return (
    left.evidenceDigest === right.evidenceDigest &&
    left.sourceSetDigest === right.sourceSetDigest &&
    left.assignmentId === right.assignmentId &&
    left.rosterRevision === right.rosterRevision
  );
}

function requireBoundEvidence(value: SigningEvidence) {
  if (
    !digest.test(value.evidenceDigest) ||
    !digest.test(value.sourceSetDigest) ||
    (value.assignmentId === null) !== (value.rosterRevision === null) ||
    (value.rosterRevision !== null &&
      (!Number.isSafeInteger(value.rosterRevision) || value.rosterRevision < 1))
  )
    unavailable();
}

export function createSigningService<Tx, Target extends TargetIdentity>({
  store,
  coordinator,
}: {
  store: SigningStore<Tx, Target>;
  coordinator: {
    execute(mutation: Feature012Mutation<Tx, PrescribingSource>): Promise<Feature012Receipt>;
  };
}) {
  return {
    async signPrescription(
      request: PrescribingRequest,
      body: Feature012SignRequest,
      ifMatch: string,
    ): Promise<Feature012Receipt> {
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
      if (!checkFeature012WireSchema(Feature012SignRequestSchema, body)) {
        throw new ApiPolicyError('validation-failed', 400, 'A valid signing request is required.');
      }
      if (body.patientProjectionReleaseIntent !== undefined) {
        throw new ApiPolicyError('validation-failed', 422, 'Projection release is unavailable.');
      }
      const preconditions = {
        version: expectedVersion(ifMatch),
        evidenceRevision: body.evidenceRevision,
      };
      if (!operation || operation.method !== 'POST') unavailable();

      let target: Target | undefined;
      let expectedStatementGeneration: bigint | undefined;
      let evidence: SigningEvidence | undefined;
      let effect: SigningEffect | undefined;
      let signed: SignedBasis | undefined;
      return coordinator.execute({
        context,
        request: {
          method: operation.method,
          route: '/v1' + operation.path,
          resourceId,
          key: request.key,
          action,
          body,
          ifMatch,
        },
        // The SQL inspection validates the already-captured source set.
        // Retain the source clocks at rank 3 without producing a new snapshot.
        sources: [],
        async retainCapturedSources(_tx, lockGeneration) {
          target = undefined;
          evidence = undefined;
          effect = undefined;
          signed = undefined;
          expectedStatementGeneration = undefined;
          const sources = [...prescribingSources(request)].sort((left, right) =>
            left.producer < right.producer ? -1 : left.producer > right.producer ? 1 : 0,
          );
          for (const source of sources) {
            const generation = await lockGeneration(source);
            if (source.producer === 'f012_prescribed_statements') {
              expectedStatementGeneration = generation;
            }
          }
        },
        async retainF011() {},
        async retainAggregates(tx, replay) {
          if (replay && replay.targetId !== resourceId) deny();
          target = await store.lockTarget(tx, request, !!replay);
          if (target.id !== resourceId) deny();
        },
        async retainAuthority() {
          // SQL retains exact encounter and correction authority under the root locks.
        },
        async retainProjection() {
          // T038 initializes version one without releasing either projection.
        },
        async capture() {
          return [];
        },
        async requireCurrent(tx, phase) {
          if (phase === 'effect') {
            evidence = await store.inspectEffect(tx, request, preconditions);
            requireBoundEvidence(evidence);
            return;
          }
          signed = await store.inspectSigned(tx, request, preconditions, phase);
          requireBoundEvidence(signed);
          if (
            phase === 'receipt' &&
            (!effect ||
              signed.signatureId !== effect.signatureId ||
              signed.signedRevisionId !== effect.signedRevisionId ||
              signed.signedVersion !== effect.version ||
              !sameEvidence(effect, signed))
          )
            unavailable();
        },
        async authorizeReplay(_tx, receipt) {
          const binding = receipt.binding;
          if (
            !signed ||
            receipt.targetId !== resourceId ||
            receipt.targetVersion !== signed.signedVersion ||
            context.admissionEpoch !== binding.admissionEpoch ||
            !binding.evidenceDigest ||
            !binding.sourceSetDigest ||
            !sameEvidence(signed, {
              ...binding,
              evidenceDigest: binding.evidenceDigest,
              sourceSetDigest: binding.sourceSetDigest,
            })
          )
            deny();
        },
        async apply(tx) {
          if (!target || !evidence || expectedStatementGeneration === undefined) unavailable();
          const signatureId = randomUUID();
          effect = await store.apply(tx, request, {
            ...preconditions,
            target,
            expectedStatementGeneration,
            signatureId,
          });
          if (
            effect.signatureId !== signatureId ||
            effect.signedRevisionId !== target.revisionId ||
            effect.version !== preconditions.version + 1 ||
            !sameEvidence(effect, evidence) ||
            effect.prescription.prescriptionRef !== target.id ||
            effect.prescription.status !== 'signed' ||
            effect.prescription.version !== effect.version ||
            effect.prescription.signedAt !== effect.signedAt
          )
            unavailable();

          const response: Feature012SignResult = {
            prescription: effect.prescription,
            signedRevisionRef: effect.signedRevisionId,
            signatureReceiptRef: effect.signatureId,
            receipt: {
              receiptId: randomUUID(),
              requestId: request.requestId,
              committedAt: effect.signedAt,
              resourceVersion: effect.version,
              simulationOnly: true,
            },
          };
          if (!checkFeature012WireSchema(Feature012SignResultSchema, response)) unavailable();
          return {
            targetId: resourceId,
            targetVersion: effect.version,
            status: 200,
            requestId: request.requestId,
            language: request.language,
            etag: `"${effect.version}"`,
            body: encodeFeature012Canonical(response),
            evidenceDigest: effect.evidenceDigest,
            sourceSetDigest: effect.sourceSetDigest,
            assignmentId: effect.assignmentId,
            rosterRevision: effect.rosterRevision,
          };
        },
        async appendAudit() {},
        async appendOutbox() {},
      });
    },
  };
}
