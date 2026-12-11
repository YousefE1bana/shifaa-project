\set ON_ERROR_STOP on

CREATE FUNCTION pg_temp.t032_check(label text, ok boolean) RETURNS text LANGUAGE sql AS $$
  SELECT 'T032|' || label || '|' || CASE WHEN ok IS TRUE THEN 'pass' ELSE 'fail' END;
$$;

CREATE FUNCTION pg_temp.t032_expect(statement text, expected text, expected_message text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE statement;
  SET CONSTRAINTS ALL IMMEDIATE;
  RETURN false;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE = expected AND (expected_message IS NULL OR SQLERRM = expected_message);
END;
$$;

SELECT gen_random_uuid() AS prescriber, gen_random_uuid() AS prescriber_account,
       gen_random_uuid() AS reviewer, gen_random_uuid() AS reviewer_account,
       gen_random_uuid() AS patient, gen_random_uuid() AS facility, gen_random_uuid() AS encounter,
       gen_random_uuid() AS prescription, gen_random_uuid() AS revision, gen_random_uuid() AS item,
       gen_random_uuid() AS roster, gen_random_uuid() AS designation,
       gen_random_uuid() AS normal_request, gen_random_uuid() AS race_request,
       gen_random_uuid() AS race_lane, gen_random_uuid() AS decision_request,
       gen_random_uuid() AS decision_lane, gen_random_uuid() AS decision_id,
       gen_random_uuid() AS assignment_id, gen_random_uuid() AS signature_id
\gset f_

SELECT deployment_id AS deployment, admission_epoch AS epoch FROM platform.f012_source_admission
\gset f_

CREATE TEMP VIEW t032_payload AS
SELECT 'F012_PAYLOAD_AES_256_GCM_V1' AS contract, 'synthetic-t032' AS key_ref,
       decode(repeat('aa',12),'hex') AS nonce, decode('bb','hex') AS ciphertext,
       decode(repeat('cc',16),'hex') AS auth_tag;

BEGIN;
INSERT INTO clinical.safety_source_generations
VALUES (:'f_deployment', :'f_epoch', 'f012_reviewer_roster', 'deployment', '1', 1, NULL);
SELECT platform.f012_roster_writer_v1(:'f_deployment', :'f_epoch');
INSERT INTO identity.people(id, user_id, display_name, profile_status) VALUES
  (:'f_prescriber', :'f_prescriber_account', 'T032 synthetic prescriber', 'active'),
  (:'f_reviewer', :'f_reviewer_account', 'T032 synthetic reviewer', 'active'),
  (:'f_patient', gen_random_uuid(), 'T032 synthetic patient', 'active');
INSERT INTO identity.patients(person_id, medical_record_number, record_status)
VALUES (:'f_patient', 'SYNTHETIC-T032', 'active');
INSERT INTO identity.facilities(id, facility_type, name_ar, name_en, facility_status,
  governorate_code, city, district, address_line, created_by_person_id)
VALUES (:'f_facility', 'clinic', 'عيادة اختبار', 'T032 synthetic clinic', 'active',
  'C', 'Cairo', 'Test', 'Synthetic location', :'f_prescriber');
INSERT INTO clinical.encounters(id, patient_person_id, facility_id, responsible_clinician_id, encounter_type)
VALUES (:'f_encounter', :'f_patient', :'f_facility', :'f_prescriber', 'consultation');
INSERT INTO clinical.prescriptions(id, patient_id, facility_id, encounter_id, prescriber_user_id,
  prescriber_person_id, substitution_allowed, expires_at, current_revision_id)
VALUES (:'f_prescription', :'f_patient', :'f_facility', :'f_encounter', :'f_prescriber_account',
  :'f_prescriber', false, clock_timestamp() + interval '1 day', :'f_revision');
INSERT INTO clinical.prescription_revisions(id, prescription_id, prescription_version, actor_user_id,
  actor_person_id, content_digest, payload_contract_id, payload_key_ref, payload_nonce,
  payload_ciphertext, payload_auth_tag)
SELECT :'f_revision', :'f_prescription', 1, :'f_prescriber_account', :'f_prescriber',
       decode(repeat('01',32),'hex'), contract, key_ref, nonce, ciphertext, auth_tag
FROM t032_payload;
INSERT INTO clinical.prescription_items(prescription_revision_id, item_id, fixture_case_id,
  immutable_input_digest, item_status, payload_contract_id, payload_key_ref, payload_nonce,
  payload_ciphertext, payload_auth_tag)
SELECT :'f_revision', :'f_item', 'SYNTHETIC_CASE_0001', decode(repeat('02',32),'hex'),
       'SYNTHETIC_ITEM_STATUS', contract, key_ref, nonce, ciphertext, auth_tag FROM t032_payload;

WITH snapshots AS (
  INSERT INTO clinical.f012_evidence_snapshots(patient_id, prescription_revision_id, source_set_digest,
    captured_at, technical_level, mechanism_context, mechanism_approval_ref,
    mechanism_manifest_digest, source_set_revision, payload_contract_id,
    payload_key_ref, payload_nonce, payload_ciphertext, payload_auth_tag)
  SELECT :'f_patient', :'f_revision', decode(repeat(digest,32),'hex'), now(), 'T2',
         context, 'synthetic-t032-mechanism', decode(repeat('19',32),'hex'), 'synthetic-t032-source',
         contract, key_ref, nonce, ciphertext, auth_tag
  FROM t032_payload CROSS JOIN
    (VALUES ('W-M','10'), ('W-NA','11'), ('N','12'), ('N','13'), ('E','14'), ('N','16'), ('N','17')) fixture(context,digest)
  RETURNING id, mechanism_context, mechanism_approval_ref, source_set_digest
), checks AS (
  INSERT INTO clinical.prescription_safety_checks(prescription_id, prescription_revision_id,
    evidence_snapshot_id, check_digest, mechanism_context, mechanism_approval_ref, check_outcome, created_by_person_id)
  SELECT :'f_prescription', :'f_revision', id, source_set_digest, mechanism_context,
         mechanism_approval_ref, 'mechanism_complete', :'f_prescriber'
  FROM snapshots RETURNING id, mechanism_context, mechanism_approval_ref, check_digest
)
INSERT INTO clinical.detected_issues(prescription_id, prescription_revision_id, item_id, safety_check_id,
  category, issue_status, source_version, evidence_digest, mechanism_context, mechanism_approval_ref)
SELECT :'f_prescription', :'f_revision', :'f_item', id,
       CASE WHEN mechanism_context IN ('N','E') THEN 'contraindicated' ELSE 'warning' END,
       'open', 'synthetic-t032', check_digest, mechanism_context, mechanism_approval_ref FROM checks;

INSERT INTO clinical.f012_reviewer_roster_versions(id, deployment_id, admission_epoch, revision,
  manifest_digest, approved_by_ref)
VALUES (:'f_roster', :'f_deployment', :'f_epoch', 1, repeat('a',64), :'f_prescriber');
INSERT INTO clinical.f012_reviewer_designations(id, roster_version_id, person_id, user_id, facility_id,
  lane, designation_version, valid_from, valid_until)
VALUES (:'f_designation', :'f_roster', :'f_reviewer', :'f_reviewer_account', :'f_facility',
  'pharmacist', 1, clock_timestamp() - interval '1 day', clock_timestamp() + interval '1 day');
SELECT platform.f012_roster_writer_v1(:'f_deployment', :'f_epoch', 1);
COMMIT;

SELECT pg_temp.t032_check('forced-rls-' || relname, relrowsecurity AND relforcerowsecurity)
FROM pg_class WHERE oid IN ('clinical.warning_acknowledgements'::regclass, 'clinical.override_requests'::regclass,
  'clinical.override_review_lanes'::regclass, 'clinical.override_review_assignments'::regclass,
  'clinical.override_review_decisions'::regclass) ORDER BY relname;
SELECT pg_temp.t032_check('non-owner-api',
  NOT rolsuper AND NOT rolbypassrls AND NOT EXISTS (
    SELECT FROM pg_class WHERE oid = 'clinical.override_requests'::regclass
      AND pg_has_role('shifaa_api', relowner, 'MEMBER')
  )) FROM pg_roles WHERE rolname = 'shifaa_api';
SELECT pg_temp.t032_check('invoker-only-guard-functions',
  count(*) = 3 AND bool_and(NOT prosecdef
    AND NOT has_function_privilege('shifaa_api', oid, 'EXECUTE')
    AND NOT has_function_privilege('authenticated', oid, 'EXECUTE')
    AND NOT has_function_privilege('service_role', oid, 'EXECUTE')))
FROM pg_proc WHERE pronamespace = 'clinical'::regnamespace
  AND proname IN ('f012_review_insert_guard_v1','f012_review_history_guard_v1','f012_review_commit_guard_v1');

PREPARE t032_ack(text, text, uuid, boolean, text) AS
INSERT INTO clinical.warning_acknowledgements(issue_id, evidence_digest, actor_user_id, actor_person_id,
  structured_reason, justification_contract_id, justification_key_ref, justification_nonce, justification_ciphertext, justification_auth_tag, monitoring_contract_id, monitoring_key_ref, monitoring_nonce, monitoring_ciphertext, monitoring_auth_tag,
  mechanism_context, acknowledgement_digest)
SELECT issue.id, issue.evidence_digest, $3, :'f_prescriber', $5, contract, key_ref, nonce, ciphertext, auth_tag,
       CASE WHEN $4 THEN contract END, CASE WHEN $4 THEN key_ref END, CASE WHEN $4 THEN nonce END,
       CASE WHEN $4 THEN ciphertext END, CASE WHEN $4 THEN auth_tag END,
       $2, decode(repeat('15',32),'hex')
FROM clinical.detected_issues issue CROSS JOIN t032_payload WHERE issue.evidence_digest = decode(repeat($1,32),'hex');

SELECT pg_temp.t032_check('wm-requires-monitoring', pg_temp.t032_expect(
  format('EXECUTE t032_ack(%L,%L,%L,false,%L)', '10','W-M',:'f_prescriber_account','synthetic'), '23514'));
SELECT pg_temp.t032_check('reason-required', pg_temp.t032_expect(
  format('EXECUTE t032_ack(%L,%L,%L,false,%L)', '11','W-NA',:'f_prescriber_account',' '), '23514'));
SELECT pg_temp.t032_check('warning-category-bound', pg_temp.t032_expect(
  format('EXECUTE t032_ack(%L,%L,%L,false,%L)', '12','W-NA',:'f_prescriber_account','synthetic'), '23514'));
SELECT pg_temp.t032_check('warning-actor-bound', pg_temp.t032_expect(
  format('EXECUTE t032_ack(%L,%L,%L,false,%L)', '11','W-NA',:'f_reviewer_account','synthetic'), '23514'));
EXECUTE t032_ack('10','W-M',:'f_prescriber_account',true,'synthetic');
EXECUTE t032_ack('11','W-NA',:'f_prescriber_account',false,'synthetic');
SELECT pg_temp.t032_check('accepted-warning-envelopes', count(*) = 2) FROM clinical.warning_acknowledgements;
SELECT pg_temp.t032_check('append-only-warning', pg_temp.t032_expect(
  'UPDATE clinical.warning_acknowledgements SET structured_reason = ''different''', '23514'));

PREPARE t032_request(uuid, uuid, text, text, interval, uuid, interval) AS
INSERT INTO clinical.override_requests(id, issue_id, patient_id, facility_id, prescription_id,
  requester_person_id, pathway, evidence_digest, expires_at, predecessor_request_id,
  rationale_contract_id, rationale_key_ref, rationale_nonce, rationale_ciphertext, rationale_auth_tag, alternatives_contract_id, alternatives_key_ref, alternatives_nonce, alternatives_ciphertext, alternatives_auth_tag, monitoring_contract_id, monitoring_key_ref, monitoring_nonce, monitoring_ciphertext, monitoring_auth_tag, created_at)
SELECT $1, issue.id, $2, :'f_facility', :'f_prescription', :'f_prescriber',
       $4, issue.evidence_digest, statement_timestamp() + $5, $6,
       contract, key_ref, nonce, ciphertext, auth_tag,
       contract, key_ref, nonce, ciphertext, auth_tag,
       contract, key_ref, nonce, ciphertext, auth_tag, statement_timestamp() + $7
FROM clinical.detected_issues issue CROSS JOIN t032_payload WHERE issue.evidence_digest = decode(repeat($3,32),'hex');

SELECT pg_temp.t032_check('request-expiry-equality-denied', pg_temp.t032_expect(
  format('EXECUTE t032_request(gen_random_uuid(),%L,%L,%L,%L,NULL,interval ''0'')', :'f_patient','12','normal','0 seconds'), '23514'));
SELECT pg_temp.t032_check('request-expiry-over-max-denied', pg_temp.t032_expect(
  format('EXECUTE t032_request(gen_random_uuid(),%L,%L,%L,%L,NULL,interval ''0'')', :'f_patient','12','normal','30 minutes 1 second'), '23514'));
SELECT pg_temp.t032_check('request-clock-must-be-database-derived', pg_temp.t032_expect(
  format('EXECUTE t032_request(gen_random_uuid(),%L,%L,%L,%L,NULL,%L)', :'f_patient','12','normal','40 minutes','20 minutes'),
  '23514', 'F012 invalid review insertion binding'));
SELECT pg_temp.t032_check('wrong-pathway-denied', pg_temp.t032_expect(
  format('EXECUTE t032_request(gen_random_uuid(),%L,%L,%L,%L,NULL,interval ''0'')', :'f_patient','12','emergency','30 minutes'), '23514'));
SELECT pg_temp.t032_check('missing-normal-lane-denied', pg_temp.t032_expect(
  format('EXECUTE t032_request(gen_random_uuid(),%L,%L,%L,%L,NULL,interval ''0'')', :'f_patient','12','normal','30 minutes'), '23514'));

BEGIN;
EXECUTE t032_request(:'f_normal_request',:'f_patient','12','normal','12 minutes',NULL,interval '0');
INSERT INTO clinical.override_review_lanes(request_id,lane) VALUES (:'f_normal_request','pharmacist');
EXECUTE t032_request(:'f_race_request',:'f_patient','13','normal','30 minutes',NULL,interval '0');
INSERT INTO clinical.override_review_lanes(id,request_id,lane) VALUES (:'f_race_lane',:'f_race_request','pharmacist');
COMMIT;

SELECT pg_temp.t032_check('explicit-shorter-expiry', expires_at = created_at + interval '12 minutes')
FROM clinical.override_requests WHERE id = :'f_normal_request';
SELECT pg_temp.t032_check('inclusive-request-creation-ceiling', expires_at = created_at + interval '30 minutes')
FROM clinical.override_requests WHERE id = :'f_race_request';
SELECT pg_temp.t032_check('initial-unassigned-revision', count(*) = 2 AND bool_and(
  assignment_version = 1 AND current_assignment_id IS NULL AND decision_state = 'pending'))
FROM clinical.override_review_lanes;
SELECT pg_temp.t032_check('request-expiry-immutable', pg_temp.t032_expect(
  format('UPDATE clinical.override_requests SET expires_at=expires_at+interval ''1 minute'',version=2 WHERE id=%L', :'f_normal_request'), '23514'));
SELECT pg_temp.t032_check('one-live-evidence-pathway', pg_temp.t032_expect(
  format('EXECUTE t032_request(gen_random_uuid(),%L,%L,%L,%L,NULL,interval ''0'')', :'f_patient','12','normal','30 minutes'), '23505'));
SELECT pg_temp.t032_check('live-predecessor-denied', pg_temp.t032_expect(
  format('EXECUTE t032_request(gen_random_uuid(),%L,%L,%L,%L,%L,interval ''0'')', :'f_patient','13','normal','30 minutes',:'f_normal_request'), '23514'));
SELECT pg_temp.t032_check('missing-emergency-lanes-denied', pg_temp.t032_expect(
  format('EXECUTE t032_request(gen_random_uuid(),%L,%L,%L,%L,NULL,interval ''0'')', :'f_patient','14','emergency','30 minutes'), '23514'));
SELECT pg_temp.t032_check('rejection-needs-decision', pg_temp.t032_expect(
  format('UPDATE clinical.override_requests SET state=''rejected'',version=2 WHERE id=%L', :'f_normal_request'), '23514'));
SELECT pg_temp.t032_check('stale-request-version-denied', pg_temp.t032_expect(
  format('UPDATE clinical.override_requests SET state=''invalidated'' WHERE id=%L', :'f_normal_request'), '23514'));

SELECT gen_random_uuid() AS request_id, gen_random_uuid() AS lane_id, gen_random_uuid() AS assignment_id
\gset no_cas_
SELECT pg_temp.t032_check('new-request-insert-does-not-count-as-a-cas', pg_temp.t032_expect(
  format($sql$
    EXECUTE t032_request(%1$L,%2$L,'17','normal','12 minutes',NULL,interval '0');
    INSERT INTO clinical.override_review_lanes(id,request_id,lane) VALUES (%3$L,%1$L,'pharmacist');
    INSERT INTO clinical.override_review_assignments(id,lane_id,assignee_person_id,assignee_user_id,
      designation_id,designation_version,roster_revision,claimed_at,expires_at)
    VALUES (%4$L,%3$L,%5$L,%6$L,%7$L,1,1,statement_timestamp(),statement_timestamp()+interval '5 minutes');
    UPDATE clinical.override_review_lanes SET current_assignment_id=%4$L, assignment_version=2 WHERE id=%3$L;
  $sql$, :'no_cas_request_id', :'f_patient', :'no_cas_lane_id', :'no_cas_assignment_id',
         :'f_reviewer', :'f_reviewer_account', :'f_designation'),
  '23514', 'F012 lane advance requires a distinct guarded request advance')
  AND NOT EXISTS (SELECT FROM clinical.override_requests WHERE id=:'no_cas_request_id')
  AND NOT EXISTS (SELECT FROM clinical.override_review_lanes WHERE id=:'no_cas_lane_id')
  AND NOT EXISTS (SELECT FROM clinical.override_review_assignments WHERE id=:'no_cas_assignment_id'));

BEGIN;
UPDATE clinical.override_requests SET state = 'invalidated', version = 2 WHERE id = :'f_normal_request';
SELECT pg_temp.t032_check('terminal-request-no-reopen', pg_temp.t032_expect(
  format('UPDATE clinical.override_requests SET state=''live'',version=3 WHERE id=%L', :'f_normal_request'), '23514'));
COMMIT;

SELECT pg_temp.t032_check('retry-requires-terminal-predecessor', pg_temp.t032_expect(
  format('EXECUTE t032_request(gen_random_uuid(),%L,%L,%L,%L,NULL,interval ''0'')', :'f_patient','16','normal','30 minutes'),
  '23514', 'F012 invalid review insertion binding'));

PREPARE t032_claim(uuid, uuid, interval, interval) AS
INSERT INTO clinical.override_review_assignments(lane_id,assignee_person_id,assignee_user_id,
  designation_id,designation_version,roster_revision,claimed_at,expires_at)
VALUES (:'f_race_lane',$1,$2,:'f_designation',1,1,
        statement_timestamp() - $4,statement_timestamp() + $3);
SELECT pg_temp.t032_check('seven-minute-lease-denied', pg_temp.t032_expect(
  format('EXECUTE t032_claim(%L,%L,%L,%L)', :'f_reviewer',:'f_reviewer_account','7 minutes','0 seconds'), '23514'));
SELECT pg_temp.t032_check('expired-assignment-denied', pg_temp.t032_expect(
  format('EXECUTE t032_claim(%L,%L,%L,%L)', :'f_reviewer',:'f_reviewer_account','0 seconds','1 minute'), '23514'));
SELECT pg_temp.t032_check('lease-must-match-database-bound', pg_temp.t032_expect(
  format('EXECUTE t032_claim(%L,%L,%L,%L)', :'f_reviewer',:'f_reviewer_account','3 minutes','0 seconds'),
  '23514', 'F012 invalid review insertion binding'));
SELECT pg_temp.t032_check('assignment-account-substitution-denied', pg_temp.t032_expect(
  format('EXECUTE t032_claim(%L,%L,%L,%L)', :'f_reviewer',:'f_prescriber_account','5 minutes','0 seconds'),
  '23514', 'F012 invalid review insertion binding'));
SELECT pg_temp.t032_check('assignment-owner-independence-denied', pg_temp.t032_expect(
  format('EXECUTE t032_claim(%L,%L,%L,%L)', :'f_prescriber',:'f_prescriber_account','5 minutes','0 seconds'),
  '23514', 'F012 invalid review insertion binding'));
SELECT pg_temp.t032_check('assignment-needs-current-pointer', pg_temp.t032_expect(
  format('EXECUTE t032_claim(%L,%L,%L,%L)', :'f_reviewer',:'f_reviewer_account','5 minutes','0 seconds'),
  '23514', 'F012 incomplete review lane binding'));

BEGIN;
EXECUTE t032_request(:'f_decision_request',:'f_patient','16','normal','30 minutes',:'f_normal_request',interval '0');
INSERT INTO clinical.override_review_lanes(id, request_id, lane) VALUES
  (:'f_decision_lane', :'f_decision_request', 'pharmacist');
COMMIT;
SELECT pg_temp.t032_check('fresh-request-keeps-invalidated-predecessor',
  EXISTS (SELECT FROM clinical.override_requests saved WHERE saved.id = :'f_decision_request'
    AND saved.state = 'live' AND saved.predecessor_request_id = :'f_normal_request') AND
  EXISTS (SELECT FROM clinical.override_requests predecessor WHERE predecessor.id = :'f_normal_request'
    AND predecessor.state = 'invalidated' AND predecessor.version = 2));

BEGIN;
UPDATE clinical.override_requests SET version=2 WHERE id=:'f_decision_request' AND version=1;
INSERT INTO clinical.override_review_assignments(id,lane_id,assignee_person_id,assignee_user_id,
  designation_id,designation_version,roster_revision,claimed_at,expires_at)
VALUES (:'f_assignment_id',:'f_decision_lane',:'f_reviewer',:'f_reviewer_account',:'f_designation',1,1,
  statement_timestamp(),statement_timestamp()+interval '5 minutes');
UPDATE clinical.override_review_lanes SET current_assignment_id=:'f_assignment_id',assignment_version=2
WHERE id=:'f_decision_lane' AND assignment_version=1;
COMMIT;
SELECT pg_temp.t032_check('claim-no-renewal', pg_temp.t032_expect(
  format('UPDATE clinical.override_review_assignments SET expires_at=expires_at+interval ''1 second'' WHERE id=%L',
    :'f_assignment_id'), '23514'));
SELECT pg_temp.t032_check('second-open-holder-denied',pg_temp.t032_expect(format(
  'INSERT INTO clinical.override_review_assignments(lane_id,assignee_person_id,assignee_user_id,
    designation_id,designation_version,roster_revision,claimed_at,expires_at)
   SELECT lane_id,assignee_person_id,assignee_user_id,designation_id,designation_version,roster_revision,
          statement_timestamp(),statement_timestamp()+interval ''5 minutes''
   FROM clinical.override_review_assignments WHERE id=%L', :'f_assignment_id'), '23505'));

PREPARE t032_decision(integer, uuid) AS
INSERT INTO clinical.override_review_decisions(id,request_id,lane_id,assignment_id,actor_user_id,
  actor_person_id,decision,evidence_digest,reliance_digest,request_version_at_decision,
  assignment_version_at_decision,designation_version,roster_revision,comment_contract_id, comment_key_ref, comment_nonce, comment_ciphertext, comment_auth_tag,signature_evidence_id)
SELECT :'f_decision_id',:'f_decision_request',:'f_decision_lane',:'f_assignment_id',:'f_reviewer_account',
       :'f_reviewer','reject',decode(repeat('16',32),'hex'),decode(repeat('18',32),'hex'),
       $1,2,1,1,contract,key_ref,nonce,ciphertext,auth_tag,$2 FROM t032_payload;

BEGIN;
-- Synthetic structural signature evidence only. No runtime sign operation or
-- reviewer authority is established by this administrator fixture.
INSERT INTO audit.signature_evidence(id,resource_type,resource_id,resource_version,signer_person_id,
  signer_role,decision,artifact_digest,audit_event_id,audit_event_occurred_at)
SELECT :'f_signature_id','clinical.override_review_decisions',:'f_decision_id',1,:'f_reviewer',
  'medical_reviewer','rejected',decode(repeat('18',32),'hex'),event_id,event_occurred_at
FROM audit.append_event_v1(gen_random_uuid(),'t032-structural-review','review.synthetic_fixture',
  'clinical.override_review_decisions','success',NULL,:'f_reviewer',NULL,NULL,NULL,
  'audit_review',:'f_decision_id',1);
SELECT pg_temp.t032_check('stale-decision-version-denied',pg_temp.t032_expect(
  format('EXECUTE t032_decision(1,%L)', :'f_signature_id'),'23514'));
SELECT pg_temp.t032_check('unbound-signature-denied',pg_temp.t032_expect(
  'EXECUTE t032_decision(2,gen_random_uuid())','23514'));
EXECUTE t032_decision(2,:'f_signature_id');
UPDATE clinical.override_review_lanes SET decision_state='rejected', decision_id=:'f_decision_id',
  assignment_version=3 WHERE id=:'f_decision_lane' AND assignment_version=2;
UPDATE clinical.override_requests SET state='rejected',version=3 WHERE id=:'f_decision_request' AND version=2;
COMMIT;
SELECT pg_temp.t032_check('terminal-decision-recorded', request.state='rejected' AND request.version=3
  AND lane.assignment_version=3 AND lane.decision_state='rejected' AND decision.decision='reject')
FROM clinical.override_requests request JOIN clinical.override_review_lanes lane ON lane.request_id=request.id
JOIN clinical.override_review_decisions decision ON decision.id=lane.decision_id WHERE request.id=:'f_decision_request';
SELECT pg_temp.t032_check('terminal-late-decision-denied',pg_temp.t032_expect(
  format('EXECUTE t032_decision(3,%L)', :'f_signature_id'),'23514'));
SELECT pg_temp.t032_check('decision-history-immutable',pg_temp.t032_expect(
  format('DELETE FROM clinical.override_review_decisions WHERE id=%L', :'f_decision_id'),'23514'));
SELECT pg_temp.t032_check('terminal-version-alone-denied',pg_temp.t032_expect(
  format('UPDATE clinical.override_requests SET version=4 WHERE id=%L', :'f_decision_request'),'23514'));
SELECT pg_temp.t032_check('release-without-request-advance-denied', pg_temp.t032_expect(
  format($sql$
    UPDATE clinical.override_review_assignments SET released_at=clock_timestamp() WHERE id=%L;
    UPDATE clinical.override_review_lanes SET current_assignment_id=NULL, assignment_version=4 WHERE id=%L;
  $sql$, :'f_assignment_id', :'f_decision_lane'),
  '23514', 'F012 lane advance requires a distinct guarded request advance'));

BEGIN;
UPDATE clinical.override_requests SET version=4 WHERE id=:'f_decision_request' AND version=3;
UPDATE clinical.override_review_assignments SET released_at=clock_timestamp() WHERE id=:'f_assignment_id';
UPDATE clinical.override_review_lanes SET current_assignment_id=NULL, assignment_version=4
WHERE id=:'f_decision_lane' AND assignment_version=3;
COMMIT;
SELECT pg_temp.t032_check('terminal-own-release-preserves-rejection', request.state='rejected'
  AND request.version=4 AND lane.assignment_version=4 AND lane.current_assignment_id IS NULL
  AND lane.decision_id=:'f_decision_id' AND assignment.released_at IS NOT NULL)
FROM clinical.override_requests request JOIN clinical.override_review_lanes lane ON lane.request_id=request.id
JOIN clinical.override_review_assignments assignment ON assignment.lane_id=lane.id WHERE request.id=:'f_decision_request';

SET SESSION AUTHORIZATION shifaa_api;
SELECT pg_temp.t032_check('non-owner-direct-request-denied',
  pg_temp.t032_expect('SELECT * FROM clinical.override_requests', '42501'));
SELECT pg_temp.t032_check('non-owner-direct-protected-payload-denied',
  pg_temp.t032_expect('SELECT justification_ciphertext FROM clinical.warning_acknowledgements', '42501'));
SELECT pg_temp.t032_check('non-owner-direct-lane-update-denied',
  pg_temp.t032_expect('UPDATE clinical.override_review_lanes SET assignment_version=2', '42501'));
RESET SESSION AUTHORIZATION;

SELECT pg_temp.t032_check('online-role-grants-denied', bool_and(
  NOT has_table_privilege(role_name, relation, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
)) FROM unnest(ARRAY['anon','authenticated','service_role','shifaa_api','shifaa_worker']) AS roles(role_name)
CROSS JOIN unnest(ARRAY[
  'clinical.warning_acknowledgements'::regclass, 'clinical.override_requests'::regclass,
  'clinical.override_review_lanes'::regclass, 'clinical.override_review_assignments'::regclass,
  'clinical.override_review_decisions'::regclass
]) AS review_relations(relation);

-- The grant is confined to this disposable transaction. Prove actual row
-- filtering even when schema/table privileges are present under a non-owner.
BEGIN;
GRANT SELECT ON clinical.override_requests, clinical.warning_acknowledgements TO shifaa_api;
SET SESSION AUTHORIZATION shifaa_api;
SELECT pg_temp.t032_check('forced-rls-no-review-metadata', count(*) = 0) FROM clinical.override_requests;
SELECT pg_temp.t032_check('forced-rls-no-warning-payload', count(*) = 0) FROM clinical.warning_acknowledgements;
ROLLBACK;

SELECT 'T032_RACE', :'f_race_request', :'f_race_lane', :'f_reviewer', :'f_reviewer_account', :'f_designation';
SELECT 'T032_COMPLETE';
