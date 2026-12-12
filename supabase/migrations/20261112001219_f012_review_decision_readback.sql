-- T035 keeps the T034 read/pending validation entry and shares its exact
-- revalidation with completed-decision receipt disclosure.
BEGIN;

-- Shared only inside case- or issue-bound executors. Callers own the saved
-- capture binding and recheck these time bounds at the authorization boundary.
CREATE FUNCTION clinical.f012_review_capture_currentness_v1(
  p_deployment uuid, p_epoch uuid, p_snapshot uuid, p_source_set_digest bytea,
  p_source_set_revision text, p_patient uuid, p_managed_patient uuid
) RETURNS TABLE (status text, eligible_from timestamptz, eligible_until timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  SET shifaa.f012_s4_snapshot = ''
AS $fn$
DECLARE
  source record;
  facts record;
  observed_generation bigint;
  missing_proof boolean := false;
  source_eligible_from timestamptz := '-infinity';
  source_eligible_until timestamptz := 'infinity';
BEGIN
  PERFORM pg_catalog.set_config('shifaa.f012_s4_snapshot', p_snapshot::text, true);
  -- Generation reads enforce retained admission. Resolve source scopes from
  -- the independently protected case or issue, never from a client selector.
  FOR source IN
    SELECT * FROM (VALUES ('f011_allergy', p_managed_patient::text),
      ('f011_content_status', 'deployment'), ('f012_prescribed_statements', p_patient::text))
      AS required(producer, scope)
    ORDER BY producer, scope
  LOOP
    BEGIN
      SELECT * INTO STRICT facts FROM clinical.f012_s4_source_facts_v1(
        p_snapshot, p_deployment, p_epoch, p_source_set_digest, p_source_set_revision,
        source.producer, source.scope, '1'
      );
      observed_generation := clinical.f012_read_generation_v1(
        p_deployment, p_epoch, source.producer, source.scope, '1', false
      );
    EXCEPTION
      WHEN no_data_found OR too_many_rows OR insufficient_privilege OR object_not_in_prerequisite_state THEN
        missing_proof := true;
        CONTINUE;
    END;
    IF facts.captured_generation <> observed_generation
      OR facts.captured_head <> facts.current_head
      OR facts.captured_eligibility <> facts.current_eligibility
    THEN
      RETURN QUERY SELECT 'invalid'::text, NULL::timestamptz, NULL::timestamptz;
      RETURN;
    END IF;
    IF facts.captured_generation IS NULL OR facts.captured_head IS NULL OR facts.captured_eligibility IS NULL
      OR facts.current_head IS NULL OR facts.current_eligibility IS NULL
      OR facts.eligible_from IS NULL OR facts.eligible_until IS NULL
    THEN
      missing_proof := true;
    ELSE
      source_eligible_from := GREATEST(source_eligible_from, facts.eligible_from);
      source_eligible_until := LEAST(source_eligible_until, facts.eligible_until);
    END IF;
  END LOOP;

  RETURN QUERY SELECT CASE WHEN missing_proof THEN 'unavailable' ELSE 'valid' END,
    source_eligible_from, source_eligible_until;
END
$fn$;

REVOKE ALL ON FUNCTION clinical.f012_review_capture_currentness_v1(uuid,uuid,uuid,bytea,text,uuid,uuid)
  FROM PUBLIC, shifaa_api, anon, authenticated, service_role, shifaa_worker;
GRANT EXECUTE ON FUNCTION clinical.f012_review_capture_currentness_v1(uuid,uuid,uuid,bytea,text,uuid,uuid)
  TO shifaa_f012_prescribing_executor;

CREATE FUNCTION clinical.f012_s4_validate_case_basis_v2(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_subject uuid, p_session uuid, p_person uuid,
  p_jwt_exp bigint, p_totp bigint,
  p_action text, p_purpose text, p_facility uuid, p_request uuid, p_lane text, p_assignment uuid,
  p_request_version integer, p_assignment_version integer, p_roster_revision integer,
  p_evidence_revision text, p_committed_decision uuid
) RETURNS TABLE (status text, binding text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  SET shifaa.f012_s4_case = '' SET shifaa.f012_s4_assignment = '' SET shifaa.f012_s4_snapshot = ''
AS $fn$
DECLARE
  held record;
  eligible record;
  capture record;
  currentness record;
  action_at timestamptz;
  checked_at timestamptz;
BEGIN
  IF session_user <> 'shifaa_api'
    OR p_purpose IS DISTINCT FROM 'care'
    OR p_action IS NULL OR p_action NOT IN ('getOverrideReviewCases', 'decideOverride')
    OR p_lane IS NULL OR p_lane NOT IN ('pharmacist', 'second_physician')
    OR platform.context_role() IS DISTINCT FROM (CASE p_lane WHEN 'pharmacist' THEN 'PHA' ELSE 'CLN' END)
    OR platform.context_purposes() IS DISTINCT FROM ARRAY['care']::text[]
    OR p_request IS NULL OR p_facility IS NULL
    OR p_request_version IS NULL OR p_request_version < 1
    OR p_assignment_version IS NULL OR p_assignment_version < 1
    OR (p_action = 'decideOverride' AND (p_roster_revision IS NULL OR p_roster_revision < 1))
    OR (p_committed_decision IS NOT NULL AND (p_action <> 'decideOverride' OR p_assignment IS NULL
      OR p_lane <> 'pharmacist'))
    OR p_evidence_revision IS NULL OR p_evidence_revision !~ '^[a-f0-9]{64}$'
  THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::text;
    RETURN;
  END IF;

  BEGIN
    PERFORM platform.f012_retain_native_authority_v1(
      p_deployment, p_epoch, p_instance, p_subject, p_session, p_person, 2, p_jwt_exp, p_totp,
      'workforce_sensitive', p_action, p_facility, p_purpose, p_request
    );
  EXCEPTION
    WHEN insufficient_privilege THEN
      RETURN QUERY SELECT 'invalid'::text, NULL::text;
      RETURN;
    WHEN object_not_in_prerequisite_state THEN
      RETURN QUERY SELECT 'unavailable'::text, NULL::text;
      RETURN;
  END;
  PERFORM pg_catalog.set_config('shifaa.f012_s4_case', p_request::text, true);

  IF EXISTS (SELECT FROM identity.continuity_cases) THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::text;
    RETURN;
  END IF;

  SELECT request.pathway, request.issue_id, request.patient_id, patient.id AS managed_patient_id,
      request.expires_at AS request_ends, origin.expires_at AS prescription_ends,
      origin.id AS prescription_id, origin.current_revision_id, encounter.responsible_clinician_id,
      assignment.id AS assignment_id, assignment.designation_id, assignment.designation_version,
      assignment.roster_revision, assignment.expires_at AS lease_ends
    INTO held
    FROM clinical.override_requests request
    JOIN clinical.override_review_lanes lane ON lane.request_id = request.id AND lane.lane = p_lane
    JOIN clinical.override_review_assignments assignment
      ON (assignment.lane_id, assignment.id) = (lane.id, lane.current_assignment_id)
    JOIN clinical.prescriptions origin ON origin.id = request.prescription_id
    JOIN clinical.encounters encounter ON encounter.id = origin.encounter_id
    JOIN identity.patients patient ON patient.person_id = request.patient_id
    WHERE request.id = p_request AND request.facility_id = p_facility
      AND request.version = p_request_version AND lane.assignment_version = p_assignment_version
      AND pg_catalog.encode(request.evidence_digest, 'hex') = p_evidence_revision
      AND (p_assignment IS NULL OR assignment.id = p_assignment)
      AND (assignment.assignee_person_id, assignment.assignee_user_id) = (p_person, p_subject)
      AND assignment.released_at IS NULL AND assignment.invalidated_at IS NULL
      AND patient.record_status = 'active'
      AND origin.status IN ('draft', 'safety_review', 'signature_pending')
      AND p_person NOT IN (request.requester_person_id, origin.prescriber_person_id,
                           encounter.responsible_clinician_id)
      AND (p_lane = 'pharmacist' OR request.pathway = 'emergency')
      AND ((p_committed_decision IS NULL AND request.state = 'live' AND lane.decision_state = 'pending')
        OR ((p_action = 'getOverrideReviewCases' OR p_committed_decision IS NOT NULL)
          AND request.state IN ('live', 'rejected') AND lane.decision_state <> 'pending'
          AND (p_committed_decision IS NULL
            OR (request.pathway = 'normal' AND lane.decision_id = p_committed_decision))
          AND EXISTS (SELECT FROM clinical.override_review_decisions decision
            WHERE (decision.id, decision.assignment_id, decision.actor_person_id, decision.actor_user_id)
              = (lane.decision_id, assignment.id, p_person, p_subject))))
      AND NOT EXISTS (
        SELECT
        FROM clinical.override_review_lanes other_lane
        LEFT JOIN clinical.override_review_assignments other_assignment
          ON other_assignment.id = other_lane.current_assignment_id
        LEFT JOIN clinical.override_review_decisions other_decision ON other_decision.id = other_lane.decision_id
        WHERE other_lane.request_id = request.id AND other_lane.id <> lane.id
          AND (other_assignment.assignee_person_id = p_person OR other_decision.actor_person_id = p_person)
      );
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::text;
    RETURN;
  END IF;
  PERFORM pg_catalog.set_config('shifaa.f012_s4_assignment', held.assignment_id::text, true);

  action_at := pg_catalog.clock_timestamp();
  SELECT roster.valid_until
    INTO eligible
    FROM clinical.f012_roster_eligible_v1(
      p_deployment, p_epoch, p_person, p_subject, p_facility, p_lane,
      held.responsible_clinician_id, NULL, action_at
    ) roster
    JOIN clinical.f012_reviewer_designations designation
      ON designation.id = held.designation_id AND designation.designation_version = held.designation_version
    JOIN clinical.f012_reviewer_roster_versions version ON version.id = designation.roster_version_id
    WHERE (version.deployment_id, version.admission_epoch, version.revision)
        = (p_deployment, p_epoch, held.roster_revision)
      AND (designation.person_id, designation.user_id, designation.facility_id, designation.lane)
        = (p_person, p_subject, p_facility, p_lane)
      AND roster.designation_version = held.designation_version
      AND roster.roster_revision >= held.roster_revision
      AND (p_roster_revision IS NULL OR roster.roster_revision = p_roster_revision)
      AND clinical.f012_s4_roster_continues_v1(p_deployment, p_epoch, held.designation_id);
  IF NOT FOUND OR clinical.f012_s4_before_cutoff_v1(action_at,
    LEAST(held.request_ends, held.prescription_ends, held.lease_ends, eligible.valid_until)) IS NOT TRUE THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::text;
    RETURN;
  END IF;

  -- These objects are only the stored exact capture chain. No source table,
  -- protected bytes, member identities or general prescriber read is used.
  SELECT snapshot.id, snapshot.source_set_digest, snapshot.source_set_revision INTO capture
    FROM clinical.detected_issues issue
    JOIN clinical.prescription_safety_checks check_row ON check_row.id = issue.safety_check_id
    JOIN clinical.f012_evidence_snapshots snapshot ON snapshot.id = check_row.evidence_snapshot_id
    WHERE issue.id = held.issue_id AND issue.prescription_id = held.prescription_id
      AND issue.prescription_revision_id = held.current_revision_id
      AND issue.issue_status = 'open' AND issue.category = 'contraindicated'
      AND issue.mechanism_context = CASE held.pathway WHEN 'normal' THEN 'N' ELSE 'E' END
      AND check_row.check_outcome = 'mechanism_complete'
      AND check_row.mechanism_context = issue.mechanism_context
      AND check_row.mechanism_approval_ref = issue.mechanism_approval_ref
      AND snapshot.patient_id = held.patient_id AND snapshot.technical_level = 'T2'
      AND snapshot.mechanism_context = check_row.mechanism_context
      AND snapshot.mechanism_approval_ref = check_row.mechanism_approval_ref
      AND snapshot.captured_at <= action_at;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::text;
    RETURN;
  END IF;

  SELECT * INTO STRICT currentness FROM clinical.f012_review_capture_currentness_v1(
    p_deployment, p_epoch, capture.id, capture.source_set_digest, capture.source_set_revision,
    held.patient_id, held.managed_patient_id
  );
  IF currentness.status = 'invalid' THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::text;
    RETURN;
  END IF;

  -- Retain native rows and recheck store time at the validation boundary.
  BEGIN
    PERFORM platform.f012_retain_native_authority_v1(
      p_deployment, p_epoch, p_instance, p_subject, p_session, p_person, 2, p_jwt_exp, p_totp,
      'workforce_sensitive', p_action, p_facility, p_purpose, p_request
    );
  EXCEPTION
    WHEN insufficient_privilege THEN
      RETURN QUERY SELECT 'invalid'::text, NULL::text;
      RETURN;
    WHEN object_not_in_prerequisite_state THEN
      RETURN QUERY SELECT 'unavailable'::text, NULL::text;
      RETURN;
  END;
  checked_at := pg_catalog.clock_timestamp();
  IF clinical.f012_s4_before_cutoff_v1(checked_at,
    LEAST(held.request_ends, held.prescription_ends, held.lease_ends, eligible.valid_until)) IS NOT TRUE THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::text;
    RETURN;
  END IF;

  IF checked_at < currentness.eligible_from
    OR clinical.f012_s4_before_cutoff_v1(checked_at, currentness.eligible_until) IS NOT TRUE THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::text;
  ELSIF currentness.status = 'unavailable' THEN
    RETURN QUERY SELECT 'unavailable'::text, NULL::text;
  ELSE
    RETURN QUERY SELECT 'valid'::text, p_evidence_revision;
  END IF;
END
$fn$;

REVOKE ALL ON FUNCTION clinical.f012_s4_validate_case_basis_v2(
  uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,text,text,uuid,uuid,text,uuid,integer,integer,integer,text,uuid
) FROM PUBLIC, shifaa_api, anon, authenticated, service_role, shifaa_worker;

CREATE OR REPLACE FUNCTION clinical.f012_s4_validate_case_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_subject uuid, p_session uuid, p_person uuid,
  p_jwt_exp bigint, p_totp bigint,
  p_action text, p_purpose text, p_facility uuid, p_request uuid, p_lane text, p_assignment uuid,
  p_request_version integer, p_assignment_version integer, p_roster_revision integer,
  p_evidence_revision text
) RETURNS TABLE (status text, binding text)
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT * FROM clinical.f012_s4_validate_case_basis_v2(
    p_deployment, p_epoch, p_instance, p_subject, p_session, p_person, p_jwt_exp, p_totp,
    p_action, p_purpose, p_facility, p_request, p_lane, p_assignment, p_request_version,
    p_assignment_version, p_roster_revision, p_evidence_revision, NULL::uuid
  );
$fn$;

-- The decision id comes from the same-transaction effect or authenticated
-- receipt. The actual verified native action stays decideOverride.
CREATE FUNCTION clinical.f012_s4_validate_decision_readback_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_subject uuid, p_session uuid, p_person uuid,
  p_jwt_exp bigint, p_totp bigint,
  p_action text, p_purpose text, p_facility uuid, p_request uuid, p_lane text, p_assignment uuid,
  p_request_version integer, p_assignment_version integer, p_roster_revision integer,
  p_evidence_revision text, p_committed_decision uuid
) RETURNS TABLE (status text, binding text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  IF p_committed_decision IS NULL OR p_action IS DISTINCT FROM 'decideOverride' THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::text;
    RETURN;
  END IF;

  RETURN QUERY SELECT * FROM clinical.f012_s4_validate_case_basis_v2(
    p_deployment, p_epoch, p_instance, p_subject, p_session, p_person, p_jwt_exp, p_totp,
    p_action, p_purpose, p_facility, p_request, p_lane, p_assignment, p_request_version,
    p_assignment_version, p_roster_revision, p_evidence_revision, p_committed_decision
  );
END
$fn$;

REVOKE ALL ON FUNCTION clinical.f012_s4_validate_decision_readback_v1(
  uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,text,text,uuid,uuid,text,uuid,integer,integer,integer,text,uuid
) FROM PUBLIC, anon, authenticated, service_role, shifaa_worker;

GRANT CREATE ON SCHEMA clinical TO shifaa_f012_review_executor;
ALTER FUNCTION clinical.f012_review_capture_currentness_v1(uuid,uuid,uuid,bytea,text,uuid,uuid)
  OWNER TO shifaa_f012_review_executor;
ALTER FUNCTION clinical.f012_s4_validate_case_basis_v2(
  uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,text,text,uuid,uuid,text,uuid,integer,integer,integer,text,uuid
) OWNER TO shifaa_f012_review_executor;
ALTER FUNCTION clinical.f012_s4_validate_decision_readback_v1(
  uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,text,text,uuid,uuid,text,uuid,integer,integer,integer,text,uuid
) OWNER TO shifaa_f012_review_executor;
REVOKE CREATE ON SCHEMA clinical FROM shifaa_f012_review_executor;

GRANT EXECUTE ON FUNCTION clinical.f012_s4_validate_decision_readback_v1(
  uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,text,text,uuid,uuid,text,uuid,integer,integer,integer,text,uuid
) TO shifaa_api;

COMMIT;
