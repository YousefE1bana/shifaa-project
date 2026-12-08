\set ON_ERROR_STOP on

-- Administrator seeds structural fixtures in the admitted throwaway database.
-- Authorization assertions then run as actual session authorization roles.
CREATE FUNCTION pg_temp.t023_check(label text, ok boolean) RETURNS text LANGUAGE sql AS $$
  SELECT 'T023|' || label || '|' || CASE WHEN ok IS TRUE THEN 'pass' ELSE 'fail' END;
$$;

CREATE FUNCTION pg_temp.t023_expect(statement text, expected text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  SET CONSTRAINTS ALL IMMEDIATE;
  EXECUTE statement;
  RETURN false;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE = expected;
END;
$$;

SELECT gen_random_uuid() AS actor, gen_random_uuid() AS principal,
       gen_random_uuid() AS patient, gen_random_uuid() AS foreign_patient,
       gen_random_uuid() AS facility, gen_random_uuid() AS foreign_facility,
       gen_random_uuid() AS licence, gen_random_uuid() AS schedule,
       gen_random_uuid() AS appointment, gen_random_uuid() AS encounter,
       gen_random_uuid() AS other_patient_encounter, gen_random_uuid() AS other_facility_encounter,
       gen_random_uuid() AS draft, gen_random_uuid() AS correction,
       gen_random_uuid() AS revision, gen_random_uuid() AS correction_revision,
       gen_random_uuid() AS snapshot, gen_random_uuid() AS item,
       gen_random_uuid() AS safety_check, gen_random_uuid() AS session
\gset f_

SELECT deployment_id AS deployment, admission_epoch AS epoch FROM platform.f012_source_admission
\gset f_

BEGIN;

INSERT INTO identity.people(id, user_id, display_name, profile_status) VALUES
  (:'f_actor', :'f_principal', 'T023 synthetic prescriber', 'active'),
  (:'f_patient', gen_random_uuid(), 'T023 synthetic patient', 'active'),
  (:'f_foreign_patient', gen_random_uuid(), 'T023 foreign synthetic patient', 'active');
INSERT INTO identity.patients(person_id, medical_record_number, record_status)
  VALUES (:'f_patient', 'SYNTHETIC-T023', 'active');
INSERT INTO identity.facilities(
  id, facility_type, name_ar, name_en, facility_status, governorate_code, city,
  district, address_line, created_by_person_id
) VALUES
  (:'f_facility', 'clinic', 'عيادة اختبار', 'T023 synthetic clinic', 'active', 'C', 'Cairo',
   'Test', 'Synthetic location', :'f_actor'),
  (:'f_foreign_facility', 'clinic', 'عيادة اختبار', 'T023 foreign clinic', 'active', 'C', 'Cairo',
   'Test', 'Synthetic foreign location', :'f_actor');
INSERT INTO identity.professional_licenses(id, person_id, profession, number_ciphertext,
  number_hash, issuer, expires_on, status
) VALUES (:'f_licence', :'f_actor', 'doctor', decode(repeat('ab',16),'hex'),
  decode(repeat('ab',32),'hex'), 'Synthetic T023 regulator', current_date + 365, 'verified');
INSERT INTO identity.facility_memberships(
  facility_id, person_id, role_code, employment_license_id, valid_from, membership_status,
  created_by_person_id
) VALUES (:'f_facility', :'f_actor', 'doctor', :'f_licence', now() - interval '1 day', 'active', :'f_actor');
INSERT INTO clinical.schedules(
  id, facility_id, doctor_person_id, timezone_name, valid_from, valid_to, slot_duration_minutes,
  fee_minor_units, currency_code, created_by_person_id, updated_by_person_id
) VALUES (:'f_schedule', :'f_facility', :'f_actor', 'Africa/Cairo', '2026-12-01', '2026-12-31',
  30, 10000, 'EGP', :'f_actor', :'f_actor');
INSERT INTO clinical.appointments(
  id, patient_person_id, facility_id, doctor_person_id, schedule_id, starts_at, ends_at,
  timezone_name, civil_date, local_start, fee_minor_units, currency_code, payment_method,
  status, created_by_person_id, updated_by_person_id
) VALUES (
  :'f_appointment', :'f_patient', :'f_facility', :'f_actor', :'f_schedule', '2026-12-08T10:00:00Z',
  '2026-12-08T10:30:00Z', 'Africa/Cairo', '2026-12-08', '12:00', 10000, 'EGP',
  'cash_on_arrival', 'confirmed', :'f_actor', :'f_actor'
);
INSERT INTO clinical.encounters(
  id, patient_person_id, facility_id, appointment_id, responsible_clinician_id, encounter_type
) VALUES (:'f_encounter', :'f_patient', :'f_facility', :'f_appointment', :'f_actor', 'consultation');
INSERT INTO clinical.encounters(
  id, patient_person_id, facility_id, responsible_clinician_id, encounter_type
) VALUES
  (:'f_other_patient_encounter', :'f_foreign_patient', :'f_facility', :'f_actor', 'consultation'),
  (:'f_other_facility_encounter', :'f_patient', :'f_foreign_facility', :'f_actor', 'consultation');
INSERT INTO clinical.encounter_participants(encounter_id, person_id, role_code, started_at)
  VALUES (:'f_encounter', :'f_actor', 'responsible_clinician', now() - interval '1 day');

INSERT INTO clinical.prescriptions(
  id, patient_id, encounter_id, facility_id, prescriber_user_id, prescriber_person_id, status,
  substitution_allowed, expires_at, current_revision_id, signed_revision_id,
  replacement_intent_predecessor_id, replacement_intent_expected_version
) VALUES
  (:'f_draft', :'f_patient', :'f_encounter', :'f_facility', :'f_principal', :'f_actor', 'signed',
   false, now() + interval '1 day', :'f_revision', :'f_revision', NULL, NULL),
  (:'f_correction', :'f_patient', :'f_encounter', :'f_facility', :'f_principal', :'f_actor', 'draft',
   true, now() + interval '1 day', :'f_correction_revision', NULL, :'f_draft', 1);

INSERT INTO clinical.prescription_revisions(
  id, prescription_id, prescription_version, actor_user_id, actor_person_id, content_digest,
  payload_contract_id, payload_key_ref, payload_nonce, payload_ciphertext, payload_auth_tag
)
SELECT revision, prescription, 1, :'f_principal', :'f_actor', decode(repeat('aa',32),'hex'),
       'F012_PAYLOAD_AES_256_GCM_V1', 'synthetic-envelope-shape', decode(repeat('ab',12),'hex'),
       decode('cd','hex'), decode(repeat('ef',16),'hex')
FROM (VALUES (:'f_revision'::uuid, :'f_draft'::uuid),
             (:'f_correction_revision'::uuid, :'f_correction'::uuid)) AS input(revision,prescription);

INSERT INTO clinical.prescription_items(
  prescription_revision_id, item_id, fixture_case_id, immutable_input_digest, item_status,
  payload_contract_id, payload_key_ref, payload_nonce, payload_ciphertext, payload_auth_tag
)
SELECT id, :'f_item', 'SYNTHETIC_CASE_0001', content_digest, 'SYNTHETIC_ITEM_STATUS',
       payload_contract_id, payload_key_ref, payload_nonce, payload_ciphertext, payload_auth_tag
FROM clinical.prescription_revisions WHERE id = :'f_revision';

INSERT INTO clinical.f012_evidence_snapshots(
  id, patient_id, prescription_revision_id, source_set_digest, captured_at, technical_level,
  payload_contract_id, payload_key_ref, payload_nonce, payload_ciphertext, payload_auth_tag
)
SELECT :'f_snapshot', :'f_patient', id, content_digest, now(), 'T1',
       payload_contract_id, payload_key_ref, payload_nonce, payload_ciphertext, payload_auth_tag
FROM clinical.prescription_revisions WHERE id = :'f_revision';

INSERT INTO clinical.f012_evidence_members(
  snapshot_id, source_kind, projection_scope, source_state, captured_at, completeness, freshness, required
) VALUES (:'f_snapshot', 'allergy', 'synthetic-current', 'missing', now(), 'unknown', 'unknown', true);

INSERT INTO clinical.prescription_safety_checks(
  id, prescription_id, prescription_revision_id, evidence_snapshot_id, check_digest,
  check_outcome, created_by_person_id
) VALUES (:'f_safety_check', :'f_draft', :'f_revision', :'f_snapshot', decode(repeat('aa',32),'hex'),
  'not_fully_checked', :'f_actor');

SET CONSTRAINTS ALL IMMEDIATE;
COMMIT;

SELECT pg_temp.t023_check('forced-rls-' || relname, relrowsecurity AND relforcerowsecurity)
FROM pg_catalog.pg_class
WHERE oid IN (
  'clinical.prescriptions'::regclass, 'clinical.prescription_revisions'::regclass,
  'clinical.prescription_items'::regclass, 'clinical.f012_evidence_snapshots'::regclass,
  'clinical.f012_evidence_members'::regclass, 'clinical.prescription_safety_checks'::regclass,
  'clinical.detected_issues'::regclass
)
ORDER BY relname;

SELECT pg_temp.t023_check('non-api-executors-no-privileges',
  count(*) = 7 AND bool_and(
    NOT has_table_privilege('shifaa_f011_executor', oid, 'SELECT')
    AND NOT has_table_privilege('shifaa_f011_executor', oid, 'INSERT')
    AND NOT has_table_privilege('shifaa_worker', oid, 'SELECT')
    AND NOT has_table_privilege('shifaa_worker', oid, 'INSERT')
  ))
FROM pg_class WHERE relnamespace = 'clinical'::regnamespace AND relname IN (
  'prescriptions', 'prescription_revisions', 'prescription_items', 'prescription_safety_checks',
  'f012_evidence_snapshots', 'f012_evidence_members', 'detected_issues'
);

SELECT pg_temp.t023_check('api-non-owner',
  NOT rolsuper AND NOT rolbypassrls AND NOT EXISTS (
    SELECT FROM pg_class WHERE oid = 'clinical.prescriptions'::regclass
      AND pg_has_role('shifaa_api', relowner, 'MEMBER')
  ))
FROM pg_roles WHERE rolname = 'shifaa_api';

SELECT pg_temp.t023_check('signed-history-update-denied', pg_temp.t023_expect(
  format('UPDATE clinical.prescriptions SET substitution_allowed=true WHERE id=%L', :'f_draft'), '23514'));
SELECT pg_temp.t023_check('signed-history-delete-denied', pg_temp.t023_expect(
  format('DELETE FROM clinical.prescriptions WHERE id=%L', :'f_draft'), '23514'));
SELECT pg_temp.t023_check('revision-overwrite-denied', pg_temp.t023_expect(
  format('UPDATE clinical.prescription_revisions SET content_digest=decode(repeat(''01'',32),''hex'') WHERE id=%L',
    :'f_revision'), '23514'));
SELECT pg_temp.t023_check('check-history-delete-denied', pg_temp.t023_expect(
  format('DELETE FROM clinical.prescription_safety_checks WHERE id=%L', :'f_safety_check'), '23514'));
SELECT pg_temp.t023_check('immutable-replacement-intent', pg_temp.t023_expect(
  format('UPDATE clinical.prescriptions SET replacement_intent_expected_version=2 WHERE id=%L', :'f_correction'),
  '23514'));
SELECT pg_temp.t023_check('intent-does-not-supersede',
  replacement_intent_predecessor_id = :'f_draft' AND supersedes_prescription_id IS NULL
  AND replacement_intent_expected_version = 1)
FROM clinical.prescriptions WHERE id = :'f_correction';

PREPARE t023_insert_draft(uuid, uuid, uuid, uuid, uuid, integer) AS
  INSERT INTO clinical.prescriptions(
    patient_id, encounter_id, facility_id, prescriber_user_id, prescriber_person_id,
    substitution_allowed, expires_at, current_revision_id, replacement_intent_predecessor_id,
    replacement_intent_expected_version
  ) VALUES ($1, $2, $3, $4, :'f_actor', false, now() + interval '1 day', :'f_revision', $5, $6);

SELECT pg_temp.t023_check('foreign-encounter-patient', pg_temp.t023_expect(format(
  'EXECUTE t023_insert_draft(%L,%L,%L,%L,NULL,NULL)',
  :'f_foreign_patient', :'f_encounter', :'f_facility', :'f_principal'), '23503'));
SELECT pg_temp.t023_check('foreign-encounter-facility', pg_temp.t023_expect(format(
  'EXECUTE t023_insert_draft(%L,%L,%L,%L,NULL,NULL)',
  :'f_patient', :'f_encounter', :'f_foreign_facility', :'f_principal'), '23503'));
SELECT pg_temp.t023_check('foreign-prescriber-account', pg_temp.t023_expect(format(
  'EXECUTE t023_insert_draft(%L,%L,%L,%L,NULL,NULL)',
  :'f_patient', :'f_encounter', :'f_facility', gen_random_uuid()), '23514'));
SELECT pg_temp.t023_check('half-replacement-intent', pg_temp.t023_expect(format(
  'EXECUTE t023_insert_draft(%L,%L,%L,%L,%L,NULL)',
  :'f_patient', :'f_encounter', :'f_facility', :'f_principal', :'f_draft'), '23514'));
SELECT pg_temp.t023_check('nonpositive-replacement-version', pg_temp.t023_expect(format(
  'EXECUTE t023_insert_draft(%L,%L,%L,%L,%L,0)',
  :'f_patient', :'f_encounter', :'f_facility', :'f_principal', :'f_draft'), '23514'));
SELECT pg_temp.t023_check('missing-replacement-predecessor', pg_temp.t023_expect(format(
  'EXECUTE t023_insert_draft(%L,%L,%L,%L,%L,1)',
  :'f_patient', :'f_encounter', :'f_facility', :'f_principal', gen_random_uuid()), '23503'));

SELECT pg_temp.t023_check('intent-foreign-patient', pg_temp.t023_expect(format(
  'EXECUTE t023_insert_draft(%L,%L,%L,%L,%L,1)',
  :'f_foreign_patient', :'f_other_patient_encounter', :'f_facility', :'f_principal', :'f_draft'), '23503'));
SELECT pg_temp.t023_check('intent-foreign-origin', pg_temp.t023_expect(format(
  'EXECUTE t023_insert_draft(%L,%L,%L,%L,%L,1)',
  :'f_patient', :'f_other_facility_encounter', :'f_foreign_facility', :'f_principal', :'f_draft'), '23503'));

SELECT pg_temp.t023_check('foreign-current-revision', pg_temp.t023_expect(format(
  'UPDATE clinical.prescriptions SET current_revision_id=%L WHERE id=%L', :'f_revision', :'f_correction'),
  '23503'));

PREPARE t023_new_revision(uuid, integer, uuid, bytea) AS
  INSERT INTO clinical.prescription_revisions(
    prescription_id, prescription_version, predecessor_revision_id, actor_user_id, actor_person_id,
    content_digest, payload_contract_id, payload_key_ref, payload_nonce, payload_ciphertext, payload_auth_tag
  ) SELECT $1, $2, $3, actor_user_id, actor_person_id, content_digest, payload_contract_id,
           payload_key_ref, $4, payload_ciphertext, payload_auth_tag
    FROM clinical.prescription_revisions WHERE id = :'f_revision';

SELECT pg_temp.t023_check('foreign-predecessor-revision', pg_temp.t023_expect(format(
  'EXECUTE t023_new_revision(%L,2,%L,decode(repeat(''ab'',12),''hex''))', :'f_correction', :'f_revision'),
  '23503'));
SELECT pg_temp.t023_check('invalid-envelope-nonce', pg_temp.t023_expect(format(
  'EXECUTE t023_new_revision(%L,2,%L,decode(''ab'',''hex''))', :'f_correction', :'f_correction_revision'),
  '23514'));

SELECT pg_temp.t023_check('snapshot-subject-mismatch', pg_temp.t023_expect(format(
  'INSERT INTO clinical.f012_evidence_snapshots(
    patient_id,prescription_revision_id,source_set_digest,captured_at,technical_level,
    payload_contract_id,payload_key_ref,payload_nonce,payload_ciphertext,payload_auth_tag
  ) SELECT %L,prescription_revision_id,source_set_digest,captured_at,technical_level,
    payload_contract_id,payload_key_ref,payload_nonce,payload_ciphertext,payload_auth_tag
  FROM clinical.f012_evidence_snapshots WHERE id=%L', :'f_foreign_patient', :'f_snapshot'), '23514'));
SELECT pg_temp.t023_check('mechanism-complete-needs-current-source-envelope', pg_temp.t023_expect(format(
  'INSERT INTO clinical.f012_evidence_snapshots(
    patient_id,prescription_revision_id,source_set_digest,captured_at,technical_level,
    payload_contract_id,payload_key_ref,payload_nonce,payload_ciphertext,payload_auth_tag
  ) SELECT patient_id,prescription_revision_id,source_set_digest,captured_at,''T2'',
    payload_contract_id,payload_key_ref,payload_nonce,payload_ciphertext,payload_auth_tag
  FROM clinical.f012_evidence_snapshots WHERE id=%L', :'f_snapshot'), '23514'));

SELECT pg_temp.t023_check('duplicate-null-source-identity', pg_temp.t023_expect(format(
  'INSERT INTO clinical.f012_evidence_members(snapshot_id,source_kind,projection_scope,source_state,
    captured_at,completeness,freshness,required)
   SELECT snapshot_id,source_kind,projection_scope,source_state,captured_at,completeness,freshness,required
   FROM clinical.f012_evidence_members WHERE snapshot_id=%L', :'f_snapshot'), '23505'));

SELECT pg_temp.t023_check('incomplete-check-cannot-create-issue', pg_temp.t023_expect(format(
  'INSERT INTO clinical.detected_issues(prescription_id,prescription_revision_id,item_id,safety_check_id,
   category,issue_status,source_version,evidence_digest,mechanism_context,mechanism_approval_ref)
   VALUES (%L,%L,%L,%L,''warning'',''open'',''1'',decode(repeat(''aa'',32),''hex''),''W-M'',''synthetic'')',
  :'f_draft', :'f_revision', :'f_item', :'f_safety_check'), '23514'));

BEGIN;
SET SESSION AUTHORIZATION shifaa_api;
SELECT set_config('shifaa.person_id', :'f_actor', true),
       set_config('shifaa.principal', :'f_principal', true),
       set_config('shifaa.session_id', :'f_session', true),
       set_config('shifaa.actor_role', 'CLN', true),
       set_config('shifaa.aal', '2', true),
       set_config('shifaa.purposes', 'care', true),
       set_config('shifaa.facility_id', :'f_facility', true),
       set_config('shifaa.case_id', :'f_draft', true),
       set_config('shifaa.action', 'getPrescription', true);
SELECT pg_temp.t023_check('no-admission-no-root', count(*) = 0) FROM clinical.prescriptions;
SELECT platform.f012_lock_admission_v1(:'f_deployment', :'f_epoch', false);
SELECT pg_temp.t023_check('current-context-only-root', count(*) = 1 AND bool_and(id = :'f_draft'))
FROM clinical.prescriptions;
SELECT pg_temp.t023_check('current-context-only-revision', count(*) = 1 AND bool_and(id = :'f_revision'))
FROM clinical.prescription_revisions;
SELECT pg_temp.t023_check('current-context-protected-item', count(*) = 1 AND bool_and(item_id = :'f_item'))
FROM clinical.prescription_items;
SELECT pg_temp.t023_check('current-context-protected-snapshot', count(*) = 1 AND bool_and(id = :'f_snapshot'))
FROM clinical.f012_evidence_snapshots;
SELECT pg_temp.t023_check('current-context-bound-check', count(*) = 1 AND bool_and(id = :'f_safety_check'))
FROM clinical.prescription_safety_checks;
SELECT pg_temp.t023_check('api-direct-signed-update-denied', pg_temp.t023_expect(
  'UPDATE clinical.prescriptions SET status=''cancelled''', '42501'));
SELECT pg_temp.t023_check('api-direct-signed-delete-denied', pg_temp.t023_expect(
  'DELETE FROM clinical.prescriptions', '42501'));
SELECT pg_temp.t023_check('api-fabricated-member-denied', pg_temp.t023_expect(
  'INSERT INTO clinical.f012_evidence_members DEFAULT VALUES', '42501'));
SELECT pg_temp.t023_check('api-fabricated-check-denied', pg_temp.t023_expect(
  'INSERT INTO clinical.prescription_safety_checks DEFAULT VALUES', '42501'));
SELECT pg_temp.t023_check('api-fabricated-artifact-denied', pg_temp.t023_expect(
  'INSERT INTO clinical.detected_issues DEFAULT VALUES', '42501'));
SELECT set_config('shifaa.facility_id', :'f_foreign_facility', true);
SELECT pg_temp.t023_check('foreign-facility-no-child', count(*) = 0) FROM clinical.prescription_items;
SELECT set_config('shifaa.facility_id', :'f_facility', true), set_config('shifaa.aal', '1', true);
SELECT pg_temp.t023_check('incorrect-aal-no-root', count(*) = 0) FROM clinical.prescriptions;
SELECT set_config('shifaa.aal', '2', true), set_config('shifaa.purposes', 'review', true);
SELECT pg_temp.t023_check('incorrect-purpose-no-root', count(*) = 0) FROM clinical.prescriptions;
SELECT set_config('shifaa.purposes', 'care', true),
       set_config('shifaa.principal', gen_random_uuid()::text, true);
SELECT pg_temp.t023_check('substituted-account-no-root', count(*) = 0) FROM clinical.prescriptions;
RESET SESSION AUTHORIZATION;
ROLLBACK;

BEGIN;
SET SESSION AUTHORIZATION authenticated;
SELECT set_config('shifaa.person_id', :'f_actor', true),
       set_config('shifaa.principal', :'f_principal', true),
       set_config('shifaa.session_id', :'f_session', true),
       set_config('shifaa.actor_role', 'CLN', true),
       set_config('shifaa.aal', '2', true),
       set_config('shifaa.purposes', 'care', true),
       set_config('shifaa.facility_id', :'f_facility', true),
       set_config('shifaa.case_id', :'f_draft', true),
       set_config('shifaa.action', 'getPrescription', true);
SELECT pg_temp.t023_check('client-context-does-not-read', pg_temp.t023_expect(
  'SELECT * FROM clinical.prescription_revisions', '42501'));
SELECT pg_temp.t023_check('client-context-does-not-write', pg_temp.t023_expect(
  'INSERT INTO clinical.f012_evidence_snapshots DEFAULT VALUES', '42501'));
SELECT pg_temp.t023_check('client-cannot-execute-scope-helper', pg_temp.t023_expect(format(
  'SELECT clinical.f012_prescription_visible_v1(%L,%L,%L,%L)',
  :'f_draft', :'f_encounter', :'f_facility', :'f_actor'), '42501'));
RESET SESSION AUTHORIZATION;
ROLLBACK;

SELECT 'T023_COMPLETE';
