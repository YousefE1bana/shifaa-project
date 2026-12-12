-- T035 normal pharmacist decision. The signer label on this synthetic
-- artifact records the existing lane; it confers no identity or permission.
BEGIN;

ALTER TABLE audit.signature_evidence DROP CONSTRAINT signature_evidence_signer_role_check;
ALTER TABLE audit.signature_evidence ADD CONSTRAINT signature_evidence_signer_role_check CHECK (
  signer_role IN ('super_admin','support_admin','medical_reviewer','facility_approver','finance_reviewer')
  OR (resource_type = 'clinical.override_review_decisions' AND signer_role = 'pharmacist')
);

GRANT USAGE ON SCHEMA audit TO shifaa_f012_review_mutation_executor;
GRANT SELECT (id, resource_type, resource_id, resource_version, signer_person_id, artifact_digest, decision)
  ON audit.signature_evidence TO shifaa_f012_review_mutation_executor;
GRANT INSERT (id, resource_type, resource_id, resource_version, signer_person_id, signer_role, decision,
  artifact_digest, signed_at, audit_event_id, audit_event_occurred_at)
  ON audit.signature_evidence TO shifaa_f012_review_mutation_executor;

CREATE POLICY f012_normal_decision_exact_signature ON audit.signature_evidence
  FOR SELECT TO shifaa_f012_review_mutation_executor USING (
    session_user = 'shifaa_api' AND platform.context_action() = 'decideOverride'
    AND resource_type = 'clinical.override_review_decisions' AND resource_version = 1
    AND resource_id::text = pg_catalog.current_setting('shifaa.f012_normal_decision', true)
    AND signer_person_id = platform.context_person_id()
  );
CREATE POLICY f012_normal_decision_insert_signature ON audit.signature_evidence
  FOR INSERT TO shifaa_f012_review_mutation_executor WITH CHECK (
    session_user = 'shifaa_api' AND platform.context_action() = 'decideOverride'
    AND resource_type = 'clinical.override_review_decisions' AND resource_version = 1
    AND resource_id::text = pg_catalog.current_setting('shifaa.f012_normal_decision', true)
    AND signer_person_id = platform.context_person_id() AND signer_role = 'pharmacist'
  );
GRANT SELECT (request_payload_digest) ON clinical.override_requests TO shifaa_f012_review_mutation_executor;
GRANT UPDATE (decision_id, decision_state) ON clinical.override_review_lanes TO shifaa_f012_review_mutation_executor;
CREATE POLICY f012_normal_decision_exact_lane ON clinical.override_review_lanes
  AS RESTRICTIVE FOR UPDATE TO shifaa_f012_review_mutation_executor USING (
    platform.context_action() IS DISTINCT FROM 'decideOverride'
    OR (lane = 'pharmacist' AND request_id = platform.context_case_id()
      AND request_id::text = pg_catalog.current_setting('shifaa.f012_normal_review_case', true)
      AND decision_state = 'pending' AND decision_id IS NULL)
  ) WITH CHECK (
    platform.context_action() IS DISTINCT FROM 'decideOverride'
    OR (lane = 'pharmacist' AND request_id = platform.context_case_id()
      AND request_id::text = pg_catalog.current_setting('shifaa.f012_normal_review_case', true)
      AND decision_id::text = pg_catalog.current_setting('shifaa.f012_normal_decision', true)
      AND decision_state IN ('approved', 'rejected'))
  );
GRANT SELECT (decision) ON clinical.override_review_decisions TO shifaa_f012_review_mutation_executor;
GRANT INSERT (id, request_id, lane_id, assignment_id, actor_user_id, actor_person_id, decision, evidence_digest,
  reliance_digest, request_version_at_decision, assignment_version_at_decision, designation_version,
  roster_revision, comment_contract_id, comment_key_ref, comment_nonce, comment_ciphertext,
  comment_auth_tag, signature_evidence_id, created_at)
  ON clinical.override_review_decisions TO shifaa_f012_review_mutation_executor;
CREATE POLICY f012_normal_decision_insert_exact ON clinical.override_review_decisions
  FOR INSERT TO shifaa_f012_review_mutation_executor WITH CHECK (
    session_user = 'shifaa_api' AND platform.context_action() = 'decideOverride'
    AND id::text = pg_catalog.current_setting('shifaa.f012_normal_decision', true)
    AND request_id = platform.context_case_id()
    AND actor_person_id = platform.context_person_id()
    AND EXISTS (
      SELECT FROM clinical.override_review_lanes lane
      JOIN clinical.override_requests request ON request.id = lane.request_id
      WHERE request.id = override_review_decisions.request_id AND request.pathway = 'normal'
        AND lane.lane = 'pharmacist' AND lane.id = override_review_decisions.lane_id
        AND lane.current_assignment_id = override_review_decisions.assignment_id
        AND request.version = override_review_decisions.request_version_at_decision
        AND lane.assignment_version = override_review_decisions.assignment_version_at_decision
    )
  );

-- These values are typed UUIDs, integers, the sole admitted lane, and
-- lowercase digest hex. This is the same sorted canonical JSON as Core.
CREATE FUNCTION clinical.f012_normal_reliance_digest_v1(
  p_evidence bytea, p_request uuid, p_payload bytea, p_assignment uuid, p_assignment_version integer,
  p_designation uuid, p_designation_version integer, p_original_roster integer
) RETURNS bytea LANGUAGE sql IMMUTABLE STRICT SET search_path = '' AS $fn$
  SELECT pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.format(
    '{"assignmentId":"%s","assignmentVersion":%s,"clinicalEvidenceDigest":"%s","designationId":"%s","designationVersion":%s,"lane":"pharmacist","requestId":"%s","requestPayloadDigest":"%s","rosterRevision":%s}',
    p_assignment, p_assignment_version, pg_catalog.encode(p_evidence, 'hex'), p_designation,
    p_designation_version, p_request, pg_catalog.encode(p_payload, 'hex'), p_original_roster
  ), 'UTF8'));
$fn$;

CREATE FUNCTION clinical.f012_apply_review_decision_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_subject uuid, p_session uuid, p_person uuid,
  p_jwt_exp bigint, p_totp bigint, p_facility uuid, p_case uuid,
  p_request_version integer, p_assignment_version integer, p_roster_revision integer, p_evidence text,
  p_assignment uuid, p_request_trace uuid, p_decision_id uuid, p_signature_id uuid, p_choice text,
  p_reliance bytea, p_comment jsonb
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  SET shifaa.f012_s4_case = '' SET shifaa.f012_normal_review_case = '' SET shifaa.f012_normal_decision = ''
AS $fn$
DECLARE
  proof record;
  held record;
  sealed record;
  event record;
  action_at timestamptz;
  lane_outcome text;
BEGIN
  IF platform.context_action() IS DISTINCT FROM 'decideOverride'
    OR p_case IS DISTINCT FROM platform.context_case_id()
    OR p_assignment IS NULL OR p_request_trace IS NULL OR p_decision_id IS NULL OR p_signature_id IS NULL
    OR p_choice IS NULL OR p_choice NOT IN ('approve', 'reject')
    OR p_reliance IS NULL OR octet_length(p_reliance) <> 32
    OR p_request_version >= 2147483647 OR p_assignment_version >= 2147483647
  THEN RAISE EXCEPTION 'Invalid review decision' USING ERRCODE = '22023'; END IF;

  -- The exact scope helper retains native rows and the aggregate ranks on
  -- this transaction. The mutation's producer generations precede it.
  PERFORM clinical.f012_lock_review_assignment_v1(
    p_deployment, p_epoch, p_instance, p_subject, p_session, p_person, p_jwt_exp, p_totp, p_facility, p_case
  );
  SELECT * INTO STRICT proof FROM clinical.f012_s4_validate_case_v1(
    p_deployment, p_epoch, p_instance, p_subject, p_session, p_person, p_jwt_exp, p_totp,
    'decideOverride', 'care', p_facility, p_case, 'pharmacist', p_assignment,
    p_request_version, p_assignment_version, p_roster_revision, p_evidence
  );
  IF proof.status = 'unavailable' THEN
    RAISE EXCEPTION 'Current review evidence unavailable' USING ERRCODE = '55000';
  ELSIF (proof.status = 'valid' AND proof.binding = p_evidence) IS NOT TRUE THEN
    RAISE EXCEPTION 'Current held decision authority required' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.set_config('shifaa.f012_s4_case', p_case::text, true);
  PERFORM pg_catalog.set_config('shifaa.f012_normal_review_case', p_case::text, true);
  SELECT lane.id AS lane_id, request.evidence_digest, request.request_payload_digest,
    assigned.designation_id, assigned.designation_version, assigned.roster_revision,
    patient.id AS managed_patient_id
    INTO held
    FROM clinical.override_requests request
    JOIN clinical.override_review_lanes lane ON lane.request_id = request.id
    JOIN clinical.override_review_assignments assigned ON (assigned.lane_id, assigned.id) = (lane.id, lane.current_assignment_id)
    JOIN identity.patients patient ON patient.person_id = request.patient_id
    WHERE request.id = p_case AND request.pathway = 'normal' AND lane.lane = 'pharmacist'
      AND assigned.id = p_assignment AND assigned.assignee_person_id = p_person
      AND assigned.assignee_user_id = p_subject AND patient.record_status = 'active';
  IF NOT FOUND OR held.request_payload_digest IS NULL THEN
    RAISE EXCEPTION 'Current review evidence unavailable' USING ERRCODE = '55000';
  END IF;
  IF p_reliance IS DISTINCT FROM clinical.f012_normal_reliance_digest_v1(
    held.evidence_digest, p_case, held.request_payload_digest, p_assignment, p_assignment_version,
    held.designation_id, held.designation_version, held.roster_revision
  ) THEN
    RAISE EXCEPTION 'Review reliance binding changed' USING ERRCODE = '40001';
  END IF;
  SELECT * INTO STRICT sealed FROM clinical.f012_review_sealed_envelope_v1(p_comment, 60000);
  SELECT * INTO STRICT event FROM clinical.f012_stage_review_audit_v1(
    p_deployment, p_epoch, p_request_trace, held.managed_patient_id, p_decision_id, p_request_version + 1
  );

  -- Appending to the audit chain can wait. Revalidate the same authority
  -- and captured proof before inserting the signature/decision.
  SELECT * INTO STRICT proof FROM clinical.f012_s4_validate_case_v1(
    p_deployment, p_epoch, p_instance, p_subject, p_session, p_person, p_jwt_exp, p_totp,
    'decideOverride', 'care', p_facility, p_case, 'pharmacist', p_assignment,
    p_request_version, p_assignment_version, p_roster_revision, p_evidence
  );
  IF (proof.status = 'valid' AND proof.binding = p_evidence) IS NOT TRUE THEN
    RAISE EXCEPTION 'Current held decision authority required' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('shifaa.f012_normal_decision', p_decision_id::text, true);
  action_at := pg_catalog.clock_timestamp();
  lane_outcome := CASE p_choice WHEN 'approve' THEN 'approved' ELSE 'rejected' END;

  SET CONSTRAINTS clinical.f012_review_commit DEFERRED;
  INSERT INTO audit.signature_evidence(id, resource_type, resource_id, resource_version, signer_person_id,
    signer_role, decision, artifact_digest, signed_at, audit_event_id, audit_event_occurred_at)
  VALUES (p_signature_id, 'clinical.override_review_decisions', p_decision_id, 1, p_person,
    'pharmacist', lane_outcome, p_reliance, action_at, event.event_id, event.event_at);
  INSERT INTO clinical.override_review_decisions(id, request_id, lane_id, assignment_id, actor_user_id,
    actor_person_id, decision, evidence_digest, reliance_digest, request_version_at_decision,
    assignment_version_at_decision, designation_version, roster_revision, comment_contract_id, comment_key_ref,
    comment_nonce, comment_ciphertext, comment_auth_tag, signature_evidence_id, created_at)
  VALUES (p_decision_id, p_case, held.lane_id, p_assignment, p_subject, p_person, p_choice,
    held.evidence_digest, p_reliance, p_request_version, p_assignment_version, held.designation_version,
    p_roster_revision, sealed.contract_id, sealed.key_ref, sealed.nonce, sealed.ciphertext, sealed.auth_tag,
    p_signature_id, action_at);
  UPDATE clinical.override_review_lanes lane
  SET assignment_version = lane.assignment_version + 1, decision_state = lane_outcome, decision_id = p_decision_id
  WHERE lane.id = held.lane_id AND lane.assignment_version = p_assignment_version
    AND lane.current_assignment_id = p_assignment AND lane.decision_state = 'pending';
  IF NOT FOUND THEN RAISE EXCEPTION 'Review lane changed' USING ERRCODE = '40001'; END IF;
  UPDATE clinical.override_requests request
  SET version = request.version + 1, updated_at = action_at,
    state = CASE p_choice WHEN 'approve' THEN 'live' ELSE 'rejected' END
  WHERE request.id = p_case AND request.version = p_request_version AND request.state = 'live';
  IF NOT FOUND THEN RAISE EXCEPTION 'Review request changed' USING ERRCODE = '40001'; END IF;

  SET CONSTRAINTS clinical.f012_review_commit IMMEDIATE;
  SET CONSTRAINTS clinical.f012_review_commit DEFERRED;
  SELECT * INTO STRICT proof FROM clinical.f012_s4_validate_decision_readback_v1(
    p_deployment, p_epoch, p_instance, p_subject, p_session, p_person, p_jwt_exp, p_totp,
    'decideOverride', 'care', p_facility, p_case, 'pharmacist', p_assignment,
    p_request_version + 1, p_assignment_version + 1, p_roster_revision, p_evidence, p_decision_id
  );
  IF (proof.status = 'valid' AND proof.binding = p_evidence) IS NOT TRUE THEN
    RAISE EXCEPTION 'Current decision receipt authority required' USING ERRCODE = '42501';
  END IF;
  RETURN action_at::text;
END;
$fn$;

REVOKE ALL ON FUNCTION clinical.f012_normal_reliance_digest_v1(bytea, uuid, bytea, uuid, integer, uuid, integer, integer),
  clinical.f012_apply_review_decision_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint,
    uuid, uuid, integer, integer, integer, text, uuid, uuid, uuid, uuid, text, bytea, jsonb)
  FROM PUBLIC, anon, authenticated, service_role, shifaa_worker, shifaa_api;
GRANT EXECUTE ON FUNCTION clinical.f012_normal_reliance_digest_v1(bytea, uuid, bytea, uuid, integer, uuid, integer, integer)
  TO shifaa_f012_review_mutation_executor;
GRANT CREATE ON SCHEMA clinical TO shifaa_f012_review_mutation_executor;
ALTER FUNCTION clinical.f012_apply_review_decision_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint,
  uuid, uuid, integer, integer, integer, text, uuid, uuid, uuid, uuid, text, bytea, jsonb)
  OWNER TO shifaa_f012_review_mutation_executor;
REVOKE CREATE ON SCHEMA clinical FROM shifaa_f012_review_mutation_executor;
GRANT EXECUTE ON FUNCTION clinical.f012_apply_review_decision_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint,
  uuid, uuid, integer, integer, integer, text, uuid, uuid, uuid, uuid, text, bytea, jsonb) TO shifaa_api;

COMMIT;
