\set ON_ERROR_STOP on

-- Runs only after T023 has populated this admitted, disposable database.
CREATE FUNCTION pg_temp.t038_check(label text, ok boolean) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  IF ok IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'T038 assertion failed: %', label;
  END IF;
  RETURN 'T038|' || label || '|pass';
END;
$$;

CREATE FUNCTION pg_temp.t038_rejected(command text, expected text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE command;
  SET CONSTRAINTS ALL IMMEDIATE;
  RETURN false;
EXCEPTION WHEN OTHERS THEN
  IF SQLSTATE <> expected THEN
    RAISE;
  END IF;
  RETURN true;
END;
$$;

SELECT pg_temp.t038_check('isolated-fixture-system', current_user = 'supabase_admin'
  AND system_identifier::text = :'f_system') FROM pg_control_system();

SELECT deployment_id AS deployment, admission_epoch AS epoch
FROM platform.f012_source_admission
\gset f_

SELECT id AS prescription, replacement_intent_predecessor_id AS predecessor, patient_id AS patient,
  facility_id AS facility, prescriber_person_id AS actor, prescriber_user_id AS principal
FROM clinical.prescriptions WHERE replacement_intent_predecessor_id IS NOT NULL
\gset f_

SELECT pg_temp.t038_check('upgrade-history-starts-unchanged',
  count(*) = 1 AND bool_and(status = 'signed' AND version = 1 AND signed_revision_id = current_revision_id))
FROM clinical.prescriptions WHERE id = :'f_predecessor';

INSERT INTO clinical.prescription_items(
  prescription_revision_id, item_id, fixture_case_id, immutable_input_digest, item_status,
  payload_contract_id, payload_key_ref, payload_nonce, payload_ciphertext, payload_auth_tag)
SELECT candidate.current_revision_id, pg_catalog.gen_random_uuid(), item.fixture_case_id,
  item.immutable_input_digest, item.item_status, item.payload_contract_id, item.payload_key_ref,
  item.payload_nonce, item.payload_ciphertext, item.payload_auth_tag
FROM clinical.prescriptions candidate
JOIN clinical.prescriptions predecessor ON predecessor.id = candidate.replacement_intent_predecessor_id
JOIN clinical.prescription_items item ON item.prescription_revision_id = predecessor.signed_revision_id
CROSS JOIN generate_series(1, 2)
WHERE candidate.id = :'f_prescription';

SELECT pg_temp.t038_check('root-cannot-sign-without-evidence-and-derived-rows', pg_temp.t038_rejected(format(
  'UPDATE clinical.prescriptions SET signed_revision_id = current_revision_id, status = ''signed'',
    version = version + 1, supersedes_prescription_id = replacement_intent_predecessor_id WHERE id = %L',
  :'f_prescription'), '23514'));

SELECT gen_random_uuid() AS competing_prescription, gen_random_uuid() AS competing_revision
\gset f_
BEGIN;
INSERT INTO clinical.prescriptions (id, patient_id, encounter_id, facility_id, prescriber_user_id,
  prescriber_person_id, substitution_allowed, expires_at, current_revision_id,
  replacement_intent_predecessor_id, replacement_intent_expected_version)
SELECT :'f_competing_prescription', patient_id, encounter_id, facility_id, prescriber_user_id,
  prescriber_person_id, substitution_allowed, expires_at, :'f_competing_revision',
  replacement_intent_predecessor_id, replacement_intent_expected_version
FROM clinical.prescriptions WHERE id = :'f_prescription';
INSERT INTO clinical.prescription_revisions (id, prescription_id, prescription_version,
  actor_user_id, actor_person_id, content_digest, payload_contract_id, payload_key_ref,
  payload_nonce, payload_ciphertext, payload_auth_tag)
SELECT :'f_competing_revision', :'f_competing_prescription', prescription_version,
  actor_user_id, actor_person_id, content_digest, payload_contract_id, payload_key_ref,
  payload_nonce, payload_ciphertext, payload_auth_tag
FROM clinical.prescription_revisions WHERE prescription_id = :'f_prescription';
COMMIT;

-- A temporary test-only ingress exercises the migration triggers. It performs
-- neither clinical evaluation nor the T039 service's native authorization.
CREATE FUNCTION pg_temp.t038_apply(deployment uuid, epoch uuid, target uuid, generation bigint,
  exact_digest boolean, advance_predecessor boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  candidate clinical.prescriptions%ROWTYPE;
  revision clinical.prescription_revisions%ROWTYPE;
  evidence uuid := pg_catalog.gen_random_uuid();
  trace uuid := pg_catalog.gen_random_uuid();
  sign_at timestamptz := pg_catalog.clock_timestamp();
BEGIN
  SET CONSTRAINTS clinical.f012_signing_root_signature_required,
    clinical.f012_signing_components_required DEFERRED;
  SELECT * INTO STRICT candidate FROM clinical.prescriptions WHERE id = target;
  SELECT * INTO STRICT revision FROM clinical.prescription_revisions WHERE id = candidate.current_revision_id;
  IF advance_predecessor THEN
    UPDATE clinical.prescriptions SET status = 'superseded', version = version + 1
    WHERE id = candidate.replacement_intent_predecessor_id;
  END IF;
  UPDATE clinical.prescriptions SET signed_revision_id = candidate.current_revision_id, status = 'signed',
    version = version + 1, supersedes_prescription_id = candidate.replacement_intent_predecessor_id
  WHERE id = target;
  INSERT INTO audit.signature_evidence (id, resource_type, resource_id, resource_version,
    signer_person_id, signer_role, decision, artifact_digest, signed_at, audit_event_id, audit_event_occurred_at)
  SELECT evidence, 'clinical.prescription_revision', revision.id, revision.prescription_version,
    candidate.prescriber_person_id, 'prescriber', 'approved',
    CASE WHEN exact_digest THEN revision.content_digest ELSE pg_catalog.decode(repeat('22', 32), 'hex') END,
    sign_at, appended.event_id, appended.event_occurred_at
  FROM audit.append_event_v1(trace, trace::text, 'prescription.signed', 'clinical.prescription_revision',
    'success', candidate.prescriber_user_id, candidate.prescriber_person_id, 2::smallint,
    candidate.facility_id, (SELECT id FROM identity.patients WHERE person_id = candidate.patient_id),
    'care', revision.id, revision.prescription_version) appended;
  INSERT INTO clinical.f012_prescription_signatures (deployment_id, admission_epoch, prescription_id,
    signed_revision_id, patient_id, facility_id, signer_person_id, signer_user_id, signature_evidence_id,
    statement_generation, signed_at)
  VALUES (deployment, epoch, target, revision.id, candidate.patient_id, candidate.facility_id,
    candidate.prescriber_person_id, candidate.prescriber_user_id, evidence, generation, sign_at);
  SET CONSTRAINTS clinical.f012_signing_root_signature_required, clinical.f012_signing_components_required IMMEDIATE;
END;
$$;
REVOKE ALL ON FUNCTION pg_temp.t038_apply(uuid, uuid, uuid, bigint, boolean, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pg_temp.t038_apply(uuid, uuid, uuid, bigint, boolean, boolean) TO shifaa_api;

SELECT format('SELECT pg_temp.t038_apply(%L,%L,%L,%%s,%%s,%%s)',
  :'f_deployment', :'f_epoch', :'f_prescription') AS apply
\gset f_

BEGIN;
SET LOCAL SESSION AUTHORIZATION shifaa_api;
SELECT set_config('shifaa.person_id', :'f_actor', true),
  set_config('shifaa.principal', :'f_principal', true),
  set_config('shifaa.actor_role', 'CLN', true),
  set_config('shifaa.aal', '2', true),
  set_config('shifaa.purposes', 'care', true),
  set_config('shifaa.facility_id', :'f_facility', true),
  set_config('shifaa.case_id', :'f_prescription', true),
  set_config('shifaa.action', 'signPrescription', true);
SELECT pg_temp.t038_check('missing-write-admission-denies',
  pg_temp.t038_rejected(format(:'f_apply', 2, 'true', 'true'), '42501'));
SELECT platform.f012_lock_admission_v1(:'f_deployment', :'f_epoch', true);
SELECT pg_temp.t038_check('uninitialized-generation-denies',
  pg_temp.t038_rejected(format(:'f_apply', 2, 'true', 'true'), '40001'));
COMMIT;

SELECT pg_temp.t038_check('failed-first-write-left-no-derived-or-audit-rows',
  NOT EXISTS (SELECT FROM clinical.f012_prescription_signatures)
  AND NOT EXISTS (SELECT FROM clinical.medication_statements)
  AND NOT EXISTS (SELECT FROM clinical.projection_controls)
  AND NOT EXISTS (SELECT FROM audit.signature_evidence WHERE resource_type = 'clinical.prescription_revision')
  AND NOT EXISTS (SELECT FROM audit.events WHERE action_code = 'prescription.signed'));

INSERT INTO clinical.safety_source_generations (deployment_id, admission_epoch, producer_key,
  scope_key, contract_version, generation)
VALUES (:'f_deployment', :'f_epoch', 'f012_prescribed_statements', :'f_patient', '1', 1);

BEGIN;
SET LOCAL SESSION AUTHORIZATION shifaa_api;
SELECT platform.f012_lock_admission_v1(:'f_deployment', :'f_epoch', true);
SELECT clinical.f012_read_generation_v1(:'f_deployment', :'f_epoch', 'f012_prescribed_statements',
  :'f_patient', '1', true);
SELECT set_config('shifaa.person_id', :'f_actor', true),
  set_config('shifaa.principal', :'f_principal', true),
  set_config('shifaa.actor_role', 'CLN', true),
  set_config('shifaa.aal', '2', true),
  set_config('shifaa.purposes', 'care', true),
  set_config('shifaa.facility_id', :'f_facility', true),
  set_config('shifaa.case_id', :'f_prescription', true),
  set_config('shifaa.action', 'signPrescription', true);
SELECT pg_temp.t038_check('stale-generation-denies',
  pg_temp.t038_rejected(format(:'f_apply', 3, 'true', 'true'), '40001'));
SELECT pg_temp.t038_check('foreign-artifact-digest-denies',
  pg_temp.t038_rejected(format(:'f_apply', 2, 'false', 'true'), '23514'));
SELECT set_config('shifaa.case_id', :'f_predecessor', true);
SELECT pg_temp.t038_check('substituted-request-case-denies',
  pg_temp.t038_rejected(format(:'f_apply', 2, 'true', 'true'), '42501'));
SELECT set_config('shifaa.case_id', :'f_prescription', true);
SELECT set_config('shifaa.person_id', :'f_patient', true);
SELECT pg_temp.t038_check('substituted-person-denies',
  pg_temp.t038_rejected(format(:'f_apply', 2, 'true', 'true'), '42501'));
SELECT set_config('shifaa.person_id', :'f_actor', true);
SELECT pg_temp.t038_check('missing-predecessor-transition-denies-and-rolls-back-generation',
  pg_temp.t038_rejected(format(:'f_apply', 2, 'true', 'false'), '23514'));
SELECT pg_temp.t038_check('derived-role-has-no-direct-api-access', NOT pg_has_role(
  'shifaa_api', 'shifaa_f012_signing_derived_executor', 'MEMBER')
  AND NOT has_function_privilege('shifaa_api', 'clinical.f012_emit_signed_derivatives_v1()', 'EXECUTE'));
SELECT pg_temp.t038_check('direct-api-cannot-insert-derived-or-signature-rows', bool_and(
  pg_temp.t038_rejected(format('INSERT INTO %s DEFAULT VALUES', rel), '42501')))
FROM unnest(ARRAY['clinical.f012_prescription_signatures','clinical.medication_statements',
  'clinical.projection_controls']::regclass[]) rel;
SELECT pg_temp.t038_apply(:'f_deployment', :'f_epoch', :'f_prescription', 2, true, true);
COMMIT;

SELECT pg_temp.t038_check('p2-exact-signed-successor',
  p.status = 'superseded' AND p.version = 2 AND p.signed_revision_id = p.current_revision_id
  AND s.status = 'signed' AND s.version = 2 AND s.signed_revision_id = s.current_revision_id
  AND s.supersedes_prescription_id = p.id AND s.replacement_intent_expected_version = 1)
FROM clinical.prescriptions s JOIN clinical.prescriptions p ON p.id = s.replacement_intent_predecessor_id
WHERE s.id = :'f_prescription';

SELECT pg_temp.t038_check('p2-unique-successor-rejects-competing-link', pg_temp.t038_rejected(format(
  'UPDATE clinical.prescriptions SET signed_revision_id = current_revision_id, status = ''signed'',
    version = version + 1, supersedes_prescription_id = replacement_intent_predecessor_id WHERE id = %L',
  :'f_competing_prescription'), '23505'));
SELECT pg_temp.t038_check('p2-predecessor-cannot-return-to-signed', pg_temp.t038_rejected(format(
  'UPDATE clinical.prescriptions SET status = ''signed'' WHERE id = %L', :'f_predecessor'), '23514'));

SELECT pg_temp.t038_check('p3-exact-one-per-signed-item', count(*) = 2 AND count(DISTINCT item_id) = 2
  AND bool_and(statement.signed_item_id IS NOT NULL AND statement.source_id = 'F012-sign'
    AND statement.medication_status = 'prescribed' AND statement.source_updated_at = signature.signed_at))
FROM clinical.f012_prescription_signatures signature
JOIN clinical.prescription_items item ON item.prescription_revision_id = signature.signed_revision_id
LEFT JOIN clinical.medication_statements statement ON statement.prescription_id = signature.prescription_id
  AND (statement.signed_revision_id, statement.signed_item_id) = (item.prescription_revision_id, item.item_id)
WHERE signature.prescription_id = :'f_prescription';

SELECT pg_temp.t038_check('one-version-one-projection-control', count(*) = 1
  AND bool_and(control.version = 1 AND control.created_at = signature.signed_at))
FROM clinical.projection_controls control JOIN clinical.f012_prescription_signatures signature
  USING (deployment_id, prescription_id, signed_revision_id, patient_id)
WHERE prescription_id = :'f_prescription';

SELECT pg_temp.t038_check('single-generation-advance',
  count(*) = 1 AND bool_and(generation = 2 AND last_advance_xid IS NOT NULL))
FROM clinical.safety_source_generations WHERE producer_key = 'f012_prescribed_statements';
SELECT pg_temp.t038_check('one-committed-prescriber-signature-and-audit-event', count(*) = 1
  AND bool_and(signature.signer_person_id = evidence.signer_person_id AND evidence.signer_role = 'prescriber'
    AND events.action_code = 'prescription.signed'))
FROM clinical.f012_prescription_signatures signature
JOIN audit.signature_evidence evidence ON evidence.id = signature.signature_evidence_id
JOIN audit.events events ON (events.id, events.occurred_at) = (evidence.audit_event_id, evidence.audit_event_occurred_at);

SELECT pg_temp.t038_check('immutable-signature-statement-control', bool_and(has_immutable_rows))
FROM (SELECT pg_temp.t038_rejected(format('UPDATE %s SET id = id', rel), '23514') AS has_immutable_rows
  FROM unnest(ARRAY['clinical.f012_prescription_signatures','clinical.medication_statements',
    'clinical.projection_controls']::regclass[]) rel) immutability;
SELECT pg_temp.t038_check('cannot-append-item-after-signing', pg_temp.t038_rejected(format(
  'INSERT INTO clinical.prescription_items (prescription_revision_id, item_id, fixture_case_id,
    immutable_input_digest, item_status, payload_contract_id, payload_key_ref, payload_nonce,
    payload_ciphertext, payload_auth_tag)
  SELECT prescription_revision_id, gen_random_uuid(), fixture_case_id,
    immutable_input_digest, item_status, payload_contract_id, payload_key_ref, payload_nonce,
    payload_ciphertext, payload_auth_tag FROM clinical.prescription_items
    WHERE prescription_revision_id = (SELECT signed_revision_id FROM clinical.prescriptions WHERE id = %L) LIMIT 1',
  :'f_prescription'), '23514'));

SELECT pg_temp.t038_check('derived-relations-force-row-security',
  count(*) = 3 AND bool_and(relrowsecurity AND relforcerowsecurity))
FROM pg_class WHERE oid IN ('clinical.f012_prescription_signatures'::regclass,
  'clinical.medication_statements'::regclass, 'clinical.projection_controls'::regclass);
SET SESSION AUTHORIZATION authenticated;
SELECT pg_temp.t038_check('patient-client-cannot-read-unreleased-projections', bool_and(
  pg_temp.t038_rejected(format('SELECT count(*) FROM %s', rel), '42501')))
FROM unnest(ARRAY['clinical.medication_statements','clinical.projection_controls']::regclass[]) rel;
RESET SESSION AUTHORIZATION;

SELECT 'T038_COMPLETE';
