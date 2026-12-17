import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import {
  feature012Operations,
  type Feature012PrescriptionCareRead,
} from '@shifaa/contracts/feature-012';
import {
  encodeFeature012Canonical,
  normalOverridePayloadDigest,
  relianceDigest,
  type Feature012CanonicalValue,
} from '@shifaa/core/feature-012';
import postgres, { type TransactionSql } from 'postgres';
// @ts-expect-error The offline roster provisioner is an untyped JavaScript module.
import * as rosterProvisioner from '../../../../tools/provision-feature-012-roster.mjs';
import {
  appendReviewOutbox,
  applyNormalReviewDecision,
  applyReviewWarning,
  assertReviewAudit,
} from '../../src/adapters/postgres/feature-012-review-effects.js';
import { createPostgresReviewService } from '../../src/adapters/postgres/feature-012-review-store.js';
import { createPostgresFeature012Coordinator } from '../../src/adapters/postgres/feature-012-receipts.js';
import { createPostgresSigningService } from '../../src/adapters/postgres/feature-012-signing.js';
import { PostgresIdempotencyStore } from '../../src/adapters/postgres/idempotency-store.js';
import { PostgresIdentityContinuityService } from '../../src/adapters/postgres/identity-continuity-service.js';
import { PostgresIdentityRepository } from '../../src/adapters/postgres/identity-repository.js';
import { createLocalFeature012PayloadProtection } from '../../src/modules/feature-012/protection.js';
import type { ReviewEffect } from '../../src/modules/feature-012/reviews.js';
import {
  applyNormalReviewAssignment,
  authorizeNormalReviewAssignmentReceipt,
  readNormalReviewCase,
  retainNormalReviewCase,
} from '../../src/adapters/postgres/feature-012-review-assignment.js';
import { discoverNormalReviews } from '../../src/adapters/postgres/feature-012-review-discovery.js';
import { validateReviewDetailSelector } from '../../src/adapters/postgres/feature-012-review-detail.js';
import { validateCapturedReview } from '../../src/adapters/postgres/feature-012-review.js';
import {
  readReviewIssueBasis,
  resolveReviewIssueScope,
  retainReviewIssueAggregate,
} from '../../src/adapters/postgres/feature-012-review-issue.js';
import {
  retainSourceCapture,
  retainSourceWriter,
} from '../../src/adapters/postgres/feature-012-source-fence.js';
import { SupabaseAuthIssuer } from '../../src/adapters/supabase-auth.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import {
  capturePrescribingEvidence,
  prescribingSources,
  type PrescribingEvidenceReader,
  type PrescribingProducerRead,
} from '../../src/modules/feature-012/evidence.js';
import { verifyNativeAuthorityContext } from '../../src/modules/feature-012/native-authority.js';
import type {
  AssignedReview,
  CapturedSetValidation,
} from '../../src/modules/feature-012/reviewer-authorization.js';
import { registeredFeature012ReviewOperationIds } from '../../src/routes/feature-012.js';
import { verifyApprovedScenario } from './feature-012-draft-scenario.js';
import { verifyReviewRouteFacilityAuthority } from './feature-012-review-route-authority.js';
import {
  refreshReviewFixtureSession,
  reverifyReviewFixtureFactor,
} from './feature-012-review-native-fixture.js';

function required(name: string) {
  const value = process.env[name];
  assert.ok(value, 'Missing admitted T034 test configuration');
  return value;
}

const artifact = (path: string) =>
  readFileSync(
    new URL(
      '../../../../specs/012-prescription-safety-governed-overrides/' + path,
      import.meta.url,
    ),
  );
const digest = (value: Feature012CanonicalValue) =>
  createHash('sha256').update(encodeFeature012Canonical(value)).digest('hex');

type Declaration = Extract<PrescribingProducerRead, { kind: 'authoritative' }>['declaration'];
type Fixture = {
  token: string;
  subject: string;
  session: string;
  factor?: string;
  factorSecret?: string;
  refreshToken?: string;
};
type Head = {
  head: string;
  eligibility: string;
  updated: string;
  eligible: boolean;
  member: string | null;
  role: string;
};
type Native = Awaited<ReturnType<typeof verifyNativeAuthorityContext>>;
type RouteCounts = {
  requests: number;
  assignments: number;
  decisions: number;
  acknowledgements: number;
  reviewSignatures: number;
  prescriptionSignatures: number;
  audit: number;
  outbox: number;
  receipts: number;
};

async function runInstalledReviewerCurrentness() {
  assert.equal(required('F012_T034_INSTALLED'), '1');
  assert.equal(process.cwd(), '/tmp/f012-core-api');
  const [system, instanceId, mechanismContext = 'N', routeFlag, siteFlag] = process.argv.slice(2);
  const twoFacilitySigning = routeFlag === '--t037-two-facility-signing';
  if (twoFacilitySigning) {
    assert.equal(required('F012_T044_TWO_FACILITY'), '1');
    assert.equal(mechanismContext, 'N');
    assert.ok(siteFlag === 'first' || siteFlag === 'second');
  }
  const secondSite = twoFacilitySigning && siteFlag === 'second';
  const routeCases = routeFlag === '--review-route-cases';
  const revokedSigningReview = routeFlag === '--signing-revoked-reviewer';
  const signingCases = routeFlag === '--signing-service' || revokedSigningReview;
  const prescriptionLifecycleRoutes = routeFlag === '--prescription-lifecycle-routes';
  const prescriptionLifecycleRace = routeFlag === '--prescription-lifecycle-race';
  assert.ok(mechanismContext === 'N' || mechanismContext === 'W-M' || mechanismContext === 'W-NA');
  assert.match(system ?? '', /^\d+$/);
  assert.ok(instanceId);
  const [firstPrescriber, firstReviewer, alternatePrescriber, alternateAuth] = JSON.parse(
    readFileSync('/tmp/f012-admission-fixtures.json', 'utf8'),
  ) as Fixture[];
  const prescriberAuth = secondSite ? alternatePrescriber : firstPrescriber;
  const reviewerAuth = secondSite ? alternateAuth : firstReviewer;
  const foreignAuth = secondSite ? firstPrescriber : alternatePrescriber;
  assert.ok(prescriberAuth && reviewerAuth && foreignAuth);
  const [apiPassword, ownerPassword] = ['F012_CORE_API_PASSWORD', 'F012_US1_OWNER_PASSWORD'].map(
    required,
  );
  assert.match(apiPassword!, /^[a-f0-9]{64}$/);
  assert.match(ownerPassword!, /^[a-f0-9]{64}$/);
  const url = 'postgresql://shifaa_api:' + apiPassword + '@db:5432/postgres';
  const owner = postgres('postgresql://supabase_admin:' + ownerPassword + '@db:5432/postgres', {
    max: 2,
  });
  const api = postgres(url, { max: 2 });
  const issuer = 'http://auth:9999';
  const auth = new SupabaseAuthIssuer({
    url: issuer,
    issuer,
    jwksUrl: issuer + '/.well-known/jwks.json',
    audience: 'authenticated',
    anonKey: 'unused-disposable-anon-key',
  });
  const deploymentId = required('F012_WRITER_DEPLOYMENT_ID');
  const admissionEpoch = required('F012_WRITER_ADMISSION_EPOCH');
  const patientId = secondSite
    ? 'f0110000-0000-4000-8000-000000000004'
    : 'f0110000-0000-4000-8000-000000000001';
  const managedPatientId = secondSite
    ? 'f0124400-0000-4000-8100-000000000002'
    : 'f0110000-0000-4000-8100-000000000001';
  const prescriber = secondSite
    ? 'f0110000-0000-4000-8000-000000000005'
    : 'f0110000-0000-4000-8000-000000000002';
  const reviewer = secondSite
    ? 'f0110000-0000-4000-8000-000000000006'
    : 'f0110000-0000-4000-8000-000000000003';
  const foreign = 'f0110000-0000-4000-8000-000000000005';
  const facilityId = secondSite
    ? 'f0124400-0000-4000-8200-000000000002'
    : 'f0110000-0000-4000-8200-000000000001';
  const encounter = secondSite
    ? 'f0124400-0000-4000-8400-000000000002'
    : 'f0110000-0000-4000-8400-000000000001';
  const subject = { deploymentId, admissionEpoch, patientId, managedPatientId };
  const sources = prescribingSources(subject);
  const allergy = sources[0]!;
  const content = sources[1]!;
  const scenario = randomUUID();
  const mechanism = verifyApprovedScenario(mechanismContext);
  const roster = randomUUID();
  const designation = randomUUID();
  let routeDesignation = designation;
  const priorDesignation = randomUUID();
  let routeForeignDesignation = priorDesignation;
  const issueId = randomUUID();
  let request: string;
  let lane: string;
  let assignment: string = randomUUID();
  const cases: string[] = [];
  let app: Awaited<ReturnType<typeof buildApp>>['app'] | undefined;
  let routeFailure: string | undefined;

  async function rosterWriter(tx: TransactionSql, expected?: string) {
    const [row] = await tx<{ generation: string }[]>`
      SELECT platform.f012_roster_writer_v1(${deploymentId}::uuid, ${admissionEpoch}::uuid,
        ${expected ?? null}::bigint)::text AS generation
    `;
    assert.ok(row);
    return row.generation;
  }
  async function fixtureWriter(effect: (tx: TransactionSql) => Promise<unknown>) {
    await owner.begin(async (tx) => {
      const held = await tx`SELECT deployment_id FROM platform.f012_source_admission
        WHERE (deployment_id, admission_epoch) = (${deploymentId}::uuid, ${admissionEpoch}::uuid) FOR UPDATE`;
      assert.equal(held.length, 1);
      await effect(tx);
    });
  }

  try {
    const [database] = await owner<
      { system: string; principal: string }[]
    >`SELECT system_identifier::text AS system,
      session_user AS principal FROM pg_control_system()`;
    assert.equal(database?.system, system);
    assert.equal(database?.principal, 'supabase_admin');

    const approved = JSON.parse(
      artifact('readiness/engineering-fixtures.candidate.json').toString(),
    ).cases[0];
    assert.equal(approved.caseId, 'SYNTHETIC_CASE_0001');
    const items = [
      { caseId: approved.caseId, item: approved.item, inputSha256: digest(approved.item) },
    ];
    const [clock] = await owner<{ expiry: string }[]>`
      SELECT (clock_timestamp() + interval '15 minutes')::text AS expiry
    `;
    assert.ok(clock);
    const revision = {
      items,
      substitutionAllowed: false,
      expiresAt: new Date(clock.expiry).toISOString(),
    };
    await fixtureWriter(async (tx) => {
      for (const source of sources) {
        // The existing deployment-wide synthetic content head keeps its
        // version/digest; only this fixture reader's care binding moves to B.
        if (secondSite && source.producer === content.producer) {
          const rebound = await tx`UPDATE f012_s4_fixture.heads
            SET encounter = ${encounter}::uuid, prescriber = ${prescriber}::uuid
            WHERE (deployment, epoch, producer, scope, contract) =
              (${deploymentId}::uuid, ${admissionEpoch}::uuid, ${source.producer}, ${source.scope}, '1')
              AND (encounter, prescriber) = ('f0110000-0000-4000-8400-000000000001'::uuid,
                'f0110000-0000-4000-8000-000000000002'::uuid)
            RETURNING producer`;
          assert.equal(rebound.length, 1, 'Expected the original synthetic content head');
          continue;
        }
        const member = source.producer === content.producer ? randomUUID() : null;
        const saved = await tx`INSERT INTO f012_s4_fixture.heads
          (deployment, epoch, producer, scope, contract, head, eligibility, updated_at,
           eligible_from, eligible_until, member, encounter, prescriber)
          VALUES (${deploymentId}::uuid, ${admissionEpoch}::uuid, ${source.producer}, ${source.scope}, '1',
            ${digest([source.producer, approved.caseId, mechanism.manifestDigest])},
            ${digest([source.producer, mechanism.inputDigests[0]!, 'current'])},
            clock_timestamp(), clock_timestamp(), 'infinity', ${member}::uuid, ${encounter}::uuid, ${prescriber}::uuid)
          ON CONFLICT (deployment, epoch, producer, scope, contract) DO UPDATE
          SET head = EXCLUDED.head, eligibility = EXCLUDED.eligibility,
            updated_at = EXCLUDED.updated_at, eligible_from = EXCLUDED.eligible_from,
            eligible_until = EXCLUDED.eligible_until, member = EXCLUDED.member,
            encounter = EXCLUDED.encounter
          WHERE ${routeCases}::boolean
          RETURNING producer`;
        assert.equal(saved.length, 1);
      }
    });

    const declarations = new Map<string, Declaration>();
    const reader: PrescribingEvidenceReader<TransactionSql> = {
      async read(tx, scope, source, actionAt) {
        const [head] = await tx<Head[]>`
          SELECT head, eligibility, updated_at::text AS updated, member, session_user AS role,
            ${actionAt}::timestamptz >= eligible_from AND ${actionAt}::timestamptz < eligible_until AS eligible
          FROM f012_s4_fixture.heads
          WHERE (deployment, epoch, producer, f012_s4_fixture.heads.scope, contract) =
            (${scope.deploymentId}::uuid, ${scope.admissionEpoch}::uuid, ${source.producer}, ${source.scope}, '1')
        `;
        if (!head?.eligible) return { kind: 'unavailable' };
        assert.equal(head.role, 'shifaa_api');
        const [generation] = await tx<{ value: string }[]>`SELECT clinical.f012_read_generation_v1(
          ${scope.deploymentId}::uuid, ${scope.admissionEpoch}::uuid, ${source.producer}, ${source.scope}, '1', false
        )::text AS value`;
        assert.ok(generation);
        const declaration: Declaration = {
          source,
          deploymentId: scope.deploymentId,
          admissionEpoch: scope.admissionEpoch,
          contractVersion: '1',
          generation: generation.value,
          projection: source.producer,
          sourceRevision: head.head,
          sourceUpdatedAt: head.updated,
          eligibilityDigest: head.eligibility,
          state: head.member ? 'present' : 'verified_empty',
          completeness: 'complete_within_declared_scope',
          freshness: 'current',
          endReached: true,
          declaredCount: head.member ? 1 : 0,
          members: head.member
            ? [
                {
                  id: head.member,
                  revisionId: head.member,
                  version: '1',
                  sourceUpdatedAt: head.updated,
                  digest: head.head,
                },
              ]
            : [],
          ...(source.producer === content.producer && { mechanism }),
        };
        declarations.set(source.producer, declaration);
        return { kind: 'authoritative', declaration };
      },
    };

    const payloadKey = randomBytes(32);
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
      DATABASE_URL: url,
      F012_WRITER_DEPLOYMENT_ID: deploymentId,
      F012_WRITER_ADMISSION_EPOCH: admissionEpoch,
      F012_US1_SYNTHETIC_ENABLED: 'true',
      F012_US1_AUTH_INSTANCE_ID: instanceId,
      F012_US1_PAYLOAD_KEY: payloadKey.toString('base64'),
    });
    ({ app } = await buildApp({
      config,
      feature012FixtureEvidence: (ref) =>
        ref === scenario ? reader : { read: async () => ({ kind: 'unavailable' }) },
    }));
    app.addHook('onError', async (_request: unknown, _reply: unknown, error: Error) => {
      const location = error.stack?.split('\n').find((line) => /services\/api\/src\//.test(line));
      const source = location?.match(/services\/api\/src\/([\w/-]+\.ts):([0-9]+)/);
      const code =
        'code' in error && typeof error.code === 'string' && /^[a-z0-9-]+$/i.test(error.code)
          ? error.code
          : error.name;
      routeFailure = source ? code + ' ' + source[1] + ':' + source[2] : code;
    });
    const signingPredecessor =
      (signingCases && mechanismContext === 'W-NA') || prescriptionLifecycleRoutes
        ? {
            root: randomUUID(),
            revision: randomUUID(),
            encounter: prescriptionLifecycleRoutes ? randomUUID() : encounter,
          }
        : undefined;
    if (signingPredecessor) {
      const { root, revision: signedRevision, encounter: previousEncounter } = signingPredecessor;
      const envelope = prescriptionLifecycleRoutes
        ? createLocalFeature012PayloadProtection('synthetic-us1-v1', payloadKey).seal(
            {
              field: 'prescription_revision',
              resourceId: signedRevision,
              resourceVersion: 1,
              retentionClass: 'PRESCRIPTION_DISPENSE',
            },
            encodeFeature012Canonical(revision),
          )
        : undefined;
      await fixtureWriter(async (tx) => {
        if (prescriptionLifecycleRoutes) {
          const appointmentId = randomUUID();
          const [created] = await tx`INSERT INTO clinical.appointments
            (id, patient_person_id, facility_id, doctor_person_id, schedule_id, starts_at, ends_at,
              timezone_name, civil_date, local_start, fee_minor_units, currency_code, payment_method,
              status, created_by_person_id, updated_by_person_id)
            SELECT ${appointmentId}::uuid, appointment.patient_person_id, appointment.facility_id,
              appointment.doctor_person_id, appointment.schedule_id, times.starts_at,
              times.starts_at + (appointment.ends_at - appointment.starts_at), appointment.timezone_name,
              appointment.civil_date + 7, appointment.local_start, appointment.fee_minor_units,
              appointment.currency_code, appointment.payment_method, 'confirmed',
              appointment.created_by_person_id, appointment.updated_by_person_id
            FROM clinical.encounters source JOIN clinical.appointments appointment ON appointment.id = source.appointment_id
            CROSS JOIN LATERAL (SELECT ((appointment.civil_date + 7) + appointment.local_start)
              AT TIME ZONE appointment.timezone_name AS starts_at) times
            WHERE source.id = ${encounter}::uuid RETURNING id`;
          assert.ok(created);
          await tx`UPDATE clinical.appointments SET status = 'checked_in' WHERE id = ${appointmentId}::uuid`;
          await tx`SET LOCAL shifaa.clinic_internal_transition = 'f010_create_encounter'`;
          await tx`UPDATE clinical.appointments SET status = 'in_consultation' WHERE id = ${appointmentId}::uuid`;
          await tx`INSERT INTO clinical.encounters (id, patient_person_id, facility_id, appointment_id,
            responsible_clinician_id, encounter_type, status, started_at)
            SELECT ${previousEncounter}::uuid, patient_person_id, facility_id, ${appointmentId}::uuid,
              responsible_clinician_id, encounter_type, status, started_at
            FROM clinical.encounters WHERE id = ${encounter}::uuid AND status = 'open'`;
          await tx`INSERT INTO clinical.encounter_participants (encounter_id, person_id, role_code, started_at)
            VALUES (${previousEncounter}::uuid, ${prescriber}::uuid, 'responsible_clinician', clock_timestamp())`;
        }
        // An admitted pre-T038 synthetic history row. It has no P3 producer
        // outturn, so both new drafts can lawfully capture the same zero set.
        await tx`INSERT INTO clinical.prescriptions (id, patient_id, encounter_id, facility_id,
          prescriber_user_id, prescriber_person_id, status, substitution_allowed, expires_at,
          current_revision_id, signed_revision_id)
          VALUES (${root}::uuid,${patientId}::uuid,${previousEncounter}::uuid,${facilityId}::uuid,
            ${prescriberAuth.subject}::uuid,${prescriber}::uuid,'signed',false,
            COALESCE(${envelope ? revision.expiresAt : null}::timestamptz, clock_timestamp() + interval '1 day'),
            ${signedRevision}::uuid,${signedRevision}::uuid)`;
        await tx`INSERT INTO clinical.prescription_revisions (id,prescription_id,prescription_version,actor_user_id,
          actor_person_id,content_digest,payload_contract_id,payload_key_ref,payload_nonce,payload_ciphertext,payload_auth_tag)
          VALUES (${signedRevision}::uuid,${root}::uuid,1,${prescriberAuth.subject}::uuid,${prescriber}::uuid,
            decode(${envelope ? digest(revision) : '01'.repeat(32)},'hex'),
            'F012_PAYLOAD_AES_256_GCM_V1',${envelope?.keyRef ?? 'synthetic-t039-predecessor'},
            ${Buffer.from(envelope?.nonce ?? Buffer.alloc(12, 2))},
            ${Buffer.from(envelope?.ciphertext ?? [3])},${Buffer.from(envelope?.authTag ?? Buffer.alloc(16, 4))})`;
        await tx`INSERT INTO clinical.f012_correction_permissions (deployment_id,admission_epoch,incoming_encounter_id,
          predecessor_prescription_id,patient_id,facility_id,prescribing_person_id,valid_from,valid_until,authority_ref)
          VALUES (${deploymentId}::uuid,${admissionEpoch}::uuid,${encounter}::uuid,${root}::uuid,
            ${patientId}::uuid,${facilityId}::uuid,${prescriber}::uuid,clock_timestamp() - interval '1 minute',
            clock_timestamp() + interval '1 hour','installed-synthetic-t039')`;
      });
    }
    const headers = () => ({
      authorization: 'Bearer ' + prescriberAuth!.token,
      'x-purpose': 'care',
      'accept-language': 'en-EG',
      'idempotency-key': randomUUID(),
    });
    async function createReviewDraft(includePredecessor = true) {
      assert.ok(app);
      const created = await app.inject({
        method: 'POST',
        url: '/v1/encounters/' + encounter + '/prescriptions',
        payload: {
          ...revision,
          mechanismScenarioRef: scenario,
          ...(includePredecessor &&
            signingPredecessor && {
              replacementIntent: {
                predecessorPrescriptionRef: signingPredecessor.root,
                expectedPredecessorVersion: 1,
              },
            }),
        },
        headers: headers(),
      });
      assert.equal(
        created.statusCode,
        201,
        'The existing unsigned path must persist the approved mechanism capture',
      );
      return created.json();
    }
    const { prescription, safetyResult } = await createReviewDraft();
    assert.equal(safetyResult.mechanismOutcome, 'mechanism_complete');
    assert.equal(safetyResult.overallAssessment, 'not_fully_checked');
    const [stored] = await owner<
      {
        id: string;
        captured_at: string;
        technical_level: string;
        mechanism_context: string;
        revision: string;
        digest: string;
        source_revision: string;
        check_digest: string;
        item: string;
      }[]
    >`
      SELECT snapshot.id, snapshot.captured_at::text AS captured_at, snapshot.technical_level, snapshot.mechanism_context,
        snapshot.prescription_revision_id AS revision, encode(snapshot.source_set_digest, 'hex') AS digest,
        snapshot.source_set_revision AS source_revision, encode(checked.check_digest, 'hex') AS check_digest,
        item.item_id AS item
      FROM clinical.prescription_safety_checks checked
      JOIN clinical.f012_evidence_snapshots snapshot ON snapshot.id = checked.evidence_snapshot_id
      JOIN clinical.prescription_items item ON item.prescription_revision_id = snapshot.prescription_revision_id
      WHERE checked.id = ${safetyResult.checkRef}::uuid AND checked.prescription_id = ${prescription.prescriptionRef}::uuid
    `;
    assert.ok(stored);
    assert.equal(stored.technical_level, 'T2');
    assert.equal(stored.mechanism_context, mechanismContext);
    const retained = [...declarations.values()].map((d) => ({
      source: d.source,
      generation: BigInt(d.generation),
    }));
    const captured = await capturePrescribingEvidence(
      null,
      {
        async read(_tx, _subject, source) {
          const declaration = declarations.get(source.producer);
          return declaration ? { kind: 'authoritative', declaration } : { kind: 'unavailable' };
        },
      },
      subject,
      retained,
      revision,
      stored.captured_at,
    );
    assert.equal(stored.digest, captured.sourceSetDigest);
    assert.equal(stored.source_revision, captured.sourceSetRevision);
    const evidenceRevision = captured.clinicalEvidenceDigest;
    assert.equal(
      stored.check_digest,
      digest([stored.revision, evidenceRevision, 'mechanism_complete']),
    );
    async function admitCapturedFacts(snapshotId = stored!.id) {
      await fixtureWriter(async (tx) => {
        for (const d of captured.declarations) {
          await tx`INSERT INTO f012_s4_fixture.captured VALUES (
            ${snapshotId}::uuid, ${d.deploymentId}::uuid, ${d.admissionEpoch}::uuid, decode(${captured.sourceSetDigest},'hex'),
            ${captured.sourceSetRevision}, ${d.source.producer}, ${d.source.scope}, ${d.contractVersion},
            ${d.generation}::bigint, ${d.sourceRevision}, ${d.eligibilityDigest})`;
        }
      });
    }

    async function runT039SigningService() {
      const root = prescription.prescriptionRef as string;
      const native = await verifyNativeAuthorityContext(
        auth,
        prescriberAuth!.token,
        {
          deploymentId,
          admissionEpoch,
          instanceId: instanceId!,
          personId: prescriber,
          facilityId,
          caseId: root,
          action: 'signPrescription',
          purpose: 'care',
        },
        'workforce_sensitive',
      );
      const repository = new PostgresIdentityRepository(url);
      const signing = createPostgresSigningService({
        repository,
        continuity: new PostgresIdentityContinuityService(repository, randomBytes(32), 'ci'),
        idempotency: new PostgresIdempotencyStore(repository, randomBytes(32)),
        protection: createLocalFeature012PayloadProtection('synthetic-us1-v1', payloadKey),
      });
      const request = {
        context: native,
        resourceId: root,
        encounterId: encounter,
        patientId,
        managedPatientId,
        key: randomUUID(),
        requestId: randomUUID(),
        language: 'en-EG' as const,
      };
      const body = {
        evidenceRevision,
        signatureConfirmation: true,
        simulationConfirmation: true,
      } as const;
      const ifMatch = JSON.stringify(String(prescription.version));
      const observed: string[] = [];
      const read = async (targetId = root) => {
        const [state] = await owner`
          SELECT root.status, root.version, root.signed_revision_id,
            (SELECT count(*)::integer FROM clinical.f012_prescription_signatures
              WHERE prescription_id = root.id) AS signatures,
            (SELECT count(*)::integer FROM clinical.medication_statements statement
              WHERE statement.prescription_id = root.id AND statement.source_id = 'F012-sign'
              AND statement.medication_status = 'prescribed') AS prescribed,
            (SELECT count(*)::integer FROM clinical.projection_controls control
              WHERE control.prescription_id = root.id AND control.version = 1) AS controls,
            (SELECT count(*)::integer FROM audit.events WHERE resource_id = root.id
              AND action_code = 'prescription.signed') AS audit,
            (SELECT count(*)::integer FROM clinical.f012_signing_commits committed
              JOIN platform.outbox_events outbox ON outbox.id = committed.outbox_id
              JOIN platform.idempotency_records receipt ON receipt.id = committed.receipt_id
              WHERE committed.prescription_id = root.id AND outbox.aggregate_id = root.id
                AND outbox.payload = '{}'::jsonb AND receipt.resource_id = root.id
                AND receipt.state = 'completed' AND receipt.response_body->>'contractId' = 'F012_PAYLOAD_AES_256_GCM_V1')
              AS completed_bundle,
            (SELECT generation::text FROM clinical.safety_source_generations
              WHERE deployment_id = ${deploymentId}::uuid AND admission_epoch = ${admissionEpoch}::uuid
              AND producer_key = 'f012_prescribed_statements' AND scope_key = ${patientId}) AS generation
          FROM clinical.prescriptions root WHERE root.id = ${targetId}::uuid
        `;
        assert.ok(state);
        return state;
      };
      try {
        const before = await read();
        await assert.rejects(api`SELECT count(*) FROM clinical.f012_signing_commits`, {
          code: '42501',
        });
        observed.push('api-role-cannot-read-signing-commit-rows-directly');
        if (revokedSigningReview) {
          await owner.begin(async (tx) => {
            const generation = await rosterWriter(tx);
            const [revoked] = await tx`UPDATE clinical.f012_reviewer_designations designation
              SET revoked_at = clock_timestamp(), revocation_ref = ${prescriber}::uuid,
                revocation_manifest_digest = repeat('c', 64)
              FROM clinical.f012_reviewer_roster_versions roster
              WHERE designation.roster_version_id = roster.id AND roster.revision = 3
                AND designation.person_id = ${reviewer}::uuid AND designation.revoked_at IS NULL
              RETURNING designation.id`;
            assert.ok(revoked);
            await rosterWriter(tx, generation);
          });
          await assert.rejects(signing.signPrescription(request, body, ifMatch), { status: 403 });
          assert.deepEqual(await read(), before);
          observed.push('revoked-reviewer-designation-denies-reliance-without-effect');
          return observed;
        }
        await assert.rejects(signing.signPrescription(request, body, '"2147483646"'), {
          code: 'version-conflict',
        });
        assert.deepEqual(await read(), before);
        observed.push('stale-aggregate-cas-leaves-signing-bundle-unwritten');

        await fixtureWriter(
          (tx) => tx`DELETE FROM f012_s4_fixture.captured
          WHERE snapshot = ${routeCapture.id}::uuid`,
        );
        await assert.rejects(signing.signPrescription(request, body, ifMatch), { status: 503 });
        assert.deepEqual(await read(), before);
        observed.push('missing-authoritative-source-facts-are-unavailable');
        await admitCapturedFacts();

        await fixtureWriter(
          (tx) => tx`UPDATE f012_s4_fixture.heads SET eligible_until = '-infinity'
          WHERE producer = 'f012_prescribed_statements'`,
        );
        try {
          await assert.rejects(signing.signPrescription(request, body, ifMatch), { status: 409 });
          assert.deepEqual(await read(), before);
          observed.push('current-source-cutoff-denies-sign');
        } finally {
          await fixtureWriter(
            (tx) => tx`UPDATE f012_s4_fixture.heads SET eligible_until = 'infinity'
            WHERE producer = 'f012_prescribed_statements'`,
          );
        }

        // Inspect the real non-owner SQL guard under native admission before
        // injecting a write fault. Failure output keeps only routine and line.
        try {
          await api.begin(async (tx) => {
            await retainSourceWriter(tx, subject);
            await tx`SELECT set_config('shifaa.person_id', ${native.personId}, true),
              set_config('shifaa.principal', ${native.subjectId}, true),
              set_config('shifaa.session_id', ${native.sessionId}, true),
              set_config('shifaa.actor_role', 'CLN', true),
              set_config('shifaa.aal', '2', true),
              set_config('shifaa.purposes', 'care', true),
              set_config('shifaa.facility_id', ${facilityId}, true),
              set_config('shifaa.case_id', ${root}, true),
              set_config('shifaa.action', 'signPrescription', true)`;
            assert.ok(native.totpAt);
            await tx`SELECT clinical.f012_inspect_signing_v1(
              ${deploymentId}::uuid, ${admissionEpoch}::uuid, ${instanceId!}::uuid,
              ${native.subjectId}::uuid, ${native.sessionId}::uuid, ${prescriber}::uuid,
              ${native.expiresAt}::bigint, ${native.totpAt}::bigint, ${facilityId}::uuid, ${root}::uuid,
              ${prescription.version}::integer, ${evidenceRevision}::text, 'effect')`;
          });
        } catch (error) {
          if (error instanceof postgres.PostgresError) {
            const at = error.where?.match(
              /PL\/pgSQL function ([a-z_][a-z_0-9.]+)\([^\n]+ line (\d+)/,
            );
            throw new assert.AssertionError({
              message:
                'Signing SQL preflight ' + error.code + (at ? ' at ' + at[1] + ':' + at[2] : ''),
            });
          }
          throw error;
        }

        await owner`CREATE FUNCTION f012_s4_fixture.fail_signing_write() RETURNS trigger
          LANGUAGE plpgsql SET search_path = '' AS $fn$
          BEGIN RAISE EXCEPTION 'Synthetic signing fault: %', TG_ARGV[0]; END;
          $fn$`;
        await owner`CREATE TRIGGER f012_fixture_fail_projection_control
          BEFORE INSERT ON clinical.projection_controls FOR EACH ROW
          EXECUTE FUNCTION f012_s4_fixture.fail_signing_write('projection root')`;
        try {
          await assert.rejects(
            signing.signPrescription(request, body, ifMatch),
            /Synthetic signing fault: projection root/,
          );
          assert.deepEqual(await read(), before);
          observed.push('projection-root-fault-rolls-back-signature-and-derived-effects');
        } finally {
          await owner`DROP TRIGGER f012_fixture_fail_projection_control ON clinical.projection_controls`;
        }
        await owner`CREATE TRIGGER f012_fixture_fail_signing_receipt
          BEFORE UPDATE ON platform.idempotency_records FOR EACH ROW
          WHEN (NEW.state = 'completed' AND NEW.route_template = '/v1/prescriptions/{prescriptionId}/sign')
          EXECUTE FUNCTION f012_s4_fixture.fail_signing_write('receipt')`;
        try {
          await assert.rejects(
            signing.signPrescription(request, body, ifMatch),
            /Synthetic signing fault: receipt/,
          );
          assert.deepEqual(await read(), before);
          observed.push('receipt-fault-rolls-back-signature-audit-outbox-and-generation');
        } finally {
          await owner`DROP TRIGGER f012_fixture_fail_signing_receipt ON platform.idempotency_records`;
        }

        let winningService = signing;
        let winningRequest = request;
        let winningRevision = routeCapture.revision;
        let signed: Awaited<ReturnType<typeof signing.signPrescription>>;
        const contenderRepository = new PostgresIdentityRepository(url);
        try {
          if (signingPredecessor) {
            const competitor = await createReviewDraft();
            const competitorId: string = competitor.prescription.prescriptionRef;
            assert.equal(competitor.prescription.version, prescription.version);
            const [second] = await owner<
              { id: string; revision: string; item: string; exact: boolean; checkDigest: string }[]
            >`
              SELECT snapshot.id, snapshot.prescription_revision_id AS revision, item.item_id AS item,
                snapshot.source_set_digest = decode(${captured.sourceSetDigest}, 'hex')
                  AND snapshot.source_set_revision = ${captured.sourceSetRevision} AS exact,
                encode(checked.check_digest, 'hex') AS "checkDigest"
              FROM clinical.prescription_safety_checks checked
              JOIN clinical.f012_evidence_snapshots snapshot ON snapshot.id = checked.evidence_snapshot_id
              JOIN clinical.prescription_items item ON item.prescription_revision_id = snapshot.prescription_revision_id
              WHERE checked.id = ${competitor.safetyResult.checkRef}::uuid AND checked.prescription_id = ${competitorId}::uuid
            `;
            assert.ok(second?.exact);
            assert.equal(
              second.checkDigest,
              digest([second.revision, evidenceRevision, 'mechanism_complete']),
            );
            const competingIssue = randomUUID();
            await fixtureWriter(
              (tx) => tx`INSERT INTO clinical.detected_issues
              (id, prescription_id, prescription_revision_id, item_id, safety_check_id, category,
                issue_status, source_version, evidence_digest, mechanism_context, mechanism_approval_ref)
              VALUES (${competingIssue}::uuid,${competitorId}::uuid,${second.revision}::uuid,${second.item}::uuid,
                ${competitor.safetyResult.checkRef}::uuid,'warning','open',${captured.sourceSetRevision},
                decode(${evidenceRevision},'hex'),'W-NA',${mechanism.approvalRef})`,
            );
            await admitCapturedFacts(second.id);
            assert.ok(app);
            const ack = await app.inject({
              method: 'POST',
              url: '/v1/detected-issues/' + competingIssue + '/acknowledgements',
              headers: headers(),
              payload: {
                context: 'W-NA',
                evidenceRevision,
                structuredReason: 'synthetic reason',
                justification: 'synthetic competing correction acknowledgement',
              },
            });
            assert.equal(ack.statusCode, 201);
            const competitorNative = await verifyNativeAuthorityContext(
              auth,
              prescriberAuth!.token,
              {
                deploymentId,
                admissionEpoch,
                instanceId: instanceId!,
                personId: prescriber,
                facilityId,
                caseId: competitorId,
                action: 'signPrescription',
                purpose: 'care',
              },
              'workforce_sensitive',
            );
            const other = createPostgresSigningService({
              repository: contenderRepository,
              continuity: new PostgresIdentityContinuityService(
                contenderRepository,
                randomBytes(32),
                'ci',
              ),
              idempotency: new PostgresIdempotencyStore(contenderRepository, randomBytes(32)),
              protection: createLocalFeature012PayloadProtection('synthetic-us1-v1', payloadKey),
            });
            const competingRequest = {
              ...request,
              context: competitorNative,
              resourceId: competitorId,
              requestId: randomUUID(),
              key: randomUUID(),
            };
            const [first, secondOutcome] = await Promise.allSettled([
              signing.signPrescription(request, body, ifMatch),
              other.signPrescription(competingRequest, body, ifMatch),
            ]);
            const winner = first.status === 'fulfilled' ? first : secondOutcome;
            const loser = first.status === 'fulfilled' ? secondOutcome : first;
            assert.equal(winner.status, 'fulfilled');
            assert.equal(loser.status, 'rejected');
            assert.equal(loser.reason.code, 'version-conflict');
            signed = winner.value;
            const losingId = signed.targetId === root ? competitorId : root;
            if (signed.targetId === competitorId) {
              winningRequest = competingRequest;
              winningService = other;
              winningRevision = second.revision;
            }
            const [history] = await owner`
              SELECT predecessor.status = 'superseded' AND predecessor.version = 2
                AND predecessor.signed_revision_id = ${signingPredecessor.revision}::uuid
                AND successor.supersedes_prescription_id = predecessor.id
                AND competing.signed_revision_id IS NULL AND competing.version = 1
                AND (SELECT count(*) FROM clinical.prescriptions WHERE supersedes_prescription_id = predecessor.id) = 1
                AND (SELECT count(*) FROM platform.outbox_events
                  WHERE aggregate_id = predecessor.id AND aggregate_version = 2 AND payload = '{}'::jsonb) = 1 AS intact
              FROM clinical.prescriptions predecessor, clinical.prescriptions successor, clinical.prescriptions competing
              WHERE (predecessor.id, successor.id, competing.id) =
                (${signingPredecessor.root}::uuid,${signed.targetId}::uuid,${losingId}::uuid)
            `;
            assert.equal(history?.['intact'], true);
            const losingDraft = await read(losingId);
            assert.equal(
              losingDraft['signatures'] +
                losingDraft['prescribed'] +
                losingDraft['controls'] +
                losingDraft['audit'] +
                losingDraft['completed_bundle'],
              0,
            );
            observed.push('competing-successors-commit-one-p2-link-and-preserve-the-loser');
          } else {
            signed = await signing.signPrescription(request, body, ifMatch);
          }
          assert.equal(signed.status, 200);
          assert.equal(signed.targetVersion, prescription.version + 1);
          const saved = await read(signed.targetId);
          assert.deepEqual(saved, {
            status: 'signed',
            version: prescription.version + 1,
            signed_revision_id: winningRevision,
            signatures: 1,
            prescribed: revision.items.length,
            controls: 1,
            audit: 1,
            completed_bundle: 1,
            generation: String(BigInt(before['generation'] as string) + 1n),
          });
          observed.push('guarded-sign-commits-exact-atomic-no-release-bundle');

          const replay = await winningService.signPrescription(
            { ...winningRequest, requestId: randomUUID() },
            body,
            ifMatch,
          );
          assert.equal(replay.requestId, signed.requestId);
          assert.ok(Buffer.from(replay.body).equals(Buffer.from(signed.body)));
          await assert.rejects(
            winningService.signPrescription(
              winningRequest,
              { ...body, evidenceRevision: 'f'.repeat(64) },
              ifMatch,
            ),
            { code: 'idempotency-key-reused' },
          );
          assert.deepEqual(await read(signed.targetId), saved);
          observed.push('original-key-replays-protected-receipt-and-changed-body-conflicts');
          await fixtureWriter(
            (tx) => tx`UPDATE auth.sessions SET not_after = clock_timestamp()
            WHERE id = ${native.sessionId}::uuid`,
          );
          await assert.rejects(winningService.signPrescription(winningRequest, body, ifMatch), {
            status: 403,
          });
          assert.deepEqual(await read(signed.targetId), saved);
          observed.push('original-key-disclosure-denied-after-native-authority-loss');
          return observed;
        } finally {
          await contenderRepository.close();
        }
      } finally {
        await repository.close();
      }
    }
    async function assertPrescriberSafetyAction(
      state: string,
      expected = { issueId, evidenceRevision },
      replacementRequestRef?: string,
    ) {
      const response = await app!.inject({
        method: 'GET',
        url: '/v1/prescriptions/' + prescription.prescriptionRef,
        headers: {
          authorization: 'Bearer ' + prescriberAuth!.token,
          'x-purpose': 'care',
          'accept-language': 'ar-EG',
        },
      });
      assert.equal(response.statusCode, 200, 'Prescriber safety status read must succeed');
      assert.equal(response.headers['cache-control'], 'private, no-store');
      assert.equal(response.headers['content-language'], 'ar-EG');
      const care: Feature012PrescriptionCareRead = response.json();
      const status = care.prescriberActions;
      assert.ok(Array.isArray(status), 'Expected evidence-bound prescriber status');
      const action = status.find((entry) => entry.issueRef === expected.issueId);
      assert.ok(action, 'Expected exact current issue');
      assert.equal(action.state, state);
      assert.equal(action.context, mechanismContext);
      assert.equal(action.evidenceRevision, expected.evidenceRevision);
      assert.ok(
        care.items.some((item) => item.itemRef === action.itemRef),
        'Issue must refer to an item in the current care read',
      );
      assert.equal(action.replacementRequestRef === replacementRequestRef, true);
      assert.ok(
        Object.keys(action).every((key) =>
          [
            'issueRef',
            'itemRef',
            'state',
            'context',
            'evidenceRevision',
            'requestExpiresAt',
            'replacementRequestRef',
          ].includes(key),
        ),
        'Prescriber status contains only approved fields',
      );
    }

    // T044: the independent fixture reader, never the API role, checks the
    // actual committed rows. A review signature must not sign a prescription.
    async function assertUnsignedBundle(root: string, version: number, revisionId: string) {
      const [state] = await owner<{ intact: boolean }[]>`
        SELECT prescription.status IN ('draft', 'safety_review', 'signature_pending')
          AND prescription.version = ${version}::integer
          AND prescription.current_revision_id = ${revisionId}::uuid
          AND prescription.signed_revision_id IS NULL AND prescription.supersedes_prescription_id IS NULL
          AND NOT EXISTS (SELECT FROM clinical.f012_prescription_signatures WHERE prescription_id = prescription.id)
          AND NOT EXISTS (SELECT FROM clinical.f012_signing_commits WHERE prescription_id = prescription.id)
          AND NOT EXISTS (SELECT FROM clinical.medication_statements WHERE prescription_id = prescription.id)
          AND NOT EXISTS (SELECT FROM clinical.projection_controls WHERE prescription_id = prescription.id)
          AND NOT EXISTS (SELECT FROM audit.events WHERE resource_id = prescription.id AND action_code = 'prescription.signed')
          AND NOT EXISTS (SELECT FROM platform.outbox_events WHERE aggregate_id = prescription.id
            AND aggregate_version > prescription.version)
          AND NOT EXISTS (SELECT FROM platform.idempotency_records WHERE resource_id = prescription.id
            AND route_template = '/v1/prescriptions/{prescriptionId}/sign') AS intact
        FROM clinical.prescriptions prescription WHERE prescription.id = ${root}::uuid
      `;
      assert.equal(
        state?.intact,
        true,
        'Expected an unsigned prescription without signing effects',
      );
    }

    async function runT040PrescriptionLifecycleRoutes(normalRequestId: string) {
      assert.ok(app);
      const route = async (
        method: 'GET' | 'POST',
        urlPath: string,
        token: string,
        extra: Record<string, string> = {},
        payload?: unknown,
      ) =>
        app!.inject({
          method,
          url: urlPath,
          ...(payload === undefined ? {} : { payload }),
          headers: {
            authorization: 'Bearer ' + token,
            'x-purpose': 'care',
            'accept-language': 'en-EG',
            ...extra,
          },
        });
      const signBody = {
        evidenceRevision,
        signatureConfirmation: true,
        simulationConfirmation: true,
      };
      const signKey = randomUUID();
      const originalId = prescription.prescriptionRef as string;
      await assertPrescriberSafetyAction('approval_recorded');
      await assertUnsignedBundle(originalId, prescription.version, routeCapture.revision);
      assert.ok(signingPredecessor);
      const previous = signingPredecessor;
      const [prior] = await owner<{ intact: boolean }[]>`
        SELECT status = 'signed' AND version = 1 AND signed_revision_id = ${previous.revision}::uuid AS intact
        FROM clinical.prescriptions WHERE id = ${previous.root}::uuid
      `;
      assert.equal(prior?.intact, true);
      const foreignDraft = await route(
        'GET',
        `/v1/prescriptions/${originalId}`,
        foreignAuth!.token,
      );
      assert.ok([403, 404].includes(foreignDraft.statusCode));
      assert.equal(Object.hasOwn(foreignDraft.json(), 'prescriberActions'), false);
      await assert.rejects(api`SELECT decision_state FROM clinical.override_review_lanes LIMIT 1`, {
        code: '42501',
      });
      const signedResponse = await route(
        'POST',
        `/v1/prescriptions/${originalId}/sign`,
        prescriberAuth!.token,
        { 'idempotency-key': signKey, 'if-match': JSON.stringify(String(prescription.version)) },
        signBody,
      );
      assert.equal(signedResponse.statusCode, 200, routeFailure ?? signedResponse.body);
      const signed = signedResponse.json();
      assert.equal(signed.prescription.status, 'signed');
      async function assertSigningHistory() {
        const [signHistory] = await owner<{ intact: boolean; bundle: string }[]>`
        SELECT prescription.status = 'signed'
          AND prescription.version = ${prescription.version + 1}::integer
          AND prescription.version = committed.signed_version
          AND prescription.signed_revision_id = signature.signed_revision_id
          AND signature.prescription_id = prescription.id
          AND signature.signed_revision_id = ${signed.signedRevisionRef}::uuid
          AND signature.signed_revision_id = ${routeCapture.revision}::uuid
          AND signature.signer_person_id = ${prescriber}::uuid
          AND signature.signed_at < committed.eligible_until
          AND committed.evidence_digest = decode(${evidenceRevision}, 'hex')
          AND held.id = ${assignment}::uuid AND held.assignee_person_id = ${reviewer}::uuid
          AND held.assignee_person_id <> signature.signer_person_id
          AND held.released_at IS NULL AND held.invalidated_at IS NULL
          AND lane.request_id = ${normalRequestId}::uuid AND lane.lane = 'pharmacist'
          AND lane.decision_state = 'approved' AND decision.decision = 'approve'
          AND decision.actor_person_id = held.assignee_person_id
          AND decision.evidence_digest = committed.evidence_digest
          AND decision.created_at <= signature.signed_at
          AND predecessor.id = ${previous.root}::uuid AND predecessor.status = 'superseded'
          AND predecessor.version = 2 AND predecessor.signed_revision_id = ${previous.revision}::uuid
          AND (SELECT count(*) FROM clinical.f012_prescription_signatures row
            WHERE row.prescription_id = prescription.id) = 1
          AND (SELECT count(*) FROM clinical.medication_statements statement
            WHERE statement.prescription_id = prescription.id AND statement.patient_id = prescription.patient_id
              AND statement.signed_revision_id = signature.signed_revision_id
              AND statement.source_id = 'F012-sign' AND statement.medication_status = 'prescribed') = ${revision.items.length}
          AND NOT EXISTS (SELECT FROM clinical.prescription_items item
            WHERE item.prescription_revision_id = signature.signed_revision_id
              AND NOT EXISTS (SELECT FROM clinical.medication_statements statement
                WHERE statement.prescription_id = prescription.id AND statement.signed_item_id = item.item_id
                  AND statement.signed_revision_id = item.prescription_revision_id))
          AND (SELECT count(*) FROM clinical.projection_controls control
            WHERE control.prescription_id = prescription.id AND control.signed_revision_id = signature.signed_revision_id
              AND control.version = 1 AND control.patient_id = prescription.patient_id) = 1
          AND (SELECT count(*) FROM audit.events WHERE resource_id = prescription.id AND action_code = 'prescription.signed') = 1
          AND (SELECT count(*) FROM platform.outbox_events
            WHERE (id, aggregate_id, aggregate_version) IN
              ((committed.outbox_id, prescription.id, prescription.version),
               (committed.predecessor_outbox_id, predecessor.id, predecessor.version))
              AND event_type = 'clinical.prescription.changed.v1' AND payload = '{}'::jsonb) = 2
          AND EXISTS (SELECT FROM platform.idempotency_records receipt
            WHERE receipt.id = committed.receipt_id AND receipt.resource_id = prescription.id
              AND receipt.response_body->>'contractId' = 'F012_PAYLOAD_AES_256_GCM_V1')
          AND (SELECT count(*) FROM platform.idempotency_records receipt
            WHERE receipt.resource_id = prescription.id AND receipt.state = 'completed'
              AND receipt.route_template = '/v1/prescriptions/{prescriptionId}/sign') = 1 AS intact,
          concat_ws(':', signature.id, committed.receipt_id, committed.outbox_id, committed.predecessor_outbox_id) AS bundle
        FROM clinical.prescriptions prescription
        JOIN clinical.f012_prescription_signatures signature ON signature.prescription_id = prescription.id
        JOIN clinical.f012_signing_commits committed ON committed.signature_id = signature.id
          AND committed.prescription_id = prescription.id
        JOIN clinical.prescriptions predecessor ON predecessor.id = prescription.supersedes_prescription_id
        JOIN clinical.override_review_assignments held ON held.id = committed.assignment_id
        JOIN clinical.override_review_lanes lane ON lane.id = held.lane_id AND lane.current_assignment_id = held.id
        JOIN clinical.override_review_decisions decision ON decision.id = lane.decision_id AND decision.assignment_id = held.id
        WHERE prescription.id = ${originalId}::uuid
      `;
        assert.equal(signHistory?.intact, true);
        return signHistory.bundle;
      }
      const signedBundle = await assertSigningHistory();
      await assert.rejects(api`SELECT id FROM clinical.f012_prescription_signatures LIMIT 1`, {
        code: '42501',
      });
      await assert.rejects(api`SELECT id FROM clinical.medication_statements LIMIT 1`, {
        code: '42501',
      });
      await assert.rejects(api`SELECT id FROM clinical.projection_controls LIMIT 1`, {
        code: '42501',
      });
      const signReplay = await route(
        'POST',
        `/v1/prescriptions/${originalId}/sign`,
        prescriberAuth!.token,
        { 'idempotency-key': signKey, 'if-match': JSON.stringify(String(prescription.version)) },
        signBody,
      );
      assert.equal(signReplay.statusCode, 200);
      assert.deepEqual(signReplay.json(), signed);
      assert.equal(
        (await assertSigningHistory()) === signedBundle,
        true,
        'Replay changed the signing bundle',
      );
      const signedRead = await route(
        'GET',
        `/v1/prescriptions/${originalId}`,
        prescriberAuth!.token,
      );
      assert.equal(signedRead.statusCode, 200);
      assert.equal(signedRead.json().prescriptionRef, originalId);
      assert.equal(signedRead.json().status, 'signed');
      assert.equal(Object.hasOwn(signedRead.json(), 'prescriberActions'), false);
      const predecessorPath = `/v1/prescriptions/${signingPredecessor.root}`;
      assert.equal(signedRead.json().predecessorRef, signingPredecessor.root);
      const predecessor = await route('GET', predecessorPath, prescriberAuth!.token);
      assert.equal(predecessor.statusCode, 200);
      assert.equal(predecessor.json().successorRef, originalId);
      await fixtureWriter(
        (tx) => tx`
        UPDATE clinical.encounter_participants SET ended_at = clock_timestamp()
        WHERE encounter_id = ${signingPredecessor.encounter}::uuid AND person_id = ${prescriber}::uuid
      `,
      );
      const hiddenLink = await route(
        'GET',
        `/v1/prescriptions/${originalId}`,
        prescriberAuth!.token,
      );
      assert.equal(hiddenLink.statusCode, 200);
      assert.equal(Object.hasOwn(hiddenLink.json(), 'predecessorRef'), false);
      const hiddenRoot = await route('GET', predecessorPath, prescriberAuth!.token);
      assert.ok([403, 404].includes(hiddenRoot.statusCode));
      const foreignRead = await route('GET', `/v1/prescriptions/${originalId}`, foreignAuth!.token);
      assert.ok([403, 404].includes(foreignRead.statusCode));
      assert.equal(Object.hasOwn(foreignRead.json(), 'prescription'), false);

      assert.ok(alternateAuth);
      const [patientBinding] = await owner<{ user_id: string }[]>`
        SELECT person.user_id FROM identity.patients patient JOIN identity.people person ON person.id = patient.person_id
        WHERE patient.id = ${managedPatientId}::uuid AND person.id = ${patientId}::uuid
      `;
      assert.ok(patientBinding);
      const displaced = randomUUID();
      await fixtureWriter(async (tx) => {
        const alternate = await tx`UPDATE identity.people SET user_id = ${displaced}::uuid
          WHERE user_id = ${alternateAuth.subject}::uuid AND id <> ${patientId}::uuid RETURNING id`;
        assert.equal(alternate.length, 1);
        const patient = await tx`UPDATE identity.people SET user_id = ${alternateAuth.subject}::uuid
          WHERE id = ${patientId}::uuid RETURNING id`;
        assert.equal(patient.length, 1);
      });
      try {
        const patientRead = await route(
          'GET',
          `/v1/prescriptions/${originalId}`,
          alternateAuth.token,
        );
        assert.ok([403, 404].includes(patientRead.statusCode));
        assert.equal(Object.hasOwn(patientRead.json(), 'prescriptionRef'), false);
      } finally {
        await fixtureWriter(async (tx) => {
          await tx`UPDATE identity.people SET user_id = ${patientBinding.user_id}::uuid
            WHERE id = ${patientId}::uuid AND user_id = ${alternateAuth.subject}::uuid`;
          await tx`UPDATE identity.people SET user_id = ${alternateAuth.subject}::uuid
            WHERE user_id = ${displaced}::uuid`;
        });
      }

      const freshDraft = await createReviewDraft(false);
      const cancelId = freshDraft.prescription.prescriptionRef as string;
      const cancelKey = randomUUID();
      const cancelBody = { reason: 'Synthetic T040 cancellation scenario' };
      const cancelHeaders = {
        'idempotency-key': cancelKey,
        'if-match': JSON.stringify(String(freshDraft.prescription.version)),
      };
      const cancelledResponse = await route(
        'POST',
        `/v1/prescriptions/${cancelId}/cancel`,
        prescriberAuth!.token,
        cancelHeaders,
        cancelBody,
      );
      assert.equal(cancelledResponse.statusCode, 200, routeFailure ?? cancelledResponse.body);
      const cancelled = cancelledResponse.json();
      assert.equal(cancelled.prescription.status, 'cancelled');
      const cancelReplay = await route(
        'POST',
        `/v1/prescriptions/${cancelId}/cancel`,
        prescriberAuth!.token,
        cancelHeaders,
        cancelBody,
      );
      assert.equal(cancelReplay.statusCode, 200);
      assert.deepEqual(cancelReplay.json(), cancelled);
      const reusedKey = await route(
        'POST',
        `/v1/prescriptions/${cancelId}/cancel`,
        prescriberAuth!.token,
        cancelHeaders,
        { reason: 'Synthetic changed reason' },
      );
      assert.equal(reusedKey.statusCode, 409);
      const staleVersion = await route(
        'POST',
        `/v1/prescriptions/${cancelId}/cancel`,
        prescriberAuth!.token,
        {
          'idempotency-key': randomUUID(),
          'if-match': JSON.stringify(String(freshDraft.prescription.version)),
        },
        cancelBody,
      );
      assert.equal(staleVersion.statusCode, 409);
      const cancelRead = await route('GET', `/v1/prescriptions/${cancelId}`, prescriberAuth!.token);
      assert.equal(cancelRead.statusCode, 200);
      assert.equal(cancelRead.json().status, 'cancelled');
      const signAfterCancel = await route(
        'POST',
        `/v1/prescriptions/${cancelId}/sign`,
        prescriberAuth!.token,
        {
          'idempotency-key': randomUUID(),
          'if-match': JSON.stringify(String(cancelled.prescription.version)),
        },
        signBody,
      );
      assert.ok([403, 409].includes(signAfterCancel.statusCode));

      await assert.rejects(
        api`SELECT count(*) FROM clinical.f012_prescription_cancellations WHERE prescription_id = ${cancelId}::uuid`,
        { code: '42501' },
      );
      const [history] = await owner<{ intact: boolean }[]>`
        SELECT prescription.status = 'cancelled'
          AND prescription.version = ${cancelled.prescription.version}
          AND cancellation.prescription_id = prescription.id
          AND cancellation.cancelled_version = prescription.version
          AND cancellation.reason_contract_id = 'F012_PAYLOAD_AES_256_GCM_V1'
          AND octet_length(cancellation.reason_ciphertext) > 0
          AND event.action_code = 'prescription.cancelled'
          AND outbox.payload = '{}'::jsonb
          AND receipt.state = 'completed'
          AND receipt.resource_id = prescription.id AS intact
        FROM clinical.prescriptions prescription
        JOIN clinical.f012_prescription_cancellations cancellation ON cancellation.prescription_id = prescription.id
        JOIN audit.events event ON event.id = cancellation.id AND event.resource_id = prescription.id
        JOIN platform.outbox_events outbox ON outbox.id = cancellation.outbox_id
        JOIN platform.idempotency_records receipt ON receipt.id = cancellation.receipt_id
        WHERE prescription.id = ${cancelId}::uuid
      `;
      assert.equal(history?.intact, true);

      const signedCancellation = {
        'idempotency-key': randomUUID(),
        'if-match': JSON.stringify(String(signed.prescription.version)),
      };
      const originalCancelPath = `/v1/prescriptions/${originalId}/cancel`;
      const unauthorizedCancel = await route(
        'POST',
        originalCancelPath,
        foreignAuth!.token,
        signedCancellation,
        cancelBody,
      );
      assert.ok([403, 404].includes(unauthorizedCancel.statusCode));

      async function signedHistory() {
        const [row] = await owner<
          { records: object; rootStatus: string; normalState: string; cancellations: number }[]
        >`
          SELECT jsonb_build_object(
            'revision', to_jsonb(revision), 'signature', to_jsonb(signature), 'control', to_jsonb(control),
            'statements', (SELECT jsonb_agg(to_jsonb(statement) ORDER BY statement.id)
              FROM clinical.medication_statements statement WHERE statement.prescription_id = root.id),
            'case', to_jsonb(request) - ARRAY['state','version','updated_at'],
            'lanes', (SELECT jsonb_agg(to_jsonb(lane) ORDER BY lane.id)
              FROM clinical.override_review_lanes lane WHERE lane.request_id = request.id)
          ) AS records, root.status AS "rootStatus", request.state AS "normalState",
          (SELECT count(*)::integer FROM clinical.f012_prescription_cancellations cancel
            WHERE cancel.prescription_id = root.id) AS cancellations
          FROM clinical.prescriptions root
          JOIN clinical.prescription_revisions revision ON revision.id = root.signed_revision_id
          JOIN clinical.f012_prescription_signatures signature ON signature.signed_revision_id = revision.id
          JOIN clinical.projection_controls control ON control.signed_revision_id = revision.id
          JOIN clinical.override_requests request ON request.prescription_id = root.id
          WHERE root.id = ${originalId}::uuid AND request.id = ${normalRequestId}::uuid
        `;
        assert.ok(row);
        return row;
      }

      const beforeCancel = await signedHistory();
      assert.equal(beforeCancel.rootStatus, 'signed');
      assert.equal(beforeCancel.normalState, 'live');
      assert.equal(beforeCancel.cancellations, 0);
      await owner`CREATE FUNCTION f012_s4_fixture.fail_cancel_completion() RETURNS trigger
        LANGUAGE plpgsql SET search_path = '' AS $fn$
        BEGIN RAISE EXCEPTION 'Synthetic cancellation receipt fault'; END;
        $fn$`;
      await owner`CREATE TRIGGER f012_fixture_fail_cancel_receipt BEFORE UPDATE ON platform.idempotency_records
        FOR EACH ROW WHEN (NEW.state = 'completed' AND NEW.route_template = '/v1/prescriptions/{prescriptionId}/cancel')
        EXECUTE FUNCTION f012_s4_fixture.fail_cancel_completion()`;
      try {
        const failed = await route(
          'POST',
          originalCancelPath,
          prescriberAuth!.token,
          signedCancellation,
          cancelBody,
        );
        assert.equal(failed.statusCode, 503);
        assert.deepEqual(await signedHistory(), beforeCancel);
      } finally {
        await owner`DROP TRIGGER f012_fixture_fail_cancel_receipt ON platform.idempotency_records`;
      }

      const finalCancel = await route(
        'POST',
        originalCancelPath,
        prescriberAuth!.token,
        signedCancellation,
        cancelBody,
      );
      assert.equal(finalCancel.statusCode, 200, routeFailure ?? finalCancel.body);
      assert.deepEqual(await signedHistory(), {
        ...beforeCancel,
        rootStatus: 'cancelled',
        normalState: 'cancelled',
        cancellations: 1,
      });

      await fixtureWriter(
        (tx) => tx`
        UPDATE auth.sessions SET not_after = clock_timestamp() WHERE id = ${prescriberAuth!.session}::uuid
      `,
      );
      const revoked = await route(
        'POST',
        originalCancelPath,
        prescriberAuth!.token,
        signedCancellation,
        cancelBody,
      );
      assert.ok([403, 404].includes(revoked.statusCode));
      assert.equal((await signedHistory()).cancellations, 1);

      return [
        'prescriber-read-reflects-first-request-and-current-pending-review',
        'prescriber-read-minimizes-recorded-approval-and-withholds-it-from-foreign-actor',
        'signed-read-omits-prescriber-safety-actions',
        'direct-sign-route-commits-and-idempotently-replays-approved-prescription',
        'normal-approval-alone-leaves-draft-unsigned-and-predecessor-unchanged',
        'normal-sign-binds-distinct-current-pharmacist-and-prescriber-to-the-same-evidence',
        'normal-sign-preserves-p2-p3-control-audit-outbox-and-sealed-receipt-on-replay',
        'api-role-cannot-directly-read-signature-statements-or-projection-controls',
        'authorized-prescription-read-and-wrong-subject-denial',
        'direct-cancel-route-preserves-immutable-audit-outbox-and-receipt-history',
        'cancel-replay-changed-body-conflict-and-stale-version-conflict',
        'cancelled-prescription-cannot-be-signed-and-api-role-cannot-read-cancellation-evidence',
        'post-sign-cancellation-retains-signed-history-and-terminalizes-normal-review',
        'cancellation-receipt-fault-rolls-back-and-the-original-key-can-retry',
        'cancellation-receipt-disclosure-denied-after-native-authority-loss',
        'lineage-in-both-directions-requires-independent-care-on-the-related-root',
        'native-patient-without-release-cannot-read-signed-prescription',
      ];
    }

    async function runT040PrescriptionLifecycleRace() {
      assert.ok(app);
      const { app: contender } = await buildApp({ config });
      const originalId = prescription.prescriptionRef as string;
      const path = `/v1/prescriptions/${originalId}`;
      const expected = prescription.version as number;
      const mutationHeaders = () => ({
        ...headers(),
        'if-match': JSON.stringify(String(expected)),
      });
      try {
        const [sign, cancel] = await Promise.all([
          app.inject({
            method: 'POST',
            url: path + '/sign',
            headers: mutationHeaders(),
            payload: {
              evidenceRevision,
              signatureConfirmation: true,
              simulationConfirmation: true,
            },
          }),
          contender.inject({
            method: 'POST',
            url: path + '/cancel',
            headers: mutationHeaders(),
            payload: { reason: 'Synthetic competing cancellation' },
          }),
        ]);
        const signed = sign.statusCode === 200;
        const cancelled = cancel.statusCode === 200;
        assert.notEqual(signed, cancelled, 'Exactly one signed or cancelled');
        assert.equal(signed ? cancel.statusCode : sign.statusCode, 409);
        const [effect] = await owner<
          {
            status: string;
            version: number;
            signatures: number;
            cancellations: number;
            outbox: number;
            receipts: number;
          }[]
        >`
          SELECT root.status, root.version,
            (SELECT count(*)::integer FROM clinical.f012_prescription_signatures signature WHERE signature.prescription_id = root.id) signatures,
            (SELECT count(*)::integer FROM clinical.f012_prescription_cancellations cancellation WHERE cancellation.prescription_id = root.id) cancellations,
            (SELECT count(*)::integer FROM platform.outbox_events outbox WHERE outbox.aggregate_id = root.id AND outbox.aggregate_version = root.version) outbox,
            (SELECT count(*)::integer FROM platform.idempotency_records receipt WHERE receipt.resource_id = root.id
              AND receipt.state = 'completed' AND receipt.route_template IN (
                '/v1/prescriptions/{prescriptionId}/sign', '/v1/prescriptions/{prescriptionId}/cancel'
              )) receipts
          FROM clinical.prescriptions root WHERE root.id = ${originalId}::uuid`;
        assert.deepEqual(effect, {
          status: signed ? 'signed' : 'cancelled',
          version: expected + 1,
          signatures: Number(signed),
          cancellations: Number(cancelled),
          outbox: 1,
          receipts: 1,
        });
        return ['independent-api-connections-serialize-sign-and-cancel'];
      } finally {
        await contender.close();
      }
    }

    const routeActors = {
      prescriber: prescriberAuth!,
      reviewer: reviewerAuth!,
      foreign: foreignAuth!,
    };
    const routeCapture = stored!;
    async function runT036RouteCases(routeAuthority: string[] = []) {
      let currentIssueId = issueId;
      let currentRequestId: string | null = null;
      let currentRequestTtlMs = 8 * 60_000;
      let currentPrescriptionId = prescription.prescriptionRef;
      let currentPrescriptionVersion = prescription.version;
      let currentCheckId = safetyResult.checkRef;
      let currentSnapshotId = routeCapture.id;
      let currentRevisionId = routeCapture.revision;
      let currentItemId = routeCapture.item;
      let currentEvidenceRevision = evidenceRevision;
      let evidenceInvalidated = false;
      let includeSecondAccount = false;
      let encounterOffset = 0;
      const reviewRoutes = feature012Operations.flatMap(({ method, operationId, path }) =>
        method === 'POST' && registeredFeature012ReviewOperationIds.some((id) => id === operationId)
          ? ['/v1' + path]
          : [],
      );
      const originalCommands = new Map<
        string,
        { body: Record<string, unknown>; ifMatch: string | undefined }
      >();
      const tokenFor = (actor: string) => {
        if (actor === 'prescriberSecondAccount') {
          assert.ok(includeSecondAccount && alternateAuth);
          return alternateAuth.token;
        }
        return actor === 'prescriber'
          ? routeActors.prescriber.token
          : actor === 'reviewer'
            ? routeActors.reviewer.token
            : routeActors.foreign.token;
      };
      async function reverifyFactor(fixture: Fixture) {
        const session = await reverifyReviewFixtureFactor(fixture);
        const claims = await auth.verifyAccessToken(session.accessToken);
        assert.ok(claims && claims.subjectId === fixture.subject);
        assert.equal(claims.sessionId, fixture.session);
        assert.equal(claims.aal, 2);
        fixture.token = session.accessToken;
        fixture.refreshToken = session.refreshToken;
      }

      async function ensureFreshFactor(fixture: Fixture) {
        const claims = await auth.verifyAccessToken(fixture.token);
        const factorAt = claims?.amr
          .filter((entry) => entry.method === 'totp')
          .map((entry) => entry.timestamp)
          .sort((left, right) => right - left)[0];
        const [clock] = await owner<{ now: number }[]>`
          SELECT floor(extract(epoch FROM clock_timestamp()))::bigint AS now
        `;
        assert.ok(clock);
        if (
          !claims ||
          claims.aal !== 2 ||
          !Number.isInteger(factorAt) ||
          clock.now - factorAt! > 240
        ) {
          await reverifyFactor(fixture);
        }
      }

      async function latestRosterRevision(sql: TransactionSql | typeof owner = owner) {
        const [row] = await sql<{ revision: number | null }[]>`
          SELECT max(revision)::int AS revision FROM clinical.f012_reviewer_roster_versions
          WHERE deployment_id = ${deploymentId}::uuid AND admission_epoch = ${admissionEpoch}::uuid
        `;
        assert.ok(row?.revision);
        return row.revision;
      }

      async function withSecondAccount<T>(invoke: () => Promise<T>): Promise<T> {
        assert.ok(includeSecondAccount && alternateAuth && instanceId);
        await ensureFreshFactor(alternateAuth);
        const displaced = randomUUID();
        // The admitted identity model allows one current subject per person.
        // Bind the real alternate session sequentially in this run-owned fixture.
        const alternatePerson = await owner.begin(async (tx) => {
          await rosterWriter(tx);
          const [person] = await tx<{ id: string }[]>`
            UPDATE identity.people SET user_id = ${displaced}::uuid
            WHERE user_id = ${alternateAuth.subject}::uuid AND id <> ${prescriber}::uuid
            RETURNING id`;
          assert.ok(person);
          const bound = await tx`
            UPDATE identity.people SET user_id = ${alternateAuth.subject}::uuid
            WHERE id = ${prescriber}::uuid AND user_id = ${prescriberAuth!.subject}::uuid
            RETURNING id`;
          assert.equal(bound.length, 1);
          return person.id;
        });
        try {
          const native = await verifyNativeAuthorityContext(
            auth,
            alternateAuth.token,
            {
              deploymentId,
              admissionEpoch,
              instanceId,
              personId: prescriber,
              facilityId,
              caseId: null,
              action: 'getOverrideReviewCases',
              purpose: 'care',
            },
            'workforce_sensitive',
          );
          await verifyReviewRouteFacilityAuthority(api, owner, native);
          return await invoke();
        } finally {
          await fixtureWriter(async (tx) => {
            const restoredPrescriber = await tx`
              UPDATE identity.people SET user_id = ${prescriberAuth!.subject}::uuid
              WHERE id = ${prescriber}::uuid AND user_id = ${alternateAuth.subject}::uuid RETURNING id`;
            const restoredAlternate = await tx`
              UPDATE identity.people SET user_id = ${alternateAuth.subject}::uuid
              WHERE id = ${alternatePerson}::uuid AND user_id = ${displaced}::uuid RETURNING id`;
            assert.equal(restoredPrescriber.length, 1);
            assert.equal(restoredAlternate.length, 1);
          });
        }
      }

      async function inject(input: Record<string, unknown>) {
        return input['actor'] === 'prescriberSecondAccount'
          ? withSecondAccount(() => injectAsActor(input))
          : injectAsActor(input);
      }

      async function injectAsActor(input: Record<string, unknown>) {
        const actor = String(input['actor']);
        const action = String(input['action']);
        if (action === 'sign') {
          assert.equal(actor, 'prescriber');
          await ensureFreshFactor(routeActors.prescriber);
        }
        const patch = (input['patch'] ?? {}) as Record<string, unknown>;
        const omit = Array.isArray(input['omit']) ? (input['omit'] as string[]) : [];
        const headers: Record<string, string> = {
          authorization: 'Bearer ' + tokenFor(actor),
          'x-purpose': 'care',
          'accept-language': 'en-EG',
        };
        let method = 'POST';
        let url = '';
        let body: Record<string, unknown> | undefined;
        if (action === 'acknowledge') {
          url = '/v1/detected-issues/' + currentIssueId + '/acknowledgements';
          headers['idempotency-key'] = randomUUID();
          body = {
            context: mechanismContext,
            evidenceRevision: currentEvidenceRevision,
            structuredReason: 'synthetic reason',
            justification: 'synthetic justification',
            ...(mechanismContext === 'W-M' ? { monitoringPlan: 'synthetic monitoring' } : {}),
          };
        } else if (action === 'sign') {
          url = '/v1/prescriptions/' + currentPrescriptionId + '/sign';
          headers['idempotency-key'] = randomUUID();
          headers['if-match'] = JSON.stringify(String(currentPrescriptionVersion));
          body = {
            evidenceRevision: currentEvidenceRevision,
            signatureConfirmation: true,
            simulationConfirmation: true,
          };
        } else if (action === 'request') {
          url = '/v1/detected-issues/' + currentIssueId + '/override-requests';
          headers['idempotency-key'] = String(input['key'] ?? randomUUID());
          const [expiry] = await owner<{ value: string }[]>`
            SELECT (clock_timestamp() + ${currentRequestTtlMs}::bigint * interval '1 millisecond')::text AS value
          `;
          body = {
            context: 'N',
            emergency: false,
            evidenceRevision: currentEvidenceRevision,
            rationale: 'synthetic route request',
            alternativesConsidered: ['synthetic alternative'],
            monitoringPlan: 'synthetic monitoring',
            expiresAt: new Date(expiry!.value).toISOString(),
          };
        } else if (action === 'discover' || action === 'detail') {
          method = 'GET';
          const state = action === 'detail' && currentRequestId ? await readBack() : null;
          const query =
            action === 'discover'
              ? { view: 'discover', lane: 'pharmacist', scope: 'eligible' }
              : {
                  view: 'detail',
                  overrideId: currentRequestId ?? randomUUID(),
                  lane: 'pharmacist',
                  requestVersion: state?.requestVersion ?? 1,
                  assignmentVersion: state?.assignmentVersion ?? 1,
                  evidenceRevision: currentEvidenceRevision,
                };
          Object.assign(query, patch);
          url = '/v1/override-review-cases?' + new URLSearchParams(query as Record<string, string>);
        } else {
          const requestId = currentRequestId ?? randomUUID();
          if (action === 'claim' || action === 'release_own' || action === 'takeover') {
            url = '/v1/override-requests/' + requestId + '/assignment-transitions';
            headers['idempotency-key'] = String(input['key'] ?? randomUUID());
            const state = currentRequestId ? await readBack() : null;
            const requestVersion = state?.requestVersion ?? 1;
            const assignmentVersion = state?.assignmentVersion ?? 1;
            const [rosterHead] = await owner<{ revision: number }[]>`
              SELECT max(revision)::int AS revision FROM clinical.f012_reviewer_roster_versions
              WHERE deployment_id = ${deploymentId}::uuid AND admission_epoch = ${admissionEpoch}::uuid
            `;
            body = {
              action: action === 'takeover' ? 'takeover_invalid' : action,
              lane: 'pharmacist',
              requestVersion,
              assignmentVersion,
              rosterRevision: rosterHead?.revision ?? 2,
              evidenceRevision: currentEvidenceRevision,
            };
            headers['if-match'] = JSON.stringify(String(requestVersion));
          } else if (action === 'decide') {
            url = '/v1/override-requests/' + requestId + '/decisions';
            headers['idempotency-key'] = String(input['key'] ?? randomUUID());
            const state = await readBack();
            body = {
              lane: 'pharmacist',
              decision: 'approve',
              comment: 'synthetic decision',
              requestVersion: state.requestVersion,
              assignmentVersion: state.assignmentVersion,
              rosterRevision: await latestRosterRevision(),
              evidenceRevision: currentEvidenceRevision,
              simulationConfirmation: true,
            };
            headers['if-match'] = JSON.stringify(String(state.requestVersion));
          }
        }
        if (body) {
          if (typeof input['key'] === 'string') {
            const key = JSON.stringify([actor, action, url, input['key']]);
            const original = originalCommands.get(key);
            if (original) {
              body = { ...original.body };
              if (original.ifMatch) headers['if-match'] = original.ifMatch;
            } else {
              originalCommands.set(key, { body: { ...body }, ifMatch: headers['if-match'] });
            }
          }
          Object.assign(body, patch);
          for (const field of omit) delete body[field];
        }
        const response = await app!.inject({
          method,
          url,
          ...(body && { payload: body }),
          headers,
        });
        let responseBody: unknown;
        try {
          responseBody = response.json();
        } catch {
          responseBody = null;
        }
        if (action === 'request' && response.statusCode === 201) {
          currentRequestId = (responseBody as { overrideRef?: string }).overrideRef ?? null;
        }
        return {
          status: response.statusCode,
          headers: Object.fromEntries(
            Object.entries(response.headers).map(([name, value]) => [
              name.toLowerCase(),
              String(value),
            ]),
          ),
          body: responseBody,
        };
      }

      async function readBack() {
        assert.ok(currentRequestId, 'A route request is required for reviewer readback');
        const [row] = await owner<
          {
            requestVersion: number;
            assignmentVersion: number;
            laneState: 'pending' | 'approved' | 'rejected';
            currentAssignmentRef: string | null;
            assignmentRef: string | null;
            claimedAt: string | null;
            leaseExpiresAt: string | null;
            releasedAt: string | null;
            decisionRef: string | null;
            evidenceRevision: string | null;
            signatureEvidenceRef: string | null;
            signatureDigest: string | null;
          }[]
        >`
          SELECT request.version AS "requestVersion", lane.assignment_version AS "assignmentVersion",
            lane.decision_state AS "laneState", lane.current_assignment_id AS "currentAssignmentRef",
            assignment.id AS "assignmentRef", assignment.claimed_at::text AS "claimedAt",
            assignment.expires_at::text AS "leaseExpiresAt", assignment.released_at::text AS "releasedAt",
            decision.id AS "decisionRef", encode(decision.evidence_digest, 'hex') AS "evidenceRevision",
            decision.signature_evidence_id AS "signatureEvidenceRef",
            encode(signature.artifact_digest, 'hex') AS "signatureDigest"
          FROM clinical.override_requests request
          JOIN clinical.override_review_lanes lane ON lane.request_id = request.id
          LEFT JOIN LATERAL (
            SELECT * FROM clinical.override_review_assignments candidate
            WHERE candidate.lane_id = lane.id ORDER BY candidate.claimed_at DESC LIMIT 1
          ) assignment ON true
          LEFT JOIN clinical.override_review_decisions decision ON decision.id = lane.decision_id
          LEFT JOIN audit.signature_evidence signature ON signature.id = decision.signature_evidence_id
          WHERE request.id = ${currentRequestId}::uuid AND lane.lane = 'pharmacist'
        `;
        assert.ok(row);
        return {
          requestVersion: row.requestVersion,
          assignmentVersion: row.assignmentVersion,
          laneState: row.laneState,
          currentAssignmentRef: row.currentAssignmentRef,
          assignment: {
            ref: row.assignmentRef ?? '',
            claimedAt: row.claimedAt ?? '',
            leaseExpiresAt: row.leaseExpiresAt ?? '',
            releasedAt: row.releasedAt,
          },
          decision:
            row.decisionRef &&
            row.evidenceRevision &&
            row.signatureEvidenceRef &&
            row.signatureDigest
              ? {
                  ref: row.decisionRef,
                  evidenceRevision: row.evidenceRevision,
                  signatureEvidenceRef: row.signatureEvidenceRef,
                  signatureDigest: row.signatureDigest,
                }
              : null,
        };
      }

      if (twoFacilitySigning) {
        async function invokeSite(
          actor: 'prescriber' | 'reviewer',
          action: 'request' | 'discover' | 'claim' | 'detail' | 'decide' | 'sign',
          status = 200,
        ) {
          const result = await inject({ actor, action });
          assert.equal(result.status, status, 'T044 site ' + siteFlag + ': ' + action);
          assert.equal(result.headers['cache-control'], 'private, no-store');
          return result.body;
        }
        await invokeSite('prescriber', 'request', 201);
        assert.ok(currentRequestId);
        const found = (await invokeSite('reviewer', 'discover')) as {
          data: { overrideRef: string }[];
        };
        assert.deepEqual(
          found.data.map(({ overrideRef }) => overrideRef),
          [currentRequestId],
        );
        await invokeSite('reviewer', 'claim');
        const held = await readBack();
        assert.ok(held.currentAssignmentRef);
        const detail = (await invokeSite('reviewer', 'detail')) as {
          case: { overrideRef: string };
        };
        assert.equal(detail.case.overrideRef, currentRequestId);
        await invokeSite('reviewer', 'decide');
        const approved = await readBack();
        assert.equal(approved.laneState, 'approved');
        assert.equal(approved.currentAssignmentRef, held.currentAssignmentRef);
        assert.ok(approved.decision);
        await assertUnsignedBundle(
          currentPrescriptionId,
          currentPrescriptionVersion,
          currentRevisionId,
        );
        const signed = (await invokeSite('prescriber', 'sign')) as {
          prescription: { prescriptionRef: string; version: number; status: string };
          signedRevisionRef: string;
        };
        assert.equal(signed.prescription.status, 'signed');
        assert.equal(signed.prescription.prescriptionRef, currentPrescriptionId);
        assert.equal(signed.prescription.version, currentPrescriptionVersion + 1);
        assert.equal(signed.signedRevisionRef, currentRevisionId);
        const url = '/v1/prescriptions/' + currentPrescriptionId;
        const readSigned = (token: string) =>
          app!.inject({
            method: 'GET',
            url,
            headers: {
              authorization: 'Bearer ' + token,
              'x-purpose': 'care',
              'accept-language': 'en-EG',
            },
          });
        const own = await readSigned(prescriberAuth!.token);
        assert.equal(own.statusCode, 200);
        assert.equal(own.json().prescriptionRef, currentPrescriptionId);
        assert.equal(own.json().status, 'signed');
        const foreign = await readSigned(foreignAuth!.token);
        assert.ok(
          [403, 404].includes(foreign.statusCode),
          'Foreign signed API read must be denied',
        );
        assert.equal(Object.hasOwn(foreign.json(), 'prescriptionRef'), false);
        return {
          signedFixture: {
            site: siteFlag,
            prescription: currentPrescriptionId as string,
            revision: currentRevisionId,
            request: currentRequestId,
            assignment: held.currentAssignmentRef,
            decision: approved.decision.ref,
            evidenceRevision: currentEvidenceRevision,
            facility: facilityId,
            encounter,
            patient: patientId,
            signer: prescriber,
            reviewer,
            foreignReadStatus: foreign.statusCode,
          },
        };
      }

      const server = createServer((socket) => {
        let input = '';
        socket.on('data', (chunk) => {
          input += chunk.toString('utf8');
          const newline = input.indexOf('\n');
          if (newline < 0) return;
          const message = JSON.parse(input.slice(0, newline)) as {
            id: string;
            method: string;
            payload?: Record<string, unknown>;
          };
          void (async () => {
            try {
              let value: unknown;
              switch (message.method) {
                case 'prepare': {
                  const context = String(message.payload?.['context'] ?? '');
                  assert.equal(context, mechanismContext);
                  includeSecondAccount = message.payload?.['includeSecondAccount'] === true;
                  originalCommands.clear();
                  currentRequestTtlMs = Number(message.payload?.['requestTtlMs'] ?? 8 * 60_000);
                  assert.ok(Number.isSafeInteger(currentRequestTtlMs) && currentRequestTtlMs > 0);
                  await Promise.all([
                    ensureFreshFactor(routeActors.prescriber),
                    ensureFreshFactor(routeActors.reviewer),
                    ensureFreshFactor(routeActors.foreign),
                  ]);
                  if (evidenceInvalidated) {
                    await fixtureWriter(async (tx) => {
                      for (const declaration of declarations.values()) {
                        await tx`UPDATE f012_s4_fixture.heads
                          SET head = ${declaration.sourceRevision},
                            eligibility = ${declaration.eligibilityDigest},
                            updated_at = ${declaration.sourceUpdatedAt}::timestamptz
                          WHERE deployment = ${deploymentId}::uuid AND epoch = ${admissionEpoch}::uuid
                            AND producer = ${declaration.source.producer} AND scope = ${declaration.source.scope}`;
                      }
                    });
                    evidenceInvalidated = false;
                  }

                  if (context === 'N') {
                    const nextRoster = randomUUID();
                    const nextDesignation = randomUUID();
                    const nextForeignDesignation = randomUUID();
                    await owner.begin(async (tx) => {
                      const generation = await rosterWriter(tx);
                      const rosterRevision = (await latestRosterRevision(tx)) + 1;
                      await tx`UPDATE clinical.f012_reviewer_designations
                      SET revoked_at = clock_timestamp(), revocation_ref = ${prescriber}::uuid,
                        revocation_manifest_digest = repeat('d',64)
                      WHERE id IN (${routeDesignation}::uuid, ${routeForeignDesignation}::uuid)
                        AND revoked_at IS NULL`;
                      await tx`INSERT INTO clinical.f012_reviewer_roster_versions
                      (id, deployment_id, admission_epoch, revision, manifest_digest, approved_by_ref)
                      VALUES (${nextRoster}::uuid, ${deploymentId}::uuid, ${admissionEpoch}::uuid,
                        ${rosterRevision}, ${digest([nextRoster, rosterRevision])}, ${prescriber}::uuid)`;
                      await tx`INSERT INTO clinical.f012_reviewer_designations
                      (id, roster_version_id, person_id, user_id, facility_id, lane, designation_version, valid_from, valid_until)
                      VALUES (${nextDesignation}::uuid, ${nextRoster}::uuid, ${reviewer}::uuid,
                        ${routeActors.reviewer.subject}::uuid, ${facilityId}::uuid, 'pharmacist', ${rosterRevision},
                        date_trunc('milliseconds', clock_timestamp()) - interval '1 second',
                        date_trunc('milliseconds', clock_timestamp()) + interval '20 minutes'),
                        (${nextForeignDesignation}::uuid, ${nextRoster}::uuid, ${foreign}::uuid,
                        ${routeActors.foreign.subject}::uuid, ${facilityId}::uuid, 'pharmacist', ${rosterRevision},
                        date_trunc('milliseconds', clock_timestamp()) - interval '1 second',
                        date_trunc('milliseconds', clock_timestamp()) + interval '20 minutes')`;
                      if (includeSecondAccount) {
                        assert.ok(alternateAuth);
                        await tx`INSERT INTO clinical.f012_reviewer_designations
                        (id, roster_version_id, person_id, user_id, facility_id, lane, designation_version, valid_from, valid_until)
                        VALUES (${randomUUID()}::uuid, ${nextRoster}::uuid, ${prescriber}::uuid,
                          ${alternateAuth.subject}::uuid, ${facilityId}::uuid, 'pharmacist', ${rosterRevision},
                          clock_timestamp() - interval '1 second', clock_timestamp() + interval '20 minutes')`;
                      }
                      await rosterWriter(tx, generation);
                    });
                    routeDesignation = nextDesignation;
                    routeForeignDesignation = nextForeignDesignation;
                  }

                  const caseEncounter = context === 'N' ? randomUUID() : encounter;
                  if (context === 'N')
                    await fixtureWriter(async (tx) => {
                      const caseAppointment = randomUUID();
                      encounterOffset += 1;
                      const appointment = await tx`
                      INSERT INTO clinical.appointments
                        (id, patient_person_id, facility_id, doctor_person_id, schedule_id,
                         starts_at, ends_at, timezone_name, civil_date, local_start, fee_minor_units,
                         currency_code, payment_method, status, created_by_person_id, updated_by_person_id)
                      SELECT ${caseAppointment}::uuid, appointment.patient_person_id,
                        appointment.facility_id, appointment.doctor_person_id, appointment.schedule_id,
                        times.starts_at, times.starts_at + (appointment.ends_at - appointment.starts_at),
                        appointment.timezone_name, appointment.civil_date + ${encounterOffset}::int,
                        appointment.local_start, appointment.fee_minor_units, appointment.currency_code,
                        appointment.payment_method, 'confirmed', appointment.created_by_person_id,
                        appointment.updated_by_person_id
                      FROM clinical.encounters source
                      JOIN clinical.appointments appointment ON appointment.id = source.appointment_id
                      CROSS JOIN LATERAL (
                        SELECT ((appointment.civil_date + ${encounterOffset}::int) + appointment.local_start)
                          AT TIME ZONE appointment.timezone_name AS starts_at
                      ) times
                      WHERE source.id = ${encounter}::uuid RETURNING id`;
                      assert.equal(appointment.length, 1);
                      await tx`UPDATE clinical.appointments SET status = 'checked_in'
                      WHERE id = ${caseAppointment}::uuid`;
                      await tx`SET LOCAL shifaa.clinic_internal_transition = 'f010_create_encounter'`;
                      await tx`UPDATE clinical.appointments SET status = 'in_consultation'
                      WHERE id = ${caseAppointment}::uuid`;
                      const origin = await tx`
                      INSERT INTO clinical.encounters
                        (id, patient_person_id, facility_id, appointment_id, responsible_clinician_id,
                         encounter_type, status, started_at)
                      SELECT ${caseEncounter}::uuid, patient_person_id, facility_id, ${caseAppointment}::uuid,
                        responsible_clinician_id, encounter_type, status, started_at
                      FROM clinical.encounters
                      WHERE id = ${encounter}::uuid AND status = 'open' RETURNING id`;
                      assert.equal(origin.length, 1);
                      const participant = await tx`
                      INSERT INTO clinical.encounter_participants
                        (encounter_id, person_id, role_code, started_at)
                      VALUES (${caseEncounter}::uuid, ${prescriber}::uuid, 'responsible_clinician', clock_timestamp())
                      RETURNING encounter_id`;
                      assert.equal(participant.length, 1);
                      const heads = await tx`
                      UPDATE f012_s4_fixture.heads SET encounter = ${caseEncounter}::uuid
                      WHERE (deployment, epoch, prescriber) =
                        (${deploymentId}::uuid, ${admissionEpoch}::uuid, ${prescriber}::uuid)
                      RETURNING producer`;
                      assert.equal(heads.length, sources.length);
                    });
                  const created = await app!.inject({
                    method: 'POST',
                    url: '/v1/encounters/' + caseEncounter + '/prescriptions',
                    payload: { ...revision, mechanismScenarioRef: scenario },
                    headers: {
                      authorization: 'Bearer ' + routeActors.prescriber.token,
                      'x-purpose': 'care',
                      'accept-language': 'en-EG',
                      'idempotency-key': randomUUID(),
                    },
                  });
                  assert.equal(
                    created.statusCode,
                    201,
                    'Each route case needs a fresh root capture',
                  );
                  const createdBody = created.json() as {
                    prescription: { prescriptionRef: string; version: number };
                    safetyResult: { checkRef: string };
                  };
                  currentPrescriptionId = createdBody.prescription.prescriptionRef;
                  currentPrescriptionVersion = createdBody.prescription.version;
                  currentCheckId = createdBody.safetyResult.checkRef;
                  const [freshCapture] = await owner<
                    {
                      id: string;
                      capturedAt: string;
                      sourceDigest: string;
                      sourceRevision: string;
                      revisionId: string;
                      itemId: string;
                    }[]
                  >`
                    SELECT snapshot.id, snapshot.captured_at::text AS "capturedAt",
                      encode(snapshot.source_set_digest,'hex') AS "sourceDigest",
                      snapshot.source_set_revision AS "sourceRevision",
                      snapshot.prescription_revision_id AS "revisionId", item.item_id AS "itemId"
                    FROM clinical.prescription_safety_checks checked
                    JOIN clinical.f012_evidence_snapshots snapshot ON snapshot.id=checked.evidence_snapshot_id
                    JOIN clinical.prescription_items item ON item.prescription_revision_id=snapshot.prescription_revision_id
                    WHERE checked.id=${currentCheckId}::uuid AND checked.prescription_id=${currentPrescriptionId}::uuid
                  `;
                  assert.ok(freshCapture);
                  currentSnapshotId = freshCapture.id;
                  currentRevisionId = freshCapture.revisionId;
                  currentItemId = freshCapture.itemId;
                  const freshEvidence = await capturePrescribingEvidence(
                    null,
                    {
                      async read(_tx, _subject, source) {
                        const declaration = declarations.get(source.producer);
                        return declaration
                          ? { kind: 'authoritative', declaration }
                          : { kind: 'unavailable' };
                      },
                    },
                    subject,
                    [...declarations.values()].map((declaration) => ({
                      source: declaration.source,
                      generation: BigInt(declaration.generation),
                    })),
                    revision,
                    freshCapture.capturedAt,
                  );
                  assert.equal(freshCapture.sourceDigest, freshEvidence.sourceSetDigest);
                  assert.equal(freshCapture.sourceRevision, freshEvidence.sourceSetRevision);
                  currentEvidenceRevision = freshEvidence.clinicalEvidenceDigest;
                  await fixtureWriter(async (tx) => {
                    for (const declaration of freshEvidence.declarations) {
                      await tx`INSERT INTO f012_s4_fixture.captured VALUES (
                        ${currentSnapshotId}::uuid, ${declaration.deploymentId}::uuid,
                        ${declaration.admissionEpoch}::uuid, decode(${freshEvidence.sourceSetDigest},'hex'),
                        ${freshEvidence.sourceSetRevision}, ${declaration.source.producer},
                        ${declaration.source.scope}, ${declaration.contractVersion},
                        ${declaration.generation}::bigint, ${declaration.sourceRevision},
                        ${declaration.eligibilityDigest})`;
                    }
                  });
                  currentIssueId = randomUUID();
                  currentRequestId = null;
                  await fixtureWriter(async (tx) => {
                    await tx`INSERT INTO clinical.detected_issues
                      (id, prescription_id, prescription_revision_id, item_id, safety_check_id, category,
                       issue_status, source_version, evidence_digest, mechanism_context, mechanism_approval_ref)
                      VALUES (${currentIssueId}::uuid, ${currentPrescriptionId}::uuid, ${currentRevisionId}::uuid,
                        ${currentItemId}::uuid, ${currentCheckId}::uuid,
                        ${mechanismContext === 'N' ? 'contraindicated' : 'warning'}, 'open',
                        ${freshEvidence.sourceSetRevision}, decode(${currentEvidenceRevision},'hex'), ${mechanismContext},
                        ${mechanism.approvalRef})`;
                  });
                  value = true;
                  break;
                }
                case 'invoke':
                  value = await inject(message.payload ?? {});
                  break;
                case 'effects': {
                  await assertUnsignedBundle(
                    currentPrescriptionId,
                    currentPrescriptionVersion,
                    currentRevisionId,
                  );
                  const [counts] = await owner<RouteCounts[]>`
                    SELECT
                      (SELECT count(*)::int FROM clinical.override_requests WHERE issue_id = ${currentIssueId}::uuid) AS requests,
                      (SELECT count(*)::int FROM clinical.override_review_assignments assignment
                        JOIN clinical.override_review_lanes lane ON lane.id = assignment.lane_id
                        JOIN clinical.override_requests request ON request.id = lane.request_id
                        WHERE request.issue_id = ${currentIssueId}::uuid) AS assignments,
                      (SELECT count(*)::int FROM clinical.override_review_decisions decision
                        JOIN clinical.override_requests request ON request.id = decision.request_id
                        WHERE request.issue_id = ${currentIssueId}::uuid) AS decisions,
                      (SELECT count(*)::int FROM clinical.warning_acknowledgements WHERE issue_id = ${currentIssueId}::uuid) AS acknowledgements,
                      (SELECT count(*)::int FROM audit.signature_evidence signature
                        WHERE signature.resource_type = 'clinical.override_review_decisions'
                          AND signature.id IN (SELECT signature_evidence_id FROM clinical.override_review_decisions decision
                          JOIN clinical.override_requests request ON request.id = decision.request_id
                          WHERE request.issue_id = ${currentIssueId}::uuid)) AS "reviewSignatures",
                      (SELECT count(*)::int FROM audit.signature_evidence
                        WHERE resource_id IN (${currentPrescriptionId}::uuid, ${currentRevisionId}::uuid)
                          AND resource_type IN ('clinical.prescription','clinical.prescription_revision')) AS "prescriptionSignatures",
                      (SELECT count(*)::int FROM clinical.f012_review_commit_obligations obligation
                        JOIN audit.events event ON (event.occurred_at,event.id)=(obligation.audit_at,obligation.audit_event_id)
                        WHERE obligation.case_id IN (${currentIssueId}::uuid, ${currentRequestId ?? randomUUID()}::uuid)) AS audit,
                      (SELECT count(*)::int FROM clinical.f012_review_commit_obligations obligation
                        JOIN platform.outbox_events event ON event.id=obligation.outbox_event_id
                        WHERE obligation.case_id IN (${currentIssueId}::uuid, ${currentRequestId ?? randomUUID()}::uuid)) AS outbox,
                      (SELECT count(*)::int FROM platform.idempotency_records
                        WHERE route_template = ANY(${reviewRoutes}::text[])
                          OR route_template = '/v1/prescriptions/{prescriptionId}/sign') AS receipts
                  `;
                  value = counts;
                  break;
                }
                case 'request': {
                  assert.ok(currentRequestId);
                  const [row] = await owner<
                    { createdAt: string; expiresAt: string; state: string }[]
                  >`
                    SELECT created_at::text AS "createdAt", expires_at::text AS "expiresAt", state
                    FROM clinical.override_requests WHERE id = ${currentRequestId}::uuid
                  `;
                  value = row;
                  break;
                }
                case 'reviewReadback':
                  value = await readBack();
                  break;
                case 'setActionClock': {
                  assert.ok(currentRequestId);
                  const deadline =
                    message.payload?.['boundary'] === 'requestExpiry'
                      ? (
                          await owner<{ value: string }[]>`
                          SELECT expires_at::text AS value FROM clinical.override_requests
                          WHERE id = ${currentRequestId}::uuid
                        `
                        )[0]?.value
                      : (
                          await owner<{ value: string }[]>`
                          SELECT assignment.expires_at::text AS value
                          FROM clinical.override_review_assignments assignment
                          JOIN clinical.override_review_lanes lane ON lane.id=assignment.lane_id
                          WHERE lane.request_id=${currentRequestId}::uuid
                            AND assignment.id=lane.current_assignment_id
                        `
                        )[0]?.value;
                  assert.ok(deadline);
                  while (true) {
                    const [clock] = await owner<{ reached: boolean }[]>`
                      SELECT clock_timestamp() >= ${deadline}::timestamptz AS reached
                    `;
                    if (clock?.reached) break;
                    await delay(250);
                  }
                  if (message.payload?.['boundary'] === 'assignmentExpiry') {
                    await reverifyFactor(routeActors.reviewer);
                  }
                  value = true;
                  break;
                }
                case 'setNativeFactorAge': {
                  const target = Number(message.payload?.['milliseconds']);
                  assert.ok(
                    routeActors.reviewer.refreshToken,
                    'Real Auth refresh token is required',
                  );
                  const [tick] = await owner<{ milliseconds: number }[]>`
                    SELECT (floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint % 1000)::int
                      AS milliseconds
                  `;
                  assert.ok(tick);
                  if (tick.milliseconds > 100) await delay(1010 - tick.milliseconds);
                  const [fixture] = await owner<{ changed: string }[]>`
                    UPDATE auth.mfa_amr_claims
                    SET updated_at = date_trunc('second', clock_timestamp())
                      - ${Math.trunc(target / 1000)}::bigint * interval '1 second'
                    WHERE session_id = ${routeActors.reviewer.session}::uuid
                      AND authentication_method = 'totp'
                    RETURNING updated_at::text AS changed
                  `;
                  assert.ok(fixture, 'The admitted Auth AMR row must identify this session');
                  const refreshed = await refreshReviewFixtureSession(
                    routeActors.reviewer.refreshToken!,
                  );
                  const claims = await auth.verifyAccessToken(refreshed.accessToken);
                  assert.ok(claims && claims.sessionId === routeActors.reviewer.session);
                  assert.equal(claims.aal, 2);
                  const factorAt = claims.amr
                    .filter((entry) => entry.method === 'totp')
                    .map((entry) => entry.timestamp)
                    .sort((left, right) => right - left)[0];
                  assert.ok(
                    Number.isInteger(factorAt),
                    'Refreshed provider JWT must retain TOTP AMR',
                  );
                  const [clock] = await owner<{ ageSeconds: number }[]>`
                    SELECT floor(extract(epoch FROM clock_timestamp()))::bigint - ${factorAt!}::bigint AS "ageSeconds"
                  `;
                  assert.ok(clock);
                  const expectedAgeSeconds = Math.trunc(target / 1000);
                  assert.equal(
                    Number(clock.ageSeconds),
                    expectedAgeSeconds,
                    'Refreshed provider AMR must be bound to the admitted database clock boundary',
                  );
                  routeActors.reviewer.token = refreshed.accessToken;
                  routeActors.reviewer.refreshToken = refreshed.refreshToken!;
                  value = { observedAgeSeconds: clock.ageSeconds };
                  break;
                }
                case 'invalidateEvidence':
                  await fixtureWriter(async (tx) => {
                    await tx`UPDATE f012_s4_fixture.heads SET head = repeat('f', 64)
                      WHERE deployment = ${deploymentId}::uuid AND epoch = ${admissionEpoch}::uuid`;
                  });
                  evidenceInvalidated = true;
                  value = true;
                  break;
                case 'revokeHolder': {
                  await owner.begin(async (tx) => {
                    const generation = await rosterWriter(tx);
                    await tx`UPDATE clinical.f012_reviewer_designations
                      SET revoked_at = clock_timestamp(), revocation_ref = ${prescriber}::uuid,
                        revocation_manifest_digest = repeat('c',64)
                      WHERE id = ${routeDesignation}::uuid AND revoked_at IS NULL`;
                    await rosterWriter(tx, generation);
                  });
                  value = true;
                  break;
                }
                default:
                  throw new Error('Unknown admitted T036 scenario operation');
              }
              socket.end(JSON.stringify({ id: message.id, value }) + '\n');
            } catch (error) {
              socket.end(
                JSON.stringify({
                  id: message.id,
                  error:
                    error instanceof Error ? error.name + ': ' + error.message : 'Scenario failed',
                }) + '\n',
              );
            }
          })();
        });
      });

      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const address = server.address();
      assert.ok(address && typeof address === 'object');
      const reportPath = '/tmp/f012-t036-route-cases-' + randomUUID() + '.json';
      let stdout = '';
      let stderr = '';
      let childExit = 1;
      let childSignal: NodeJS.Signals | null = null;
      try {
        const child = spawn(
          process.execPath,
          [
            '/opt/deps/node_modules/vitest/vitest.mjs',
            'run',
            '--maxWorkers=1',
            '--testTimeout=600000',
            '--reporter=default',
            '--reporter=json',
            '--outputFile=' + reportPath,
            'services/api/test/feature-012-normal-review.integration.test.ts',
          ],
          {
            cwd: process.cwd(),
            env: {
              ...process.env,
              F012_T036_ROUTE_CASES: '1',
              F012_T036_CONTEXT: mechanismContext,
              F012_T036_ROUTE_RPC_PORT: String(address.port),
            },
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        );
        child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
        child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
        const timeout = setTimeout(() => child.kill('SIGTERM'), 660_000);
        const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>(
          (resolve) => {
            child.once('close', (exitCode, exitSignal) => resolve([exitCode, exitSignal]));
          },
        );
        clearTimeout(timeout);
        childExit = code ?? 1;
        childSignal = signal;
        const report = JSON.parse(readFileSync(reportPath, 'utf8'));
        const names = (report.testResults ?? []).flatMap(
          (file: {
            assertionResults?: { fullName: string; status: string; failureMessages?: string[] }[];
          }) =>
            (file.assertionResults ?? []).map(({ fullName, status, failureMessages = [] }) => {
              const failure = failureMessages.join('\n');
              const statusMismatch = failure.match(/expected (\d{3}) to be (\d{3})\b/);
              const line = failure.match(/feature-012-normal-review\.integration\.test\.ts:(\d+)/);
              return {
                name: fullName,
                status,
                ...(statusMismatch && {
                  actualStatus: Number(statusMismatch[1]),
                  expectedStatus: Number(statusMismatch[2]),
                }),
                ...(status === 'failed' && line && { testLine: Number(line[1]) }),
              };
            }),
        );
        const counts = {
          passed: report.numPassedTests ?? 0,
          failed: report.numFailedTests ?? 0,
          skipped: (report.numPendingTests ?? 0) + (report.numTodoTests ?? 0),
          names,
          exit: childExit,
          signal: childSignal,
          stdoutTail: stdout.slice(-1200),
          stderrTail: stderr.slice(-1200),
        };
        const expected = mechanismContext === 'N' ? 24 : 3;
        assert.equal(names.length, expected, 'Every admitted T036 case was collected');
        return { ...counts, routeAuthority };
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }

    if (mechanismContext !== 'N') {
      cases.push('approved-warning-producer-persisted-exact-capture');
      await fixtureWriter(async (tx) => {
        await tx`INSERT INTO clinical.detected_issues
          (id, prescription_id, prescription_revision_id, item_id, safety_check_id, category, issue_status,
           source_version, evidence_digest, mechanism_context, mechanism_approval_ref)
          VALUES (${issueId}::uuid, ${prescription.prescriptionRef}::uuid, ${stored.revision}::uuid, ${stored.item}::uuid,
            ${safetyResult.checkRef}::uuid, 'warning', 'open', ${captured.sourceSetRevision},
            decode(${evidenceRevision},'hex'), ${mechanismContext}, ${mechanism.approvalRef})`;
      });

      if (routeCases) {
        await admitCapturedFacts();
        return { routeCases: await runT036RouteCases() };
      }

      const native = await verifyNativeAuthorityContext(
        auth,
        prescriberAuth.token,
        {
          deploymentId,
          admissionEpoch,
          instanceId,
          personId: prescriber,
          facilityId,
          caseId: issueId,
          action: 'acknowledgeWarning',
          purpose: 'care',
        },
        'workforce_sensitive',
      );
      const protection = createLocalFeature012PayloadProtection(
        'synthetic-review-warning',
        randomBytes(32),
      );
      const repository = new PostgresIdentityRepository(url);
      const coordinator = createPostgresFeature012Coordinator({
        repository,
        continuity: new PostgresIdentityContinuityService(repository, randomBytes(32), 'ci'),
        idempotency: new PostgresIdempotencyStore(repository, randomBytes(32)),
        protection,
        role: 'CLN',
      });
      type Fault = 'audit' | 'outbox' | 'receipt';
      const action = 'acknowledgeWarning';
      const route = '/v1/detected-issues/{issueId}/acknowledgements';
      const counts = async () => {
        const [row] = await owner<
          { acknowledgement: number; audit: number; outbox: number; receipt: number }[]
        >`
          SELECT (SELECT count(*)::int FROM clinical.warning_acknowledgements WHERE issue_id = ${issueId}::uuid) AS acknowledgement,
            (SELECT count(*)::int FROM audit.events WHERE action_code = 'prescription.warning.acknowledged') AS audit,
            (SELECT count(*)::int FROM platform.outbox_events WHERE event_type = 'clinical.prescription_review.changed.v1') AS outbox,
            (SELECT count(*)::int FROM platform.idempotency_records WHERE route_template = ${route}) AS receipt
        `;
        return row;
      };
      const attempt = (fault?: Fault) => {
        const ref = randomUUID();
        const requestId = randomUUID();
        const fields = {
          evidenceRevision,
          structuredReason: 'synthetic',
          justification: 'synthetic warning acknowledgement',
        };
        const body =
          mechanismContext === 'W-M'
            ? { ...fields, context: 'W-M' as const, monitoringPlan: 'synthetic monitoring' }
            : { ...fields, context: 'W-NA' as const };
        const effect: Extract<ReviewEffect, { action: 'acknowledgeWarning' }> = {
          action,
          ref,
          resourceVersion: 1,
          evidenceRevision,
          body,
          issue: {
            issueId,
            patientId,
            prescriptionId: prescription.prescriptionRef,
            facilityId,
            category: 'warning',
            context: mechanismContext,
            evidence: { status: 'current', revision: evidenceRevision },
            history: { kind: 'first_request' },
          },
          acknowledgementDigest: digest([
            issueId,
            prescriber,
            prescriberAuth.subject,
            body.context,
            body.evidenceRevision,
            body.structuredReason,
            body.justification,
            'monitoringPlan' in body ? body.monitoringPlan : null,
          ]),
        };
        return coordinator.execute({
          context: native,
          request: { method: 'POST', route, resourceId: issueId, key: randomUUID(), action, body },
          sources,
          async retainF011() {},
          async retainAggregates(tx) {
            await retainReviewIssueAggregate(tx, native);
          },
          async retainAuthority() {},
          async retainProjection() {},
          async capture(_tx, generations) {
            return captured.declarations.map((declaration) => {
              const retained = generations.find(
                ({ source }) =>
                  source.producer === declaration.source.producer &&
                  source.scope === declaration.source.scope,
              );
              assert.equal(retained?.generation, BigInt(declaration.generation));
              return {
                source: declaration.source,
                complete: true,
                memberCount: declaration.members.length,
              };
            });
          },
          async requireCurrent(tx, phase) {
            assert.notEqual(phase, 'replay');
            const basis = await readReviewIssueBasis(tx, native);
            if (basis?.sourceStatus !== 'current')
              throw new Error('Current producer facts required');
            assert.equal(basis.evidenceRevision, evidenceRevision);
            if (phase === 'receipt' && fault === 'receipt')
              throw new Error('Synthetic receipt fault');
          },
          async authorizeReplay() {
            throw new Error('Original warning replay is outside this fixture');
          },
          async apply(tx) {
            const applied = await applyReviewWarning(tx, native, protection, requestId, effect);
            return {
              targetId: ref,
              targetVersion: 1,
              status: 201,
              requestId,
              language: 'en-EG',
              body: encodeFeature012Canonical({
                acknowledgementRef: ref,
                acknowledgedAt: applied.actionAt,
              }),
              evidenceDigest: evidenceRevision,
              assignmentId: null,
              rosterRevision: null,
            };
          },
          async appendAudit(tx) {
            await assertReviewAudit(tx, native, effect);
            if (fault === 'audit') throw new Error('Synthetic audit fault');
          },
          async appendOutbox(tx) {
            if (fault !== 'outbox') await appendReviewOutbox(tx, native, effect);
          },
        });
      };
      try {
        const empty = { acknowledgement: 0, audit: 0, outbox: 0, receipt: 0 };
        await assert.rejects(attempt(), /Current producer facts required/);
        assert.deepEqual(await counts(), empty);
        cases.push('warning-missing-source-proof-no-effect');
        await assertPrescriberSafetyAction('unavailable');
        cases.push('prescriber-warning-unavailable-without-current-source-proof');
        await admitCapturedFacts();
        await assertPrescriberSafetyAction('warning_required');
        cases.push('prescriber-warning-shows-authoritative-monitoring-context');
        // The Core API role cannot insert this event outside the effect guard.
        await assert.rejects(
          api`INSERT INTO platform.outbox_events(aggregate_type, aggregate_id,
          aggregate_version, event_type, payload) VALUES ('clinical.warning_acknowledgements',
          ${randomUUID()}::uuid, 1, 'clinical.prescription_review.changed.v1', '{}'::jsonb)`,
          { code: '42501' },
        );
        assert.deepEqual(await counts(), empty);
        cases.push('warning-outbox-denies-direct-non-owner-insert');

        for (const fault of ['audit', 'outbox', 'receipt'] as const) {
          const expected =
            fault === 'outbox'
              ? (error: { code?: string }) => error.code === '23514'
              : new RegExp('Synthetic ' + fault + ' fault');
          await assert.rejects(attempt(fault), expected);
          assert.deepEqual(await counts(), empty);
          cases.push('warning-' + fault + '-failure-rolls-back-all-effects');
        }

        const result = await attempt();
        assert.equal(result.status, 201);
        assert.deepEqual(await counts(), { acknowledgement: 1, audit: 1, outbox: 1, receipt: 1 });
        const [bound] = await owner<{ intact: boolean }[]>`
          SELECT acknowledgement.actor_person_id = ${prescriber}::uuid
            AND acknowledgement.actor_user_id = ${prescriberAuth.subject}::uuid
            AND acknowledgement.evidence_digest = decode(${evidenceRevision}, 'hex')
            AND acknowledgement.mechanism_context = ${mechanismContext}
            AND (acknowledgement.monitoring_ciphertext IS NOT NULL) = ${mechanismContext === 'W-M'}
            AND outbox.payload = '{}'::jsonb AND outbox.aggregate_id = acknowledgement.id
            AND receipt.resource_id = acknowledgement.id AND receipt.state = 'completed'
            AND receipt.response_body->>'contractId' = 'F012_PAYLOAD_AES_256_GCM_V1' AS intact
          FROM clinical.warning_acknowledgements acknowledgement
          JOIN clinical.f012_review_commit_obligations effect ON effect.target_id = acknowledgement.id
          JOIN platform.outbox_events outbox ON outbox.id = effect.outbox_event_id
          JOIN platform.idempotency_records receipt ON receipt.id = effect.receipt_record_id
          WHERE acknowledgement.id = ${result.targetId}::uuid
        `;
        assert.equal(bound?.intact, true);
        cases.push('warning-native-effect-commits-exact-audit-outbox-and-protected-receipt');
        const service = createPostgresReviewService({
          repository,
          continuity: new PostgresIdentityContinuityService(repository, randomBytes(32), 'ci'),
          idempotencyKey: randomBytes(32),
          protection,
        });
        const request = {
          context: native,
          requestId: randomUUID(),
          resourceId: issueId,
          key: randomUUID(),
          language: 'en-EG' as const,
        };
        const fields = {
          evidenceRevision,
          structuredReason: 'synthetic reason',
          justification: 'synthetic service acknowledgement',
        };
        const body =
          mechanismContext === 'W-M'
            ? { ...fields, context: 'W-M' as const, monitoringPlan: 'synthetic monitoring' }
            : { ...fields, context: 'W-NA' as const };
        const original = await service.acknowledgeWarning(request, body);
        assert.equal(original.status, 201);
        await assertPrescriberSafetyAction('acknowledged');
        cases.push('prescriber-warning-reflects-exact-acknowledgement');
        cases.push('warning-review-service-commits-with-native-postgres-store');
        const replay = await service.acknowledgeWarning(
          { ...request, requestId: randomUUID() },
          body,
        );
        assert.equal(replay.targetId === original.targetId, true);
        assert.equal(
          digest(Buffer.from(replay.body).toString()) ===
            digest(Buffer.from(original.body).toString()),
          true,
        );
        assert.deepEqual(await counts(), { acknowledgement: 2, audit: 2, outbox: 2, receipt: 2 });
        cases.push('warning-review-service-replays-exact-original-receipt-once');
        await assert.rejects(
          service.acknowledgeWarning(request, {
            ...body,
            justification: 'synthetic changed input',
          }),
          { code: 'idempotency-key-reused' },
        );
        assert.deepEqual(await counts(), { acknowledgement: 2, audit: 2, outbox: 2, receipt: 2 });
        cases.push('warning-review-service-changed-body-conflicts-without-mutation');
      } finally {
        await repository.close();
      }
      if (prescriptionLifecycleRace) {
        return { prescriptionLifecycleRoutes: await runT040PrescriptionLifecycleRace() };
      }
      if (signingCases) return { signingCases: await runT039SigningService() };
      const signatureHeaders = {
        ...headers(),
        'if-match': JSON.stringify(String(prescription.version)),
      };
      const submitSignature = () =>
        app!.inject({
          method: 'POST',
          url: '/v1/prescriptions/' + prescription.prescriptionRef + '/sign',
          headers: signatureHeaders,
          payload: { evidenceRevision, signatureConfirmation: true, simulationConfirmation: true },
        });
      const signed = await submitSignature();
      assert.equal(
        signed.statusCode,
        200,
        'Warning acknowledgement must enable the exact guarded sign',
      );
      assert.equal(signed.json().prescription.status, 'signed');
      const replay = await submitSignature();
      assert.equal(replay.statusCode, 200);
      assert.equal(replay.payload === signed.payload, true);
      cases.push('warning-native-sign-route-commits-and-replays-original-receipt');
      return cases;
    }
    cases.push('approved-n-native-prescriber-capture-persisted-and-digests-reconciled');

    // The fixture provisions the roster and binds the saved issue to the actual unsigned capture.
    await owner.begin(async (tx) => {
      if (!twoFacilitySigning) {
        const generation = await rosterWriter(tx);
        await tx`INSERT INTO clinical.f012_reviewer_roster_versions
        (id, deployment_id, admission_epoch, revision, manifest_digest, approved_by_ref)
        VALUES (${roster}::uuid, ${deploymentId}::uuid, ${admissionEpoch}::uuid, 2, repeat('a',64), ${prescriber}::uuid)`;
        await tx`INSERT INTO clinical.f012_reviewer_designations
        (id, roster_version_id, person_id, user_id, facility_id, lane, designation_version, valid_from, valid_until)
        VALUES (${designation}::uuid, ${roster}::uuid, ${reviewer}::uuid, ${reviewerAuth.subject}::uuid,
          ${facilityId}::uuid, 'pharmacist', 1,
          date_trunc('milliseconds', statement_timestamp()) - interval '1 minute',
          date_trunc('milliseconds', statement_timestamp()) + interval '10 minutes'),
          (${priorDesignation}::uuid, ${roster}::uuid, ${foreign}::uuid, ${foreignAuth.subject}::uuid,
          ${facilityId}::uuid, 'pharmacist', 1,
          date_trunc('milliseconds', statement_timestamp()) - interval '1 minute',
          date_trunc('milliseconds', statement_timestamp()) + interval '10 minutes')`;
        await rosterWriter(tx, generation);
      }
      await tx`INSERT INTO clinical.detected_issues
        (id, prescription_id, prescription_revision_id, item_id, safety_check_id, category, issue_status,
         source_version, evidence_digest, mechanism_context, mechanism_approval_ref)
        VALUES (${issueId}::uuid, ${prescription.prescriptionRef}::uuid, ${stored.revision}::uuid, ${stored.item}::uuid,
          ${safetyResult.checkRef}::uuid, 'contraindicated', 'open', ${captured.sourceSetRevision},
          decode(${evidenceRevision},'hex'), 'N', ${mechanism.approvalRef})`;
    });
    // The saved issue is fixture setup. A real application transaction owns
    // the normal request, pharmacist lane, audit, outbox and protected receipt.
    await admitCapturedFacts();
    if (twoFacilitySigning) return await runT036RouteCases();
    if (routeCases) {
      const context = await verifyNativeAuthorityContext(
        auth,
        routeActors.reviewer.token,
        {
          deploymentId,
          admissionEpoch,
          instanceId,
          personId: reviewer,
          facilityId,
          caseId: null,
          action: 'getOverrideReviewCases',
          purpose: 'care',
        },
        'workforce_sensitive',
      );
      const routeAuthority = await verifyReviewRouteFacilityAuthority(api, owner, context);
      return { routeCases: await runT036RouteCases(routeAuthority) };
    }
    const requestNative = await verifyNativeAuthorityContext(
      auth,
      prescriberAuth.token,
      {
        deploymentId,
        admissionEpoch,
        instanceId,
        personId: prescriber,
        facilityId,
        caseId: issueId,
        action: 'requestContraindicatedOverride',
        purpose: 'care',
      },
      'workforce_sensitive',
    );
    if (prescriptionLifecycleRoutes) await assertPrescriberSafetyAction('review_required');
    const reviewerProtection = createLocalFeature012PayloadProtection(
      'synthetic-reviewer-effects',
      randomBytes(32),
    );
    async function runReviewerEffect(
      context: Native,
      effect: Extract<
        ReviewEffect,
        { action: 'decideOverride' | 'transitionOverrideReviewAssignment' }
      >,
      ifMatch: string,
      afterReadback?: (tx: TransactionSql) => Promise<void>,
    ) {
      const repository = new PostgresIdentityRepository(url);
      try {
        const coordinator = createPostgresFeature012Coordinator({
          repository,
          continuity: new PostgresIdentityContinuityService(repository, randomBytes(32), 'ci'),
          idempotency: new PostgresIdempotencyStore(repository, randomBytes(32)),
          protection: reviewerProtection,
          role: 'PHA',
        });
        const requestId = randomUUID();
        const assignmentEffect = effect.action === 'transitionOverrideReviewAssignment';
        const route = assignmentEffect
          ? '/v1/override-requests/{overrideId}/assignment-transitions'
          : '/v1/override-requests/{overrideId}/decisions';
        return await coordinator.execute({
          context,
          request: {
            method: 'POST',
            route,
            resourceId: request,
            key: randomUUID(),
            action: effect.action,
            body: effect.body,
            ifMatch,
          },
          sources,
          async retainF011() {},
          async retainAggregates(tx) {
            await retainNormalReviewCase(tx, context);
          },
          async retainAuthority() {},
          async retainProjection() {},
          async capture(_tx, generations) {
            return captured.declarations.map((declaration) => {
              const retained = generations.find(
                ({ source }) =>
                  source.producer === declaration.source.producer &&
                  source.scope === declaration.source.scope,
              );
              assert.equal(retained?.generation, BigInt(declaration.generation));
              return {
                source: declaration.source,
                complete: true,
                memberCount: declaration.members.length,
              };
            });
          },
          async requireCurrent(tx, phase) {
            assert.notEqual(phase, 'replay');
            const state = await readNormalReviewCase(tx, context);
            assert.equal(
              state?.policy.evidence.status,
              'current',
              'Current reviewer evidence is required',
            );
            if (phase === 'receipt') {
              if (assignmentEffect) {
                assert.equal(
                  await authorizeNormalReviewAssignmentReceipt(
                    tx,
                    context,
                    {
                      transition: effect.body.action,
                      targetId: effect.ref,
                      requestVersion: effect.resourceVersion,
                      assignmentVersion: effect.assignmentVersion,
                      evidenceRevision: effect.evidenceRevision,
                    },
                    state.policy.binding.rosterRevision,
                  ),
                  true,
                );
              } else {
                const expected = {
                  ...state.policy.binding,
                  overrideId: state.overrideId,
                  lane: state.lane,
                  assignmentId: assignment,
                };
                assert.deepEqual(await validateCapturedReview(tx, context, expected, effect.ref), {
                  status: 'valid',
                  binding: evidenceRevision,
                });
              }
              await afterReadback?.(tx);
            }
          },
          async authorizeReplay() {
            throw new Error('Original replay is outside this fixture');
          },
          async apply(tx) {
            const applied = assignmentEffect
              ? await applyNormalReviewAssignment(tx, context, requestId, effect)
              : await applyNormalReviewDecision(tx, context, reviewerProtection, requestId, effect);
            return {
              targetId: effect.ref,
              targetVersion: effect.resourceVersion,
              status: 200,
              requestId,
              language: 'en-EG',
              body: encodeFeature012Canonical({
                committedAt: applied.actionAt,
                reference: effect.ref,
              }),
              evidenceDigest: effect.evidenceRevision,
              assignmentId: assignmentEffect ? effect.ref : assignment,
              rosterRevision: effect.body.rosterRevision,
            };
          },
          async appendAudit(tx) {
            await assertReviewAudit(tx, context, effect);
          },
          async appendOutbox(tx) {
            await appendReviewOutbox(tx, context, effect);
          },
        });
      } finally {
        await repository.close();
      }
    }
    const requestProtection = createLocalFeature012PayloadProtection(
      'synthetic-us1-v1',
      payloadKey,
    );
    const requestRepository = new PostgresIdentityRepository(url);
    try {
      const service = createPostgresReviewService({
        repository: requestRepository,
        continuity: new PostgresIdentityContinuityService(requestRepository, randomBytes(32), 'ci'),
        idempotencyKey: randomBytes(32),
        protection: requestProtection,
      });
      const [time] = await owner<{ expiry: string }[]>`
        SELECT (clock_timestamp() + interval '8 minutes')::text AS expiry
      `;
      assert.ok(time);
      const body = {
        context: 'N' as const,
        emergency: false as const,
        evidenceRevision,
        expiresAt: new Date(time.expiry).toISOString().replace('Z', '123Z'),
        rationale: 'synthetic normal review',
        alternativesConsidered: ['synthetic alternative'],
        monitoringPlan: 'synthetic monitoring',
      };
      const parameters = {
        context: requestNative,
        requestId: randomUUID(),
        resourceId: issueId,
        key: randomUUID(),
        language: 'en-EG' as const,
      };
      const installed = await service.requestContraindicatedOverride(parameters, body);
      assert.equal(installed.status, 201);
      request = installed.targetId;
      if (prescriptionLifecycleRoutes) await assertPrescriberSafetyAction('review_pending');
      const replay = await service.requestContraindicatedOverride(
        { ...parameters, requestId: randomUUID() },
        body,
      );
      assert.equal(replay.targetId === installed.targetId, true);
      assert.equal(Buffer.from(replay.body).equals(Buffer.from(installed.body)), true);
      cases.push('normal-request-service-replays-current-exact-native-original-effect');
      const [persisted] = await owner<{ intact: boolean; laneId: string }[]>`
        SELECT lane.id AS "laneId", override_request.version = 1 AND override_request.state = 'live'
          AND override_request.request_payload_digest = decode(${normalOverridePayloadDigest(body)}, 'hex')
          AND lane.lane = 'pharmacist' AND lane.assignment_version = 1 AND lane.decision_state = 'pending'
          AND outbox.payload = '{}'::jsonb AND outbox.aggregate_id = override_request.id
          AND receipt.resource_id = override_request.id AND receipt.state = 'completed' AS intact
        FROM clinical.override_requests override_request
        JOIN clinical.override_review_lanes lane ON lane.request_id = override_request.id
        JOIN clinical.f012_review_commit_obligations obligation ON obligation.target_id = override_request.id
        JOIN platform.outbox_events outbox ON outbox.id = obligation.outbox_event_id
        JOIN platform.idempotency_records receipt ON receipt.id = obligation.receipt_record_id
        WHERE override_request.id = ${request}::uuid
      `;
      assert.ok(persisted?.intact);
      lane = persisted.laneId;
      cases.push('normal-request-effect-commits-lane-digest-audit-outbox-and-receipt');
    } finally {
      await requestRepository.close();
    }
    const claimNative = await verifyNativeAuthorityContext(
      auth,
      reviewerAuth.token,
      {
        deploymentId,
        admissionEpoch,
        instanceId,
        personId: reviewer,
        facilityId,
        caseId: request,
        action: 'transitionOverrideReviewAssignment',
        purpose: 'care',
      },
      'workforce_sensitive',
    );
    const discoverNative = await verifyNativeAuthorityContext(
      auth,
      reviewerAuth.token,
      {
        deploymentId,
        admissionEpoch,
        instanceId,
        personId: reviewer,
        facilityId,
        caseId: null,
        action: 'getOverrideReviewCases',
        purpose: 'care',
      },
      'workforce_sensitive',
    );
    const discover = (scope: 'own' | 'eligible') =>
      api.begin(async (tx) => {
        await configureNative(tx, discoverNative, 'PHA');
        await retainSourceCapture(tx, subject);
        return discoverNormalReviews(
          tx,
          reviewerProtection,
          { context: discoverNative, requestId: randomUUID() },
          { view: 'discover', lane: 'pharmacist', scope },
        );
      });
    const eligible = await discover('eligible');
    assert.equal(eligible.meta.rosterRevision, 2);
    assert.equal(eligible.data.length, 1);
    assert.equal(eligible.data[0]?.overrideRef === request, true);
    assert.deepEqual(eligible.data[0]?.allowedActions, ['claim']);
    cases.push('r1-eligible-discovery-returns-only-claimable-metadata');
    const unheld = await discover('own');
    assert.equal(unheld.meta.rosterRevision, 2);
    assert.deepEqual(unheld.data, []);
    cases.push('r1-own-discovery-before-claim-returns-empty-current-page');
    const claimBinding = {
      requestVersion: 1,
      assignmentVersion: 1,
      rosterRevision: 2,
      evidenceRevision,
    };
    const readCase = (context: Native) =>
      api.begin(async (tx) => {
        await configureNative(tx, context, 'PHA');
        await retainSourceWriter(tx, subject);
        return readNormalReviewCase(tx, context);
      });
    const firstHolderNative = await verifyNativeAuthorityContext(
      auth,
      foreignAuth.token,
      {
        deploymentId,
        admissionEpoch,
        instanceId,
        personId: foreign,
        facilityId,
        caseId: request,
        action: 'transitionOverrideReviewAssignment',
        purpose: 'care',
      },
      'workforce_sensitive',
    );
    const firstCase = await readCase(firstHolderNative);
    assert.ok(firstCase && firstCase.policy.holder.status === 'unassigned');
    assert.deepEqual(firstCase.policy.binding, claimBinding);
    const firstAssignmentId = randomUUID();
    const priorAssignmentId = randomUUID();
    const firstEffect: Extract<ReviewEffect, { action: 'transitionOverrideReviewAssignment' }> = {
      action: 'transitionOverrideReviewAssignment',
      ref: firstAssignmentId,
      resourceVersion: 2,
      assignmentVersion: 2,
      evidenceRevision,
      reviewCase: firstCase,
      body: { action: 'claim', lane: 'pharmacist', ...claimBinding },
    };
    const firstReceipt = await runReviewerEffect(firstHolderNative, firstEffect, '"1"');
    assert.equal(firstReceipt.targetId === firstAssignmentId, true);
    cases.push('normal-initial-claim-commits-own-assignment-with-native-authority');
    const heldByFirst = await readCase(firstHolderNative);
    assert.ok(heldByFirst && heldByFirst.policy.holder.status === 'held');
    const released = await runReviewerEffect(
      firstHolderNative,
      {
        ...firstEffect,
        reviewCase: heldByFirst,
        resourceVersion: 3,
        assignmentVersion: 3,
        body: { ...heldByFirst.policy.binding, action: 'release_own', lane: 'pharmacist' },
      },
      '"2"',
    );
    assert.equal(released.targetId === firstAssignmentId, true);
    const afterRelease = await readCase(firstHolderNative);
    assert.ok(afterRelease && afterRelease.policy.holder.status === 'unassigned');
    const [releasedHistory] = await owner<{ released: boolean }[]>`
      SELECT EXISTS (SELECT FROM clinical.override_review_assignments previous
        WHERE previous.id = ${firstAssignmentId}::uuid AND previous.released_at IS NOT NULL
          AND previous.invalidated_at IS NULL AND previous.designation_id = ${priorDesignation}::uuid) AS released
    `;
    assert.equal(releasedHistory?.released, true);
    cases.push('normal-release-commits-exact-own-binding-and-preserves-assignment-history');
    const priorReceipt = await runReviewerEffect(
      firstHolderNative,
      {
        ...firstEffect,
        reviewCase: afterRelease,
        ref: priorAssignmentId,
        resourceVersion: 4,
        assignmentVersion: 4,
        body: { ...afterRelease.policy.binding, action: 'claim', lane: 'pharmacist' },
      },
      '"3"',
    );
    assert.equal(priorReceipt.targetId === priorAssignmentId, true);
    const admitted = { deploymentId, admissionEpoch };
    const rosterConfig = {
      ...admitted,
      mode: 'isolated-synthetic',
      sourceIdentity: 'synthetic-t034-roster-approval',
    };
    const revoke = {
      kind: 'revoke',
      revision: 2,
      designation: {
        personId: foreign,
        userId: foreignAuth.subject,
        facilityId,
        lane: 'pharmacist',
        designationVersion: 1,
      },
    };
    const revokeDigest = rosterProvisioner.digestFeature012Roster(rosterConfig, revoke);
    const revoked = await rosterProvisioner.provisionFeature012Roster(
      rosterConfig,
      {
        approve: async () => ({
          ...admitted,
          sourceIdentity: rosterConfig.sourceIdentity,
          approverPersonId: prescriber,
          digest: revokeDigest,
        }),
      },
      {
        actorPersonId: prescriber,
        pool: owner,
        authorize: async (kind: string, scope: typeof admitted) => {
          assert.equal(kind, revoke.kind);
          assert.deepEqual(scope, admitted);
        },
      },
      revoke,
      { dryRun: false },
    );
    assert.equal(revoked.revision, 2);
    const claimRead = await readCase(claimNative);
    assert.ok(claimRead && claimRead.policy.holder.status === 'invalid');
    const heldVersion = 5;
    const decisionVersion = heldVersion + 1;
    const releaseVersion = decisionVersion + 1;
    const claimEffect: Extract<ReviewEffect, { action: 'transitionOverrideReviewAssignment' }> = {
      action: 'transitionOverrideReviewAssignment',
      ref: assignment,
      resourceVersion: heldVersion,
      assignmentVersion: heldVersion,
      evidenceRevision,
      reviewCase: claimRead,
      body: { action: 'takeover_invalid', lane: 'pharmacist', ...claimRead.policy.binding },
    };
    const outcomes = await Promise.allSettled([
      runReviewerEffect(claimNative, claimEffect, '"4"'),
      runReviewerEffect(claimNative, { ...claimEffect, ref: randomUUID() }, '"4"'),
    ]);
    const committed = outcomes.filter((outcome) => outcome.status === 'fulfilled');
    assert.equal(
      committed.length,
      1,
      'Independent takeovers must linearize to one committed receipt',
    );
    assert.equal(outcomes.filter((outcome) => outcome.status === 'rejected').length, 1);
    assignment = committed[0]!.value.targetId;
    const [claimCounts] = await owner<{ held: number; effects: number; invalidated: boolean }[]>`
      SELECT (SELECT count(*)::int FROM clinical.override_review_assignments
        WHERE lane_id = ${lane}::uuid AND released_at IS NULL AND invalidated_at IS NULL) AS held,
        (SELECT count(*)::int FROM clinical.f012_review_commit_obligations
          WHERE case_id = ${request}::uuid AND action = 'transitionOverrideReviewAssignment') AS effects,
        EXISTS (SELECT FROM clinical.override_review_assignments old
          WHERE old.id = ${priorAssignmentId}::uuid AND old.designation_id = ${priorDesignation}::uuid
            AND old.roster_revision = 2 AND old.invalidity_reason = 'designation_revoked'
            AND old.invalidated_at < old.expires_at AND old.released_at IS NULL) AS invalidated
    `;
    assert.deepEqual(claimCounts, { held: 1, effects: 4, invalidated: true });
    cases.push('normal-two-takeovers-after-verified-revocation-commit-one-new-holder');
    assert.deepEqual((await discover('eligible')).data, []);
    const own = await discover('own');
    assert.equal(own.data.length, 1);
    assert.equal(own.data[0]?.overrideRef === request, true);
    assert.equal(own.data[0]?.state, 'held_own');
    assert.equal('syntheticPatientRef' in own.data[0]!, false);
    cases.push('r1-own-discovery-shows-only-current-held-minimized-case');
    const [reviewBoundaries] = await owner<{ blocked: boolean }[]>`
      SELECT EXISTS (
        SELECT FROM pg_catalog.pg_roles WHERE rolname = 'shifaa_api'
          AND NOT (rolsuper OR rolbypassrls)
      )
      AND NOT pg_catalog.has_column_privilege('shifaa_api', 'clinical.override_requests', 'rationale_ciphertext', 'SELECT')
      AND EXISTS (
        SELECT FROM pg_catalog.pg_class WHERE oid = 'clinical.prescription_items'::regclass
          AND relrowsecurity AND relforcerowsecurity
      )
      AND NOT pg_catalog.has_column_privilege('shifaa_api', 'clinical.override_review_decisions', 'comment_ciphertext', 'SELECT')
      AND NOT pg_catalog.has_column_privilege('shifaa_f012_discovery_executor', 'clinical.override_requests', 'rationale_ciphertext', 'SELECT')
      AND NOT pg_catalog.has_column_privilege('shifaa_f012_detail_executor', 'clinical.override_review_decisions', 'comment_ciphertext', 'SELECT')
      AS blocked
    `;
    assert.equal(reviewBoundaries?.blocked, true);
    await assert.rejects(
      api`SELECT rationale_ciphertext FROM clinical.override_requests WHERE id = ${request}::uuid`,
      { code: '42501' },
    );
    // The inherited care API has SELECT subject to forced RLS. A reviewer
    // context alone cannot use that separate prescribing read authority.
    const hiddenItems = await api.begin(async (tx) => {
      await configureNative(tx, discoverNative, 'PHA');
      return tx`SELECT payload_ciphertext FROM clinical.prescription_items
        WHERE prescription_revision_id = ${stored.revision}::uuid`;
    });
    assert.equal(hiddenItems.length, 0);
    cases.push('r1-non-owner-protected-base-column-reads-denied');

    // The currentness regression separately establishes missing-proof denial.
    await fixtureWriter(async (tx) => {
      await tx`DELETE FROM f012_s4_fixture.captured WHERE snapshot = ${stored.id}::uuid`;
    });
    const expected: AssignedReview = {
      overrideId: request,
      lane: 'pharmacist',
      assignmentId: assignment,
      requestVersion: heldVersion,
      assignmentVersion: heldVersion,
      evidenceRevision,
    };
    const makeNative = (
      token: string,
      personId: string,
      overrides: Partial<Parameters<typeof verifyNativeAuthorityContext>[2]> = {},
    ) =>
      verifyNativeAuthorityContext(
        auth,
        token,
        {
          deploymentId,
          admissionEpoch,
          instanceId,
          personId,
          facilityId,
          caseId: request,
          action: 'getOverrideReviewCases',
          purpose: 'care',
          ...overrides,
        },
        'workforce_sensitive',
      );
    const native = await makeNative(reviewerAuth.token, reviewer);
    const decisionNative = await makeNative(reviewerAuth.token, reviewer, {
      action: 'decideOverride',
    });
    async function configureNative(tx: TransactionSql, ctx: Native, role: 'CLN' | 'PHA') {
      await tx`SELECT
        set_config('transaction_timeout','5000',true),set_config('lock_timeout','2000',true),
        set_config('shifaa.person_id',${ctx.personId},true),set_config('shifaa.principal',${ctx.subjectId},true),
        set_config('shifaa.session_id',${ctx.sessionId},true),set_config('shifaa.actor_role',${role},true),
        set_config('shifaa.aal',${String(ctx.aal)},true),set_config('shifaa.purposes',${ctx.purpose},true),
        set_config('shifaa.facility_id',${ctx.facilityId},true),set_config('shifaa.case_id',${ctx.caseId},true),
        set_config('shifaa.action',${ctx.action},true)`;
    }
    const asReviewer = (ctx: Native, selector = expected, committedDecisionId?: string) =>
      api.begin(async (tx) => {
        await configureNative(tx, ctx, 'PHA');
        await retainSourceCapture(tx, subject);
        return validateCapturedReview(tx, ctx, selector, committedDecisionId);
      });
    async function check(
      name: string,
      status: CapturedSetValidation['status'],
      read = asReviewer(native),
    ) {
      assert.deepEqual(
        await read,
        status === 'valid' ? { status, binding: evidenceRevision } : { status },
        name,
      );
      cases.push(name);
    }

    const issueNative = await makeNative(prescriberAuth.token, prescriber, {
      action: 'requestContraindicatedOverride',
      caseId: issueId,
    });
    const readIssue = (ctx: Native) =>
      api.begin(async (tx) => {
        await configureNative(tx, ctx, 'CLN');
        const admission = await retainSourceWriter(tx, subject);
        await tx`SELECT platform.f012_retain_native_authority_v1(
          ${ctx.deploymentId}::uuid, ${ctx.admissionEpoch}::uuid, ${ctx.instanceId}::uuid,
          ${ctx.subjectId}::uuid, ${ctx.sessionId}::uuid, ${ctx.personId}::uuid,
          ${ctx.aal}::integer, ${ctx.expiresAt}::bigint, ${ctx.totpAt}::bigint,
          'workforce_sensitive', ${ctx.action}, ${ctx.facilityId}::uuid, ${ctx.purpose}, ${ctx.caseId}::uuid
        )`;
        for (const source of sources) await admission.lockGeneration(source);
        await retainReviewIssueAggregate(tx, ctx);
        return readReviewIssueBasis(tx, ctx);
      });
    const hint = await api.begin(async (tx) => {
      await configureNative(tx, issueNative, 'CLN');
      await retainSourceCapture(tx, subject);
      return resolveReviewIssueScope(tx, issueNative);
    });
    assert.deepEqual(hint, {
      encounterId: encounter,
      patientId,
      managedPatientId,
      facilityId,
      prescriptionId: prescription.prescriptionRef,
    });
    cases.push('normal-request-routing-resolves-minimal-prescriber-issue-scope');
    assert.equal((await readIssue(issueNative))?.sourceStatus, 'unavailable');
    cases.push('retained-issue-binding-without-source-proof-is-unavailable');
    const foreignIssue = await makeNative(foreignAuth.token, foreign, {
      action: 'requestContraindicatedOverride',
      caseId: issueId,
    });
    await assert.rejects(readIssue(foreignIssue), { code: '42501' });
    cases.push('unrelated-native-person-cannot-retain-the-prescriber-issue');
    const warningAction = await makeNative(prescriberAuth.token, prescriber, {
      action: 'acknowledgeWarning',
      caseId: issueId,
    });
    await assert.rejects(readIssue(warningAction), { code: '42501' });
    cases.push('normal-contraindication-cannot-be-used-as-a-warning');
    await check('current-holder-before-source-admission-is-unavailable', 'unavailable');
    await admitCapturedFacts();
    const issueBasis = await readIssue(issueNative);
    assert.equal(issueBasis?.sourceStatus, 'current');
    assert.equal(issueBasis.prescriptionRevisionId, stored.revision);
    assert.equal(issueBasis.evidenceId, stored.id);
    assert.equal(issueBasis.evidenceRevision, evidenceRevision);
    assert.equal(issueBasis.sourceSetDigest, captured.sourceSetDigest);
    cases.push('retained-prescriber-issue-rechecks-the-exact-source-capture');
    await check('exact-current-assigned-reviewer-valid-minimal-binding', 'valid');
    const detailSelector = {
      overrideId: request,
      lane: 'pharmacist',
      requestVersion: heldVersion,
      assignmentVersion: heldVersion,
      evidenceRevision,
    } as const;
    const staleDetail = { ...detailSelector, requestVersion: 1 };
    const checkDetail = (ctx: Native, selector: typeof detailSelector | typeof staleDetail) =>
      api.begin(async (tx) => {
        await configureNative(tx, ctx, 'PHA');
        await retainSourceCapture(tx, subject);
        return validateReviewDetailSelector(tx, ctx, selector);
      });
    assert.deepEqual(await checkDetail(native, detailSelector), {
      status: 'valid',
      binding: evidenceRevision,
    });
    cases.push('r1-exact-current-holder-selector-validates');
    const detailRepository = new PostgresIdentityRepository(url);
    try {
      const service = createPostgresReviewService({
        repository: detailRepository,
        continuity: new PostgresIdentityContinuityService(detailRepository, randomBytes(32), 'ci'),
        idempotencyKey: randomBytes(32),
        protection: requestProtection,
      });
      const result = await service.getOverrideReviewCases(
        { context: native, requestId: randomUUID() },
        { view: 'detail', ...detailSelector },
      );
      assert.ok(
        'case' in result,
        'Assigned reviewer receives detail through the composed SQL service',
      );
      assert.equal(result.case.overrideRef === request, true);
      assert.equal(result.items.length, 1);
      assert.equal(result.items[0]?.itemRef === stored.item, true);
      assert.equal(result.overallAssessment, 'not_fully_checked');
      const mechanismProof = result.evidence.find((member) => 'scenarioApprovalRef' in member);
      assert.ok(mechanismProof && 'scenarioApprovalRef' in mechanismProof);
      assert.equal(mechanismProof.scenarioApprovalRef, 'bfcf90d6-b90f-838b-bfc6-62513efbb76f');
      assert.equal(mechanismProof.mechanismManifestDigest === mechanism.manifestDigest, true);
      cases.push('r1-assigned-detail-opens-only-bound-item-and-reviewed-approval');
    } finally {
      await detailRepository.close();
    }
    assert.deepEqual(await checkDetail(native, staleDetail), { status: 'conflict' });
    cases.push('r1-current-holder-stale-selector-conflicts-without-binding');
    const unassignedNative = await makeNative(foreignAuth.token, foreign);
    assert.deepEqual(await checkDetail(unassignedNative, staleDetail), { status: 'invalid' });
    cases.push('r1-unassigned-caller-gets-neutral-denial-for-stale-selector');
    await check(
      'exact-current-decider-valid-minimal-binding',
      'valid',
      asReviewer(decisionNative, { ...expected, rosterRevision: 2 }),
    );
    const [window] = await owner<{ valid_from: Date; valid_until: Date }[]>`
      SELECT valid_from, valid_until FROM clinical.f012_reviewer_designations
      WHERE id = ${designation}::uuid
    `;
    assert.ok(window);
    const carried = {
      personId: reviewer,
      userId: reviewerAuth.subject,
      facilityId,
      lane: 'pharmacist',
      designationVersion: 1,
      validFrom: window.valid_from.toISOString(),
      validUntil: window.valid_until.toISOString(),
    };
    const manifest = {
      kind: 'import',
      revision: 3,
      designations: [
        carried,
        { ...carried, personId: foreign, userId: foreignAuth.subject, designationVersion: 2 },
      ],
    };
    const approvedDigest = rosterProvisioner.digestFeature012Roster(rosterConfig, manifest);
    const immutableHistory = () => owner`
      SELECT to_jsonb(a) AS assignment, to_jsonb(d) AS designation, to_jsonb(r) AS roster,
             l.current_assignment_id AS holder, l.assignment_version AS lane_version,
             q.version AS request_version, encode(q.evidence_digest, 'hex') AS evidence_digest,
             (SELECT jsonb_agg(to_jsonb(decision) ORDER BY decision.id)
              FROM clinical.override_review_decisions decision WHERE decision.lane_id = l.id) AS decisions,
             (SELECT to_jsonb(capture) FROM clinical.f012_evidence_snapshots capture
              WHERE capture.id = ${stored.id}::uuid) AS capture
      FROM clinical.override_review_assignments a
      JOIN clinical.f012_reviewer_designations d ON d.id = a.designation_id
      JOIN clinical.f012_reviewer_roster_versions r ON r.id = d.roster_version_id
      JOIN clinical.override_review_lanes l ON l.id = a.lane_id
      JOIN clinical.override_requests q ON q.id = l.request_id
      WHERE a.id = ${assignment}::uuid
    `;
    const originalHistory = await immutableHistory();
    assert.equal(originalHistory.length, 1);
    const imported = await rosterProvisioner.provisionFeature012Roster(
      rosterConfig,
      {
        approve: async () => ({
          ...admitted,
          sourceIdentity: rosterConfig.sourceIdentity,
          approverPersonId: prescriber,
          digest: approvedDigest,
        }),
      },
      {
        actorPersonId: prescriber,
        pool: owner,
        authorize: async (kind: string, scope: typeof admitted) => {
          assert.equal(kind, manifest.kind);
          assert.deepEqual(scope, admitted);
        },
      },
      manifest,
      { dryRun: false },
    );
    assert.equal(imported.revision, 3);
    const [currentDesignation] = await owner<{ id: string }[]>`
      SELECT d.id
      FROM clinical.f012_reviewer_designations d
      JOIN clinical.f012_reviewer_roster_versions r ON r.id = d.roster_version_id
      WHERE (r.deployment_id, r.admission_epoch, r.revision) = (${deploymentId}::uuid, ${admissionEpoch}::uuid, 3)
        AND d.person_id = ${reviewer}::uuid AND d.user_id = ${reviewerAuth.subject}::uuid
        AND d.facility_id = ${facilityId}::uuid AND d.lane = 'pharmacist'
    `;
    assert.ok(currentDesignation);
    assert.notEqual(currentDesignation.id, designation);
    const takeoverNative = await makeNative(foreignAuth.token, foreign, {
      action: 'transitionOverrideReviewAssignment',
    });
    const takeoverCase = await api.begin(async (tx) => {
      await configureNative(tx, takeoverNative, 'PHA');
      await retainSourceWriter(tx, subject);
      return readNormalReviewCase(tx, takeoverNative);
    });
    assert.ok(takeoverCase?.policy.holder.status === 'held');
    await assert.rejects(
      runReviewerEffect(
        takeoverNative,
        {
          ...claimEffect,
          ref: randomUUID(),
          reviewCase: takeoverCase,
          resourceVersion: decisionVersion,
          assignmentVersion: decisionVersion,
          body: { ...takeoverCase.policy.binding, action: 'takeover_invalid', lane: 'pharmacist' },
        },
        JSON.stringify(String(heldVersion)),
      ),
      { code: 'access-denied' },
    );
    cases.push('normal-takeover-cannot-displace-current-other-holder');
    await check('unrelated-roster-import-preserves-assigned-detail', 'valid');
    await check(
      'unrelated-roster-import-current-roster-cas-authorizes-decision-guard',
      'valid',
      asReviewer(decisionNative, { ...expected, rosterRevision: 3 }),
    );
    await check(
      'unrelated-roster-import-claim-roster-cas-denies-decision-guard',
      'invalid',
      asReviewer(decisionNative, { ...expected, rosterRevision: 2 }),
    );
    assert.deepEqual(await immutableHistory(), originalHistory);
    cases.push('roster-import-and-s4-preserve-claim-provenance-and-evidence-history');
    await check(
      'foreign-native-reviewer-denied',
      'invalid',
      asReviewer(await makeNative(foreignAuth.token, foreign)),
    );
    await check(
      'incorrect-facility-denied',
      'invalid',
      asReviewer(await makeNative(reviewerAuth.token, reviewer, { facilityId: randomUUID() })),
    );
    await check(
      'incorrect-case-denied',
      'invalid',
      asReviewer(native, { ...expected, overrideId: randomUUID() }),
    );
    await check(
      'incorrect-lane-denied',
      'invalid',
      asReviewer(native, { ...expected, lane: 'second_physician' }),
    );
    await check(
      'incorrect-assignment-denied',
      'invalid',
      asReviewer(native, { ...expected, assignmentId: randomUUID() }),
    );
    await check(
      'incorrect-binding-denied',
      'invalid',
      asReviewer(native, { ...expected, evidenceRevision: '1'.repeat(64) }),
    );
    await check(
      'incorrect-purpose-denied',
      'invalid',
      asReviewer(await makeNative(reviewerAuth.token, reviewer, { purpose: 'operations' })),
    );
    await check(
      'incorrect-deployment-denied',
      'invalid',
      asReviewer(await makeNative(reviewerAuth.token, reviewer, { deploymentId: randomUUID() })),
    );
    await check(
      'incorrect-epoch-denied',
      'invalid',
      asReviewer(await makeNative(reviewerAuth.token, reviewer, { admissionEpoch: randomUUID() })),
    );

    const first = captured.declarations[0]!;
    const changeHead = (head: string) =>
      fixtureWriter(
        (tx) => tx`UPDATE f012_s4_fixture.heads SET head = ${head}
      WHERE producer = ${allergy.producer}`,
      );
    await changeHead(digest(['changed', first.sourceRevision]));
    assert.equal((await readIssue(issueNative))?.sourceStatus, 'stale');
    cases.push('prescriber-issue-rejects-a-changed-source-head');
    await check('source-head-changed-at-unchanged-generation-invalid', 'invalid');
    await changeHead(first.sourceRevision);
    await fixtureWriter(
      (tx) => tx`UPDATE f012_s4_fixture.captured SET contract = 'wrong'
      WHERE snapshot = ${stored.id}::uuid AND producer = ${allergy.producer}`,
    );
    await check('mismatched-producer-contract-proof-is-unavailable', 'unavailable');
    await fixtureWriter(
      (tx) => tx`UPDATE f012_s4_fixture.captured SET contract = '1'
      WHERE snapshot = ${stored.id}::uuid AND producer = ${allergy.producer}`,
    );
    const [generationBefore] = await owner<
      { generation: string }[]
    >`SELECT generation::text FROM clinical.safety_source_generations
      WHERE (deployment_id, admission_epoch, producer_key, scope_key, contract_version) =
        (${deploymentId}::uuid, ${admissionEpoch}::uuid, ${content.producer}, ${content.scope}, '1')`;
    assert.ok(generationBefore);
    await fixtureWriter(
      (
        tx,
      ) => tx`UPDATE f012_s4_fixture.heads SET eligible_until = clock_timestamp() + interval '3 seconds'
      WHERE producer = ${content.producer}`,
    );
    await check('before-database-source-cutoff-valid', 'valid');
    await owner`SELECT pg_sleep(GREATEST(0, (SELECT extract(epoch FROM eligible_until - clock_timestamp())
      FROM f012_s4_fixture.heads WHERE producer = ${content.producer})))`;
    await check('time-only-expiry-at-or-after-database-cutoff-invalid', 'invalid');
    const [expiryProof] = await owner<{ generation: string; live: boolean }[]>`
      SELECT g.generation::text, a.expires_at > clock_timestamp() AS live
      FROM clinical.safety_source_generations g
      CROSS JOIN clinical.override_review_assignments a
      WHERE (g.deployment_id, g.admission_epoch, g.producer_key, g.scope_key, g.contract_version) =
        (${deploymentId}::uuid, ${admissionEpoch}::uuid, ${content.producer}, ${content.scope}, '1')
        AND a.id = ${assignment}::uuid
    `;
    assert.deepEqual(expiryProof, { generation: generationBefore.generation, live: true });
    await fixtureWriter(
      (tx) => tx`UPDATE f012_s4_fixture.heads SET eligible_until = 'infinity'
      WHERE producer = ${content.producer}`,
    );

    let committedDecisionId: string = randomUUID();
    const signatureId = randomUUID();
    const decisionState = await api.begin(async (tx) => {
      await configureNative(tx, decisionNative, 'PHA');
      await retainSourceWriter(tx, subject);
      return readNormalReviewCase(tx, decisionNative);
    });
    assert.ok(
      decisionState?.currentAssignment,
      'Current exact holder must resolve the decision basis',
    );
    const decisionEffect: Extract<ReviewEffect, { action: 'decideOverride' }> = {
      action: 'decideOverride',
      ref: committedDecisionId,
      signatureRef: signatureId,
      resourceVersion: decisionVersion,
      assignmentVersion: decisionVersion,
      evidenceRevision,
      reviewCase: decisionState,
      body: {
        ...decisionState.policy.binding,
        lane: 'pharmacist',
        decision: 'approve',
        comment: 'synthetic review decision',
        simulationConfirmation: true,
      },
      relianceDigest: relianceDigest({
        clinicalEvidenceDigest: evidenceRevision,
        requestId: request,
        requestPayloadDigest: decisionState.requestPayloadDigest,
        lane: 'pharmacist',
        assignmentId: assignment,
        assignmentVersion: heldVersion,
        designationId: designation,
        designationVersion: 1,
        rosterRevision: 2,
      }),
      laneState: 'approved',
      requestState: 'live',
    };
    const decisionIdempotencyKey = randomBytes(32);
    const decisionRequest = {
      context: decisionNative,
      requestId: randomUUID(),
      resourceId: request,
      key: randomUUID(),
      language: 'en-EG' as const,
    };
    const decisionIfMatch = JSON.stringify(String(heldVersion));
    async function decideThroughService(body: typeof decisionEffect.body) {
      const repository = new PostgresIdentityRepository(url);
      try {
        const service = createPostgresReviewService({
          repository,
          continuity: new PostgresIdentityContinuityService(repository, randomBytes(32), 'ci'),
          idempotencyKey: decisionIdempotencyKey,
          protection: requestProtection,
        });
        return await service.decideOverride(decisionRequest, body, decisionIfMatch);
      } finally {
        await repository.close();
      }
    }
    const decisionEffects = async () => {
      const [state] = await owner`
        SELECT request.version, request.state, lane.assignment_version, lane.decision_state,
          lane.decision_id IS NULL AS pending,
          (SELECT count(*)::int FROM clinical.override_review_decisions) AS decisions,
          (SELECT count(*)::int FROM audit.signature_evidence) AS signatures,
          (SELECT count(*)::int FROM audit.events) AS audit,
          (SELECT count(*)::int FROM platform.outbox_events) AS outbox,
          (SELECT count(*)::int FROM platform.idempotency_records) AS receipts,
          (SELECT count(*)::int FROM clinical.f012_review_commit_obligations) AS obligations
        FROM clinical.override_requests request
        JOIN clinical.override_review_lanes lane ON lane.request_id = request.id
        WHERE request.id = ${request}::uuid AND lane.lane = 'pharmacist'
      `;
      return state;
    };
    const beforeFault = await decisionEffects();
    assert.ok(beforeFault && beforeFault['pending']);
    await owner`
      CREATE TRIGGER f012_fixture_fail_decision_receipt
        BEFORE UPDATE ON platform.idempotency_records FOR EACH ROW
        WHEN (NEW.state = 'completed' AND NEW.route_template = '/v1/override-requests/{overrideId}/decisions')
        EXECUTE FUNCTION f012_s4_fixture.fail_decision_receipt()
    `;
    try {
      await assert.rejects(
        decideThroughService(decisionEffect.body),
        /Synthetic decision receipt fault/,
      );
    } finally {
      await owner`DROP TRIGGER f012_fixture_fail_decision_receipt ON platform.idempotency_records`;
    }
    assert.deepEqual(await decisionEffects(), beforeFault);
    cases.push('normal-approve-receipt-fault-rolls-back-all-decision-effects');

    const decisionReceipt = await decideThroughService(decisionEffect.body);
    assert.equal(decisionReceipt.status, 200);
    committedDecisionId = decisionReceipt.targetId;
    const decisionReplay = await decideThroughService(decisionEffect.body);
    assert.equal(decisionReplay.targetId === committedDecisionId, true);
    assert.equal(Buffer.from(decisionReplay.body).equals(Buffer.from(decisionReceipt.body)), true);
    await assert.rejects(
      decideThroughService({ ...decisionEffect.body, comment: 'synthetic changed decision' }),
      { code: 'idempotency-key-reused' },
    );
    cases.push('normal-decision-service-replays-original-and-rejects-changed-body');
    const [decisionStored] = await owner<
      {
        intact: boolean;
        contractId: string;
        keyRef: string;
        nonce: Buffer;
        ciphertext: Buffer;
        authTag: Buffer;
      }[]
    >`
      SELECT decision.comment_contract_id AS "contractId", decision.comment_key_ref AS "keyRef",
        decision.comment_nonce AS nonce, decision.comment_ciphertext AS ciphertext,
        decision.comment_auth_tag AS "authTag",
        decision.decision = 'approve' AND decision.roster_revision = 3
        AND lane.decision_state = 'approved' AND lane.decision_id = decision.id
        AND assigned.roster_revision = 2 AND assigned.designation_id = ${designation}::uuid
        AND decision.reliance_digest = signature.artifact_digest
        AND decision.reliance_digest = decode(${decisionEffect.relianceDigest}, 'hex')
        AND signature.signer_role = 'pharmacist' AND signature.audit_event_id = obligation.audit_event_id
        AND outbox.payload = '{}'::jsonb AND receipt.resource_id = decision.id AND receipt.state = 'completed' AS intact
      FROM clinical.override_review_decisions decision
      JOIN clinical.override_review_lanes lane ON lane.id = decision.lane_id
      JOIN clinical.override_review_assignments assigned ON assigned.id = decision.assignment_id
      JOIN audit.signature_evidence signature ON signature.id = decision.signature_evidence_id
      JOIN clinical.f012_review_commit_obligations obligation ON obligation.target_id = decision.id
      JOIN platform.outbox_events outbox ON outbox.id = obligation.outbox_event_id
      JOIN platform.idempotency_records receipt ON receipt.id = obligation.receipt_record_id
      WHERE decision.id = ${committedDecisionId}::uuid
    `;
    assert.equal(decisionStored?.intact, true);
    assert.ok(decisionStored);
    const bytes = requestProtection.open(
      {
        resourceId: committedDecisionId,
        field: 'review_decision_comment',
        resourceVersion: 1,
        retentionClass: 'PRESCRIPTION_DISPENSE',
      },
      decisionStored,
    );
    try {
      const { attestation, digest } = JSON.parse(Buffer.from(bytes).toString('utf8'));
      assert.equal(
        digest ===
          createHash('sha256').update(encodeFeature012Canonical(attestation)).digest('hex'),
        true,
      );
      assert.equal(
        attestation.contract === 'F012_SYNTHETIC_REVIEW_DECISION_V1' &&
          attestation.decisionRef === committedDecisionId &&
          attestation.sessionId === decisionNative.sessionId &&
          attestation.personId === decisionNative.personId &&
          attestation.assignmentId === assignment &&
          attestation.decision === 'approve' &&
          attestation.comment === decisionEffect.body.comment,
        true,
        'Stored decision attestation is bound to the exact mutation',
      );
    } finally {
      bytes.fill(0);
    }
    cases.push('normal-approve-commits-synthetic-signature-and-immutable-claim-binding');
    if (prescriptionLifecycleRoutes) {
      return { prescriptionLifecycleRoutes: await runT040PrescriptionLifecycleRoutes(request) };
    }
    if (signingCases) return { signingCases: await runT039SigningService() };
    const terminal = {
      ...expected,
      requestVersion: decisionVersion,
      assignmentVersion: decisionVersion,
      rosterRevision: 3,
    };
    await check(
      'exact-terminal-decision-readback-uses-authoritative-capture',
      'valid',
      asReviewer(decisionNative, terminal, committedDecisionId),
    );
    await check(
      'exact-terminal-detail-preserves-read-access',
      'valid',
      asReviewer(native, terminal),
    );

    const releaseCase = await api.begin(async (tx) => {
      await configureNative(tx, claimNative, 'PHA');
      await retainSourceWriter(tx, subject);
      return readNormalReviewCase(tx, claimNative);
    });
    assert.ok(releaseCase && releaseCase.policy.requestState === 'live');
    let releaseGuardObserved = false;
    await assert.rejects(
      runReviewerEffect(
        claimNative,
        {
          ...claimEffect,
          reviewCase: releaseCase,
          ref: assignment,
          resourceVersion: releaseVersion,
          assignmentVersion: releaseVersion,
          body: { ...releaseCase.policy.binding, lane: 'pharmacist', action: 'release_own' },
        },
        JSON.stringify(String(decisionVersion)),
        async (tx) => {
          const released = await readNormalReviewCase(tx, claimNative);
          assert.equal(released?.policy.holder.status, 'unassigned');
          assert.equal(released?.policy.decisionState, 'approved');
          assert.equal(released?.policy.requestState, 'invalidated');
          assert.equal(released?.policy.binding.assignmentVersion, releaseVersion);
          await configureNative(tx, decisionNative, 'PHA');
          assert.deepEqual(
            await validateCapturedReview(
              tx,
              decisionNative,
              {
                ...terminal,
                requestVersion: releaseVersion,
                assignmentVersion: releaseVersion,
              },
              committedDecisionId,
            ),
            { status: 'invalid' },
          );
          releaseGuardObserved = true;
          throw new Error('Synthetic release receipt fault');
        },
      ),
      /Synthetic release receipt fault/,
    );
    assert.equal(releaseGuardObserved, true);
    assert.deepEqual(await asReviewer(decisionNative, terminal, committedDecisionId), {
      status: 'valid',
      binding: evidenceRevision,
    });
    cases.push('normal-own-terminal-release-and-receipt-fault-preserve-original-history');
    // An independent writer holds the real rank-zero fence; require an
    // observed lock wait and retry the read only from its fresh transaction.
    let ready!: (pid: number) => void;
    const writerReady = new Promise<number>((resolve) => {
      ready = resolve;
    });
    let release!: () => void;
    const writerRelease = new Promise<void>((resolve) => {
      release = resolve;
    });
    const writer = api.begin(async (tx) => {
      const fence = await retainSourceWriter(tx, subject);
      await fence.lockGeneration(allergy);
      await fence.advance(allergy);
      const [backend] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      assert.ok(backend);
      ready(backend.pid);
      await writerRelease;
    });
    const pid = await Promise.race([
      writerReady,
      writer.then(() => {
        throw new Error('Writer did not retain admission');
      }),
    ]);
    const readerAfterWriter = asReviewer(native, terminal);
    try {
      let blocked = false;
      for (let attempt = 0; attempt < 25; attempt += 1) {
        const [state] = await owner<
          { blocked: boolean }[]
        >`SELECT EXISTS (SELECT FROM pg_stat_activity a
          WHERE usename = 'shifaa_api' AND ${pid}::integer = ANY(pg_blocking_pids(a.pid))) AS blocked`;
        if (state?.blocked) {
          blocked = true;
          break;
        }
        await delay(20);
      }
      assert.equal(blocked, true, 'Reader must wait behind the independent source writer');
    } finally {
      release();
      await writer;
    }
    await check(
      'fresh-read-after-writer-commit-rejects-captured-generation',
      'invalid',
      readerAfterWriter,
    );
    await check(
      'terminal-decision-readback-rejects-captured-generation-after-writer',
      'invalid',
      asReviewer(decisionNative, terminal, committedDecisionId),
    );

    assert.deepEqual(await checkDetail(native, staleDetail), { status: 'invalid' });
    cases.push('r1-old-selector-denied-after-capture-invalidation');
    await assert.rejects(decideThroughService(decisionEffect.body), { code: 'permission-denied' });
    cases.push('normal-decision-service-replay-denied-after-current-evidence-loss');
    const prescriberToken = prescriberAuth.token;
    async function captureCorrectedIssue(priorVersion: number, checkOnly = false) {
      const rootId = prescription.prescriptionRef;
      const [cutoff] = await owner<{ expiry: string }[]>`
        SELECT CASE WHEN ${checkOnly} THEN expires_at
          ELSE clock_timestamp() + interval '14 minutes' + ${priorVersion} * interval '1 second'
        END::text AS expiry FROM clinical.prescriptions WHERE id = ${rootId}::uuid
      `;
      assert.ok(cutoff);
      const input = { ...revision, expiresAt: new Date(cutoff.expiry).toISOString() };
      const response = await app!.inject({
        method: checkOnly ? 'POST' : 'PATCH',
        url: '/v1/prescriptions/' + rootId + (checkOnly ? '/safety-checks' : ''),
        payload: checkOnly
          ? { mechanismScenarioRef: scenario }
          : { ...input, mechanismScenarioRef: scenario },
        headers: {
          authorization: 'Bearer ' + prescriberToken,
          'x-purpose': 'care',
          'idempotency-key': randomUUID(),
          'If-Match': JSON.stringify(String(priorVersion)),
        },
      });
      assert.equal(
        response.statusCode,
        200,
        'The correction must produce a current immutable prescription capture (' +
          (routeFailure ?? 'no route error') +
          ')',
      );
      const safety = checkOnly ? response.json() : response.json().safetyResult;
      assert.equal(safety.prescriptionVersion, checkOnly ? priorVersion : priorVersion + 1);
      assert.equal(safety.mechanismOutcome, 'mechanism_complete');
      const [row] = await owner<
        {
          snapshot: string;
          revision: string;
          capturedAt: string;
          sourceDigest: string;
          sourceRevision: string;
        }[]
      >`
        SELECT snapshot.id AS snapshot, snapshot.prescription_revision_id AS revision, snapshot.captured_at::text AS "capturedAt",
          encode(snapshot.source_set_digest, 'hex') AS "sourceDigest", snapshot.source_set_revision AS "sourceRevision"
        FROM clinical.f012_evidence_snapshots snapshot
        JOIN clinical.prescription_safety_checks safety ON safety.evidence_snapshot_id = snapshot.id
        WHERE safety.id = ${safety.checkRef}::uuid AND safety.prescription_id = ${rootId}::uuid
      `;
      assert.ok(row);
      const current = await capturePrescribingEvidence(
        null,
        {
          async read(_tx, _subject, source) {
            const declaration = declarations.get(source.producer);
            return declaration ? { kind: 'authoritative', declaration } : { kind: 'unavailable' };
          },
        },
        subject,
        [...declarations.values()].map((d) => ({
          source: d.source,
          generation: BigInt(d.generation),
        })),
        input,
        row.capturedAt,
      );
      assert.equal(current.sourceSetDigest === row.sourceDigest, true);
      assert.equal(current.sourceSetRevision === row.sourceRevision, true);
      const nextIssue = randomUUID();
      await fixtureWriter(async (tx) => {
        for (const facts of current.declarations) {
          await tx`INSERT INTO f012_s4_fixture.captured VALUES (
            ${row.snapshot}::uuid, ${facts.deploymentId}::uuid, ${facts.admissionEpoch}::uuid, decode(${row.sourceDigest},'hex'),
            ${row.sourceRevision}, ${facts.source.producer}, ${facts.source.scope}, ${facts.contractVersion},
            ${facts.generation}::bigint, ${facts.sourceRevision}, ${facts.eligibilityDigest})`;
        }
        await tx`INSERT INTO clinical.detected_issues
          (id, prescription_id, prescription_revision_id, item_id, safety_check_id, category, issue_status,
           source_version, evidence_digest, mechanism_context, mechanism_approval_ref)
          VALUES (${nextIssue}::uuid, ${rootId}::uuid, ${row.revision}::uuid, ${stored!.item}::uuid,
            ${safety.checkRef}::uuid, 'contraindicated', 'open', ${row.sourceRevision},
            decode(${current.clinicalEvidenceDigest},'hex'), 'N', ${mechanism.approvalRef})`;
      });
      return {
        issueId: nextIssue,
        evidenceRevision: current.clinicalEvidenceDigest,
        revisionId: row.revision,
        snapshotId: row.snapshot,
      };
    }

    const successorRepository = new PostgresIdentityRepository(url);
    try {
      const service = createPostgresReviewService({
        repository: successorRepository,
        continuity: new PostgresIdentityContinuityService(
          successorRepository,
          randomBytes(32),
          'ci',
        ),
        idempotencyKey: randomBytes(32),
        protection: requestProtection,
      });
      async function requestSuccessor(
        correction: { issueId: string; evidenceRevision: string },
        predecessorRequestRef: string,
        ttlSeconds: number,
      ) {
        const context = await makeNative(prescriberToken, prescriber, {
          caseId: correction.issueId,
          action: 'requestContraindicatedOverride',
        });
        const [time] = await owner<{ expiry: string }[]>`
          SELECT (clock_timestamp() + ${ttlSeconds} * interval '1 second')::text AS expiry
        `;
        assert.ok(time);
        return service.requestContraindicatedOverride(
          {
            context,
            resourceId: correction.issueId,
            requestId: randomUUID(),
            key: randomUUID(),
            language: 'en-EG',
          },
          {
            context: 'N',
            emergency: false,
            evidenceRevision: correction.evidenceRevision,
            rationale: 'synthetic corrected request',
            alternativesConsidered: ['synthetic alternative'],
            monitoringPlan: 'synthetic monitoring',
            predecessorRequestRef,
            expiresAt: new Date(time.expiry).toISOString(),
          },
        );
      }
      const firstCorrection = await captureCorrectedIssue(1);
      await assertPrescriberSafetyAction('review_required', firstCorrection, request);
      const superseded = await requestSuccessor(firstCorrection, request, 60);
      assert.equal(superseded.status, 201);
      const newerIssue = await captureCorrectedIssue(2);
      const currentRequest = await requestSuccessor(newerIssue, superseded.targetId, 60);
      const [invalidated] = await owner<{ exact: boolean }[]>`
        SELECT old.state = 'invalidated' AND old.version = 2 AND old.updated_at < old.expires_at
          AND successor.predecessor_request_id = old.id AND successor.evidence_digest <> old.evidence_digest AS exact
        FROM clinical.override_requests old JOIN clinical.override_requests successor ON successor.predecessor_request_id = old.id
        WHERE old.id = ${superseded.targetId}::uuid AND successor.id = ${currentRequest.targetId}::uuid
      `;
      assert.equal(invalidated?.exact, true);
      cases.push('normal-corrected-revision-invalidates-live-predecessor-atomically');
      assert.equal(currentRequest.status, 201);
      const checkWithCurrentFacts = await captureCorrectedIssue(3, true);
      assert.equal(checkWithCurrentFacts.revisionId === newerIssue.revisionId, true);
      const priorNative = await makeNative(prescriberToken, prescriber, {
        caseId: newerIssue.issueId,
        action: 'requestContraindicatedOverride',
      });
      assert.equal((await readIssue(priorNative))?.sourceStatus, 'current');
      await assert.rejects(
        requestSuccessor(
          {
            ...checkWithCurrentFacts,
            evidenceRevision: digest(['caller-supplied different evidence']),
          },
          currentRequest.targetId,
          60,
        ),
        { code: 'version-conflict' },
      );
      type Json = Parameters<typeof owner.json>[0];
      const [priorCheck] = await owner<{ requestData: Json; laneData: Json; live: boolean }[]>`
        SELECT (to_jsonb(old) - ARRAY['version','state','updated_at']) AS "requestData",
          to_jsonb(old_lane) AS "laneData", old.state = 'live' AND clock_timestamp() < old.expires_at AS live
        FROM clinical.override_requests old JOIN clinical.override_review_lanes old_lane ON old_lane.request_id = old.id
        WHERE old.id = ${currentRequest.targetId}::uuid
      `;
      assert.ok(priorCheck?.live);
      await fixtureWriter(
        (tx) => tx`
        UPDATE f012_s4_fixture.heads SET head = ${digest(['material synthetic content change'])},
          member = ${randomUUID()}::uuid, updated_at = clock_timestamp()
        WHERE producer = ${content.producer}
      `,
      );
      const checkedIssue = await captureCorrectedIssue(3, true);
      assert.equal(checkedIssue.revisionId === newerIssue.revisionId, true);
      assert.equal(checkedIssue.snapshotId !== newerIssue.snapshotId, true);
      assert.equal(checkedIssue.evidenceRevision !== newerIssue.evidenceRevision, true);
      assert.equal((await readIssue(priorNative))?.sourceStatus, 'stale');
      const setPriorContract = (contract: string) =>
        fixtureWriter(
          (tx) => tx`
        UPDATE f012_s4_fixture.captured SET contract = ${contract}
        WHERE snapshot = ${newerIssue.snapshotId}::uuid AND producer = ${content.producer}
      `,
        );
      await setPriorContract('wrong');
      try {
        assert.equal((await readIssue(priorNative))?.sourceStatus, 'unavailable');
        await assertPrescriberSafetyAction('unavailable', checkedIssue);
        await assert.rejects(requestSuccessor(checkedIssue, currentRequest.targetId, 60), {
          code: 'permission-denied',
        });
        const [unproven] = await owner<{ unchanged: boolean }[]>`
          SELECT old.state = 'live' AND old.version = 1 AND clock_timestamp() < old.expires_at
            AND NOT EXISTS (SELECT FROM clinical.override_requests next WHERE next.predecessor_request_id = old.id) AS unchanged
          FROM clinical.override_requests old WHERE old.id = ${currentRequest.targetId}::uuid
        `;
        assert.equal(unproven?.unchanged, true);
      } finally {
        await setPriorContract('1');
      }
      cases.push('normal-same-revision-different-digest-and-unproven-predecessor-deny');
      await assertPrescriberSafetyAction('review_required', checkedIssue, currentRequest.targetId);
      cases.push('prescriber-read-links-correction-only-with-proven-prior-invalidation');
      const previous = await requestSuccessor(checkedIssue, currentRequest.targetId, 3);
      assert.equal(previous.status, 201);
      const [sameRevision] = await owner`
        SELECT old.state = 'invalidated' AND old.version = 2 AND old.updated_at < old.expires_at AS invalidated,
          (to_jsonb(old) - ARRAY['version','state','updated_at']) = ${owner.json(priorCheck.requestData)}::jsonb AS "requestPreserved",
          to_jsonb(old_lane) = ${owner.json(priorCheck.laneData)}::jsonb AS "lanePreserved",
          prior_issue.prescription_revision_id = next_issue.prescription_revision_id
            AND next.evidence_digest <> old.evidence_digest AS "sameRevision",
          next_lane.decision_state = 'pending' AND next_lane.lane = 'pharmacist' AS "pendingLane",
          outbox.payload = '{}'::jsonb AND receipt.state = 'completed' AS "committedEffects"
        FROM clinical.override_requests old
        JOIN clinical.override_review_lanes old_lane ON old_lane.request_id = old.id
        JOIN clinical.detected_issues prior_issue ON prior_issue.id = old.issue_id
        JOIN clinical.override_requests next ON next.predecessor_request_id = old.id
        JOIN clinical.detected_issues next_issue ON next_issue.id = next.issue_id
        JOIN clinical.override_review_lanes next_lane ON next_lane.request_id = next.id
        JOIN clinical.f012_review_commit_obligations effect ON effect.target_id = next.id
        JOIN audit.events event ON event.id = effect.audit_event_id
        JOIN platform.outbox_events outbox ON outbox.id = effect.outbox_event_id
        JOIN platform.idempotency_records receipt ON receipt.id = effect.receipt_record_id
        WHERE (old.id, next.id) = (${currentRequest.targetId}::uuid, ${previous.targetId}::uuid)
      `;
      assert.deepEqual(sameRevision, {
        invalidated: true,
        requestPreserved: true,
        lanePreserved: true,
        sameRevision: true,
        pendingLane: true,
        committedEffects: true,
      });
      cases.push('normal-current-check-invalidates-stale-live-predecessor-on-same-revision');
      const secondCorrection = await captureCorrectedIssue(3);
      assert.equal(firstCorrection.evidenceRevision !== secondCorrection.evidenceRevision, true);
      const [wait] = await owner<{ until: number }[]>`
        SELECT greatest(0, ceil(extract(epoch FROM (expires_at - clock_timestamp())) * 1000))::int AS until
        FROM clinical.override_requests WHERE id = ${previous.targetId}::uuid
      `;
      assert.ok(wait && wait.until <= 3_000);
      await delay(wait.until + 20);
      const [prior] = await owner<{ original: Record<string, unknown>; stillLive: boolean }[]>`
        SELECT to_jsonb(prior) - ARRAY['version','state','updated_at'] AS original,
          prior.state = 'live' AND clock_timestamp() >= prior.expires_at AS "stillLive"
        FROM clinical.override_requests prior WHERE prior.id = ${previous.targetId}::uuid
      `;
      assert.equal(prior?.stillLive, true);
      await assertPrescriberSafetyAction('review_required', secondCorrection, previous.targetId);
      cases.push('prescriber-read-links-corrected-evidence-to-clock-expired-predecessor');
      const successor = await requestSuccessor(secondCorrection, previous.targetId, 60);
      assert.equal(successor.status, 201);
      const [storedLineage] = await owner<{ preserved: boolean; linked: boolean }[]>`
        SELECT (to_jsonb(old) - ARRAY['version','state','updated_at'])
          = ${owner.json(prior!.original as Parameters<typeof owner.json>[0])}::jsonb AS preserved,
          old.state = 'expired' AND old.version = 2 AND next.version = 1 AND next.state = 'live'
          AND next.predecessor_request_id = old.id AND next.evidence_digest <> old.evidence_digest AS linked
        FROM clinical.override_requests old
        JOIN clinical.override_requests next ON next.predecessor_request_id = old.id
        WHERE (old.id, next.id) = (${previous.targetId}::uuid, ${successor.targetId}::uuid)
      `;
      assert.deepEqual(storedLineage, { preserved: true, linked: true });
      cases.push('normal-clock-expired-predecessor-finalizes-with-linked-corrected-request');
    } finally {
      await successorRepository.close();
    }

    return cases;
  } finally {
    await app?.close();
    await Promise.all([api.end({ timeout: 1 }), owner.end({ timeout: 1 })]);
  }
}

try {
  const outcome = await runInstalledReviewerCurrentness();
  console.log(JSON.stringify(Array.isArray(outcome) ? { cases: outcome } : outcome));
} catch (error) {
  // Keep runner output free of driver details, SQL parameters and tokens.
  console.log(
    JSON.stringify({
      failure: {
        name: error instanceof Error ? error.name : 'UnknownError',
        code: (error as { code?: string })?.code,
        ...(error instanceof Error && {
          privilege: error.message.match(
            /^(permission denied for (?:table|schema|function|relation) [a-z_][a-z_0-9]*|F012 source admission was not retained in the required mode)$/,
          )?.[1],
          routine: (error as { where?: string }).where?.match(
            /PL\/pgSQL function ([a-z_][a-z_0-9.]+)\(/,
          )?.[1],
        }),
        location:
          error instanceof Error
            ? error.stack
                ?.split('\n')
                .find((line) => /\s+at .*feature-012-reviewer-scenario/.test(line))
                ?.trim()
            : undefined,
        ...(error instanceof assert.AssertionError && { assertion: error.message }),
      },
    }),
  );
}
