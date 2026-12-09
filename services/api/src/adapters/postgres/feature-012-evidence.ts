import { createHash } from 'node:crypto';
import type { TransactionSql } from 'postgres';
import { encodeFeature012Canonical, type Feature012CanonicalValue } from '@shifaa/core/feature-012';
import {
  prescribingSources,
  type PrescribingEvidenceReader,
} from '../../modules/feature-012/evidence.js';

type Metadata = {
  id: string;
  revisionId: string;
  version: string;
  state: string;
  digest?: string;
  updatedAt: string;
};

type ProducerBatch = { state: 'scanned'; members: Metadata[] } | { state: 'unavailable' };

function digest(value: Feature012CanonicalValue): string {
  return createHash('sha256').update(encodeFeature012Canonical(value)).digest('hex');
}

const batchSize = 200;
const memberLimit = 10_000;

/** Use only on the existing admitted coordinator transaction. The coordinator
 * owns the authoritative time budget, generation ranks, and native context. */
export function postgresPrescribingEvidence({
  encounterId,
}: {
  encounterId: string;
}): PrescribingEvidenceReader<TransactionSql> {
  return {
    async read(tx, subject, source) {
      if (
        !prescribingSources(subject).some(
          ({ producer, scope }) => source.producer === producer && source.scope === scope,
        )
      )
        return { kind: 'denied' };
      const [scope] = await tx<{ authorized: boolean }[]>`
        SELECT CASE
          WHEN platform.context_action() = 'createPrescription'
            THEN platform.context_case_id() = ${encounterId}::uuid
          WHEN platform.context_action() IN ('updatePrescription', 'runPrescriptionSafety') THEN EXISTS (
            SELECT FROM clinical.prescriptions AS root
            WHERE root.id = platform.context_case_id()
              AND root.encounter_id = ${encounterId}::uuid AND root.patient_id = ${subject.patientId}::uuid
          )
          ELSE false
        END AS authorized
      `;
      if (scope?.authorized !== true) return { kind: 'denied' };

      const [current] = await tx<{ generation: string }[]>`
        SELECT clinical.f012_read_generation_v1(
          ${subject.deploymentId}::uuid, ${subject.admissionEpoch}::uuid,
          ${source.producer}, ${source.scope}, '1', false
        )::text AS generation
      `;
      if (!current) return { kind: 'unavailable' };
      const metadata: Metadata[] = [];
      // US1 has no prescribed-statement producer. A known missing source may
      // yield incomplete evidence. Zero history requires P3 producer proof.
      let state: 'scanned' | 'missing' | 'unavailable' = 'missing';
      if (source.producer !== 'f012_prescribed_statements') {
        let cursor: string | null = null;
        while (true) {
          const rows: { batch: ProducerBatch }[] = await tx<{ batch: ProducerBatch }[]>`
            SELECT clinical.f012_f011_evidence_batch_v1(
              ${subject.deploymentId}::uuid, ${subject.admissionEpoch}::uuid, ${encounterId}::uuid,
              ${subject.patientId}::uuid, ${subject.managedPatientId}::uuid, ${source.producer}, ${cursor}::uuid
            ) AS batch
          `;
          const [row] = rows;
          if (!row) return { kind: 'unavailable' };
          state = row.batch.state;
          if (row.batch.state === 'unavailable') {
            if (cursor !== null) return { kind: 'unavailable' };
            break;
          }
          const batch = row.batch.members;
          if (batch.length > batchSize || metadata.length + batch.length > memberLimit)
            return { kind: 'unavailable' };
          for (const member of batch) {
            if (cursor !== null && member.id <= cursor) return { kind: 'unavailable' };
            metadata.push(member);
            cursor = member.id;
          }
          if (batch.length < batchSize) break;
        }
      }
      const members = metadata.map(
        ({ id, revisionId, version, state, digest: artifact, updatedAt }) => ({
          id,
          revisionId,
          version,
          sourceUpdatedAt: updatedAt,
          digest: digest([id, revisionId, version, state, artifact ?? null, updatedAt]),
        }),
      );
      const sourceUpdatedAt = members.reduce<string | null>(
        (latest, member) =>
          latest === null || member.sourceUpdatedAt > latest ? member.sourceUpdatedAt : latest,
        null,
      );
      const complete = state === 'scanned';
      return {
        kind: 'authoritative',
        declaration: {
          source,
          contractVersion: '1',
          deploymentId: subject.deploymentId,
          admissionEpoch: subject.admissionEpoch,
          generation: current.generation,
          projection: source.producer,
          sourceRevision: digest([current.generation, state, members.map(({ digest }) => digest)]),
          sourceUpdatedAt,
          eligibilityDigest: digest([source.producer, state, members.map(({ digest }) => digest)]),
          state:
            state === 'scanned' ? (members.length === 0 ? 'verified_empty' : 'present') : state,
          completeness: complete ? 'complete_within_declared_scope' : 'unknown',
          freshness: sourceUpdatedAt === null ? 'unknown' : 'current',
          declaredCount: members.length,
          endReached: true,
          members,
        },
      };
    },
  };
}
