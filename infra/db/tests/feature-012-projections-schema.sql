\set ON_ERROR_STOP on
-- T055: structural-only, isolated T023 -> T038 signed replacement fixture.
-- This is not native service signing, a T039 commit, a patient read or T063.
-- The runner verifies the disposable DB identity, supplies a UUID namespace
-- and compares the seed-upgrade digest with the post-migration readback.
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SET LOCAL TIME ZONE 'UTC';
SET LOCAL bytea_output = 'hex';
SET LOCAL DateStyle = 'ISO, YMD';

CREATE FUNCTION pg_temp.t055_require(label text, ok boolean) RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $test$
BEGIN
  IF ok IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'T055 assertion failed: %', label;
  END IF;
  RETURN 'T055|' || label || '|pass';
END
$test$;

SELECT pg_temp.t055_require('disposable-system-and-mode',
  current_user = 'supabase_admin' AND session_user = current_user
  AND system_identifier::text = :'f_system' AND :'f_namespace'::uuid IS NOT NULL
  AND :'f_mode' IN ('seed-upgrade','upgrade','fresh'))
FROM pg_catalog.pg_control_system();

SELECT :'f_mode' = 'seed-upgrade' AS seed, :'f_mode' = 'upgrade' AS upgrading
\gset t055_

-- Require exactly T038's synthetic two-item P2/P3 case. Structural signatures
-- have no T039 signing-commit row and are not usable for a real disclosure.
SELECT pg_temp.t055_require('t038-synthetic-origin-and-signed-replacement',
  count(*) = 1 AND bool_and(patient.medical_record_number = 'SYNTHETIC-T023'
    AND parent.status = 'superseded' AND parent.version = 2
    AND p.status = 'signed' AND p.version = 2 AND p.current_revision_id = p.signed_revision_id
    AND p.supersedes_prescription_id = p.replacement_intent_predecessor_id
    AND c.version = 1 AND c.created_at = s.signed_at AND c.updated_at = s.signed_at
    AND s.signer_person_id = p.prescriber_person_id AND s.signer_user_id = p.prescriber_user_id
    AND s.facility_id = p.facility_id AND se.signer_role = 'prescriber'
    AND se.artifact_digest = revision.content_digest AND se.resource_id = s.signed_revision_id
    AND se.decision = 'approved' AND se.signed_at = s.signed_at)
  AND (SELECT count(*) FROM clinical.projection_controls) = 1
  AND NOT EXISTS (SELECT FROM clinical.f012_signing_commits))
FROM clinical.projection_controls c
JOIN clinical.f012_prescription_signatures s
  USING (deployment_id, prescription_id, signed_revision_id, patient_id)
JOIN platform.f012_source_admission a
  ON (a.deployment_id, a.admission_epoch) = (s.deployment_id, s.admission_epoch)
JOIN clinical.prescriptions p ON (p.id, p.patient_id, p.signed_revision_id)
  = (s.prescription_id, s.patient_id, s.signed_revision_id)
JOIN clinical.prescriptions parent ON parent.id = p.supersedes_prescription_id
JOIN clinical.prescription_revisions revision ON revision.id = s.signed_revision_id
JOIN identity.patients patient ON patient.person_id = s.patient_id
JOIN audit.signature_evidence se ON se.id = s.signature_evidence_id;

SELECT pg_temp.t055_require('p3-exact-two-items-unreleased',
  count(*) = 2 AND count(DISTINCT m.id) = 2 AND count(DISTINCT m.signed_item_id) = 2
  AND bool_and(m.source_id = 'F012-sign' AND m.medication_status = 'prescribed'
    AND m.source_updated_at = c.created_at AND item.item_status = 'SYNTHETIC_ITEM_STATUS')
  AND (SELECT count(*) FROM clinical.medication_statements) = 2)
FROM clinical.projection_controls c
JOIN clinical.prescription_items item ON item.prescription_revision_id = c.signed_revision_id
LEFT JOIN clinical.medication_statements m
  ON (m.deployment_id, m.patient_id, m.prescription_id, m.signed_revision_id, m.signed_item_id)
   = (c.deployment_id, c.patient_id, c.prescription_id, c.signed_revision_id, item.item_id);

-- Bind all bytes of the original chain and derivatives, not merely counts.
-- No clinical payload, identifiers or raw receipt data leave this function.
CREATE FUNCTION pg_temp.t055_predecessor(ns uuid) RETURNS text
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $digest$
  SELECT encode(sha256(convert_to(jsonb_build_array(
    ns, c, s, p, parent, se, a,
    (SELECT jsonb_agg(r ORDER BY r.id) FROM clinical.prescription_revisions r
      WHERE r.prescription_id IN (p.id, parent.id)),
    (SELECT jsonb_agg(i ORDER BY i.id) FROM clinical.prescription_items i
      WHERE i.prescription_revision_id IN (p.signed_revision_id, parent.signed_revision_id)),
    (SELECT jsonb_agg(m ORDER BY m.id) FROM clinical.medication_statements m
      WHERE m.prescription_id = p.id),
    (SELECT jsonb_agg(g ORDER BY g.producer_key, g.scope_key) FROM clinical.safety_source_generations g
      WHERE g.producer_key = 'f012_prescribed_statements'),
    (SELECT jsonb_agg(o ORDER BY o.id) FROM platform.outbox_events o)
  )::text, 'UTF8')), 'hex')
  FROM clinical.projection_controls c
  JOIN clinical.f012_prescription_signatures s ON s.signed_revision_id = c.signed_revision_id
  JOIN clinical.prescriptions p ON p.id = c.prescription_id
  JOIN clinical.prescriptions parent ON parent.id = p.supersedes_prescription_id
  JOIN audit.signature_evidence se ON se.id = s.signature_evidence_id
  JOIN audit.events a ON (a.id, a.occurred_at) = (se.audit_event_id, se.audit_event_occurred_at);
$digest$;

SELECT pg_temp.t055_predecessor(:'f_namespace'::uuid) AS digest
\gset t055_
SELECT pg_temp.t055_require('signed-chain-digest-bound', :'t055_digest' ~ '^[0-9a-f]{64}$');
SELECT 'T055-PREDECESSOR|' || :'t055_digest';

\if :t055_seed
SELECT pg_temp.t055_require('pre-upgrade-no-projection-extension',
  NOT EXISTS (SELECT FROM pg_catalog.pg_class
    WHERE relnamespace = 'clinical'::regnamespace
      AND relname IN ('f012_projection_policies','f012_projection_grants','f012_projection_events',
        'f012_projection_releases','f012_projection_withdrawals'))
  AND EXISTS (SELECT FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'clinical.projection_controls'::regclass
      AND tgname = 'f012_signing_control_immutable' AND tgenabled = 'O'
      AND tgfoid = 'clinical.f012_signing_history_immutable_v1()'::regprocedure));
\else
\if :t055_upgrading
SELECT pg_temp.t055_require('upgrade-signed-chain-byte-preservation',
  :'f_predecessor_digest' ~ '^[0-9a-f]{64}$' AND :'f_predecessor_digest' = :'t055_digest');
\endif

SELECT ARRAY[
  'clinical.f012_projection_policies'::regclass::oid,
  'clinical.f012_projection_grants'::regclass::oid,
  'clinical.f012_projection_events'::regclass::oid,
  'clinical.f012_projection_releases'::regclass::oid,
  'clinical.f012_projection_withdrawals'::regclass::oid
] AS relations, ARRAY[
  'clinical.f012_projection_events'::regclass::oid,
  'clinical.f012_projection_releases'::regclass::oid,
  'clinical.f012_projection_withdrawals'::regclass::oid
] AS history
\gset t055_

SELECT pg_temp.t055_require('no-implicit-authority-or-release',
  NOT EXISTS (SELECT FROM clinical.f012_projection_policies)
  AND NOT EXISTS (SELECT FROM clinical.f012_projection_grants)
  AND NOT EXISTS (SELECT FROM clinical.f012_projection_events)
  AND NOT EXISTS (SELECT FROM clinical.f012_projection_releases)
  AND NOT EXISTS (SELECT FROM clinical.f012_projection_withdrawals)
  AND NOT EXISTS (SELECT FROM platform.outbox_events WHERE event_type = 'clinical.projection_control.changed.v1'));

SELECT pg_temp.t055_require('five-forced-deny-by-default',
  count(*) = 5 AND bool_and(c.relkind = 'r' AND c.relrowsecurity AND c.relforcerowsecurity
    AND NOT EXISTS (SELECT FROM pg_catalog.pg_policy p WHERE p.polrelid = c.oid AND p.polpermissive)))
FROM pg_catalog.pg_class c WHERE c.oid = ANY(:'t055_relations'::oid[]);
SELECT pg_temp.t055_require('independent-restrictive-writer-policies',
  count(*) = 4 AND bool_and(NOT polpermissive AND polwithcheck IS NOT NULL))
FROM pg_catalog.pg_policy WHERE polname IN ('f012_projection_bound_event','f012_projection_bound_release',
  'f012_projection_bound_withdrawal','f012_projection_bound_control')
  AND (polrelid = ANY(:'t055_history'::oid[]) OR polrelid = 'clinical.projection_controls'::regclass);
SELECT pg_temp.t055_require('no-raw-application-or-service-access',
  count(*) = 25 AND bool_and(
    NOT has_any_column_privilege(role_name, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
    AND NOT has_table_privilege(role_name, c.oid, 'DELETE,TRUNCATE,TRIGGER')))
FROM pg_catalog.pg_class c
CROSS JOIN unnest(ARRAY['anon','authenticated','service_role','shifaa_worker','shifaa_api']) role_name
WHERE c.oid = ANY(:'t055_relations'::oid[]);
SELECT pg_temp.t055_require('invoker-only-no-executable-public-door',
  count(*) = 45 AND bool_and(NOT p.prosecdef AND NOT has_function_privilege(role_name, p.oid, 'EXECUTE')))
FROM pg_catalog.pg_proc p
CROSS JOIN unnest(ARRAY['anon','authenticated','service_role','shifaa_worker','shifaa_api']) role_name
WHERE p.pronamespace = 'clinical'::regnamespace AND p.proname IN (
  'f012_projection_authority_v1','f012_projection_control_v1','f012_projection_current_v1',
  'f012_projection_receipt_v1','f012_projection_apply_v1','f012_projection_target_v1',
  'f012_projection_append_v1','f012_projection_outbox_v1','f012_projection_commit_v1');

-- pg_trigger.tgtype bits: row 1, before 2, insert 4, delete 8, update 16, truncate 32.
SELECT pg_temp.t055_require('immutable-three-histories',
  count(*) = 3 AND count(DISTINCT tgrelid) = 3 AND bool_and(tgenabled = 'O' AND tgtype = 58))
FROM pg_catalog.pg_trigger WHERE tgrelid = ANY(:'t055_history'::oid[])
  AND tgfoid = 'clinical.f012_signing_history_immutable_v1()'::regprocedure;
SELECT pg_temp.t055_require('offline-authority-guarded',
  count(*) = 2 AND count(DISTINCT tgrelid) = 2 AND bool_and(tgenabled = 'O' AND tgtype = 31))
FROM pg_catalog.pg_trigger WHERE tgrelid IN (
  'clinical.f012_projection_policies'::regclass,'clinical.f012_projection_grants'::regclass)
  AND tgfoid = 'clinical.f012_projection_authority_v1()'::regprocedure;
SELECT pg_temp.t055_require('signed-and-p3-guards-retained',
  count(*) = 2 AND bool_and(tgenabled = 'O' AND tgtype = 27))
FROM pg_catalog.pg_trigger WHERE tgrelid IN (
  'clinical.f012_prescription_signatures'::regclass,'clinical.medication_statements'::regclass)
  AND tgfoid = 'clinical.f012_signing_history_immutable_v1()'::regprocedure;
SELECT pg_temp.t055_require('deferred-reciprocal-outbox-and-commit-guards',
  count(*) = 2 AND bool_and(tgenabled = 'O' AND tgdeferrable AND tginitdeferred AND tgconstraint <> 0))
FROM pg_catalog.pg_trigger WHERE (tgrelid, tgname) IN (
  ('clinical.f012_projection_events'::regclass, 'f012_projection_event_requires_commit'),
  ('platform.outbox_events'::regclass, 'f012_projection_outbox_requires_event'));

-- Resolve the exact installed unique keys in order, rather than checking
-- only for conventionally named indexes.
CREATE FUNCTION pg_temp.t055_unique(rel regclass, cols text[]) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $unique$
  SELECT EXISTS (
    SELECT FROM pg_constraint k WHERE k.conrelid = rel AND k.contype = 'u' AND k.convalidated
      AND ARRAY(SELECT a.attname::text FROM unnest(k.conkey) WITH ORDINALITY key(attnum, n)
        JOIN pg_attribute a ON a.attrelid = rel AND a.attnum = key.attnum ORDER BY key.n) = cols
  );
$unique$;
SELECT pg_temp.t055_require('unique-resource-revision-audience-not-key',
  pg_temp.t055_unique('clinical.f012_projection_releases',
    ARRAY['target_kind','target_id','signed_revision_id','audience']));
SELECT pg_temp.t055_require('one-terminal-withdrawal-per-release',
  pg_temp.t055_unique('clinical.f012_projection_withdrawals', ARRAY['release_id']));
SELECT pg_temp.t055_require('one-cas-and-atomic-receipt-per-selection',
  pg_temp.t055_unique('clinical.f012_projection_events', ARRAY['control_id','prior_version'])
  AND pg_temp.t055_unique('clinical.f012_projection_events', ARRAY['control_id','resulting_version'])
  AND pg_temp.t055_unique('clinical.f012_projection_events', ARRAY['audit_at','audit_event_id'])
  AND pg_temp.t055_unique('clinical.f012_projection_events', ARRAY['receipt_id'])
  AND pg_temp.t055_unique('clinical.f012_projection_events', ARRAY['outbox_id'])
  AND pg_temp.t055_unique('clinical.f012_projection_events',
    ARRAY['deployment_id','admission_epoch','patient_id','subject_generation']));

-- Exclude inherited copies of the audit FK on individual audit partitions.
-- Verify both sides of the two distinct M bindings and both exact
-- release/event links; a count alone cannot detect a foreign revision.
WITH keys AS (
  SELECT k.conrelid, k.confrelid, k.convalidated AND k.confdeltype = 'r' AS protected,
    ARRAY(SELECT a.attname::text FROM unnest(k.conkey) WITH ORDINALITY col(attnum, n)
      JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = col.attnum ORDER BY col.n) AS local_columns,
    ARRAY(SELECT a.attname::text FROM unnest(k.confkey) WITH ORDINALITY col(attnum, n)
      JOIN pg_attribute a ON a.attrelid = k.confrelid AND a.attnum = col.attnum ORDER BY col.n) AS remote_columns
  FROM pg_catalog.pg_constraint k
  WHERE k.conrelid = ANY(:'t055_relations'::oid[]) AND k.contype = 'f' AND k.conparentid = 0
)
SELECT pg_temp.t055_require('all-target-source-grant-and-receipt-fks',
  count(*) = 1 + 5 + 9 + 3 + 3 AND bool_and(protected)
  AND count(*) FILTER (WHERE conrelid = 'clinical.f012_projection_grants'::regclass
    AND confrelid = 'clinical.prescription_items'::regclass
    AND local_columns = ARRAY['source_revision_id','source_item_id']
    AND remote_columns = ARRAY['prescription_revision_id','item_id']) = 1
  AND count(*) FILTER (WHERE conrelid = 'clinical.f012_projection_releases'::regclass
    AND confrelid = 'clinical.medication_statements'::regclass
    AND local_columns = ARRAY['statement_id'] AND remote_columns = ARRAY['id']) = 1
  AND count(*) FILTER (WHERE confrelid = 'clinical.f012_projection_events'::regclass
    AND local_columns = ARRAY['event_id','control_id','prescription_id','signed_revision_id','patient_id']
    AND remote_columns = ARRAY['id','control_id','prescription_id','signed_revision_id','patient_id']) = 2
  AND count(*) FILTER (WHERE conrelid = 'clinical.f012_projection_withdrawals'::regclass
    AND confrelid = 'clinical.f012_projection_releases'::regclass
    AND local_columns = ARRAY['release_id','control_id'] AND remote_columns = ARRAY['id','control_id']) = 1
  AND EXISTS (SELECT FROM pg_catalog.pg_attribute
    WHERE attrelid = 'clinical.f012_projection_releases'::regclass AND attname = 'statement_id'
      AND attgenerated = 's'))
FROM keys;

-- Each negative requires its precise constraint name; FK, admission and
-- unrelated setup errors cannot be counted as a successful rejection.
CREATE FUNCTION pg_temp.t055_bad_release(kind text, audience_value text, expected text) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $test$
DECLARE
  failed text;
BEGIN
  INSERT INTO clinical.f012_projection_releases(
    event_id, control_id, prescription_id, signed_revision_id, patient_id,
    audience, target_kind, target_id, grant_id, grant_revision)
  SELECT gen_random_uuid(), c.id, c.prescription_id, c.signed_revision_id, c.patient_id,
    audience_value, kind, gen_random_uuid(), gen_random_uuid(), 1
  FROM clinical.projection_controls c;
  RETURN false;
EXCEPTION WHEN check_violation THEN
  GET STACKED DIAGNOSTICS failed = CONSTRAINT_NAME;
  RETURN failed = expected;
END
$test$;
SELECT pg_temp.t055_require('no-general-audience',
  pg_temp.t055_bad_release('M','guardian','f012_projection_release_subject'));
SELECT pg_temp.t055_require('no-unknown-target-kind',
  pg_temp.t055_bad_release('other','subject','f012_projection_target_kind'));
SELECT pg_temp.t055_require('p-is-exact-prescription',
  pg_temp.t055_bad_release('P','subject','f012_projection_exact_p'));

CREATE FUNCTION pg_temp.t055_bad_selection(
  operation_name text, action_name text, p_selected boolean, m_targets uuid[], release_targets uuid[],
  reason text, next_version integer, expected text
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $test$
DECLARE
  failed text;
BEGIN
  INSERT INTO clinical.f012_projection_events(
    control_id, deployment_id, admission_epoch, policy_version, policy_revision,
    audience, prescription_id, prescription_version, signed_revision_id, patient_id, facility_id,
    sign_commit_id, actor_person_id, actor_user_id, operation, action, confirmed,
    prescription_selected, statement_refs, release_refs, reason_category, prior_version, resulting_version,
    policy_generation, statement_generation, subject_generation, request_digest, receipt_id,
    audit_event_id, audit_at, outbox_id)
  SELECT c.id, c.deployment_id, s.admission_epoch, 'F012-VP-2/0.2.0', 1,
    'subject', c.prescription_id, p.version, c.signed_revision_id, c.patient_id, p.facility_id,
    s.id, s.signer_person_id, s.signer_user_id, operation_name, action_name, true,
    p_selected, m_targets, release_targets, reason, c.version, next_version,
    1, s.statement_generation, 2, repeat('a',64), gen_random_uuid(),
    gen_random_uuid(), clock_timestamp(), gen_random_uuid()
  FROM clinical.projection_controls c
  JOIN clinical.prescriptions p ON p.id = c.prescription_id
  JOIN clinical.f012_prescription_signatures s ON s.signed_revision_id = c.signed_revision_id;
  RETURN false;
EXCEPTION WHEN check_violation THEN
  GET STACKED DIAGNOSTICS failed = CONSTRAINT_NAME;
  RETURN failed = expected;
END
$test$;
SELECT pg_temp.t055_require('empty-release-rejected', pg_temp.t055_bad_selection(
  'updatePrescription','release_patient_projection',false,'{}','{}',NULL,2,'f012_projection_selection'));
SELECT pg_temp.t055_require('mixed-release-withdrawal-rejected', pg_temp.t055_bad_selection(
  'updatePrescription','release_patient_projection',true,'{}',ARRAY[gen_random_uuid()],NULL,2,
  'f012_projection_selection'));
SELECT pg_temp.t055_require('no-null-or-oversized-m-targets',
  pg_temp.t055_bad_selection('updatePrescription','release_patient_projection',false,
    ARRAY[NULL::uuid],'{}',NULL,2,'f012_projection_selection')
  AND pg_temp.t055_bad_selection('updatePrescription','release_patient_projection',false,
    ARRAY(SELECT gen_random_uuid() FROM generate_series(1,101)),'{}',NULL,2,'f012_projection_selection'));
SELECT pg_temp.t055_require('no-absent-or-unknown-withdrawal-reason',
  pg_temp.t055_bad_selection('updatePrescription','withdraw_patient_projection',false,'{}',
    ARRAY[gen_random_uuid()],NULL,2,'f012_projection_selection')
  AND pg_temp.t055_bad_selection('updatePrescription','withdraw_patient_projection',false,'{}',
    ARRAY[gen_random_uuid()],'other',2,'f012_projection_selection'));
SELECT pg_temp.t055_require('no-empty-or-oversized-withdrawal-list',
  pg_temp.t055_bad_selection('updatePrescription','withdraw_patient_projection',false,'{}',
    '{}','patient_request',2,'f012_projection_selection')
  AND pg_temp.t055_bad_selection('updatePrescription','withdraw_patient_projection',false,'{}',
    ARRAY(SELECT gen_random_uuid() FROM generate_series(1,102)),'correction',2,'f012_projection_selection'));
SELECT pg_temp.t055_require('sign-cannot-withdraw', pg_temp.t055_bad_selection(
  'signPrescription','withdraw_patient_projection',false,'{}',ARRAY[gen_random_uuid()],
  'privacy_restriction',2,'f012_projection_selection'));
SELECT pg_temp.t055_require('version-must-advance-exactly-one', pg_temp.t055_bad_selection(
  'updatePrescription','release_patient_projection',true,'{}','{}',NULL,3,'f012_projection_single_step'));

-- Match the intended guard, not just any 23514. A missing event must not
-- satisfy the identity probe; a failed foreign key must not satisfy deletion.
CREATE FUNCTION pg_temp.t055_control_denied(probe text, expected text) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $test$
DECLARE
  failed text;
BEGIN
  CASE probe
    WHEN 'advance' THEN UPDATE clinical.projection_controls SET version = version + 1;
    WHEN 'identity' THEN UPDATE clinical.projection_controls SET patient_id = gen_random_uuid();
    WHEN 'delete' THEN DELETE FROM clinical.projection_controls;
    ELSE RAISE EXCEPTION 'Unknown T055 control probe';
  END CASE;
  RETURN false;
EXCEPTION WHEN check_violation THEN
  GET STACKED DIAGNOSTICS failed = CONSTRAINT_NAME;
  RETURN failed = expected;
END
$test$;
SELECT pg_temp.t055_require('no-unguarded-control-advance',
  pg_temp.t055_control_denied('advance', 'f012_projection_control_cas'));
SELECT pg_temp.t055_require('no-root-identity-change',
  pg_temp.t055_control_denied('identity', 'f012_projection_control_identity_immutable')
  AND pg_temp.t055_control_denied('delete', 'f012_projection_control_no_delete'));

CREATE FUNCTION pg_temp.t055_unadmitted_policy() RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $test$
BEGIN
  INSERT INTO clinical.f012_projection_policies(
    deployment_id, admission_epoch, policy_version, policy_revision, approval_id, approval_digest,
    valid_from, valid_until)
  SELECT deployment_id, admission_epoch, 'F012-VP-2/0.2.0', 1, gen_random_uuid(),
    sha256(convert_to('T055 negative only','UTF8')), statement_timestamp(), statement_timestamp() + interval '1 hour'
  FROM platform.f012_source_admission;
  RETURN false;
EXCEPTION WHEN insufficient_privilege THEN
  RETURN SQLERRM = 'F012 source admission was not retained in the required mode';
END
$test$;
SELECT pg_temp.t055_require('offline-policy-requires-exclusive-admission', pg_temp.t055_unadmitted_policy());

-- Structural outbox probes run only as the disposable fixture owner. Even
-- the exact new tuple must not commit without its reciprocal control event.
CREATE FUNCTION pg_temp.t055_outbox(kind text, aggregate_name text, body jsonb, version_value integer,
  expected text) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $test$
DECLARE
  failed text;
BEGIN
  INSERT INTO platform.outbox_events(aggregate_type, aggregate_id, aggregate_version, event_type, payload)
    VALUES (aggregate_name, gen_random_uuid(), version_value, kind, body);
  SET CONSTRAINTS platform.f012_projection_outbox_requires_event IMMEDIATE;
  -- Roll back a successful predecessor tuple, including its generated ID.
  RAISE SQLSTATE 'PT055';
EXCEPTION WHEN SQLSTATE 'PT055' THEN
  RETURN expected = 'predecessor';
WHEN check_violation THEN
  GET STACKED DIAGNOSTICS failed = CONSTRAINT_NAME;
  RETURN failed = expected;
END
$test$;
SELECT pg_temp.t055_require('predecessor-outbox-types-still-allowed',
  pg_temp.t055_outbox('clinical.prescription.changed.v1','clinical.prescription','{}',1,'predecessor')
  AND pg_temp.t055_outbox('clinical.prescription_review.changed.v1','clinical.override_requests','{}',1,'predecessor'));
SELECT pg_temp.t055_require('metadata-outbox-cannot-alias-clinical',
  pg_temp.t055_outbox('clinical.projection_control.changed.v1','clinical.prescription','{}',2,
    'outbox_events_event_type_check')
  AND pg_temp.t055_outbox('clinical.prescription.changed.v1','clinical.projection_control','{}',2,
    'outbox_events_event_type_check'));
SELECT pg_temp.t055_require('metadata-outbox-closed-payload-and-version',
  pg_temp.t055_outbox('clinical.projection_control.changed.v1','clinical.projection_control','{"extra":true}',2,
    'outbox_events_event_type_check')
  AND pg_temp.t055_outbox('clinical.projection_control.changed.v1','clinical.projection_control','{}',1,
    'outbox_events_event_type_check'));
SELECT pg_temp.t055_require('metadata-outbox-requires-its-atomic-event',
  pg_temp.t055_outbox('clinical.projection_control.changed.v1','clinical.projection_control','{}',2,
    'f012_projection_outbox_requires_event'));

CREATE FUNCTION pg_temp.t055_raw_denied() RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $test$
BEGIN
  BEGIN
    PERFORM 1 FROM clinical.f012_projection_releases LIMIT 1;
    RETURN false;
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO clinical.f012_projection_grants DEFAULT VALUES;
    RETURN false;
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO clinical.f012_projection_events DEFAULT VALUES;
    RETURN false;
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RETURN true;
END
$test$;

SET LOCAL SESSION AUTHORIZATION shifaa_api;
SELECT pg_temp.t055_require('api-non-owner-forced-rls',
  current_user = 'shifaa_api' AND session_user = current_user AND count(*) = 5
  AND bool_and(relowner <> current_user::regrole::oid AND row_security_active(oid)))
FROM pg_catalog.pg_class WHERE oid = ANY(:'t055_relations'::oid[]);
SELECT pg_temp.t055_require('api-raw-projection-and-grant-denied', pg_temp.t055_raw_denied());
RESET SESSION AUTHORIZATION;
SET LOCAL SESSION AUTHORIZATION authenticated;
SELECT pg_temp.t055_require('authenticated-non-owner-forced-rls',
  current_user = 'authenticated' AND session_user = current_user AND count(*) = 5
  AND bool_and(relowner <> current_user::regrole::oid AND row_security_active(oid)))
FROM pg_catalog.pg_class WHERE oid = ANY(:'t055_relations'::oid[]);
SELECT pg_temp.t055_require('authenticated-raw-projection-and-grant-denied', pg_temp.t055_raw_denied());
RESET SESSION AUTHORIZATION;

SELECT pg_temp.t055_require('probes-preserve-entire-signed-chain-and-version-one',
  pg_temp.t055_predecessor(:'f_namespace'::uuid) = :'t055_digest'
  AND NOT EXISTS (SELECT FROM clinical.f012_projection_policies)
  AND NOT EXISTS (SELECT FROM clinical.f012_projection_grants)
  AND NOT EXISTS (SELECT FROM clinical.f012_projection_events)
  AND NOT EXISTS (SELECT FROM clinical.f012_projection_releases)
  AND NOT EXISTS (SELECT FROM clinical.f012_projection_withdrawals));
\endif

ROLLBACK;
SELECT 'T055_COMPLETE|' || :'f_mode';
