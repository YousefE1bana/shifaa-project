\set ON_ERROR_STOP on

-- Run through the admitted disposable native harness after the coordinator
-- has committed synthetic receipts. This file never accepts an external DB.
CREATE FUNCTION pg_temp.t020_check(label text, ok boolean)
RETURNS text LANGUAGE sql AS $$
  SELECT 'T020|' || label || '|' || CASE WHEN ok IS TRUE THEN 'pass' ELSE 'fail' END;
$$;

CREATE FUNCTION pg_temp.t020_denied(statement text)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE statement;
  RETURN false;
EXCEPTION WHEN insufficient_privilege THEN
  RETURN true;
END;
$$;

SELECT receipt.id AS receipt, receipt.principal_hash, person.id AS person,
       person.user_id AS subject, native.instance_id AS instance, session.id AS session
FROM platform.idempotency_records receipt
JOIN f012_admission.coordinator_effects effect ON effect.id = receipt.resource_id
JOIN identity.people person ON person.id = effect.person
JOIN auth.users native ON native.id = person.user_id
JOIN auth.sessions session ON session.user_id = native.id
WHERE receipt.resource_type = 'f012-canonical-receipt' AND receipt.state = 'completed'
  AND receipt.response_body ? 'ciphertext' AND session.aal = 'aal2'
ORDER BY receipt.id, session.id LIMIT 1
\gset fixture_

SELECT deployment_id AS deployment, admission_epoch AS epoch
FROM platform.f012_source_admission
WHERE deployment_id = '01000000-0000-4000-8000-000000000001'
\gset fixture_

SELECT person AS attending FROM f012_admission.coordinator_authority
WHERE person <> :'fixture_person'::uuid ORDER BY person LIMIT 1
\gset fixture_
SELECT gen_random_uuid() AS facility, gen_random_uuid() AS foreign_facility,
       gen_random_uuid() AS roster, gen_random_uuid() AS case_id, gen_random_uuid() AS shared_record,
       gen_random_uuid() AS foreign_deployment, gen_random_uuid() AS foreign_epoch
\gset fixture_

BEGIN;
INSERT INTO identity.facilities (
  id, facility_type, name_ar, name_en, facility_status, governorate_code,
  city, district, address_line, created_by_person_id
)
VALUES
  (:'fixture_facility', 'clinic', 'عيادة اختبار', 'Synthetic T020 clinic',
   'active', 'C', 'Cairo', 'Test', 'Synthetic address', :'fixture_person'),
  (:'fixture_foreign_facility', 'clinic', 'عيادة اختبار', 'Foreign synthetic T020 clinic',
   'active', 'C', 'Cairo', 'Test', 'Synthetic address', :'fixture_person');

UPDATE identity.people SET profile_status = 'active' WHERE id = :'fixture_person';
INSERT INTO platform.idempotency_records (
  id, principal_type, principal_hash, method, route_template, key_hash, request_hash,
  state, expires_at
)
VALUES (:'fixture_shared_record', 'sha256-v1', :'fixture_principal_hash', 'POST',
        '/synthetic-ordinary-idempotency', repeat('d',64), repeat('e',64),
        'processing', statement_timestamp() + interval '1 day');

SELECT platform.f012_roster_writer_v1(:'fixture_deployment', :'fixture_epoch') AS generation
\gset
INSERT INTO clinical.f012_reviewer_roster_versions (
  id, deployment_id, admission_epoch, revision, manifest_digest, approved_by_ref
)
VALUES (:'fixture_roster', :'fixture_deployment', :'fixture_epoch', 1,
        repeat('a', 64), :'fixture_attending');
INSERT INTO clinical.f012_reviewer_designations (
  roster_version_id, person_id, user_id, facility_id, lane,
  designation_version, valid_from, valid_until
)
VALUES (:'fixture_roster', :'fixture_person', :'fixture_subject', :'fixture_facility',
        'second_physician', 1, statement_timestamp() - interval '1 day',
        statement_timestamp() + interval '1 day');
SELECT platform.f012_roster_writer_v1(:'fixture_deployment', :'fixture_epoch', :'generation');
COMMIT;

BEGIN;
SELECT pg_temp.t020_check('forced-rls-' || relname,
  relrowsecurity AND relforcerowsecurity)
FROM pg_class
WHERE oid IN (
  'platform.f012_source_admission'::regclass, 'clinical.safety_source_generations'::regclass,
  'clinical.f012_reviewer_roster_versions'::regclass, 'clinical.f012_reviewer_designations'::regclass,
  'platform.idempotency_records'::regclass, 'identity.people'::regclass
)
ORDER BY relname;

SELECT pg_temp.t020_check('role-' || rolname,
  NOT rolsuper AND NOT rolbypassrls AND
  NOT EXISTS (
    SELECT FROM pg_class WHERE oid IN (
      'platform.f012_source_admission'::regclass, 'clinical.safety_source_generations'::regclass,
      'clinical.f012_reviewer_roster_versions'::regclass,
      'clinical.f012_reviewer_designations'::regclass,
      'platform.idempotency_records'::regclass, 'auth.users'::regclass, 'auth.sessions'::regclass
    ) AND pg_has_role(r.oid, relowner, 'MEMBER')
  ))
FROM pg_roles r
WHERE rolname IN (
  'shifaa_api', 'shifaa_worker', 'anon', 'authenticated',
  'shifaa_f012_native_executor', 'shifaa_f012_fence_executor', 'shifaa_f011_executor'
)
ORDER BY rolname;

SELECT pg_temp.t020_check('non-login-executors', count(*) = 3 AND bool_and(NOT rolcanlogin))
FROM pg_roles WHERE rolname IN (
  'shifaa_f012_native_executor', 'shifaa_f012_fence_executor', 'shifaa_f011_executor'
);

SELECT pg_temp.t020_check('no-cross-executor-membership',
  NOT pg_has_role('shifaa_api', 'shifaa_f012_native_executor', 'MEMBER')
  AND NOT pg_has_role('shifaa_api', 'shifaa_f012_fence_executor', 'MEMBER')
  AND NOT pg_has_role('shifaa_f011_executor', 'shifaa_f012_native_executor', 'MEMBER')
  AND NOT pg_has_role('shifaa_f011_executor', 'shifaa_f012_fence_executor', 'MEMBER'));

SELECT pg_temp.t020_check('restricted-execute-' || role.rolname,
  NOT has_function_privilege(role.oid,
    'platform.f012_lock_admission_v1(uuid,uuid,boolean)', 'EXECUTE')
  AND NOT has_function_privilege(role.oid,
    'clinical.f012_roster_eligible_v1(uuid,uuid,uuid,uuid,uuid,text,uuid,uuid,timestamptz)', 'EXECUTE')
  AND NOT has_function_privilege(role.oid,
    'platform.f012_retain_native_authority_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,bigint,bigint,text,text,uuid,text,uuid)', 'EXECUTE')
  AND NOT has_function_privilege(role.oid,
    'platform.f012_roster_writer_v1(uuid,uuid,bigint)', 'EXECUTE'))
FROM pg_roles AS role
WHERE role.rolname IN ('shifaa_worker', 'anon', 'authenticated', 'service_role', 'shifaa_f011_executor')
ORDER BY role.rolname;

SELECT pg_temp.t020_check('auth-tables-no-online-direct-grants',
  NOT EXISTS (
    SELECT FROM pg_roles role CROSS JOIN (VALUES ('auth.users'::regclass), ('auth.sessions'::regclass)) AS rel(id)
    WHERE role.rolname IN ('shifaa_api', 'shifaa_worker', 'shifaa_f011_executor')
      AND (has_any_column_privilege(role.oid, rel.id, 'SELECT,INSERT,UPDATE')
        OR has_table_privilege(role.oid, rel.id, 'DELETE,TRUNCATE'))
  ));

SELECT pg_temp.t020_check('native-lock-column-only',
  has_column_privilege('shifaa_f012_native_executor', 'auth.users', 'id', 'UPDATE')
  AND has_column_privilege('shifaa_f012_native_executor', 'auth.sessions', 'id', 'UPDATE')
  AND NOT has_column_privilege('shifaa_f012_native_executor', 'auth.users', 'encrypted_password', 'SELECT')
  AND NOT has_column_privilege('shifaa_f012_native_executor', 'auth.sessions', 'not_after', 'UPDATE'));

SELECT pg_temp.t020_check('owner-no-online-admission',
  pg_temp.t020_denied(format('SELECT platform.f012_lock_admission_v1(%L,%L,false)',
    :'fixture_deployment', :'fixture_epoch')));
ROLLBACK;

-- Give an unrelated disposable role table permissions to make row-level
-- denial observable independently of ordinary relation and schema grants.
BEGIN;
CREATE ROLE f012_foundation_rls_probe NOLOGIN NOSUPERUSER NOINHERIT NOBYPASSRLS;
GRANT USAGE ON SCHEMA platform, clinical TO f012_foundation_rls_probe;
GRANT SELECT, INSERT, UPDATE ON platform.f012_source_admission,
  clinical.safety_source_generations, clinical.f012_reviewer_roster_versions,
  clinical.f012_reviewer_designations, platform.idempotency_records TO f012_foundation_rls_probe;
SET SESSION AUTHORIZATION f012_foundation_rls_probe;
SELECT set_config('shifaa.principal_hash', :'fixture_principal_hash', true),
       set_config('shifaa.person_id', :'fixture_person', true),
       set_config('shifaa.principal', :'fixture_subject', true),
       set_config('request.jwt.claims', '{"role":"shifaa_api","aal":"aal2"}', true)
\g /dev/null
SELECT pg_temp.t020_check('probe-is-non-owner',
  session_user = 'f012_foundation_rls_probe' AND current_user = session_user
  AND NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user));
SELECT pg_temp.t020_check('forged-claims-admission-hidden', count(*) = 0)
FROM platform.f012_source_admission;
SELECT pg_temp.t020_check('forged-claims-generation-hidden', count(*) = 0)
FROM clinical.safety_source_generations;
SELECT pg_temp.t020_check('forged-claims-roster-hidden', count(*) = 0)
FROM clinical.f012_reviewer_roster_versions;
SELECT pg_temp.t020_check('forged-claims-designation-hidden', count(*) = 0)
FROM clinical.f012_reviewer_designations;
SELECT pg_temp.t020_check('forged-claims-receipt-hidden', count(*) = 0)
FROM platform.idempotency_records WHERE id = :'fixture_receipt';
WITH changed AS (
  UPDATE clinical.safety_source_generations SET generation = generation + 1 RETURNING 1
)
SELECT pg_temp.t020_check('forged-claims-generation-write-filtered', count(*) = 0) FROM changed;
SELECT pg_temp.t020_check('forged-claims-admission-insert-denied',
  pg_temp.t020_denied(format('INSERT INTO platform.f012_source_admission VALUES (%L,%L)',
    gen_random_uuid(), gen_random_uuid())));
ROLLBACK;
RESET SESSION AUTHORIZATION;

-- The actual online role must see only the protected receipt for its server
-- context. Real direct client roles fail even when supplied those same settings.
BEGIN;
SET SESSION AUTHORIZATION shifaa_api;
SELECT pg_temp.t020_check('api-is-non-owner', session_user = 'shifaa_api' AND current_user = session_user);
SELECT pg_temp.t020_check('api-foreign-admission-denied',
  pg_temp.t020_denied(format('SELECT platform.f012_lock_admission_v1(%L,%L,false)',
    :'fixture_foreign_deployment', :'fixture_foreign_epoch')));
SELECT platform.f012_lock_admission_v1(:'fixture_deployment', :'fixture_epoch', false);
SELECT set_config('shifaa.person_id', :'fixture_person', true),
       set_config('shifaa.principal', :'fixture_subject', true),
       set_config('shifaa.facility_id', :'fixture_facility', true),
       set_config('shifaa.principal_hash', :'fixture_principal_hash', true)
\g /dev/null
SELECT pg_temp.t020_check('api-admitted-generation',
  clinical.f012_read_generation_v1(:'fixture_deployment', :'fixture_epoch',
    'f012_reviewer_roster', 'deployment', '1', false) = 2);
SELECT pg_temp.t020_check('api-cross-scope-generation-denied',
  pg_temp.t020_denied(format('SELECT clinical.f012_read_generation_v1(%L,%L,%L,%L,%L,false)',
    :'fixture_foreign_deployment', :'fixture_foreign_epoch', 'f012_reviewer_roster', 'deployment', '1')));
SELECT pg_temp.t020_check('api-authorized-designation',
  count(*) = 1 AND min(roster_revision) = 1 AND min(designation_version) = 1)
FROM clinical.f012_roster_eligible_v1(:'fixture_deployment', :'fixture_epoch', :'fixture_person',
  :'fixture_subject', :'fixture_facility', 'second_physician', :'fixture_attending', NULL, statement_timestamp());
SELECT pg_temp.t020_check('api-foreign-facility-designation-hidden', count(*) = 0)
FROM clinical.f012_roster_eligible_v1(:'fixture_deployment', :'fixture_epoch', :'fixture_person',
  :'fixture_subject', :'fixture_foreign_facility', 'second_physician', :'fixture_attending', NULL, statement_timestamp());
SELECT pg_temp.t020_check('api-wrong-lane-designation-hidden', count(*) = 0)
FROM clinical.f012_roster_eligible_v1(:'fixture_deployment', :'fixture_epoch', :'fixture_person',
  :'fixture_subject', :'fixture_facility', 'pharmacist', :'fixture_attending', NULL, statement_timestamp());
SELECT pg_temp.t020_check('api-direct-roster-read-denied',
  pg_temp.t020_denied('SELECT 1 FROM clinical.f012_reviewer_roster_versions'));
SELECT pg_temp.t020_check('api-direct-designation-write-denied',
  pg_temp.t020_denied('UPDATE clinical.f012_reviewer_designations SET revoked_at=clock_timestamp()'));
SELECT pg_temp.t020_check('api-same-scope-protected-receipt', count(*) = 1
  AND bool_and(response_body ? 'ciphertext' AND response_body ? 'authTag'))
FROM platform.idempotency_records WHERE id = :'fixture_receipt';
SELECT set_config('shifaa.principal_hash', repeat('b', 64), true) \g /dev/null
SELECT pg_temp.t020_check('api-other-scope-protected-receipt-hidden', count(*) = 0)
FROM platform.idempotency_records WHERE id = :'fixture_receipt';

SELECT set_config('shifaa.session_id', :'fixture_session', true),
       set_config('shifaa.aal', '2', true),
       set_config('shifaa.action', 'syntheticMutation', true),
       set_config('shifaa.actor_role', 'CLN', true),
       set_config('shifaa.case_id', :'fixture_case_id', true),
       set_config('shifaa.purposes', 'treatment', true)
\g /dev/null
SELECT extract(epoch FROM clock_timestamp())::bigint AS now \gset
SELECT platform.f012_retain_native_authority_v1(:'fixture_deployment', :'fixture_epoch',
  :'fixture_instance', :'fixture_subject', :'fixture_session', :'fixture_person', 2,
  :'now'::bigint + 240, :'now'::bigint - 1, 'workforce_sensitive',
  'syntheticMutation', :'fixture_facility', 'treatment', :'fixture_case_id');
SELECT pg_temp.t020_check('api-native-matched', true);
SELECT pg_temp.t020_check('api-forged-native-context-denied',
  pg_temp.t020_denied(format(
    'SELECT platform.f012_retain_native_authority_v1(%L,%L,%L,%L,%L,%L,2,%L,%L,%L,%L,%L,%L,%L)',
    :'fixture_deployment', :'fixture_epoch', :'fixture_instance', :'fixture_subject',
    gen_random_uuid(), :'fixture_person', :'now'::bigint + 240, :'now'::bigint - 1,
    'workforce_sensitive', 'syntheticMutation', :'fixture_facility', 'treatment', :'fixture_case_id')));
SELECT pg_temp.t020_check('api-direct-native-session-read-denied',
  pg_temp.t020_denied('SELECT id FROM auth.sessions'));
ROLLBACK;
RESET SESSION AUTHORIZATION;

BEGIN;
SET SESSION AUTHORIZATION authenticated;
SELECT set_config('shifaa.person_id', :'fixture_person', true),
       set_config('shifaa.principal', :'fixture_subject', true),
       set_config('shifaa.facility_id', :'fixture_facility', true),
       set_config('shifaa.session_id', :'fixture_session', true),
       set_config('shifaa.principal_hash', :'fixture_principal_hash', true)
\g /dev/null
SELECT pg_temp.t020_check('authenticated-forged-context-no-admission',
  pg_temp.t020_denied(format('SELECT platform.f012_lock_admission_v1(%L,%L,false)',
    :'fixture_deployment', :'fixture_epoch')));
SELECT pg_temp.t020_check('authenticated-forged-context-no-roster',
  pg_temp.t020_denied('SELECT 1 FROM clinical.f012_reviewer_designations'));
SELECT pg_temp.t020_check('authenticated-forged-context-no-receipt',
  pg_temp.t020_denied('SELECT response_body FROM platform.idempotency_records'));
ROLLBACK;
RESET SESSION AUTHORIZATION;

BEGIN;
SET SESSION AUTHORIZATION shifaa_worker;
SELECT set_config('shifaa.principal_hash', :'fixture_principal_hash', true) \g /dev/null
SELECT pg_temp.t020_check('worker-no-roster',
  pg_temp.t020_denied('SELECT 1 FROM clinical.f012_reviewer_designations'));
SELECT pg_temp.t020_check('worker-no-receipt',
  pg_temp.t020_denied('SELECT response_body FROM platform.idempotency_records'));
ROLLBACK;
RESET SESSION AUTHORIZATION;

BEGIN;
SET SESSION AUTHORIZATION shifaa_f011_executor;
SELECT set_config('shifaa.person_id', :'fixture_person', true) \g /dev/null
SELECT pg_temp.t020_check('f011-same-person-ordinary-record-visible', count(*) = 1)
FROM platform.idempotency_records WHERE id = :'fixture_shared_record';
WITH changed AS (
  UPDATE platform.idempotency_records SET updated_at = statement_timestamp()
  WHERE id = :'fixture_shared_record' RETURNING 1
)
SELECT pg_temp.t020_check('f011-same-person-ordinary-write-permitted', count(*) = 1) FROM changed;
SELECT pg_temp.t020_check('f011-cannot-relabel-ordinary-record-as-f012-receipt',
  pg_temp.t020_denied(format('UPDATE platform.idempotency_records SET resource_type=%L WHERE id=%L',
    'f012-canonical-receipt', :'fixture_shared_record')));
SELECT pg_temp.t020_check('f011-same-person-protected-receipt-hidden', count(*) = 0)
FROM platform.idempotency_records WHERE id = :'fixture_receipt';
WITH changed AS (
  UPDATE platform.idempotency_records SET response_body = response_body
  WHERE id = :'fixture_receipt' RETURNING 1
)
SELECT pg_temp.t020_check('f011-same-person-receipt-write-filtered', count(*) = 0) FROM changed;
ROLLBACK;
RESET SESSION AUTHORIZATION;
SELECT 'T020_COMPLETE';
