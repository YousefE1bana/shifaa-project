-- T034 assigned reviewer validation. No review mutation or discovery grant.
BEGIN;

DO $migration$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'shifaa_f012_review_executor') THEN
    CREATE ROLE shifaa_f012_review_executor NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
      NOINHERIT NOREPLICATION NOBYPASSRLS;
  END IF;
  IF EXISTS (
    SELECT FROM pg_catalog.pg_roles WHERE rolname = 'shifaa_f012_review_executor'
      AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolinherit
        OR rolreplication OR rolbypassrls)
  ) OR EXISTS (
    SELECT FROM pg_catalog.pg_auth_members membership
    JOIN pg_catalog.pg_roles role ON role.oid IN (membership.roleid, membership.member)
    WHERE role.rolname = 'shifaa_f012_review_executor'
  ) THEN
    RAISE EXCEPTION 'Ineligible F012 reviewer executor';
  END IF;
END
$migration$;

GRANT USAGE ON SCHEMA clinical, identity, platform TO shifaa_f012_review_executor;
GRANT EXECUTE ON FUNCTION platform.context_person_id(), platform.context_case_id(),
  platform.context_role(), platform.context_action(), platform.context_aal(), platform.context_purposes(),
  platform.f012_retain_native_authority_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,bigint,bigint,text,text,uuid,text,uuid),
  clinical.f012_roster_eligible_v1(uuid,uuid,uuid,uuid,uuid,text,uuid,uuid,timestamptz)
  TO shifaa_f012_review_executor;

CREATE FUNCTION clinical.f012_s4_case_scope_v1() RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $fn$
  SELECT session_user = 'shifaa_api'
    AND pg_catalog.current_setting('shifaa.f012_s4_case', true) = platform.context_case_id()::text
    AND platform.context_aal() = 2
    AND platform.context_purposes() = ARRAY['care']::text[]
    AND platform.context_action() IN ('getOverrideReviewCases', 'decideOverride')
    AND platform.context_role() IN ('CLN','PHA');
$fn$;
REVOKE ALL ON FUNCTION clinical.f012_s4_case_scope_v1() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION clinical.f012_s4_case_scope_v1() TO shifaa_f012_review_executor;

GRANT SELECT (id, facility_id, prescription_id, patient_id, issue_id, requester_person_id,
  pathway, state, version, expires_at, evidence_digest)
  ON clinical.override_requests TO shifaa_f012_review_executor;
CREATE POLICY f012_s4_exact_request ON clinical.override_requests
  FOR SELECT TO shifaa_f012_review_executor USING (
    clinical.f012_s4_case_scope_v1()
    AND id = platform.context_case_id()
    AND facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true)
  );

GRANT SELECT (id, request_id, lane, current_assignment_id, assignment_version, decision_id, decision_state)
  ON clinical.override_review_lanes TO shifaa_f012_review_executor;
CREATE POLICY f012_s4_exact_lanes ON clinical.override_review_lanes
  FOR SELECT TO shifaa_f012_review_executor USING (
    EXISTS (SELECT FROM clinical.override_requests request WHERE request.id = clinical.override_review_lanes.request_id)
  );

GRANT SELECT (id, lane_id, assignee_person_id, assignee_user_id, designation_id,
  designation_version, roster_revision, expires_at, released_at, invalidated_at)
  ON clinical.override_review_assignments TO shifaa_f012_review_executor;
CREATE POLICY f012_s4_only_current_assignments ON clinical.override_review_assignments
  FOR SELECT TO shifaa_f012_review_executor USING (
    EXISTS (SELECT FROM clinical.override_review_lanes lane WHERE lane.id = clinical.override_review_assignments.lane_id
      AND lane.current_assignment_id = clinical.override_review_assignments.id)
  );

GRANT SELECT (id, lane_id, assignment_id, actor_person_id, actor_user_id)
  ON clinical.override_review_decisions TO shifaa_f012_review_executor;
CREATE POLICY f012_s4_only_current_decisions ON clinical.override_review_decisions
  FOR SELECT TO shifaa_f012_review_executor USING (
    EXISTS (SELECT FROM clinical.override_review_lanes lane WHERE lane.id = clinical.override_review_decisions.lane_id
      AND lane.decision_id = clinical.override_review_decisions.id)
  );

GRANT SELECT (id, patient_id, facility_id, encounter_id, prescriber_person_id, current_revision_id,
  status, expires_at) ON clinical.prescriptions TO shifaa_f012_review_executor;
CREATE POLICY f012_s4_case_prescription ON clinical.prescriptions
  FOR SELECT TO shifaa_f012_review_executor USING (
    EXISTS (SELECT FROM clinical.override_requests request
      WHERE (request.prescription_id, request.patient_id, request.facility_id)
          = (clinical.prescriptions.id, clinical.prescriptions.patient_id, clinical.prescriptions.facility_id))
  );

GRANT SELECT (id, patient_person_id, facility_id, responsible_clinician_id)
  ON clinical.encounters TO shifaa_f012_review_executor;
CREATE POLICY f012_s4_case_encounter ON clinical.encounters
  FOR SELECT TO shifaa_f012_review_executor USING (
    EXISTS (SELECT FROM clinical.prescriptions prescription
      WHERE (prescription.encounter_id, prescription.patient_id, prescription.facility_id)
          = (clinical.encounters.id, patient_person_id, clinical.encounters.facility_id))
  );

GRANT SELECT (id, person_id, record_status) ON identity.patients TO shifaa_f012_review_executor;
CREATE POLICY f012_s4_case_patient ON identity.patients
  FOR SELECT TO shifaa_f012_review_executor USING (
    EXISTS (SELECT FROM clinical.override_requests request WHERE request.patient_id = person_id)
  );

GRANT SELECT (subject_person_id, bound_native_session_id, restriction_scope, status)
  ON identity.continuity_cases TO shifaa_f012_review_executor;
CREATE POLICY f012_s4_own_recovery_restriction ON identity.continuity_cases
  FOR SELECT TO shifaa_f012_review_executor USING (
    clinical.f012_s4_case_scope_v1() AND subject_person_id = platform.context_person_id()
    AND restriction_scope = 'mfa_enrollment_only'
    AND ((status = 'proof_required' AND bound_native_session_id IS NULL)
      OR (status IN ('restricted_enrollment','expired')
        AND bound_native_session_id::text = pg_catalog.current_setting('shifaa.session_id', true)))
  );

GRANT SELECT (id, prescription_id, prescription_revision_id, safety_check_id, evidence_digest,
  issue_status, category, mechanism_context, mechanism_approval_ref)
  ON clinical.detected_issues TO shifaa_f012_review_executor;
CREATE POLICY f012_s4_exact_issue ON clinical.detected_issues
  FOR SELECT TO shifaa_f012_review_executor USING (
    EXISTS (SELECT FROM clinical.override_requests request WHERE NULLIF(pg_catalog.current_setting('shifaa.f012_s4_assignment', true), '') IS NOT NULL
      AND request.issue_id = clinical.detected_issues.id
      AND request.evidence_digest = clinical.detected_issues.evidence_digest)
  );

GRANT SELECT (id, prescription_id, prescription_revision_id, evidence_snapshot_id, check_outcome,
  mechanism_context, mechanism_approval_ref)
  ON clinical.prescription_safety_checks TO shifaa_f012_review_executor;
CREATE POLICY f012_s4_exact_check ON clinical.prescription_safety_checks
  FOR SELECT TO shifaa_f012_review_executor USING (
    EXISTS (SELECT FROM clinical.detected_issues issue
      WHERE (issue.safety_check_id, issue.prescription_id, issue.prescription_revision_id)
        = (clinical.prescription_safety_checks.id, clinical.prescription_safety_checks.prescription_id,
           clinical.prescription_safety_checks.prescription_revision_id))
  );

GRANT SELECT (id, patient_id, prescription_revision_id, technical_level, mechanism_context,
  mechanism_approval_ref, captured_at, source_set_digest, source_set_revision)
  ON clinical.f012_evidence_snapshots TO shifaa_f012_review_executor;
CREATE POLICY f012_s4_exact_snapshot ON clinical.f012_evidence_snapshots
  FOR SELECT TO shifaa_f012_review_executor USING (
    EXISTS (SELECT FROM clinical.prescription_safety_checks check_row
      WHERE (check_row.evidence_snapshot_id, check_row.prescription_revision_id)
        = (clinical.f012_evidence_snapshots.id, clinical.f012_evidence_snapshots.prescription_revision_id))
  );

-- The stored designation and roster bind the assignment at claim time.
GRANT SELECT (id, roster_version_id, person_id, user_id, facility_id, lane, designation_version)
  ON clinical.f012_reviewer_designations TO shifaa_f012_review_executor;
CREATE POLICY f012_s4_assigned_designation ON clinical.f012_reviewer_designations
  FOR SELECT TO shifaa_f012_review_executor USING (
    person_id = platform.context_person_id()
    AND EXISTS (SELECT FROM clinical.override_review_assignments assignment
      WHERE assignment.designation_id = clinical.f012_reviewer_designations.id
        AND assignment.assignee_person_id = platform.context_person_id()
        AND assignment.id::text = pg_catalog.current_setting('shifaa.f012_s4_assignment', true))
  );

GRANT SELECT (id, deployment_id, admission_epoch, revision)
  ON clinical.f012_reviewer_roster_versions TO shifaa_f012_review_executor;
CREATE POLICY f012_s4_assigned_roster ON clinical.f012_reviewer_roster_versions
  FOR SELECT TO shifaa_f012_review_executor USING (
    EXISTS (SELECT FROM clinical.f012_reviewer_designations designation
      WHERE designation.roster_version_id = clinical.f012_reviewer_roster_versions.id)
  );

-- A roster import creates new physical rows. Every admitted revision after the
-- claim must carry the exact designation forward, including its validity.
-- The roster executor can prove continuity without widening S4 table access.
CREATE FUNCTION clinical.f012_s4_roster_continues_v1(
  p_deployment uuid, p_epoch uuid, p_original_designation uuid
) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT EXISTS (
    SELECT
    FROM clinical.f012_reviewer_designations original
    JOIN clinical.f012_reviewer_roster_versions origin ON origin.id = original.roster_version_id
    WHERE session_user = 'shifaa_api'
      AND platform.f012_holds_admission_v1(p_deployment, p_epoch, false)
      AND (origin.deployment_id, origin.admission_epoch) = (p_deployment, p_epoch)
      AND original.id = p_original_designation AND original.revoked_at IS NULL
      AND original.person_id::text = pg_catalog.current_setting('shifaa.person_id', true)
      AND original.user_id::text = pg_catalog.current_setting('shifaa.principal', true)
      AND original.facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true)
      AND NOT EXISTS (
        SELECT FROM clinical.f012_reviewer_roster_versions later
        WHERE (later.deployment_id, later.admission_epoch) = (p_deployment, p_epoch)
          AND later.revision > origin.revision
          AND NOT EXISTS (
            SELECT FROM clinical.f012_reviewer_designations continued
            WHERE continued.roster_version_id = later.id AND continued.revoked_at IS NULL
              AND (continued.person_id, continued.user_id, continued.facility_id, continued.lane,
                   continued.designation_version, continued.valid_from, continued.valid_until)
                = (original.person_id, original.user_id, original.facility_id, original.lane,
                   original.designation_version, original.valid_from, original.valid_until)
          )
      )
  );
$fn$;
REVOKE ALL ON FUNCTION clinical.f012_s4_roster_continues_v1(uuid, uuid, uuid)
  FROM PUBLIC, shifaa_api, shifaa_worker, anon, authenticated, service_role;
GRANT CREATE ON SCHEMA clinical TO shifaa_f012_fence_executor;
ALTER FUNCTION clinical.f012_s4_roster_continues_v1(uuid, uuid, uuid)
  OWNER TO shifaa_f012_fence_executor;
REVOKE CREATE ON SCHEMA clinical FROM shifaa_f012_fence_executor;
GRANT EXECUTE ON FUNCTION clinical.f012_s4_roster_continues_v1(uuid, uuid, uuid)
  TO shifaa_f012_review_executor;

-- Private producer-side facts for an exact immutable capture. There is no
-- admitted product producer for this projection yet. Empty is unavailable.
-- An isolated fixture may supply facts, never a validation result.
CREATE FUNCTION clinical.f012_s4_source_facts_v1(
  p_snapshot uuid, p_deployment uuid, p_epoch uuid,
  p_source_set_digest bytea, p_source_set_revision text,
  p_producer text, p_scope text, p_contract text
) RETURNS TABLE (
  captured_generation bigint, captured_head text, captured_eligibility text,
  current_head text, current_eligibility text,
  eligible_from timestamptz, eligible_until timestamptz
)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
BEGIN ATOMIC
  SELECT NULL::bigint, NULL::text, NULL::text, NULL::text, NULL::text,
  NULL::timestamptz, NULL::timestamptz WHERE false;
END;

REVOKE ALL ON FUNCTION clinical.f012_s4_source_facts_v1(uuid,uuid,uuid,bytea,text,text,text,text)
  FROM PUBLIC, anon, authenticated, service_role, shifaa_worker, shifaa_api;
GRANT EXECUTE ON FUNCTION clinical.f012_s4_source_facts_v1(uuid,uuid,uuid,bytea,text,text,text,text),
  clinical.f012_read_generation_v1(uuid,uuid,text,text,text,boolean) TO shifaa_f012_review_executor;

-- Both authority and captured-source eligibility expire at equality.
CREATE FUNCTION clinical.f012_s4_before_cutoff_v1(observed_at timestamptz, cutoff timestamptz)
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT SET search_path = ''
AS $fn$ SELECT observed_at < cutoff $fn$;
REVOKE ALL ON FUNCTION clinical.f012_s4_before_cutoff_v1(timestamptz,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION clinical.f012_s4_before_cutoff_v1(timestamptz,timestamptz)
  TO shifaa_f012_review_executor;

CREATE FUNCTION clinical.f012_s4_validate_case_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_subject uuid, p_session uuid, p_person uuid,
  p_jwt_exp bigint, p_totp bigint,
  p_action text, p_purpose text, p_facility uuid, p_request uuid, p_lane text, p_assignment uuid,
  p_request_version integer, p_assignment_version integer, p_roster_revision integer,
  p_evidence_revision text
) RETURNS TABLE (status text, binding text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  SET shifaa.f012_s4_case = '' SET shifaa.f012_s4_assignment = '' SET shifaa.f012_s4_snapshot = ''
AS $fn$
DECLARE
  held record;
  eligible record;
  capture record;
  source record;
  facts record;
  observed_generation bigint;
  missing_proof boolean := false;
  source_eligible_from timestamptz := '-infinity';
  source_eligible_until timestamptz := 'infinity';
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
      AND ((request.state = 'live' AND lane.decision_state = 'pending')
        OR (p_action = 'getOverrideReviewCases' AND request.state IN ('live', 'rejected')
          AND lane.decision_state <> 'pending'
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

  PERFORM pg_catalog.set_config('shifaa.f012_s4_snapshot', capture.id::text, true);
  -- The retained shared admission fence excludes admitted producer writers.
  -- Resolve the known source scopes from the independently protected case.
  FOR source IN
    SELECT * FROM (VALUES ('f011_allergy', held.managed_patient_id::text),
      ('f011_content_status', 'deployment'), ('f012_prescribed_statements', held.patient_id::text))
      AS required(producer, scope)
    ORDER BY producer, scope
  LOOP
    BEGIN
      SELECT * INTO STRICT facts FROM clinical.f012_s4_source_facts_v1(
        capture.id, p_deployment, p_epoch, capture.source_set_digest, capture.source_set_revision,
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
      RETURN QUERY SELECT 'invalid'::text, NULL::text;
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

  IF checked_at < source_eligible_from
    OR clinical.f012_s4_before_cutoff_v1(checked_at, source_eligible_until) IS NOT TRUE THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::text;
  ELSIF missing_proof THEN
    RETURN QUERY SELECT 'unavailable'::text, NULL::text;
  ELSE
    RETURN QUERY SELECT 'valid'::text, p_evidence_revision;
  END IF;
END
$fn$;

REVOKE ALL ON FUNCTION clinical.f012_s4_validate_case_v1(
  uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,text,text,uuid,uuid,text,uuid,integer,integer,integer,text
) FROM PUBLIC, anon, authenticated, service_role, shifaa_worker;
GRANT CREATE ON SCHEMA clinical TO shifaa_f012_review_executor;
ALTER FUNCTION clinical.f012_s4_validate_case_v1(
  uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,text,text,uuid,uuid,text,uuid,integer,integer,integer,text
) OWNER TO shifaa_f012_review_executor;
REVOKE CREATE ON SCHEMA clinical FROM shifaa_f012_review_executor;
GRANT EXECUTE ON FUNCTION clinical.f012_s4_validate_case_v1(
  uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,text,text,uuid,uuid,text,uuid,integer,integer,integer,text
) TO shifaa_api;

COMMIT;
