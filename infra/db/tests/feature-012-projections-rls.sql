\set ON_ERROR_STOP on
-- T054 / VP-2/0.2.0. For the admitted, disposable F012 harness ONLY.
-- The runner binds the database identity, two committed synthetic signs for
-- distinct subjects, a current treating clinician for the first case and
-- the inspected T055 release/withdrawal/grant relation identities. The second
-- sign is outside that request's case scope. T055 owns
-- physical names; missing bindings or relations are setup errors, not PASS.
-- No seeded signatures, policy changes, permanent objects or domain writes.
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

CREATE FUNCTION pg_temp.t054_require(label text, ok boolean) RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $test$
BEGIN
  IF ok IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'T054 assertion failed: %', label;
  END IF;
  RETURN 'T054|' || label || '|pass';
END
$test$;

-- These fixed reads run with the caller's effective privileges. A missing
-- table, invalid column, bad parameter, or unrelated SQL error must abort.
CREATE FUNCTION pg_temp.t054_hidden(surface text, ref uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $test$
BEGIN
  CASE surface
    WHEN 'control' THEN
      PERFORM 1 FROM clinical.projection_controls WHERE prescription_id = ref;
    WHEN 'statement' THEN
      PERFORM 1 FROM clinical.medication_statements WHERE id = ref;
    WHEN 'revision' THEN
      PERFORM 1 FROM clinical.prescription_revisions WHERE id = ref;
    WHEN 'signature' THEN
      PERFORM 1 FROM clinical.f012_prescription_signatures WHERE signed_revision_id = ref;
    ELSE RAISE EXCEPTION 'T054 unsupported surface';
  END CASE;
  RETURN NOT FOUND;
EXCEPTION WHEN insufficient_privilege THEN
  RETURN true;
END
$test$;

-- Existence and admission only. Owner visibility is never an authorized read.
SELECT pg_temp.t054_require('disposable-system-and-epoch',
  current_user = 'supabase_admin' AND system_identifier::text = :'f_system'
  AND EXISTS (SELECT FROM platform.f012_source_admission
    WHERE (deployment_id, admission_epoch) = (:'f_deployment'::uuid, :'f_epoch'::uuid)))
FROM pg_catalog.pg_control_system();

SELECT pg_temp.t054_require('two-distinct-subjects-with-exact-sign-P3-and-control-bindings',
  count(*) = 2 AND count(DISTINCT p.patient_id) = 2 AND count(DISTINCT p.id) = 2
  AND count(DISTINCT p.signed_revision_id) = 2 AND count(DISTINCT m.id) = 2
  AND bool_and(p.status = 'signed' AND m.source_id = 'F012-sign'
    AND m.medication_status = 'prescribed' AND c.version > 0)
  AND count(*) FILTER (WHERE p.id = :'f_prescription'::uuid AND p.facility_id = :'f_facility'::uuid
    AND p.prescriber_person_id = :'f_actor'::uuid AND p.prescriber_user_id = :'f_principal'::uuid
    AND c.version = :'f_expected_control_version'::integer AND c.version > 1) = 1)
FROM clinical.prescriptions p
JOIN clinical.f012_prescription_signatures s
  ON (s.prescription_id, s.signed_revision_id, s.patient_id) = (p.id, p.signed_revision_id, p.patient_id)
JOIN clinical.projection_controls c
  ON (c.deployment_id, c.prescription_id, c.signed_revision_id, c.patient_id)
   = (s.deployment_id, s.prescription_id, s.signed_revision_id, s.patient_id)
JOIN clinical.medication_statements m
  ON (m.deployment_id, m.prescription_id, m.signed_revision_id, m.patient_id)
   = (s.deployment_id, s.prescription_id, s.signed_revision_id, s.patient_id)
WHERE (s.deployment_id, s.admission_epoch) = (:'f_deployment'::uuid, :'f_epoch'::uuid)
  AND (p.id, p.signed_revision_id, m.id) IN (
    (:'f_prescription'::uuid, :'f_revision'::uuid, :'f_statement'::uuid),
    (:'f_other_prescription'::uuid, :'f_other_revision'::uuid, :'f_other_statement'::uuid)
  );

-- Resolve OIDs before switching roles: schema USAGE can itself be denied.
-- The driver must compare the three T055 names to its installed inventory.
-- They are catalog values only, never interpolated into executable SQL.
SELECT ARRAY[
    'clinical.prescriptions'::regclass::oid,
    'clinical.prescription_revisions'::regclass::oid,
    'clinical.prescription_items'::regclass::oid,
    'clinical.f012_prescription_signatures'::regclass::oid,
    'clinical.medication_statements'::regclass::oid,
    'clinical.projection_controls'::regclass::oid,
    :'f_release_table'::regclass::oid,
    :'f_withdrawal_table'::regclass::oid,
    :'f_grant_table'::regclass::oid
  ] AS t054_tables,
  ARRAY[:'f_release_table'::regclass::oid, :'f_withdrawal_table'::regclass::oid] AS t054_events,
  :'f_grant_table'::regclass::oid AS t054_grant
\gset

SELECT pg_temp.t054_require('all-nine-relations-present-and-forced-default-deny',
  count(*) = 9 AND bool_and(relkind IN ('r', 'p') AND relrowsecurity AND relforcerowsecurity))
FROM pg_catalog.pg_class WHERE oid = ANY(:'t054_tables'::oid[]);

SET SESSION AUTHORIZATION shifaa_api;
SELECT platform.f012_lock_admission_v1(:'f_deployment', :'f_epoch', false);
SELECT set_config('shifaa.person_id', :'f_actor', true) AS person,
       set_config('shifaa.principal', :'f_principal', true) AS principal,
       set_config('shifaa.session_id', :'f_session', true) AS session_id,
       set_config('shifaa.actor_role', 'CLN', true) AS actor_role,
       set_config('shifaa.aal', '2', true) AS aal,
       set_config('shifaa.purposes', 'care', true) AS purposes,
       set_config('shifaa.facility_id', :'f_facility', true) AS facility_id,
       set_config('shifaa.case_id', :'f_prescription', true) AS case_id,
       set_config('shifaa.action', 'getPrescription', true) AS action
\gset t054_context_

SELECT pg_temp.t054_require('api-role-non-owner-rls-active',
  current_user = 'shifaa_api' AND session_user = current_user
  AND count(*) = 9 AND bool_and(relowner <> current_user::regrole::oid AND row_security_active(oid)))
FROM pg_catalog.pg_class WHERE oid = ANY(:'t054_tables'::oid[]);

-- Positive control: a missing care context cannot make every negative pass.
-- This is C access, not the independently required P and M subject positives.
SELECT pg_temp.t054_require('care-context-reads-own-exact-signed-root', count(*) = 1)
FROM clinical.prescriptions
WHERE (id, signed_revision_id) = (:'f_prescription'::uuid, :'f_revision'::uuid);
-- With this same bound care case, the other root is hidden. For the other
-- relations a raw read may be filtered or denied by table privilege. Neither
-- result establishes the separate current-session wrong-subject P/M API case.
SELECT pg_temp.t054_require('care-context-out-of-case-root-not-visible', count(*) = 0)
FROM clinical.prescriptions WHERE id = :'f_other_prescription'::uuid;
SELECT pg_temp.t054_require('care-context-out-of-case-revision-not-readable',
  pg_temp.t054_hidden('revision', :'f_other_revision'::uuid));
SELECT pg_temp.t054_require('care-context-out-of-case-statement-not-readable',
  pg_temp.t054_hidden('statement', :'f_other_statement'::uuid));
SELECT pg_temp.t054_require('care-context-out-of-case-control-not-readable',
  pg_temp.t054_hidden('control', :'f_other_prescription'::uuid));
SELECT pg_temp.t054_require('care-context-out-of-case-signature-not-readable',
  pg_temp.t054_hidden('signature', :'f_other_revision'::uuid));

SELECT pg_temp.t054_require('api-cannot-administer-projection-grants',
  NOT has_any_column_privilege(current_user, :'t054_grant'::oid, 'INSERT,UPDATE')
  AND NOT has_table_privilege(current_user, :'t054_grant'::oid, 'DELETE,TRUNCATE'));
SELECT pg_temp.t054_require('api-cannot-rewrite-release-or-withdrawal-history',
  count(*) = 2 AND bool_and(NOT has_any_column_privilege(current_user, oid, 'UPDATE')
    AND NOT has_table_privilege(current_user, oid, 'DELETE,TRUNCATE')))
FROM pg_catalog.pg_class WHERE oid = ANY(:'t054_events'::oid[]);
SELECT pg_temp.t054_require('api-cannot-directly-rewrite-signed-P2-P3',
  count(*) = 5 AND bool_and(NOT has_any_column_privilege(current_user, oid, 'UPDATE')
    AND NOT has_table_privilege(current_user, oid, 'DELETE,TRUNCATE')))
FROM pg_catalog.pg_class WHERE oid IN (
  'clinical.prescriptions'::regclass, 'clinical.prescription_revisions'::regclass,
  'clinical.prescription_items'::regclass, 'clinical.f012_prescription_signatures'::regclass,
  'clinical.medication_statements'::regclass
);
RESET SESSION AUTHORIZATION;

SET SESSION AUTHORIZATION authenticated;
SELECT pg_temp.t054_require('client-role-non-owner-rls-active',
  current_user = 'authenticated' AND session_user = current_user
  AND count(*) = 9 AND bool_and(relowner <> current_user::regrole::oid AND row_security_active(oid)))
FROM pg_catalog.pg_class WHERE oid = ANY(:'t054_tables'::oid[]);
SELECT pg_temp.t054_require('client-has-no-raw-column-or-table-access',
  count(*) = 9 AND bool_and(NOT has_any_column_privilege(current_user, oid, 'SELECT,INSERT,UPDATE')
    AND NOT has_table_privilege(current_user, oid, 'DELETE,TRUNCATE')))
FROM pg_catalog.pg_class WHERE oid = ANY(:'t054_tables'::oid[]);
SELECT pg_temp.t054_require('client-cannot-read-raw-control',
  pg_temp.t054_hidden('control', :'f_prescription'::uuid));
SELECT pg_temp.t054_require('client-cannot-read-raw-P3',
  pg_temp.t054_hidden('statement', :'f_statement'::uuid));
SELECT pg_temp.t054_require('client-cannot-read-signed-revision',
  pg_temp.t054_hidden('revision', :'f_revision'::uuid));
SELECT pg_temp.t054_require('client-cannot-read-signer-identity',
  pg_temp.t054_hidden('signature', :'f_revision'::uuid));
RESET SESSION AUTHORIZATION;

ROLLBACK;
SELECT 'T054_COMPLETE';
