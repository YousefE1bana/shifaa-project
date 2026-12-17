\set ON_ERROR_STOP on

-- The sole admitted verifier supplies these psql variables from the bound
-- T003 E control and its disposable target. This is a structural fixture for
-- schema invariants, never a clinical evaluation or runtime authorization test.
-- f_system, f_mode=fresh|seed-upgrade|upgrade, f_namespace, f_manifest_digest,
-- f_case_id, f_fixture_digest, f_virtual_start (epoch seconds);
-- f_predecessor_digest is required only in upgrade.
CREATE FUNCTION pg_temp.t046_check(label text, ok boolean) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'T046 assertion failed: %', label; END IF;
  RETURN 'T046|' || label || '|pass';
END;
$$;

SELECT pg_temp.t046_check('admitted-disposable-target',
  current_user = 'supabase_admin' AND session_user = 'supabase_admin'
  AND system_identifier::text = :'f_system') FROM pg_catalog.pg_control_system();
SELECT pg_temp.t046_check('sealed-synthetic-e-input',
  :'f_mode' IN ('fresh', 'seed-upgrade', 'upgrade') AND :'f_namespace'::uuid IS NOT NULL
  AND :'f_manifest_digest' = '794d2e272d6455ff048441389730a111233134301aa44583b463e135c019e13f'
  AND :'f_case_id' = 'SYNTHETIC_CASE_0001'
  AND :'f_fixture_digest' = 'cff3d02db260e5b4d187ba16cf9f52af0afe60ee8d3129b09a538297032be1ae'
  AND :'f_virtual_start'::bigint = 1893456000);

SELECT :'f_mode' <> 'upgrade' AS seed, :'f_mode' = 'seed-upgrade' AS seed_only,
       :'f_mode' = 'upgrade' AS upgrade
\gset t046_

-- These are the same opaque structural envelope bytes as the T032 SQL suite.
-- They do not represent actual encrypted clinical content, a rule or a key.
CREATE TEMP VIEW t046_payload AS
SELECT 'F012_PAYLOAD_AES_256_GCM_V1' AS contract, 'synthetic-t032' AS key_ref,
  pg_catalog.decode(repeat('aa', 12), 'hex') AS nonce,
  pg_catalog.decode('bb', 'hex') AS ciphertext,
  pg_catalog.decode(repeat('cc', 16), 'hex') AS auth_tag;

\if :t046_seed
SELECT pg_temp.t046_check('normal-seed-migration-phase',
  (pg_catalog.to_regclass('clinical.emergency_pharmacist_obligations') IS NULL) = :'t046_seed_only'::boolean);
SELECT gen_random_uuid() AS prescriber, gen_random_uuid() AS prescriber_account,
  gen_random_uuid() AS patient, gen_random_uuid() AS facility, gen_random_uuid() AS encounter,
  gen_random_uuid() AS revision, gen_random_uuid() AS normal_lane
\gset t046_
BEGIN;
INSERT INTO identity.people (id, user_id, display_name, profile_status) VALUES
  (:'t046_prescriber', :'t046_prescriber_account', 'T046 synthetic prescriber', 'active'),
  (:'t046_patient', gen_random_uuid(), 'T046 synthetic patient', 'active');
INSERT INTO identity.patients (person_id, medical_record_number, record_status)
VALUES (:'t046_patient', 'SYNTHETIC-T046-' || :'f_namespace', 'active');
INSERT INTO identity.facilities (id, facility_type, name_ar, name_en, facility_status,
  governorate_code, city, district, address_line, created_by_person_id)
VALUES (:'t046_facility', 'clinic', 'Synthetic clinic', 'T046 synthetic clinic', 'active',
  'C', 'Cairo', 'Test', 'Synthetic location', :'t046_prescriber');
INSERT INTO clinical.encounters (id, patient_person_id, facility_id, responsible_clinician_id, encounter_type)
VALUES (:'t046_encounter', :'t046_patient', :'t046_facility', :'t046_prescriber', 'consultation');
INSERT INTO clinical.prescriptions (id, patient_id, facility_id, encounter_id, prescriber_user_id,
  prescriber_person_id, substitution_allowed, expires_at, current_revision_id)
VALUES (:'f_namespace', :'t046_patient', :'t046_facility', :'t046_encounter', :'t046_prescriber_account',
  :'t046_prescriber', false, clock_timestamp() + interval '1 day', :'t046_revision');
INSERT INTO clinical.prescription_revisions (id, prescription_id, prescription_version, actor_user_id,
  actor_person_id, content_digest, payload_contract_id, payload_key_ref, payload_nonce,
  payload_ciphertext, payload_auth_tag)
SELECT :'t046_revision', :'f_namespace', 1, :'t046_prescriber_account', :'t046_prescriber',
  pg_catalog.decode(:'f_fixture_digest', 'hex'), contract, key_ref, nonce, ciphertext, auth_tag FROM t046_payload;
INSERT INTO clinical.prescription_items (prescription_revision_id, item_id, fixture_case_id,
  immutable_input_digest, item_status, payload_contract_id, payload_key_ref, payload_nonce,
  payload_ciphertext, payload_auth_tag)
SELECT :'t046_revision', :'f_namespace', :'f_case_id', pg_catalog.decode(:'f_fixture_digest', 'hex'),
  'SYNTHETIC_ITEM_STATUS', contract, key_ref, nonce, ciphertext, auth_tag FROM t046_payload;

WITH snapshots AS (
  INSERT INTO clinical.f012_evidence_snapshots (patient_id, prescription_revision_id, source_set_digest,
    captured_at, technical_level, mechanism_context, mechanism_approval_ref,
    mechanism_manifest_digest, source_set_revision, payload_contract_id,
    payload_key_ref, payload_nonce, payload_ciphertext, payload_auth_tag)
  SELECT :'t046_patient', :'t046_revision',
    pg_catalog.sha256(pg_catalog.convert_to(:'f_namespace' || ':normal', 'UTF8')),
    statement_timestamp(), 'T2', 'N', 't003-reusable-nonclinical-acceptance-2026-11-22.md',
    pg_catalog.decode(:'f_manifest_digest', 'hex'), 'synthetic-t046-normal',
    contract, key_ref, nonce, ciphertext, auth_tag FROM t046_payload
  RETURNING id, mechanism_approval_ref, source_set_digest
), checks AS (
  INSERT INTO clinical.prescription_safety_checks (prescription_id, prescription_revision_id,
    evidence_snapshot_id, check_digest, mechanism_context, mechanism_approval_ref, check_outcome, created_by_person_id)
  SELECT :'f_namespace', :'t046_revision', id, source_set_digest, 'N', mechanism_approval_ref,
    'mechanism_complete', :'t046_prescriber' FROM snapshots
  RETURNING id, mechanism_approval_ref, check_digest
)
INSERT INTO clinical.detected_issues (prescription_id, prescription_revision_id, item_id, safety_check_id,
  category, issue_status, source_version, evidence_digest, mechanism_context, mechanism_approval_ref)
SELECT :'f_namespace', :'t046_revision', :'f_namespace', id, 'contraindicated', 'open',
  'synthetic-t046-normal', check_digest, 'N', mechanism_approval_ref FROM checks;

INSERT INTO clinical.override_requests (id, issue_id, patient_id, facility_id, prescription_id, requester_person_id,
  pathway, evidence_digest, expires_at, request_payload_digest,
  rationale_contract_id, rationale_key_ref, rationale_nonce, rationale_ciphertext, rationale_auth_tag,
  alternatives_contract_id, alternatives_key_ref, alternatives_nonce, alternatives_ciphertext, alternatives_auth_tag,
  monitoring_contract_id, monitoring_key_ref, monitoring_nonce, monitoring_ciphertext, monitoring_auth_tag)
SELECT :'f_namespace', issue.id, :'t046_patient', :'t046_facility', :'f_namespace', :'t046_prescriber',
  'normal', issue.evidence_digest, statement_timestamp() + interval '30 minutes', issue.evidence_digest,
  contract, key_ref, nonce, ciphertext, auth_tag,
  contract, key_ref, nonce, ciphertext, auth_tag,
  contract, key_ref, nonce, ciphertext, auth_tag
FROM clinical.detected_issues AS issue CROSS JOIN t046_payload
WHERE issue.prescription_id = :'f_namespace' AND issue.mechanism_context = 'N';
INSERT INTO clinical.override_review_lanes (id, request_id, lane)
VALUES (:'t046_normal_lane', :'f_namespace', 'pharmacist');
COMMIT;
\endif

CREATE TEMP VIEW t046_normal_snapshot AS
SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
  pg_catalog.jsonb_build_array(pg_catalog.to_jsonb(origin), pg_catalog.to_jsonb(lane))::text, 'UTF8')), 'hex') AS digest
FROM clinical.override_requests AS origin
JOIN clinical.override_review_lanes AS lane ON lane.request_id = origin.id
WHERE origin.id = :'f_namespace' AND origin.pathway = 'normal' AND lane.lane = 'pharmacist';
SELECT digest AS observed FROM t046_normal_snapshot \gset t046_
\if :t046_seed_only
SELECT 'T046-PREDECESSOR|' || :'t046_observed';
\else
\if :t046_upgrade
SELECT pg_temp.t046_check('predecessor-normal-bytes-preserved', :'t046_observed' = :'f_predecessor_digest');
\endif

CREATE TEMP VIEW t046_origin AS
SELECT prescription.id, prescription.current_revision_id, prescription.patient_id, prescription.facility_id,
  prescription.prescriber_user_id, prescription.prescriber_person_id, patient.id AS managed_patient_id
FROM clinical.prescriptions AS prescription
JOIN identity.patients AS patient ON patient.person_id = prescription.patient_id
WHERE prescription.id = :'f_namespace';

CREATE TEMP TABLE t046_actors (lane text PRIMARY KEY, person_id uuid, user_id uuid, designation_id uuid);
INSERT INTO t046_actors
SELECT lane, gen_random_uuid(), gen_random_uuid(), gen_random_uuid()
FROM (VALUES ('pharmacist'), ('second_physician')) AS reviewers(lane);
BEGIN;
INSERT INTO identity.people (id, user_id, display_name, profile_status)
SELECT person_id, user_id, 'T046 synthetic ' || lane, 'active' FROM t046_actors;
DO $fixture$
DECLARE
  admitted platform.f012_source_admission%ROWTYPE;
  generation bigint;
  v_roster uuid := pg_catalog.gen_random_uuid();
BEGIN
  SELECT * INTO STRICT admitted FROM platform.f012_source_admission;
  INSERT INTO clinical.safety_source_generations (deployment_id, admission_epoch, producer_key,
    scope_key, contract_version, generation)
  VALUES (admitted.deployment_id, admitted.admission_epoch, 'f012_reviewer_roster', 'deployment', '1', 1)
  ON CONFLICT DO NOTHING;
  generation := platform.f012_roster_writer_v1(admitted.deployment_id, admitted.admission_epoch);
  INSERT INTO clinical.f012_reviewer_roster_versions (id, deployment_id, admission_epoch, revision,
    manifest_digest, approved_by_ref)
  SELECT v_roster, admitted.deployment_id, admitted.admission_epoch, generation::integer,
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(id::text || ':structural-roster', 'UTF8')), 'hex'),
    prescriber_person_id
  FROM t046_origin;
  INSERT INTO clinical.f012_reviewer_designations (id, roster_version_id, person_id, user_id,
    facility_id, lane, designation_version, valid_from, valid_until)
  SELECT designation_id, v_roster, person_id, user_id, facility_id, lane, 1,
    statement_timestamp() - interval '1 day', statement_timestamp() + interval '1 day'
  FROM t046_actors CROSS JOIN t046_origin;
  PERFORM platform.f012_roster_writer_v1(admitted.deployment_id, admitted.admission_epoch, generation);
END;
$fixture$;
COMMIT;

CREATE TEMP TABLE t046_cases (label text PRIMARY KEY, request_id uuid NOT NULL UNIQUE);
INSERT INTO t046_cases
SELECT label, gen_random_uuid() FROM (VALUES ('activation'), ('cancel'), ('rejection')) AS cases(label);
-- Variation is limited to isolated row keys and evidence-round identity;
-- case, scenario, scope and fixture bytes remain the admitted E input.
WITH snapshots AS (
  INSERT INTO clinical.f012_evidence_snapshots (patient_id, prescription_revision_id, source_set_digest,
    captured_at, technical_level, mechanism_context, mechanism_approval_ref,
    mechanism_manifest_digest, source_set_revision, payload_contract_id,
    payload_key_ref, payload_nonce, payload_ciphertext, payload_auth_tag)
  SELECT patient_id, current_revision_id,
    pg_catalog.sha256(pg_catalog.convert_to(request_id::text || ':' || :'f_fixture_digest', 'UTF8')),
    statement_timestamp(), 'T2', 'E', 't003-reusable-nonclinical-acceptance-2026-11-22.md',
    pg_catalog.decode(:'f_manifest_digest', 'hex'), 'synthetic-t046-' || label,
    contract, key_ref, nonce, ciphertext, auth_tag
  FROM t046_origin CROSS JOIN t046_payload CROSS JOIN t046_cases
  RETURNING id, mechanism_approval_ref, source_set_digest, source_set_revision
), checks AS (
  INSERT INTO clinical.prescription_safety_checks (prescription_id, prescription_revision_id,
    evidence_snapshot_id, check_digest, mechanism_context, mechanism_approval_ref, check_outcome, created_by_person_id)
  SELECT origin.id, current_revision_id, snapshots.id, source_set_digest, 'E', mechanism_approval_ref,
    'mechanism_complete', prescriber_person_id FROM snapshots CROSS JOIN t046_origin AS origin
  RETURNING id, evidence_snapshot_id, mechanism_approval_ref, check_digest
)
INSERT INTO clinical.detected_issues (prescription_id, prescription_revision_id, item_id, safety_check_id,
  category, issue_status, source_version, evidence_digest, mechanism_context, mechanism_approval_ref)
SELECT origin.id, current_revision_id, origin.id, checks.id, 'contraindicated', 'open',
  snapshots.source_set_revision, checks.check_digest, 'E', checks.mechanism_approval_ref
FROM checks JOIN snapshots ON snapshots.id = checks.evidence_snapshot_id CROSS JOIN t046_origin AS origin;

CREATE FUNCTION pg_temp.t046_create(p_label text, p_lanes integer, p_obligation boolean,
  p_audit_action text DEFAULT 'prescription.override.requested') RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_request uuid;
  v_pharmacist uuid := pg_catalog.gen_random_uuid();
  v_trace uuid := pg_catalog.gen_random_uuid();
BEGIN
  SELECT request_id INTO STRICT v_request FROM t046_cases WHERE label = p_label;
  INSERT INTO clinical.override_requests (id, issue_id, patient_id, facility_id, prescription_id, requester_person_id,
    pathway, evidence_digest, expires_at, request_payload_digest,
    rationale_contract_id, rationale_key_ref, rationale_nonce, rationale_ciphertext, rationale_auth_tag,
    alternatives_contract_id, alternatives_key_ref, alternatives_nonce, alternatives_ciphertext, alternatives_auth_tag,
    monitoring_contract_id, monitoring_key_ref, monitoring_nonce, monitoring_ciphertext, monitoring_auth_tag)
  SELECT v_request, issue.id, origin.patient_id, origin.facility_id, origin.id, origin.prescriber_person_id,
    'emergency', issue.evidence_digest, statement_timestamp() + interval '3 minutes', issue.evidence_digest,
    contract, key_ref, nonce, ciphertext, auth_tag,
    contract, key_ref, nonce, ciphertext, auth_tag,
    contract, key_ref, nonce, ciphertext, auth_tag
  FROM t046_origin AS origin CROSS JOIN t046_payload
  JOIN clinical.detected_issues AS issue
    ON issue.prescription_id = origin.id AND issue.source_version = 'synthetic-t046-' || p_label;
  INSERT INTO clinical.override_review_lanes (id, request_id, lane) VALUES (v_pharmacist, v_request, 'pharmacist');
  IF p_lanes = 2 THEN
    INSERT INTO clinical.override_review_lanes (request_id, lane) VALUES (v_request, 'second_physician');
  END IF;
  IF p_obligation THEN
    INSERT INTO clinical.emergency_pharmacist_obligations (request_id, pharmacist_lane_id, created_event_id, created_event_at)
    SELECT v_request, v_pharmacist, event.event_id, event.event_occurred_at
    FROM t046_origin AS origin
    CROSS JOIN LATERAL audit.append_event_v1(v_trace, v_trace::text, p_audit_action,
      'clinical.override_requests', 'success', origin.prescriber_user_id, origin.prescriber_person_id,
      2::smallint, origin.facility_id, origin.managed_patient_id, 'care', v_request, 1) AS event;
  END IF;
END;
$$;

CREATE FUNCTION pg_temp.t046_expect(command text, expected text, detail text) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE
  observed_constraint text;
BEGIN
  EXECUTE command;
  SET CONSTRAINTS clinical.f012_emergency_request_complete, clinical.f012_emergency_obligation_complete IMMEDIATE;
  RAISE EXCEPTION 'T046 expected denial was absent' USING ERRCODE = 'P0004';
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS observed_constraint = CONSTRAINT_NAME;
  IF SQLSTATE IS DISTINCT FROM expected
    OR (SQLERRM IS DISTINCT FROM detail AND observed_constraint IS DISTINCT FROM detail)
  THEN RAISE; END IF;
  RETURN true;
END;
$$;

SELECT pg_temp.t046_check('forced-rls-default-deny',
  count(*) = 1 AND bool_and(relrowsecurity AND relforcerowsecurity)
  AND NOT EXISTS (SELECT FROM pg_catalog.pg_policy
    WHERE polrelid = 'clinical.emergency_pharmacist_obligations'::regclass))
FROM pg_catalog.pg_class WHERE oid = 'clinical.emergency_pharmacist_obligations'::regclass;
SELECT pg_temp.t046_check('no-online-table-or-column-grants', count(*) = 5 AND bool_and(
  NOT pg_catalog.has_table_privilege(role_name, 'clinical.emergency_pharmacist_obligations',
    'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
  AND NOT pg_catalog.has_any_column_privilege(role_name, 'clinical.emergency_pharmacist_obligations',
    'SELECT, INSERT, UPDATE, REFERENCES')))
FROM unnest(ARRAY['shifaa_api', 'shifaa_worker', 'anon', 'authenticated', 'service_role']) AS roles(role_name);
SELECT pg_temp.t046_check('no-online-callable-clock-or-trigger', count(*) = 3 AND bool_and(
  NOT prosecdef AND NOT EXISTS (SELECT FROM unnest(
    ARRAY['shifaa_api', 'shifaa_worker', 'anon', 'authenticated', 'service_role']) AS roles(role_name)
    WHERE pg_catalog.has_function_privilege(role_name, oid, 'EXECUTE'))))
FROM pg_catalog.pg_proc WHERE pronamespace = 'clinical'::regnamespace AND proname IN (
  'f012_emergency_virtual_window_v1', 'f012_emergency_complete_v1', 'f012_emergency_obligation_write_v1');

SELECT pg_temp.t046_check('missing-obligation-with-two-lanes-rolls-back', pg_temp.t046_expect(
  $$SELECT pg_temp.t046_create('activation', 2, false)$$, '23514',
  'F012 emergency request requires one durable obligation'));
SELECT pg_temp.t046_check('missing-second-lane-with-obligation-rolls-back', pg_temp.t046_expect(
  $$SELECT pg_temp.t046_create('activation', 1, true)$$, '23514',
  'F012 emergency obligation requires its own pharmacist lane and second lane'));
SELECT pg_temp.t046_check('unrelated-audit-action-cannot-create-obligation', pg_temp.t046_expect(
  $$SELECT pg_temp.t046_create('activation', 2, true, 'prescription.override.decided')$$, '23514',
  'F012 emergency obligation requires its originating request and audit'));
SELECT pg_temp.t046_check('failed-creation-retains-no-emergency-effects',
  NOT EXISTS (SELECT FROM clinical.override_requests WHERE id IN (SELECT request_id FROM t046_cases))
  AND NOT EXISTS (SELECT FROM clinical.override_review_lanes WHERE request_id IN (SELECT request_id FROM t046_cases))
  AND NOT EXISTS (SELECT FROM clinical.emergency_pharmacist_obligations WHERE request_id IN (SELECT request_id FROM t046_cases))
  AND NOT EXISTS (SELECT FROM audit.events WHERE resource_id IN (SELECT request_id FROM t046_cases)));

DO $$ BEGIN
  PERFORM pg_temp.t046_create('activation', 2, true);
  PERFORM pg_temp.t046_create('cancel', 2, true);
  PERFORM pg_temp.t046_create('rejection', 2, true);
END; $$;
SELECT pg_temp.t046_check('commits-one-pending-obligation-with-exact-two-lanes', count(*) = 3 AND bool_and(
  obligation.outcome = 'pending' AND obligation.clock_version IS NULL AND obligation.reviewed_decision_id IS NULL
  AND (SELECT array_agg(lane ORDER BY lane) FROM clinical.override_review_lanes
       WHERE request_id = origin.id) = ARRAY['pharmacist', 'second_physician']::text[]
  AND EXISTS (SELECT FROM clinical.override_review_lanes
       WHERE id = obligation.pharmacist_lane_id AND request_id = origin.id AND lane = 'pharmacist')
  AND EXISTS (SELECT FROM audit.events WHERE (occurred_at, id) = (obligation.created_event_at, obligation.created_event_id)
       AND resource_id = origin.id AND action_code = 'prescription.override.requested')))
FROM clinical.override_requests AS origin JOIN t046_cases AS cases ON cases.request_id = origin.id
JOIN clinical.emergency_pharmacist_obligations AS obligation ON obligation.request_id = origin.id;

SELECT request_id AS activation FROM t046_cases WHERE label = 'activation' \gset t046_
SELECT request_id AS cancel FROM t046_cases WHERE label = 'cancel' \gset t046_
SELECT request_id AS rejection FROM t046_cases WHERE label = 'rejection' \gset t046_
SELECT to_timestamp(:'f_virtual_start'::bigint) AS virtual_start \gset t046_

-- A delivered transport record is deliberately independent of domain review.
INSERT INTO platform.outbox_events (aggregate_type, aggregate_id, aggregate_version, event_type, payload, state)
VALUES ('clinical.override_requests', :'t046_activation', 1, 'clinical.prescription_review.changed.v1', '{}', 'delivered');
SELECT pg_temp.t046_check('delivery-does-not-advance-review', count(*) = 1 AND bool_and(
  outcome = 'pending' AND reviewed_decision_id IS NULL AND clock_version IS NULL))
FROM clinical.emergency_pharmacist_obligations WHERE request_id = :'t046_activation';
SELECT pg_temp.t046_check('pending-physician-cannot-start-window', pg_temp.t046_expect(format(
  'UPDATE clinical.emergency_pharmacist_obligations SET virtual_window_started_at=%1$L::timestamptz,
    virtual_window_ends_at=%1$L::timestamptz+interval ''60 seconds'',clock_version=1 WHERE request_id=%2$L',
  :'t046_virtual_start', :'t046_activation'), '23514',
  'F012 emergency window requires its first second-physician approval'));

CREATE FUNCTION pg_temp.t046_claim(p_request uuid, p_lane text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  claim_at timestamptz := statement_timestamp();
  assignment uuid := pg_catalog.gen_random_uuid();
BEGIN
  INSERT INTO clinical.override_review_assignments (id, lane_id, assignee_person_id, assignee_user_id,
    designation_id, designation_version, roster_revision, claimed_at, expires_at)
  SELECT assignment, lane.id, actor.person_id, actor.user_id, designation.id, designation.designation_version,
    roster.revision, claim_at, LEAST(claim_at + interval '5 minutes', origin.expires_at, designation.valid_until)
  FROM clinical.override_requests AS origin
  JOIN clinical.override_review_lanes AS lane ON lane.request_id = origin.id
  JOIN t046_actors AS actor ON actor.lane = lane.lane
  JOIN clinical.f012_reviewer_designations AS designation ON designation.id = actor.designation_id
  JOIN clinical.f012_reviewer_roster_versions AS roster ON roster.id = designation.roster_version_id
  WHERE origin.id = p_request AND lane.lane = p_lane;
  UPDATE clinical.override_review_lanes SET current_assignment_id = assignment,
    assignment_version = assignment_version + 1 WHERE request_id = p_request AND lane = p_lane;
  UPDATE clinical.override_requests SET version = version + 1 WHERE id = p_request;
END;
$$;

CREATE FUNCTION pg_temp.t046_decide(p_request uuid, p_lane text, p_decision text, p_signer_role text,
  p_start timestamptz, p_record_outcome boolean) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_decision uuid := pg_catalog.gen_random_uuid();
  v_trace uuid := pg_catalog.gen_random_uuid();
  v_signature uuid := pg_catalog.gen_random_uuid();
  v_result text := CASE p_decision WHEN 'approve' THEN 'approved' ELSE 'rejected' END;
  v_digest bytea := pg_catalog.sha256(pg_catalog.convert_to(v_decision::text, 'UTF8'));
BEGIN
  INSERT INTO audit.signature_evidence (id, resource_type, resource_id, resource_version, signer_person_id,
    signer_role, decision, artifact_digest, audit_event_id, audit_event_occurred_at)
  SELECT v_signature, 'clinical.override_review_decisions', v_decision, 1, actor.person_id,
    p_signer_role, v_result, v_digest, event.event_id, event.event_occurred_at
  FROM t046_origin AS origin CROSS JOIN t046_actors AS actor
  CROSS JOIN LATERAL audit.append_event_v1(v_trace, v_trace::text, 'prescription.override.decided',
    'clinical.override_review_decisions', 'success', actor.user_id, actor.person_id, 2::smallint,
    origin.facility_id, origin.managed_patient_id, 'care', v_decision, 1) AS event
  WHERE actor.lane = p_lane;

  INSERT INTO clinical.override_review_decisions (id, request_id, lane_id, assignment_id, actor_user_id,
    actor_person_id, decision, evidence_digest, reliance_digest, request_version_at_decision,
    assignment_version_at_decision, designation_version, roster_revision, comment_contract_id,
    comment_key_ref, comment_nonce, comment_ciphertext, comment_auth_tag, signature_evidence_id)
  SELECT v_decision, origin.id, lane.id, assignment.id, assignment.assignee_user_id,
    assignment.assignee_person_id, p_decision, origin.evidence_digest, v_digest, origin.version,
    lane.assignment_version, assignment.designation_version, assignment.roster_revision, payload.contract,
    payload.key_ref, payload.nonce, payload.ciphertext, payload.auth_tag, v_signature
  FROM clinical.override_requests AS origin
  JOIN clinical.override_review_lanes AS lane ON lane.request_id = origin.id
  JOIN clinical.override_review_assignments AS assignment ON assignment.id = lane.current_assignment_id
  CROSS JOIN t046_payload AS payload
  WHERE origin.id = p_request AND lane.lane = p_lane;

  UPDATE clinical.override_review_lanes SET decision_state = v_result, decision_id = v_decision,
    assignment_version = assignment_version + 1 WHERE request_id = p_request AND lane = p_lane;
  UPDATE clinical.override_requests SET state = CASE p_decision WHEN 'reject' THEN 'rejected' ELSE state END,
    version = version + 1 WHERE id = p_request;

  IF p_start IS NOT NULL THEN
    UPDATE clinical.emergency_pharmacist_obligations SET virtual_window_started_at = p_start,
      virtual_window_ends_at = p_start + interval '60 seconds', clock_version = 1 WHERE request_id = p_request;
  END IF;
  IF p_record_outcome THEN
    UPDATE clinical.emergency_pharmacist_obligations SET outcome = 'reviewed', reviewed_decision_id = v_decision
    WHERE request_id = p_request;
  END IF;
END;
$$;

DO $$ BEGIN
  PERFORM pg_temp.t046_claim((SELECT request_id FROM t046_cases WHERE label = 'activation'), 'second_physician');
END; $$;
SELECT pg_temp.t046_check('approval-without-window-rolls-back', pg_temp.t046_expect(format(
  'SELECT pg_temp.t046_decide(%L,''second_physician'',''approve'',''second_physician'',NULL,false)',
  :'t046_activation'), '23514', 'F012 emergency second-physician approval and window must commit together'));
SELECT pg_temp.t046_check('wrong-signature-role-is-not-physician-attribution', pg_temp.t046_expect(format(
  'SELECT pg_temp.t046_decide(%L,''second_physician'',''approve'',''pharmacist'',%L,false)',
  :'t046_activation', :'t046_virtual_start'), '23514', 'F012 emergency lane identity or signature attribution mismatch'));
SELECT pg_temp.t046_check('failed-decision-leaves-clock-and-lane-unchanged', count(*) = 1 AND bool_and(
  origin.version = 2 AND lane.decision_state = 'pending' AND lane.decision_id IS NULL AND obligation.clock_version IS NULL)
  AND NOT EXISTS (SELECT FROM clinical.override_review_decisions WHERE request_id = :'t046_activation'))
FROM clinical.override_requests AS origin
JOIN clinical.override_review_lanes AS lane ON lane.request_id = origin.id AND lane.lane = 'second_physician'
JOIN clinical.emergency_pharmacist_obligations AS obligation ON obligation.request_id = origin.id
WHERE origin.id = :'t046_activation';

BEGIN;
SELECT pg_temp.t046_decide(:'t046_activation', 'second_physician', 'approve', 'second_physician',
  :'t046_virtual_start', false) IS NULL AS ignored \gset t046_
COMMIT;
SELECT pg_temp.t046_check('approved-physician-start-is-atomic-and-not-a-sign', count(*) = 1 AND bool_and(
  origin.version = 3 AND origin.state = 'live' AND obligation.outcome = 'pending' AND obligation.clock_version = 1
  AND obligation.virtual_window_started_at = :'t046_virtual_start'::timestamptz
  AND obligation.virtual_window_ends_at = :'t046_virtual_start'::timestamptz + interval '60 seconds'
  AND evidence.signer_role = 'second_physician' AND lane.decision_state = 'approved'
  AND prescription.signed_revision_id IS NULL))
FROM clinical.override_requests AS origin
JOIN clinical.prescriptions AS prescription ON prescription.id = origin.prescription_id
JOIN clinical.emergency_pharmacist_obligations AS obligation ON obligation.request_id = origin.id
JOIN clinical.override_review_lanes AS lane ON lane.request_id = origin.id AND lane.lane = 'second_physician'
JOIN clinical.override_review_decisions AS decision ON decision.id = lane.decision_id
JOIN audit.signature_evidence AS evidence ON evidence.id = decision.signature_evidence_id
WHERE origin.id = :'t046_activation';
SELECT pg_temp.t046_check('virtual-' || edge, clinical.f012_emergency_virtual_window_v1(
  o.virtual_window_started_at, o.virtual_window_ends_at, o.clock_version, o.virtual_window_started_at + delta) = expected)
FROM clinical.emergency_pharmacist_obligations AS o CROSS JOIN (VALUES
  ('before-start-is-invalid', interval '-1 second', 'invalid'),
  ('at-start-is-active', interval '0 seconds', 'active'),
  ('just-before-end-is-active', interval '59 seconds', 'active'),
  ('end-at-equality-is-expired', interval '60 seconds', 'expired'),
  ('after-end-is-expired', interval '61 seconds', 'expired')
) AS edges(edge, delta, expected) WHERE o.request_id = :'t046_activation';
SELECT pg_temp.t046_check('virtual-incomplete-or-rewritten-window-invalid',
  clinical.f012_emergency_virtual_window_v1(:'t046_virtual_start', NULL, 1, :'t046_virtual_start') = 'invalid'
  AND clinical.f012_emergency_virtual_window_v1(:'t046_virtual_start',
    :'t046_virtual_start'::timestamptz + interval '61 seconds', 1, :'t046_virtual_start') = 'invalid'
  AND clinical.f012_emergency_virtual_window_v1(:'t046_virtual_start', 'infinity', 1, :'t046_virtual_start') = 'invalid'
  AND clinical.f012_emergency_virtual_window_v1(NULL, NULL, NULL, :'t046_virtual_start') = 'unstarted');

SELECT pg_temp.t046_check('clock-reset-and-extension-denied', pg_temp.t046_expect(format(
  'UPDATE clinical.emergency_pharmacist_obligations SET clock_version=NULL,virtual_window_started_at=NULL,
    virtual_window_ends_at=NULL WHERE request_id=%L', :'t046_activation'),
  '23514', 'F012 emergency obligation history is immutable') AND pg_temp.t046_expect(format(
  'UPDATE clinical.emergency_pharmacist_obligations SET virtual_window_ends_at=virtual_window_ends_at+
    interval ''1 second'' WHERE request_id=%L', :'t046_activation'),
  '23514', 'F012 emergency obligation history is immutable'));

BEGIN;
SELECT pg_temp.t046_claim(:'t046_activation', 'pharmacist') IS NULL AS ignored \gset t046_
COMMIT;
SELECT pg_temp.t046_check('pharmacist-decision-must-record-own-obligation', pg_temp.t046_expect(format(
  'SELECT pg_temp.t046_decide(%L,''pharmacist'',''approve'',''pharmacist'',NULL,false)', :'t046_activation'),
  '23514', 'F012 emergency review requires its own pharmacist decision'));
BEGIN;
SELECT pg_temp.t046_decide(:'t046_activation', 'pharmacist', 'approve', 'pharmacist', NULL, true)
  IS NULL AS ignored \gset t046_
COMMIT;
SELECT pg_temp.t046_check('pharmacist-review-retains-original-virtual-window', count(*) = 1 AND bool_and(
  obligation.outcome = 'reviewed' AND obligation.reviewed_decision_id = lane.decision_id
  AND obligation.clock_version = 1 AND obligation.virtual_window_started_at = :'t046_virtual_start'::timestamptz
  AND clinical.f012_emergency_virtual_window_v1(obligation.virtual_window_started_at,
    obligation.virtual_window_ends_at, obligation.clock_version, obligation.virtual_window_ends_at) = 'expired'))
FROM clinical.emergency_pharmacist_obligations AS obligation
JOIN clinical.override_review_lanes AS lane ON lane.id = obligation.pharmacist_lane_id AND lane.lane = 'pharmacist'
WHERE obligation.request_id = :'t046_activation';

SELECT pg_temp.t046_check('terminal-state-without-blocked-history-denied', pg_temp.t046_expect(format(
  'UPDATE clinical.override_requests SET state=''cancelled'', version=version+1 WHERE id=%L', :'t046_cancel'),
  '23514', 'F012 terminal emergency request must retain its blocked obligation'));
BEGIN;
UPDATE clinical.override_requests SET state = 'cancelled', version = version + 1 WHERE id = :'t046_cancel';
UPDATE clinical.emergency_pharmacist_obligations SET outcome = 'blocked_unreviewed', terminal_reason = 'cancelled'
WHERE request_id = :'t046_cancel';
COMMIT;
SELECT pg_temp.t046_check('terminal-retains-unreviewed-history', count(*) = 1 AND bool_and(
  origin.state = 'cancelled' AND obligation.outcome = 'blocked_unreviewed'
  AND obligation.terminal_reason = origin.state AND obligation.reviewed_decision_id IS NULL))
FROM clinical.emergency_pharmacist_obligations AS obligation
JOIN clinical.override_requests AS origin ON origin.id = obligation.request_id WHERE origin.id = :'t046_cancel';
SELECT pg_temp.t046_check('blocked-history-cannot-be-deleted-or-reopened', pg_temp.t046_expect(format(
  'DELETE FROM clinical.emergency_pharmacist_obligations WHERE request_id=%L', :'t046_cancel'),
  '23514', 'F012 emergency obligation history cannot be removed') AND pg_temp.t046_expect(format(
  'UPDATE clinical.emergency_pharmacist_obligations SET outcome=''pending'',terminal_reason=NULL WHERE request_id=%L',
  :'t046_cancel'), '23514', 'F012 emergency obligation history is immutable'));

BEGIN;
SELECT pg_temp.t046_claim(:'t046_rejection', 'pharmacist') IS NULL AS ignored \gset t046_
COMMIT;
BEGIN;
SELECT pg_temp.t046_decide(:'t046_rejection', 'pharmacist', 'reject', 'pharmacist', NULL, true)
  IS NULL AS ignored \gset t046_
COMMIT;
SELECT pg_temp.t046_check('early-pharmacist-rejection-is-reviewed-but-never-activated', count(*) = 1 AND bool_and(
  origin.state = 'rejected' AND obligation.outcome = 'reviewed' AND obligation.reviewed_decision_id IS NOT NULL
  AND obligation.clock_version IS NULL AND physician.decision_state = 'pending'))
FROM clinical.override_requests AS origin
JOIN clinical.emergency_pharmacist_obligations AS obligation ON obligation.request_id = origin.id
JOIN clinical.override_review_lanes AS physician ON physician.request_id = origin.id AND physician.lane = 'second_physician'
WHERE origin.id = :'t046_rejection';

SELECT pg_temp.t046_check('normal-request-lane-unchanged-and-obligation-free',
  count(*) = 1 AND bool_and(digest = :'t046_observed')
  AND NOT EXISTS (SELECT FROM clinical.emergency_pharmacist_obligations WHERE request_id = :'f_namespace'))
FROM t046_normal_snapshot;
SELECT 'T046_COMPLETE|' || :'f_mode';
\endif
