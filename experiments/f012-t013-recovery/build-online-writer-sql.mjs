import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const scheduling = '20260912000900_clinic_scheduling_appointments_queue.sql';
const patientCare = '20260926001000_encounters_referrals_contextual_chat.sql';
const openEncounter = '20260929001001_f010_c10_encounter_api.sql';
const encounterPrivacy = '20260930001001_f010_c26_privacy_guards.sql';
const allergies = '20261006185236_f011_allergy_functions.sql';
const release = '20261006185237_f011_release_functions.sql';
const signatures = '20261006185239_f011_signing_functions.sql';
const publication = '20261006185240_f011_publication_functions.sql';

const allowedSource = {
  [scheduling]: '17a5c214a72f7fdb11c531a7c7b338e875d7c11fe1639059e549a7f712706ee9',
  [patientCare]: 'a4b86f5a050ffd6d74d68f7fe2dd5eeeaedfd8509bd83aa691f5b944687758ce',
  [openEncounter]: '29323b2d4339d2c7bf2609f0f7baf2b09d28b9d3736009bda848d3af78a11056',
  [encounterPrivacy]: '764cbf9e351062683c38d19719f52e5cdf4d51aeb76a6033d2cfc9c3011fffed',
  [allergies]: '4ee8c2a5f17fe43f1da5e8f5da42f4dcba1b62b2e35ac05755801a70b306ce86',
  [release]: '0ddc26b03d353f3fda36780eca8672779722cfc97d212bba3d0a1022eb6e1019',
  [signatures]: 'a386de8a55f5e781f65d2ceb7bbdc68e8dd5165e7c169b539bbccf7926cf8550',
  [publication]: '5972b4abbfe06b0046a981d5c8606a7046aacb39a3a8e48056936dc8761cfbf3',
};

const authorityWriters = [
  [openEncounter, 'create_encounter_api_v1'],
  [encounterPrivacy, 'update_encounter_api_v1'],
  [encounterPrivacy, 'complete_encounter_api_v1'],
  [encounterPrivacy, 'create_referral_api_v1'],
  [encounterPrivacy, 'accept_referral_api_v1'],
  [patientCare, 'create_appointment_v1'],
  ...[
    'reschedule_appointment_v1',
    'cancel_appointment_v1',
    'check_in_appointment_v1',
    'call_queue_entry_v1',
    'complete_queue_entry_v1',
    'reorder_queue_entry_v1',
    'declare_doctor_absence_v1',
  ].map((name) => [scheduling, name]),
];

const producerWriters = [
  [allergies, 'create_allergy_api_v1', 'f011_allergy', 'p_patient_id::text'],
  [allergies, 'verify_allergy_api_v1', 'f011_allergy', 'generation_patient::text'],
  [release, 'create_clinical_content_release_api_v1', 'f011_content_status', "'deployment'"],
  [signatures, 'sign_clinical_content_release_api_v1', 'f011_content_status', "'deployment'"],
  [publication, 'publish_clinical_content_release_api_v1', 'f011_content_status', "'deployment'"],
];

const firstWriteGuard = '  PERFORM platform.f012_require_online_writer_admission_v1();';
const sourceDir = new URL('../../supabase/migrations/', import.meta.url);

function readPinned(file, directory) {
  const source = readFileSync(new URL(file, directory), 'utf8').replaceAll('\r\n', '\n');
  if (createHash('sha256').update(source).digest('hex') !== allowedSource[file])
    throw new Error('T013 predecessor drift: ' + file);
  return source;
}

export function extractRoutine(source, name) {
  const header = new RegExp('^CREATE(?: OR REPLACE)? FUNCTION clinical\\.' + name + '\\(', 'gm');
  const match = [...source.matchAll(header)].at(-1);
  if (!match) throw new Error('T013 predecessor routine missing: ' + name);
  const start = match.index;
  const body = source.slice(start).match(/\bAS\s+(\$[a-z_]*\$)/i);
  const boundary = body && source.indexOf(body[1] + ';', start + body.index + body[0].length);
  if (!body || boundary < 0) throw new Error('T013 predecessor body missing: ' + name);
  return source.slice(start, boundary + body[1].length + 1);
}

function once(sql, anchor, replacement) {
  if (sql.split(anchor).length !== 2) throw new Error('T013 ambiguous source boundary: ' + anchor);
  return sql.replace(anchor, replacement);
}

function withAuthorityFence(sql) {
  return once(sql, '\nBEGIN\n', '\nBEGIN\n' + firstWriteGuard + '\n');
}

function withGeneration(sql, name, producer, scope) {
  const call = "clinical.f012_f011_generation_v1('" + producer + "', " + scope + ', ';
  const lock = '  observed_generation := ' + call + 'NULL);\n';
  const advance = '  PERFORM ' + call + 'observed_generation);\n';
  const declarations =
    '\n  observed_generation bigint;' +
    (name === 'verify_allergy_api_v1' ? '\n  generation_patient uuid;' : '');
  sql = once(sql, '\nBEGIN\n', declarations + '\nBEGIN\n');
  if (name === 'verify_allergy_api_v1') {
    sql = once(
      sql,
      '\n  IF idem_new THEN\n    SELECT * INTO STRICT head',
      `
  IF idem_new THEN
    -- Scope comes from the predecessor head, never from request material.
    SELECT candidate.patient_id INTO generation_patient
    FROM clinical.allergy_heads candidate
    JOIN identity.patients patient ON patient.id = candidate.patient_id
    JOIN clinical.encounters encounter ON encounter.patient_person_id = patient.person_id
    WHERE candidate.id = p_allergy_id
      AND encounter.id = NULLIF(pg_catalog.current_setting('shifaa.encounter_id',true),'')::uuid;
    IF generation_patient IS NULL OR NOT clinical.feature_010_current_encounter_clinician_v1(
      NULLIF(pg_catalog.current_setting('shifaa.encounter_id',true),'')::uuid, false
    ) THEN
      RAISE EXCEPTION 'Feature 011 allergy authority denied' USING ERRCODE = '42501';
    END IF;
` +
        lock +
        '    SELECT * INTO STRICT head',
    );
    sql = once(
      sql,
      '    FOR UPDATE;\n  ELSE\n',
      `    FOR UPDATE;
    IF head.patient_id IS DISTINCT FROM generation_patient THEN
      RAISE EXCEPTION 'Feature 011 allergy authority changed' USING ERRCODE = '40001';
    END IF;
  ELSE
`,
    );
  } else {
    const freshGate =
      "    RAISE EXCEPTION 'F011_FRESH_PREPARATION_REQUIRED' USING ERRCODE='22023';\n  END IF;\n";
    sql = once(sql, freshGate, freshGate + lock);
  }
  const effect = '  result := clinical.f011_record_mutation_effect_v1(';
  return once(sql, effect, advance + effect);
}

export function buildOnlineWriterSql(directory = sourceDir) {
  const sources = new Map(
    Object.keys(allowedSource).map((file) => [file, readPinned(file, directory)]),
  );
  const bridge = readFileSync(new URL('./f011-generation-bridge.sql', import.meta.url), 'utf8');
  const statements = [
    ...authorityWriters.map(([file, name]) =>
      withAuthorityFence(extractRoutine(sources.get(file), name)),
    ),
    ...producerWriters.map(([file, name, producer, scope]) =>
      withGeneration(extractRoutine(sources.get(file), name), name, producer, scope),
    ),
  ];
  return [
    '-- Inactive T013 candidate. Requires the separately reviewed online admission helper.',
    'BEGIN;',
    bridge.trimEnd(),
    ...statements.map((sql) => sql.replace(/^CREATE FUNCTION/, 'CREATE OR REPLACE FUNCTION')),
    'COMMIT;',
    '',
  ].join('\n\n');
}

function transactionBody(sql) {
  const source = sql.replaceAll('\r\n', '\n').trimEnd();
  const start = source.indexOf('\nBEGIN;\n');
  if (start < 0 || !source.endsWith('\nCOMMIT;'))
    throw new Error('T013 candidate fragment transaction boundary is missing');
  return source.slice(start + '\nBEGIN;\n'.length, -'\nCOMMIT;'.length).trim();
}

export function buildWriterParticipationSql() {
  const fragments = [
    readFileSync(
      new URL('./20261112001202_f012_writer_participation.sql', import.meta.url),
      'utf8',
    ),
    readFileSync(new URL('./onboarding-participation.sql', import.meta.url), 'utf8'),
    buildOnlineWriterSql(),
  ];
  return [
    '-- Inactive T013 candidate for reviewed migration adoption only.',
    'BEGIN;',
    ...fragments.map(transactionBody),
    'COMMIT;',
    '',
  ].join('\n\n');
}

if (import.meta.main) process.stdout.write(buildWriterParticipationSql());
