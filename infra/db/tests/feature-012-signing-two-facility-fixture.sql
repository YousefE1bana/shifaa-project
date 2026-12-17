\set ON_ERROR_STOP on

-- T044 fixture candidate. This script provisions only the second synthetic
-- care context and both site-local designations in the disposable runner.
-- No clinical outcomes or signed rows are seeded.
BEGIN;
SELECT true AS t044_exact_disposable_binding FROM pg_control_system()
WHERE current_user = 'supabase_admin' AND system_identifier::text = :'f_system'
  AND EXISTS (SELECT FROM platform.f012_source_admission
    WHERE (deployment_id, admission_epoch) = (:'f_deployment'::uuid, :'f_epoch'::uuid))
  AND (SELECT count(DISTINCT person.user_id) FROM identity.people person
    JOIN auth.users native ON native.id = person.user_id
    WHERE person.id IN ('f0110000-0000-4000-8000-000000000002', 'f0110000-0000-4000-8000-000000000003',
                        'f0110000-0000-4000-8000-000000000005', 'f0110000-0000-4000-8000-000000000006')) = 4
\gset

\set patient f0110000-0000-4000-8000-000000000004
\set prescriber f0110000-0000-4000-8000-000000000005
\set reviewer f0110000-0000-4000-8000-000000000006
\set managed_patient f0124400-0000-4000-8100-000000000002
\set facility f0124400-0000-4000-8200-000000000002
\set encounter f0124400-0000-4000-8400-000000000002
\set prescriber_license f0124400-0000-4000-8300-000000000005
\set reviewer_license f0124400-0000-4000-8300-000000000006
\set schedule f0124400-0000-4000-8600-000000000001
\set appointment f0124400-0000-4000-8600-000000000002
\set facility_evidence f0124400-0000-4000-8700-000000000002
\set roster f0124400-0000-4000-8800-000000000002

INSERT INTO identity.patients(id, person_id, medical_record_number, record_status)
VALUES (:'managed_patient', :'patient', 'T044-SYNTHETIC-SITE-B', 'active');
INSERT INTO identity.facilities(id, facility_type, name_ar, name_en, facility_status, governorate_code,
  city, district, address_line, created_by_person_id)
VALUES (:'facility', 'clinic', 'عيادة اختبار اصطناعية', 'T044 synthetic clinic B', 'active',
  'C', 'Cairo', 'Test', 'Synthetic only', :'prescriber');
INSERT INTO identity.private_evidence_objects(id, bucket_code, object_key, owner_person_id, facility_id,
  sha256, mime_type, size_bytes, scan_status, released_at)
VALUES (:'facility_evidence', 'facility-license-evidence', :'facility_evidence', :'prescriber',
  :'facility', repeat('b', 64), 'application/pdf', 1, 'released', clock_timestamp());
INSERT INTO identity.facility_licenses(facility_id, license_type, number_ciphertext, number_hash, issuer,
  expires_on, licensed_activities, status, evidence_object_id, reviewed_by_person_id, reviewed_at)
VALUES (:'facility', 'synthetic-clinic', decode('aa', 'hex'), decode(repeat('f', 64), 'hex'),
  'Synthetic authority only', '2099-12-31', ARRAY['consultation'], 'verified', :'facility_evidence',
  'f0110000-0000-4000-8000-000000000008', clock_timestamp());
INSERT INTO identity.professional_licenses(id, person_id, profession, number_ciphertext, number_hash,
  issuer, expires_on, status)
VALUES
  (:'prescriber_license', :'prescriber', 'doctor', decode(repeat('aa', 16), 'hex'),
    decode(repeat('5', 64), 'hex'), 'Synthetic authority only', '2099-12-31', 'verified'),
  (:'reviewer_license', :'reviewer', 'pharmacist', decode(repeat('aa', 16), 'hex'),
    decode(repeat('6', 64), 'hex'), 'Synthetic authority only', '2099-12-31', 'verified');
INSERT INTO identity.facility_memberships(facility_id, person_id, role_code, employment_license_id,
  valid_from, membership_status, created_by_person_id)
VALUES (:'facility', :'prescriber', 'doctor', :'prescriber_license', '2020-01-01', 'active', :'prescriber');

-- Use the same admitted scheduling/encounter setup form as sealed F011 K06.
INSERT INTO clinical.schedules(id, facility_id, doctor_person_id, timezone_name, valid_from, valid_to,
  slot_duration_minutes, fee_minor_units, currency_code, created_by_person_id, updated_by_person_id)
VALUES (:'schedule', :'facility', :'prescriber', 'Africa/Cairo', '2026-10-06', '2026-10-06',
  30, 0, 'EGP', :'prescriber', :'prescriber');
INSERT INTO clinical.appointments(id, patient_person_id, facility_id, doctor_person_id, schedule_id, starts_at,
  ends_at, timezone_name, civil_date, local_start, fee_minor_units, currency_code, status,
  created_by_person_id, updated_by_person_id)
VALUES (:'appointment', :'patient', :'facility', :'prescriber', :'schedule', '2026-10-06T10:00:00Z',
  '2026-10-06T10:30:00Z', 'Africa/Cairo', '2026-10-06', '13:00', 0, 'EGP', 'confirmed',
  :'prescriber', :'prescriber');
SELECT set_config('shifaa.clinic_internal_transition', 'allowed', true);
UPDATE clinical.appointments SET status = 'checked_in' WHERE id = :'appointment';
SELECT set_config('shifaa.clinic_internal_transition', 'f010_create_encounter', true);
UPDATE clinical.appointments SET status = 'in_consultation' WHERE id = :'appointment';
INSERT INTO clinical.encounters(id, patient_person_id, facility_id, responsible_clinician_id,
  encounter_type, status, started_at, appointment_id)
VALUES (:'encounter', :'patient', :'facility', :'prescriber', 'consultation', 'open',
  '2026-10-06T10:00:00Z', :'appointment');
INSERT INTO clinical.encounter_participants(encounter_id, person_id, role_code, started_at)
VALUES (:'encounter', :'prescriber', 'responsible_clinician', '2026-10-06T10:00:00Z');

-- Same active deployment and epoch. The two subject-scoped generations are
-- independent; the existing approved mechanism content remains shared.
INSERT INTO clinical.safety_source_generations
  (deployment_id, admission_epoch, producer_key, scope_key, contract_version, generation)
VALUES
  (:'f_deployment', :'f_epoch', 'f011_allergy', :'managed_patient', '1', 1),
  (:'f_deployment', :'f_epoch', 'f012_prescribed_statements', :'patient', '1', 1);
SELECT platform.f012_roster_writer_v1(:'f_deployment', :'f_epoch', NULL) AS t044_roster_generation
\gset
INSERT INTO clinical.f012_reviewer_roster_versions
  (id, deployment_id, admission_epoch, revision, manifest_digest, approved_by_ref)
VALUES (:'roster', :'f_deployment', :'f_epoch', 2, repeat('b', 64), 'f0110000-0000-4000-8000-000000000008');
INSERT INTO clinical.f012_reviewer_designations
  (roster_version_id, person_id, user_id, facility_id, lane, designation_version, valid_from, valid_until)
SELECT :'roster', person.id, person.user_id,
  CASE WHEN person.id = :'reviewer'::uuid THEN :'facility'::uuid
       ELSE 'f0110000-0000-4000-8200-000000000001'::uuid END,
  'pharmacist', 1, date_trunc('milliseconds', statement_timestamp()) - interval '1 minute',
  date_trunc('milliseconds', statement_timestamp()) + interval '10 minutes'
FROM identity.people person
WHERE person.id IN ('f0110000-0000-4000-8000-000000000003', :'reviewer');
SELECT platform.f012_roster_writer_v1(:'f_deployment', :'f_epoch', :'t044_roster_generation');

SELECT true AS t044_no_cross_site_grants
WHERE NOT EXISTS (SELECT FROM identity.facility_memberships
    WHERE (facility_id = :'facility' AND person_id IN
      ('f0110000-0000-4000-8000-000000000002', 'f0110000-0000-4000-8000-000000000003'))
      OR (facility_id = 'f0110000-0000-4000-8200-000000000001' AND person_id IN (:'prescriber', :'reviewer')))
  AND (SELECT count(*) FROM clinical.f012_reviewer_designations WHERE roster_version_id = :'roster') = 2
  AND NOT EXISTS (SELECT FROM clinical.prescriptions
    WHERE facility_id IN ('f0110000-0000-4000-8200-000000000001', :'facility'))
\gset
COMMIT;
SELECT 'T044_SYNTHETIC_TWO_FACILITY_SETUP';
