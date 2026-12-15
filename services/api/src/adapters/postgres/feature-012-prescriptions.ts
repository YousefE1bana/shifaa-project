import { createHash, randomUUID } from 'node:crypto';
import {
  Feature012UpdatePrescriptionDraftSchema,
  checkFeature012WireSchema,
  type Feature012ReplacementIntent,
  type Feature012UpdatePrescriptionDraft,
} from '@shifaa/contracts/feature-012';
import { encodeFeature012Canonical, type Feature012CanonicalValue } from '@shifaa/core/feature-012';
import postgres, { type TransactionSql } from 'postgres';
import type {
  Feature012PayloadBinding,
  Feature012PayloadProtection,
} from '../../modules/feature-012/protection.js';
import type {
  PrescribingOutcome,
  PrescribingScope,
  PrescribingStore,
  SavedPrescription,
} from '../../modules/feature-012/prescriptions.js';
import { ApiPolicyError } from '../../modules/identity-onboarding/errors.js';
import { postgresPrescribingEvidence } from './feature-012-evidence.js';

type ProtectedDocument = {
  contractId: string;
  keyRef: string;
  nonce: string;
  ciphertext: string;
  authTag: string;
};

export type LockedDraft = {
  id: string;
  revisionId: string;
  version: number;
  status: SavedPrescription['status'];
  replacementIntent?: Feature012ReplacementIntent;
  content: ProtectedDocument;
  contentHash: string;
};

function unavailable(): never {
  throw new ApiPolicyError('vendor-unavailable', 503, 'The required current state is unavailable.');
}

function contentBinding(id: string, version: number): Feature012PayloadBinding {
  return {
    field: 'prescription_revision',
    resourceId: id,
    resourceVersion: version,
    retentionClass: 'PRESCRIPTION_DISPENSE',
  };
}

function protect(
  protection: Feature012PayloadProtection,
  binding: Feature012PayloadBinding,
  value: Feature012CanonicalValue,
) {
  const bytes = Buffer.from(encodeFeature012Canonical(value));
  try {
    const envelope = protection.seal(binding, bytes);
    return {
      digest: createHash('sha256').update(bytes).digest('hex'),
      payload: {
        contractId: envelope.contractId,
        keyRef: envelope.keyRef,
        nonce: Buffer.from(envelope.nonce).toString('base64'),
        ciphertext: Buffer.from(envelope.ciphertext).toString('base64'),
        authTag: Buffer.from(envelope.authTag).toString('base64'),
      },
    };
  } finally {
    bytes.fill(0);
  }
}

export function openDraft(
  protection: Feature012PayloadProtection,
  draft: LockedDraft,
): SavedPrescription {
  let bytes: Uint8Array | undefined;
  try {
    bytes = protection.open(contentBinding(draft.revisionId, draft.version), {
      contractId: draft.content.contractId,
      keyRef: draft.content.keyRef,
      nonce: Buffer.from(draft.content.nonce, 'base64'),
      ciphertext: Buffer.from(draft.content.ciphertext, 'base64'),
      authTag: Buffer.from(draft.content.authTag, 'base64'),
    });
    if (createHash('sha256').update(bytes).digest('hex') !== draft.contentHash) unavailable();
    const content: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!checkFeature012WireSchema(Feature012UpdatePrescriptionDraftSchema, content)) unavailable();
    const { items, substitutionAllowed, expiresAt } = content as Feature012UpdatePrescriptionDraft;
    return {
      id: draft.id,
      revisionId: draft.revisionId,
      version: draft.version,
      status: draft.status,
      content: { items, substitutionAllowed, expiresAt },
      ...(draft.replacementIntent && { replacementIntent: draft.replacementIntent }),
    };
  } catch {
    return unavailable();
  } finally {
    bytes?.fill(0);
  }
}

function outcomeDocument(protection: Feature012PayloadProtection, outcome: PrescribingOutcome) {
  const { draft, prior, action, check, snapshotId, captured, technicalLevel, actionAt } = outcome;
  const changesDraft = action !== 'runPrescriptionSafety';
  if (captured.policyEvidence.status !== 'produced') unavailable();
  const { sources } = captured.policyEvidence;
  // The protected authoritative snapshot keeps source scope and member bindings.
  // The receipt response uses only the permitted source summary.
  const snapshot = protect(
    protection,
    {
      field: 'evidence_snapshot',
      resourceId: snapshotId,
      resourceVersion: draft.version,
      retentionClass: 'CLINICAL_RECORD',
    },
    {
      declarations: captured.declarations,
      capturedAt: captured.capturedAt,
      sourceSetRevision: captured.sourceSetRevision,
      sourceSetDigest: captured.sourceSetDigest,
      clinicalEvidenceDigest: captured.clinicalEvidenceDigest,
    },
  );
  return {
    draft: {
      id: draft.id,
      revisionId: draft.revisionId,
      expectedVersion: prior?.version ?? null,
      expectedRevisionId: prior?.revisionId ?? null,
      version: draft.version,
      substitutionAllowed: draft.content.substitutionAllowed,
      expiresAt: draft.content.expiresAt,
      ...(action === 'createPrescription' &&
        draft.replacementIntent && { replacementIntent: draft.replacementIntent }),
    },
    ...(changesDraft && {
      revision: protect(protection, contentBinding(draft.revisionId, draft.version), draft.content),
      items: draft.content.items.map(({ item, caseId, inputSha256 }) => {
        const id = randomUUID();
        return {
          id,
          ref: item.itemId,
          caseId,
          inputSha256,
          itemStatus: item.itemStatus,
          ...protect(
            protection,
            {
              field: 'prescription_item',
              resourceId: id,
              resourceVersion: draft.version,
              retentionClass: 'PRESCRIPTION_DISPENSE',
            },
            item,
          ),
        };
      }),
    }),
    evidence: {
      id: snapshotId,
      sourceSetDigest: captured.sourceSetDigest,
      sourceSetRevision: captured.sourceSetRevision,
      capturedAt: captured.capturedAt,
      technicalLevel,
      payload: snapshot.payload,
      mechanism:
        technicalLevel === 'T2'
          ? (captured.declarations.find((source) => source.mechanism)?.mechanism ?? null)
          : null,
      sources: captured.declarations.map((source, index) => ({
        kind: sources[index]?.kind ?? unavailable(),
        projection: source.projection,
        sourceState: source.state,
        sourceUpdatedAt: source.sourceUpdatedAt,
        completeness: source.completeness,
        freshness: source.freshness,
        sourceRevision: source.sourceRevision,
        pageSetDigest: createHash('sha256').update(encodeFeature012Canonical(source)).digest('hex'),
        members: source.members.map((member) => ({
          sourceId: member.id,
          revisionId: member.revisionId,
          version: member.version,
          sourceUpdatedAt: member.sourceUpdatedAt,
        })),
      })),
    },
    check: {
      id: check.checkRef,
      outcome: check.mechanismOutcome,
      digest: check.checkDigest,
    },
    actionAt,
  };
}

export function postgresPrescribingStore(
  protection: Feature012PayloadProtection,
): PrescribingStore<TransactionSql> {
  return {
    async databaseTime(tx) {
      const [row] = await tx<{ actionAt: string }[]>`SELECT clock_timestamp()::text AS "actionAt"`;
      if (!row) unavailable();
      return row.actionAt;
    },
    async retainProducers(_tx, { encounterId, patientId, managedPatientId }) {
      // The existing exclusive admission and exact ordered generation locks
      // are held here. Neither replay nor preliminary scope retention executes a producer.
      if (!encounterId || !patientId || !managedPatientId) unavailable();
    },
    async retainDraft(tx, { encounterId, context }, target, intent, replay) {
      const [row] = await tx<
        { value: LockedDraft | null }[]
      >`SELECT clinical.f012_lock_unsigned_target_v1(
        ${context.deploymentId}::uuid, ${context.admissionEpoch}::uuid, ${encounterId}::uuid,
        ${target ?? null}::uuid, ${intent?.predecessorPrescriptionRef ?? null}::uuid, ${replay}
      ) AS value`;
      return row?.value ? openDraft(protection, row.value) : undefined;
    },
    async retainAuthority(tx, scope, intent) {
      await requireAuthority(tx, scope, undefined, intent, 'retain');
    },
    async requireAuthority(tx, scope, _actionAt, draft, intent, phase) {
      await requireAuthority(tx, scope, draft, intent, phase);
    },
    evidence({ encounterId }, scenarioRef) {
      // The admitted US1 PostgreSQL profile has no installed mechanism
      // scenario resolver. A supplied reference requires that producer.
      if (scenarioRef !== undefined) return { read: async () => ({ kind: 'unavailable' }) };
      return postgresPrescribingEvidence({ encounterId });
    },
    async storeOutcome(tx, { context, encounterId, patientId, managedPatientId }, outcome) {
      const document = outcomeDocument(protection, outcome);
      await translateConflict(
        () => tx`SELECT clinical.f012_store_unsigned_outcome_v1(
        ${context.deploymentId}::uuid, ${context.admissionEpoch}::uuid, ${encounterId}::uuid,
        ${patientId}::uuid, ${managedPatientId}::uuid, ${tx.json(document)}::jsonb
      )`,
      );
    },
    async appendAudit(tx, { context, managedPatientId }, outcome) {
      await tx`SELECT audit.f012_append_prescribing_event_v1(
        ${context.deploymentId}::uuid, ${context.admissionEpoch}::uuid,
        ${managedPatientId}::uuid, ${outcome.draft.id}::uuid, ${outcome.draft.version},
        ${outcome.check.receipt.requestId}::uuid, ${outcome.check.checkRef}::uuid
      )`;
    },
    async appendOutbox(tx, { context }, outcome) {
      await tx`SELECT platform.f012_append_prescribing_outbox_v1(
        ${context.deploymentId}::uuid, ${context.admissionEpoch}::uuid,
        ${outcome.draft.id}::uuid, ${outcome.draft.version}, ${outcome.check.checkRef}::uuid
      )`;
    },
  };
}

async function requireAuthority(
  tx: TransactionSql,
  { encounterId, patientId, managedPatientId, context }: PrescribingScope,
  draft: SavedPrescription | undefined,
  intent: Feature012ReplacementIntent | undefined,
  phase: 'retain' | 'effect' | 'receipt' | 'replay',
) {
  await translateConflict(
    () => tx`SELECT clinical.f012_check_prescribing_authority_v1(
    ${context.deploymentId}::uuid, ${context.admissionEpoch}::uuid,
    ${encounterId}::uuid, ${patientId}::uuid, ${managedPatientId}::uuid,
    ${draft?.id ?? null}::uuid, ${draft?.version ?? null}::integer,
    ${draft?.revisionId ?? null}::uuid, ${intent?.predecessorPrescriptionRef ?? null}::uuid,
    ${intent?.expectedPredecessorVersion ?? null}::integer, ${phase}::text
  )`,
  );
}

async function translateConflict(operation: () => PromiseLike<unknown>): Promise<void> {
  try {
    await operation();
  } catch (error) {
    if (error instanceof postgres.PostgresError && error.code === 'P0412') {
      throw new ApiPolicyError(
        'version-conflict',
        409,
        'Refresh the current draft before continuing.',
      );
    }
    throw error;
  }
}
