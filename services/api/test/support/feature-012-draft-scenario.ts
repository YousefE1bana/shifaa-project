import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

import type { Feature012CreatePrescription } from '@shifaa/contracts/feature-012';
import { encodeFeature012Canonical } from '@shifaa/core/feature-012';
import postgres, { type TransactionSql } from 'postgres';

import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import {
  type PrescribingEvidenceReader,
  type PrescribingProducerRead,
  type PrescribingSource,
} from '../../src/modules/feature-012/evidence.js';
import type {
  DraftScenario,
  SourceRow,
  ReplacementCase,
} from '../feature-012-drafts.integration.test.js';

const encounter = 'f0110000-0000-4000-8400-000000000001';
const facility = 'f0110000-0000-4000-8200-000000000001';
const patient = 'f0110000-0000-4000-8000-000000000001';
const prescriber = 'f0110000-0000-4000-8000-000000000002';
const secondActor = 'f0110000-0000-4000-8000-000000000003';
const scenarioRef = 'f0120000-0000-4000-8000-000000000224';

const specs = '../../../../specs/012-prescription-safety-governed-overrides/';
const artifact = (path: string) => readFileSync(new URL(specs + path, import.meta.url));
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
function env(name: string): string {
  const value = process.env[name];
  assert.ok(value, 'Missing admitted fixture configuration');
  return value;
}
type Declaration = Extract<PrescribingProducerRead, { kind: 'authoritative' }>['declaration'];
const sourceNames: Record<string, PrescribingSource['producer']> = {
  allergy: 'f011_allergy',
  medication: 'f012_prescribed_statements',
  content: 'f011_content_status',
};

function verifyApprovedScenario() {
  const path = 'evidence/implementation/t003-candidate/';
  const manifestDigest = sha(artifact(path + 'manifest.json'));
  const vectors = artifact(path + 'vectors.json');
  assert.equal(manifestDigest, '794d2e272d6455ff048441389730a111233134301aa44583b463e135c019e13f');
  assert.equal(sha(vectors), '9df5225f65b67747e32d86b1ab2f6df186a7c21f0d80c063ddaa08244ae6671b');
  assert.equal(
    sha(readFileSync(new URL('../../../../packages/test-kit/src/feature-012.ts', import.meta.url))),
    '52dd389af1c6baa827baf341a22a455194c4aec44e8ae56adc08c6a4923e5a3d',
  );
  const control = JSON.parse(vectors.toString()).controls['W-M'];
  assert.equal(control.evidence.allergyHistory, 'declared-synthetic-zero');
  assert.equal(control.evidence.medicationHistory, 'declared-synthetic-zero');
  assert.equal(control.evidence.completeness, 'T2');
  assert.equal(control.evidence.state, 'current');
  return {
    context: 'W-M' as const,
    approvalRef: 't003-reusable-nonclinical-acceptance-2026-11-22',
    manifestDigest,
    current: true,
    declaredZeroHistory: ['allergy', 'medication'] as const,
    inputDigests: [sha(encodeFeature012Canonical(control.evidence))],
  };
}

export async function bindAdmittedDraftScenario(): Promise<DraftScenario> {
  assert.equal(process.env['F012_US1_INSTALLED_PROBE'], '1');
  assert.equal(process.cwd(), '/tmp/f012-core-api');
  const [fixture] = JSON.parse(readFileSync('/tmp/f012-admission-fixtures.json', 'utf8')) as {
    token: string;
    subject: string;
  }[];
  assert.ok(fixture);
  const password = env('F012_CORE_API_PASSWORD');
  const ownerPassword = env('F012_US1_OWNER_PASSWORD');
  assert.match(password, /^[a-f0-9]{64}$/);
  assert.match(ownerPassword, /^[a-f0-9]{64}$/);
  const owner = postgres('postgresql://supabase_admin:' + ownerPassword + '@db:5432/postgres', {
    max: 1,
  });
  const [binding] = await owner<{ system: string; role: string }[]>`
    SELECT system_identifier::text AS system, session_user AS role FROM pg_control_system()
  `;
  assert.ok(binding);
  assert.equal(binding.system, env('F012_US1_TEST_SYSTEM'));
  assert.equal(binding.role, 'supabase_admin');
  const issuer = 'http://auth:9999';
  const deploymentId = env('F012_WRITER_DEPLOYMENT_ID');
  const admissionEpoch = env('F012_WRITER_ADMISSION_EPOCH');
  const config = loadConfig({
    NODE_ENV: 'test',
    AUTH_ADAPTER: 'supabase',
    REPOSITORY_ADAPTER: 'postgres',
    SHIFAA_SYNTHETIC_MODE: 'true',
    SUPABASE_URL: issuer,
    SUPABASE_JWKS_URL: issuer + '/.well-known/jwks.json',
    SUPABASE_JWT_ISSUER: issuer,
    SUPABASE_ANON_KEY: 'unused-disposable-anon-key',
    SUPABASE_SERVICE_ROLE_KEY: 'unused-disposable-service-role-placeholder',
    DATABASE_URL: 'postgresql://shifaa_api:' + password + '@db:5432/postgres',
    F012_WRITER_DEPLOYMENT_ID: deploymentId,
    F012_WRITER_ADMISSION_EPOCH: admissionEpoch,
    F012_US1_SYNTHETIC_ENABLED: 'true',
    F012_US1_AUTH_INSTANCE_ID: env('F012_US1_TEST_AUTH_INSTANCE'),
    F012_US1_PAYLOAD_KEY: randomBytes(32).toString('base64'),
  });

  const sealed = artifact('readiness/engineering-fixtures.candidate.json');
  const approved = (
    JSON.parse(sealed.toString()) as {
      cases: Feature012CreatePrescription['items'];
    }
  ).cases[0];
  assert.ok(approved);
  const { caseId, item } = approved;
  const items = [{ caseId, item, inputSha256: sha(encodeFeature012Canonical(item)) }];
  let selected: SourceRow | 't1' | 'approved_t2' | 'stale_t2' = 't1';
  let unavailable = false;
  let target: string | undefined;
  let version = 0;
  let predecessor: string | undefined;
  let replacementIntent: Feature012CreatePrescription['replacementIntent'];
  const sourceTime = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
  const syntheticMembers = new Map(
    Object.values(sourceNames).map((name) => [
      name,
      {
        id: randomUUID(),
        revisionId: randomUUID(),
        version: '1',
        sourceUpdatedAt: sourceTime,
        digest: sha(Buffer.from(name)),
      },
    ]),
  );
  const mechanism = verifyApprovedScenario();
  const fixtureEvidence = (ref: string | undefined): PrescribingEvidenceReader<TransactionSql> => ({
    async read(tx, subject, source) {
      if (unavailable) return { kind: 'unavailable' };
      if (ref && ref !== scenarioRef) return { kind: 'unavailable' };
      const [binding] = await tx<{ generation: string; role: string }[]>`
        SELECT clinical.f012_read_generation_v1(${subject.deploymentId}::uuid, ${subject.admissionEpoch}::uuid,
          ${source.producer}, ${source.scope}, '1', false)::text AS generation, session_user AS role
      `;
      assert.equal(binding?.role, 'shifaa_api');
      if (!binding?.generation) return { kind: 'unavailable' };
      let state: Declaration['state'] = 'present';
      if (typeof selected !== 'string' && source.producer === sourceNames[selected.source]) {
        state =
          selected.state === 'verified-empty'
            ? 'verified_empty'
            : (selected.state as Declaration['state']);
      }
      if (
        (selected === 'approved_t2' || selected === 'stale_t2') &&
        source.producer !== 'f011_content_status'
      ) {
        state =
          selected === 'stale_t2' && source.producer === 'f011_allergy'
            ? 'stale'
            : 'verified_empty';
      }
      const member = syntheticMembers.get(source.producer);
      const missing = state === 'missing' || state === 'unavailable';
      const members = member && !missing && state !== 'verified_empty' ? [member] : [];
      return {
        kind: 'authoritative',
        declaration: {
          source,
          ...subject,
          contractVersion: '1',
          generation: binding.generation,
          projection: source.producer,
          sourceRevision: sha(Buffer.from(source.producer + ':' + state)),
          sourceUpdatedAt: missing ? null : sourceTime,
          eligibilityDigest: sha(Buffer.from(source.producer + ':' + state)),
          state,
          completeness:
            state === 'present' || state === 'verified_empty'
              ? 'complete_within_declared_scope'
              : state === 'partial'
                ? 'partial'
                : 'unknown',
          freshness:
            state === 'stale' ? 'stale' : missing || state === 'partial' ? 'unknown' : 'current',
          declaredCount: members.length,
          endReached: true,
          members,
          ...(ref === scenarioRef && source.producer === 'f011_content_status' && { mechanism }),
        },
      };
    },
  });

  const { app } = await buildApp({ config, feature012FixtureEvidence: fixtureEvidence });
  app.addHook('onError', (_request, _reply, error, done) => {
    if (!(error instanceof Error) || !('status' in error) || error.status === 503) {
      const diagnostics = error as Error & {
        code?: string;
        where?: string;
        constraint_name?: string;
      };
      console.error(
        JSON.stringify({
          name: diagnostics.name,
          code: diagnostics.code,
          diagnostic: diagnostics.message,
          context: diagnostics.where,
          constraint: diagnostics.constraint_name,
        }),
      );
    }
    done();
  });
  async function readDraft(id: string | undefined) {
    if (!id) return null;
    const [draft] = await owner<
      {
        version: number;
        digest: string;
        status: string;
        predecessor: string | null;
        expectedVersion: number | null;
        supersedes: string | null;
      }[]
    >`
      SELECT root.version, encode(revision.content_digest, 'hex') AS digest, root.status,
        root.replacement_intent_predecessor_id AS predecessor,
        root.replacement_intent_expected_version AS "expectedVersion", root.supersedes_prescription_id AS supersedes
      FROM clinical.prescriptions root JOIN clinical.prescription_revisions revision ON revision.id = root.current_revision_id
      WHERE root.id = ${id}::uuid
    `;
    if (!draft) return null;
    return {
      version: draft.version,
      digest: draft.digest,
      status: draft.status,
      ...(draft.predecessor &&
        draft.expectedVersion && {
          replacementIntent: {
            predecessorPrescriptionRef: draft.predecessor,
            expectedPredecessorVersion: draft.expectedVersion,
          },
        }),
      ...(draft.supersedes && { supersedesPrescriptionRef: draft.supersedes }),
    };
  }

  return {
    async setEvidence(value) {
      selected = value;
      if (typeof value === 'string') return sourceNames['content']!;
      const producer = sourceNames[value.source];
      assert.ok(producer);
      return producer;
    },
    async failRequiredResultProducer() {
      unavailable = true;
    },
    async prepareReplacement(testCase: ReplacementCase) {
      predecessor = randomUUID();
      const predecessorId = predecessor;
      const revisionId = randomUUID();
      const origin =
        testCase === 'foreign_patient' || testCase === 'foreign_origin' ? randomUUID() : encounter;
      const actor = testCase === 'substituted_prescriber' ? secondActor : prescriber;
      const patientId =
        testCase === 'foreign_patient' ? 'f0110000-0000-4000-8000-000000000004' : patient;
      const facilityId = testCase === 'foreign_origin' ? randomUUID() : facility;
      const provisionPermission = testCase === 'authorized' || testCase === 'stale_predecessor';
      await owner.begin(async (tx) => {
        if (provisionPermission) {
          const [admission] = await tx<{ deploymentId: string }[]>`
            SELECT deployment_id AS "deploymentId" FROM platform.f012_source_admission
            WHERE deployment_id = ${deploymentId}::uuid AND admission_epoch = ${admissionEpoch}::uuid
            FOR UPDATE
          `;
          assert.equal(admission?.deploymentId, deploymentId);
        }
        if (facilityId !== facility)
          await tx`
          INSERT INTO identity.facilities(id, facility_type, name_ar, name_en, facility_status, governorate_code,
            city, district, address_line, created_by_person_id)
          SELECT ${facilityId}::uuid, facility_type, name_ar, name_en, facility_status, governorate_code,
            city, district, address_line, created_by_person_id FROM identity.facilities WHERE id = ${facility}::uuid
        `;
        if (origin !== encounter)
          await tx`
          INSERT INTO clinical.encounters(id, patient_person_id, facility_id, responsible_clinician_id,
            encounter_type, status, started_at)
          VALUES (${origin}::uuid, ${patientId}::uuid, ${facilityId}::uuid, ${prescriber}::uuid,
            'consultation', 'open', clock_timestamp())
        `;
        await tx`
          INSERT INTO clinical.prescriptions(id, patient_id, encounter_id, facility_id, prescriber_user_id,
            prescriber_person_id, status, substitution_allowed, expires_at, current_revision_id, signed_revision_id)
          SELECT ${predecessorId}::uuid, ${patientId}::uuid, ${origin}::uuid, ${facilityId}::uuid, user_id,
            id, 'signed', false, clock_timestamp() + interval '1 day', ${revisionId}::uuid, ${revisionId}::uuid
          FROM identity.people WHERE id = ${actor}::uuid
        `;
        await tx`
          INSERT INTO clinical.prescription_revisions(id, prescription_id, prescription_version, actor_user_id,
            actor_person_id, content_digest, payload_contract_id, payload_key_ref, payload_nonce,
            payload_ciphertext, payload_auth_tag)
          SELECT ${revisionId}::uuid, ${predecessorId}::uuid, 1, user_id, id, decode(repeat('01',32),'hex'),
            'F012_PAYLOAD_AES_256_GCM_V1', 'synthetic-immutable-predecessor-test', decode(repeat('02',12),'hex'),
            decode('03','hex'), decode(repeat('04',16),'hex')
          FROM identity.people WHERE id = ${actor}::uuid
        `;
        if (provisionPermission) {
          await tx`
            INSERT INTO clinical.f012_correction_permissions(deployment_id, admission_epoch, incoming_encounter_id,
              predecessor_prescription_id, patient_id, facility_id, prescribing_person_id, valid_from, valid_until, authority_ref)
            VALUES (${deploymentId}::uuid, ${admissionEpoch}::uuid, ${encounter}::uuid, ${predecessorId}::uuid,
              ${patient}::uuid, ${facility}::uuid, ${prescriber}::uuid, clock_timestamp() - interval '1 minute',
              clock_timestamp() + interval '1 hour', 'installed-synthetic-fixture')
          `;
        }
      });
      replacementIntent = {
        predecessorPrescriptionRef:
          testCase === 'foreign_predecessor' ? randomUUID() : predecessorId,
        expectedPredecessorVersion: testCase === 'stale_predecessor' ? 2 : 1,
      };
      return replacementIntent;
    },
    async invoke(action, key = randomUUID()) {
      const url =
        action === 'create'
          ? '/v1/encounters/' + encounter + '/prescriptions'
          : '/v1/prescriptions/' + target + (action === 'check' ? '/safety-checks' : '');
      const scenario =
        selected === 'approved_t2' || selected === 'stale_t2'
          ? { mechanismScenarioRef: scenarioRef }
          : {};
      const payload =
        action === 'check'
          ? scenario
          : {
              items,
              expiresAt,
              substitutionAllowed: action === 'update',
              ...scenario,
              ...(replacementIntent && { replacementIntent }),
            };
      if (action !== 'create') assert.ok(target);
      const result = await app.inject({
        method: action === 'update' ? 'PATCH' : 'POST',
        url,
        payload,
        headers: {
          authorization: 'Bearer ' + fixture.token,
          'x-purpose': 'care',
          'accept-language': 'en-EG',
          'idempotency-key': key,
          ...(action !== 'create' && { 'if-match': '"' + version + '"' }),
        },
      });
      if (result.statusCode < 300) {
        const value = result.json();
        if (action === 'create') target = value.prescription.prescriptionRef;
        version = value.prescription?.version ?? value.prescriptionVersion;
      }
      return new Response(result.body, {
        status: result.statusCode,
        headers: { 'content-type': String(result.headers['content-type'] ?? '') },
      });
    },
    savedDraft: () => readDraft(target),
    async predecessor() {
      const value = await readDraft(predecessor);
      assert.ok(value);
      return value;
    },
    async protectedEffects() {
      const [counts] = await owner<Awaited<ReturnType<DraftScenario['protectedEffects']>>[]>`
        SELECT (SELECT count(*)::int FROM clinical.prescription_revisions) AS revisions,
          (SELECT count(*)::int FROM clinical.prescription_safety_checks) AS checks,
          (SELECT count(*)::int FROM clinical.f012_evidence_snapshots) AS snapshots,
          (SELECT count(*)::int FROM audit.events WHERE resource_type='clinical.prescription') AS audit,
          (SELECT count(*)::int FROM platform.outbox_events WHERE aggregate_type IN
            ('clinical.prescription','clinical.prescription_safety_check')) AS outbox,
          (SELECT count(*)::int FROM clinical.f012_unsigned_commit_obligations) AS receipts,
          (SELECT count(*)::int FROM platform.idempotency_records WHERE resource_type='f012-canonical-receipt') AS idempotency
      `;
      assert.ok(counts);
      return counts;
    },
    async close() {
      try {
        await app.close();
      } finally {
        await owner.end({ timeout: 1 });
      }
    },
  };
}
