\set ON_ERROR_STOP on

-- Run only through the disposable T032/T034 schema harness. This checks the
-- installed SQL boundary. The fixture deliberately has no current producer
-- attestation and supplies no positive assigned-reviewer disclosure evidence.
CREATE FUNCTION pg_temp.t034_check(label text, ok boolean) RETURNS text
LANGUAGE sql AS $fn$
  SELECT 'T034|' || label || '|' || CASE WHEN ok IS TRUE THEN 'pass' ELSE 'fail' END;
$fn$;

CREATE FUNCTION pg_temp.t034_denied(statement text) RETURNS boolean
LANGUAGE plpgsql AS $fn$
BEGIN
  EXECUTE statement;
  RETURN false;
EXCEPTION WHEN insufficient_privilege THEN
  RETURN true;
END
$fn$;

SELECT gen_random_uuid() AS person, gen_random_uuid() AS account, gen_random_uuid() AS session,
       gen_random_uuid() AS instance, gen_random_uuid() AS facility, gen_random_uuid() AS request
\gset f_
SELECT deployment_id AS deployment, admission_epoch AS epoch FROM platform.f012_source_admission
\gset f_

SELECT pg_temp.t034_check('forced-rls-on-all-guarded-relations',
  count(*) = 13 AND bool_and(relrowsecurity AND relforcerowsecurity))
FROM pg_class WHERE oid IN (
  'clinical.override_requests'::regclass, 'clinical.override_review_lanes'::regclass,
  'clinical.override_review_assignments'::regclass, 'clinical.override_review_decisions'::regclass,
  'clinical.prescriptions'::regclass, 'clinical.encounters'::regclass,
  'identity.patients'::regclass, 'identity.continuity_cases'::regclass,
  'clinical.detected_issues'::regclass, 'clinical.prescription_safety_checks'::regclass,
  'clinical.f012_evidence_snapshots'::regclass, 'clinical.f012_reviewer_designations'::regclass,
  'clinical.f012_reviewer_roster_versions'::regclass
);

SELECT pg_temp.t034_check('executor-cannot-login-bypass-or-assume-ownership',
  NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls AND NOT rolcreaterole AND NOT rolinherit
  AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = role.oid OR roleid = role.oid)
  AND NOT EXISTS (SELECT FROM pg_class WHERE relowner = role.oid))
FROM pg_roles role WHERE rolname = 'shifaa_f012_review_executor';

SELECT pg_temp.t034_check('api-only-entry-and-fixed-executor',
  count(*) = 1 AND bool_and(prosecdef
  AND proowner = 'shifaa_f012_review_executor'::regrole
  AND 'search_path=""' = ANY(proconfig)
  AND has_function_privilege('shifaa_api', oid, 'EXECUTE')
  AND NOT has_function_privilege('shifaa_worker', oid, 'EXECUTE')
  AND NOT has_function_privilege('anon', oid, 'EXECUTE')
  AND NOT has_function_privilege('authenticated', oid, 'EXECUTE')
  AND NOT has_function_privilege('service_role', oid, 'EXECUTE')))
FROM pg_proc
WHERE pronamespace = 'clinical'::regnamespace AND proname = 'f012_s4_validate_case_v1';

SELECT pg_temp.t034_check('roster-continuity-proof-is-private-and-boolean',
  count(*) = 1 AND bool_and(prosecdef AND prorettype = 'boolean'::regtype
  AND 'search_path=""' = ANY(proconfig)
  AND NOT executor.rolcanlogin AND NOT executor.rolsuper AND NOT executor.rolbypassrls
  AND NOT EXISTS (SELECT FROM pg_class WHERE relowner = executor.oid AND oid IN (
    'clinical.f012_reviewer_designations'::regclass, 'clinical.f012_reviewer_roster_versions'::regclass))
  AND has_function_privilege('shifaa_f012_review_executor', routine.oid, 'EXECUTE')
  AND NOT has_function_privilege('shifaa_api', routine.oid, 'EXECUTE')
  AND NOT has_function_privilege('shifaa_worker', routine.oid, 'EXECUTE')
  AND NOT has_function_privilege('anon', routine.oid, 'EXECUTE')
  AND NOT has_function_privilege('authenticated', routine.oid, 'EXECUTE')
  AND NOT has_function_privilege('service_role', routine.oid, 'EXECUTE')))
FROM pg_proc routine JOIN pg_roles executor ON executor.oid = routine.proowner
WHERE routine.pronamespace = 'clinical'::regnamespace AND routine.proname = 'f012_s4_roster_continues_v1';

SELECT pg_temp.t034_check('returned-fields-are-status-and-opaque-binding',
  count(*) = 1 AND bool_and(proargnames[19:20] = ARRAY['status', 'binding']::text[]))
FROM pg_proc
WHERE pronamespace = 'clinical'::regnamespace AND proname = 'f012_s4_validate_case_v1';

SELECT pg_temp.t034_check('executor-cannot-open-protected-capture',
  NOT has_column_privilege('shifaa_f012_review_executor', 'clinical.f012_evidence_snapshots',
    'payload_ciphertext', 'SELECT')
  AND NOT has_column_privilege('shifaa_f012_review_executor', 'clinical.override_requests',
    'rationale_ciphertext', 'SELECT')
  AND NOT has_column_privilege('shifaa_f012_review_executor', 'clinical.override_review_decisions',
    'comment_ciphertext', 'SELECT')
  AND NOT has_any_column_privilege('shifaa_f012_review_executor', 'clinical.f012_evidence_members',
    'SELECT'));

SELECT pg_temp.t034_check('exact-current-authority-and-evidence-cutoff-is-expired',
  NOT clinical.f012_s4_before_cutoff_v1('2026-12-12T00:00:00Z', '2026-12-12T00:00:00Z')
  AND clinical.f012_s4_before_cutoff_v1('2026-12-11T23:59:59.999999Z', '2026-12-12T00:00:00Z'));
SELECT pg_temp.t034_check('executor-no-treating-source-privileges',
  NOT has_function_privilege('shifaa_f012_review_executor',
    'clinical.f012_f011_evidence_batch_v1(uuid,uuid,uuid,uuid,uuid,text,uuid)', 'EXECUTE')
  AND NOT has_any_column_privilege('shifaa_f012_review_executor', 'clinical.clinical_notes', 'SELECT')
  AND NOT has_any_column_privilege('shifaa_f012_review_executor', 'clinical.conditions', 'SELECT')
  AND NOT has_any_column_privilege('shifaa_f012_review_executor',
    'clinical.prescription_revisions', 'SELECT'));

SELECT pg_temp.t034_check('s4-executor-has-no-review-mutation-privileges',
  count(*) = 5 AND bool_and(
    NOT has_any_column_privilege('shifaa_f012_review_executor', oid, 'INSERT,UPDATE')
    AND NOT has_table_privilege('shifaa_f012_review_executor', oid, 'DELETE,TRUNCATE')))
FROM pg_class WHERE oid IN (
  'clinical.override_requests'::regclass, 'clinical.override_review_lanes'::regclass,
  'clinical.override_review_assignments'::regclass, 'clinical.override_review_decisions'::regclass,
  'clinical.warning_acknowledgements'::regclass
);

SELECT pg_temp.t034_check('protected-snapshot-fixture-exists', count(*) > 0)
FROM clinical.f012_evidence_snapshots;

BEGIN;
SET LOCAL SESSION AUTHORIZATION shifaa_api;
SELECT pg_temp.t034_check('independent-api-session-is-non-owner',
  session_user = 'shifaa_api' AND current_user = session_user
  AND NOT pg_has_role(current_user, 'shifaa_f012_review_executor', 'MEMBER'));
SELECT platform.f012_lock_admission_v1(:'f_deployment', :'f_epoch', false);

SELECT set_config('shifaa.person_id', :'f_person', true) AS person_context,
       set_config('shifaa.principal', :'f_account', true) AS account_context,
       set_config('shifaa.session_id', :'f_session', true) AS session_context,
       set_config('shifaa.actor_role', 'PHA', true) AS role_context,
       set_config('shifaa.aal', '2', true) AS aal_context,
       set_config('shifaa.facility_id', :'f_facility', true) AS facility_context,
       set_config('shifaa.case_id', :'f_request', true) AS case_context,
       set_config('shifaa.action', 'getOverrideReviewCases', true) AS action_context
\gset

CREATE FUNCTION pg_temp.t034_probe(purpose text, action text DEFAULT 'getOverrideReviewCases',
  facility uuid DEFAULT NULL, request uuid DEFAULT NULL, lane text DEFAULT 'pharmacist')
RETURNS boolean LANGUAGE sql AS $fn$
  SELECT count(*) = 1 AND bool_and(status = 'invalid' AND binding IS NULL)
  FROM clinical.f012_s4_validate_case_v1(
    nullif(current_setting('test.t034_deployment', true),'')::uuid,
    nullif(current_setting('test.t034_epoch', true),'')::uuid,
    nullif(current_setting('test.t034_instance', true),'')::uuid,
    current_setting('shifaa.principal')::uuid, current_setting('shifaa.session_id')::uuid,
    current_setting('shifaa.person_id')::uuid, floor(extract(epoch FROM clock_timestamp()))::bigint + 60,
    floor(extract(epoch FROM clock_timestamp()))::bigint,
    action, purpose, coalesce(facility, current_setting('shifaa.facility_id')::uuid),
    coalesce(request, current_setting('shifaa.case_id')::uuid), lane, NULL, 1, 1, NULL, repeat('a',64)
  );
$fn$;

SELECT set_config('test.t034_deployment', :'f_deployment', true) AS deployment_context,
       set_config('test.t034_epoch', :'f_epoch', true) AS epoch_context,
       set_config('test.t034_instance', :'f_instance', true) AS instance_context
\gset

SELECT pg_temp.t034_check('missing-purpose-is-denied', pg_temp.t034_probe(NULL));
SELECT pg_temp.t034_check('wrong-purpose-is-denied', pg_temp.t034_probe('review'));
SELECT set_config('shifaa.purposes', 'care,review', true) AS purposes_context
\gset
SELECT pg_temp.t034_check('multi-purpose-context-is-denied', pg_temp.t034_probe('care'));
SELECT set_config('shifaa.purposes', 'care', true) AS purposes_context
\gset

SELECT pg_temp.t034_check('care-cannot-admit-unrelated-operation',
  pg_temp.t034_probe('care', 'createPrescription'));
SELECT pg_temp.t034_check('wrong-lane-for-role-is-denied',
  pg_temp.t034_probe('care', lane => 'second_physician'));
SELECT pg_temp.t034_check('wrong-facility-context-is-denied',
  pg_temp.t034_probe('care', facility => gen_random_uuid()));
SELECT pg_temp.t034_check('wrong-case-context-is-denied',
  pg_temp.t034_probe('care', request => gen_random_uuid()));
SELECT pg_temp.t034_check('no-direct-case-browse',
  pg_temp.t034_denied('SELECT id FROM clinical.override_requests LIMIT 1'));
SELECT pg_temp.t034_check('no-direct-roster-continuity-probe',
  pg_temp.t034_denied('SELECT clinical.f012_s4_roster_continues_v1(NULL,NULL,NULL)'));
SELECT pg_temp.t034_check('no-direct-protected-snapshot-read',
  count(payload_ciphertext) = 0) FROM clinical.f012_evidence_snapshots;
SELECT set_config('shifaa.actor_role', 'CLN', true) AS role_context,
       set_config('shifaa.action', 'decideOverride', true) AS action_context
\gset
SELECT pg_temp.t034_check('review-decision-context-cannot-read-protected-snapshot',
  count(payload_ciphertext) = 0) FROM clinical.f012_evidence_snapshots;
SELECT pg_temp.t034_check('review-context-cannot-call-prescribing-evidence-path',
  pg_temp.t034_denied(format(
    'SELECT clinical.f012_f011_evidence_batch_v1(%L,%L,%L,%L,%L,%L,NULL)',
    :'f_deployment', :'f_epoch', gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
    'f011_allergy')));
ROLLBACK;

\echo T034_BOUNDARY_COMPLETE
