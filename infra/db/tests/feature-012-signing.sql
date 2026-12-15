\set ON_ERROR_STOP on

-- The disposable runner supplies this system, active admission, and records
-- from committed sign operations. No signed record is seeded by this script.
BEGIN;

CREATE FUNCTION pg_temp.t037_require(label text, passed boolean) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  IF passed IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'T037 assertion failed: %', label;
  END IF;
  RETURN 'T037|' || label || '|pass';
END;
$$;

CREATE FUNCTION pg_temp.t037_blocked(statement text) RETURNS boolean
LANGUAGE plpgsql AS $$
DECLARE affected bigint;
BEGIN
  EXECUTE statement;
  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected = 0;
EXCEPTION WHEN insufficient_privilege THEN
  RETURN true;
END;
$$;

CREATE FUNCTION pg_temp.t037_insert_denied(target regclass) RETURNS boolean
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('INSERT INTO %s DEFAULT VALUES', target);
  RETURN false;
EXCEPTION WHEN insufficient_privilege THEN
  RETURN true;
END;
$$;

SELECT pg_temp.t037_require('disposable-signed-fixture-is-admitted',
  current_user = 'supabase_admin'
  AND system_identifier::text = :'f_system'
  AND EXISTS (SELECT FROM platform.f012_source_admission
    WHERE (deployment_id, admission_epoch) = (:'f_deployment'::uuid, :'f_epoch'::uuid)))
FROM pg_control_system();

SELECT pg_temp.t037_require('signed-targets-exist-and-are-cross-facility',
  count(*) = 2 AND count(DISTINCT facility_id) = 2
    AND bool_and(status = 'signed' AND signed_revision_id IS NOT NULL)
    AND count(*) FILTER (WHERE (id, facility_id, prescriber_person_id, prescriber_user_id) =
      (:'f_prescription'::uuid, :'f_facility'::uuid, :'f_actor'::uuid, :'f_principal'::uuid)) = 1)
FROM clinical.prescriptions
WHERE id IN (:'f_prescription'::uuid, :'f_foreign_prescription'::uuid);

SELECT r.signed_revision_id AS signed_revision,
  foreign_root.signed_revision_id AS foreign_revision
FROM clinical.prescriptions r
CROSS JOIN clinical.prescriptions foreign_root
WHERE (r.id, foreign_root.id) = (:'f_prescription'::uuid, :'f_foreign_prescription'::uuid)
\gset f_

-- T038 supplies the exact P3 and projection-root relation identities after
-- those physical names are verified against the installed schema.
SELECT pg_temp.t037_require('signing-relations-use-forced-rls',
  count(*) = 6 AND bool_and(relrowsecurity AND relforcerowsecurity))
FROM pg_class
WHERE oid IN ('clinical.prescriptions'::regclass, 'clinical.prescription_revisions'::regclass,
  'clinical.prescription_items'::regclass, 'audit.signature_evidence'::regclass,
  :'f_statement_table'::regclass, :'f_control_table'::regclass);
SELECT format(
  'SELECT pg_temp.t037_require(''prescribed-statement-target-exists'', count(*) = 1) FROM %s WHERE id = %L',
  :'f_statement_table'::regclass, :'f_statement'::uuid)
\gexec

SET SESSION AUTHORIZATION shifaa_api;
SELECT platform.f012_lock_admission_v1(:'f_deployment', :'f_epoch', false);
SELECT set_config('shifaa.person_id', :'f_actor', true),
       set_config('shifaa.principal', :'f_principal', true),
       set_config('shifaa.session_id', :'f_session', true),
       set_config('shifaa.actor_role', 'CLN', true),
       set_config('shifaa.aal', '2', true),
       set_config('shifaa.purposes', 'care', true),
       set_config('shifaa.facility_id', :'f_facility', true),
       set_config('shifaa.case_id', :'f_prescription', true),
       set_config('shifaa.action', 'signPrescription', true);

SELECT pg_temp.t037_require('api-cannot-write-signed-revision-directly',
  pg_temp.t037_blocked(format('UPDATE clinical.prescription_revisions SET content_digest = content_digest WHERE id = %L',
    :'f_signed_revision')));
SELECT pg_temp.t037_require('api-cannot-rewrite-signed-items-directly',
  pg_temp.t037_blocked(format('UPDATE clinical.prescription_items SET item_id = item_id WHERE prescription_revision_id = %L',
    :'f_signed_revision')));
SELECT pg_temp.t037_require('api-cannot-fabricate-signature-directly',
  pg_temp.t037_insert_denied('audit.signature_evidence'::regclass));
SELECT pg_temp.t037_require('api-cannot-emit-prescribed-statement-directly',
  pg_temp.t037_insert_denied(:'f_statement_table'::regclass));
SELECT pg_temp.t037_require('api-cannot-rewrite-prescribed-statement-directly',
  pg_temp.t037_blocked(format('UPDATE %s SET id = id WHERE id = %L',
    :'f_statement_table'::regclass, :'f_statement'::uuid)));
SELECT pg_temp.t037_require('api-cannot-create-projection-root-directly',
  pg_temp.t037_insert_denied(:'f_control_table'::regclass));
SELECT pg_temp.t037_require('api-cannot-supersede-signed-prescription-directly',
  pg_temp.t037_blocked(format('UPDATE clinical.prescriptions SET status = ''superseded'' WHERE id = %L',
    :'f_prescription')));

SELECT set_config('shifaa.action', 'getPrescription', true),
       set_config('shifaa.case_id', :'f_foreign_prescription', true);
SELECT pg_temp.t037_require('api-foreign-signed-root-is-unreadable', count(*) = 0)
FROM clinical.prescriptions WHERE id = :'f_foreign_prescription'::uuid;
SELECT pg_temp.t037_require('api-foreign-signed-revision-is-unreadable', count(*) = 0)
FROM clinical.prescription_revisions WHERE id = :'f_foreign_revision'::uuid;
SELECT pg_temp.t037_require('api-foreign-signed-items-are-unreadable', count(*) = 0)
FROM clinical.prescription_items WHERE prescription_revision_id = :'f_foreign_revision'::uuid;
RESET SESSION AUTHORIZATION;

SET SESSION AUTHORIZATION authenticated;
SELECT pg_temp.t037_require('client-cannot-read-prescriber-signed-bytes-directly',
  pg_temp.t037_blocked(format('SELECT id FROM clinical.prescription_revisions WHERE id = %L',
    :'f_signed_revision')));
SELECT pg_temp.t037_require('client-cannot-fabricate-signature-directly',
  pg_temp.t037_insert_denied('audit.signature_evidence'::regclass));
RESET SESSION AUTHORIZATION;

ROLLBACK;
SELECT 'T037_COMPLETE';
