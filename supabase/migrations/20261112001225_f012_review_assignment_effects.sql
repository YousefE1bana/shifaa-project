-- T035 normal pharmacist assignment effects under retained case authority.
BEGIN;

-- The T034 S4 executor remains validation-only.
DO $migration$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'shifaa_f012_review_mutation_executor') THEN
    CREATE ROLE shifaa_f012_review_mutation_executor NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
      NOINHERIT NOREPLICATION NOBYPASSRLS;
  END IF;
  IF EXISTS (
    SELECT FROM pg_catalog.pg_roles WHERE rolname = 'shifaa_f012_review_mutation_executor'
      AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolinherit
        OR rolreplication OR rolbypassrls)
  ) OR EXISTS (
    SELECT FROM pg_catalog.pg_auth_members membership
    WHERE 'shifaa_f012_review_mutation_executor'::regrole IN (membership.roleid, membership.member)
  ) OR EXISTS (
    SELECT FROM pg_catalog.pg_class relation
    WHERE relation.relowner = 'shifaa_f012_review_mutation_executor'::regrole
  ) THEN
    RAISE EXCEPTION 'Ineligible F012 review mutation executor';
  END IF;
END;
$migration$;

GRANT USAGE ON SCHEMA clinical, identity, platform TO shifaa_f012_review_mutation_executor;
GRANT EXECUTE ON FUNCTION platform.context_person_id(), platform.context_case_id(),
  platform.context_role(), platform.context_action(), platform.context_aal(), platform.context_purposes(),
  platform.f012_require_retained_admission_v1(uuid,uuid,boolean),
  platform.f012_retain_native_authority_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,bigint,bigint,text,text,uuid,text,uuid),
  clinical.f012_roster_eligible_v1(uuid,uuid,uuid,uuid,uuid,text,uuid,uuid,timestamptz),
  clinical.f012_review_capture_currentness_v1(uuid,uuid,uuid,bytea,text,uuid,uuid),
  clinical.f012_stage_review_audit_v1(uuid,uuid,uuid,uuid,uuid,integer),
  clinical.f012_review_sealed_envelope_v1(jsonb,integer)
  TO shifaa_f012_review_mutation_executor;

-- Decision effects invoke the exact S4 validators under their original owner.
GRANT EXECUTE ON FUNCTION clinical.f012_s4_validate_case_v1(
  uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,text,text,uuid,uuid,text,uuid,integer,integer,integer,text
), clinical.f012_s4_validate_decision_readback_v1(
  uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,text,text,uuid,uuid,text,uuid,integer,integer,integer,text,uuid
) TO shifaa_f012_review_mutation_executor;

CREATE FUNCTION clinical.f012_normal_review_scope_v1() RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $fn$
  SELECT session_user = 'shifaa_api'
    AND platform.context_role() = 'PHA'
    AND platform.context_aal() = 2
    AND platform.context_purposes() = ARRAY['care']::text[]
    AND platform.context_action() IN ('transitionOverrideReviewAssignment', 'decideOverride')
    AND platform.context_case_id()::text = pg_catalog.current_setting('shifaa.f012_normal_review_case', true);
$fn$;

-- The T032 invoker triggers read complete request, lane and assignment rows.
-- The policies below limit those reads to the exact normal case.
GRANT SELECT ON clinical.override_requests, clinical.override_review_lanes, clinical.override_review_assignments
  TO shifaa_f012_review_mutation_executor;
GRANT UPDATE (version, updated_at, state) ON clinical.override_requests TO shifaa_f012_review_mutation_executor;
GRANT UPDATE (assignment_version, current_assignment_id) ON clinical.override_review_lanes
  TO shifaa_f012_review_mutation_executor;
GRANT INSERT (id, lane_id, assignee_person_id, assignee_user_id, designation_id, designation_version,
  roster_revision, claimed_at, expires_at), UPDATE (released_at, invalidated_at, invalidity_reason)
  ON clinical.override_review_assignments TO shifaa_f012_review_mutation_executor;
GRANT UPDATE (id) ON clinical.prescriptions, clinical.encounters, identity.patients TO shifaa_f012_review_mutation_executor;
GRANT SELECT (id, lane_id, assignment_id, actor_person_id, actor_user_id, decision)
  ON clinical.override_review_decisions TO shifaa_f012_review_mutation_executor;
GRANT SELECT (id, patient_id, facility_id, encounter_id, prescriber_person_id, current_revision_id,
  signed_revision_id, status, expires_at) ON clinical.prescriptions TO shifaa_f012_review_mutation_executor;
GRANT SELECT (id, patient_person_id, facility_id, responsible_clinician_id, status)
  ON clinical.encounters TO shifaa_f012_review_mutation_executor;
GRANT SELECT (id, person_id, record_status) ON identity.patients TO shifaa_f012_review_mutation_executor;
GRANT SELECT (id, user_id, profile_status), UPDATE (id) ON identity.people TO shifaa_f012_review_mutation_executor;
GRANT SELECT (subject_person_id, bound_native_session_id, restriction_scope, status)
  ON identity.continuity_cases TO shifaa_f012_review_mutation_executor;
GRANT SELECT (id, prescription_id, prescription_revision_id, safety_check_id, evidence_digest,
  issue_status, category, mechanism_context, mechanism_approval_ref)
  ON clinical.detected_issues TO shifaa_f012_review_mutation_executor;
GRANT SELECT (id, prescription_id, prescription_revision_id, evidence_snapshot_id, check_outcome,
  mechanism_context, mechanism_approval_ref)
  ON clinical.prescription_safety_checks TO shifaa_f012_review_mutation_executor;
GRANT SELECT (id, patient_id, prescription_revision_id, technical_level, mechanism_context,
  mechanism_approval_ref, captured_at, source_set_digest, source_set_revision)
  ON clinical.f012_evidence_snapshots TO shifaa_f012_review_mutation_executor;
GRANT SELECT (id, roster_version_id, person_id, user_id, facility_id, lane, designation_version,
  valid_from, valid_until, revoked_at) ON clinical.f012_reviewer_designations TO shifaa_f012_review_mutation_executor;
GRANT SELECT (id, revision) ON clinical.f012_reviewer_roster_versions TO shifaa_f012_review_mutation_executor;

CREATE POLICY f012_normal_review_request ON clinical.override_requests
  FOR SELECT TO shifaa_f012_review_mutation_executor USING (
    clinical.f012_normal_review_scope_v1() AND id = platform.context_case_id()
    AND facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true) AND pathway = 'normal'
  );
CREATE POLICY f012_normal_review_lock_request ON clinical.override_requests
  FOR UPDATE TO shifaa_f012_review_mutation_executor USING (
    clinical.f012_normal_review_scope_v1() AND id = platform.context_case_id()
    AND facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true) AND pathway = 'normal'
  ) WITH CHECK (
    clinical.f012_normal_review_scope_v1() AND id = platform.context_case_id()
    AND facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true) AND pathway = 'normal'
  );
-- The invoker guards also inspect the case's lane topology.
CREATE POLICY f012_normal_review_case_lanes ON clinical.override_review_lanes
  FOR SELECT TO shifaa_f012_review_mutation_executor USING (
    EXISTS (SELECT FROM clinical.override_requests request
      WHERE request.id = clinical.override_review_lanes.request_id)
  );
CREATE POLICY f012_normal_review_lock_lane ON clinical.override_review_lanes
  FOR UPDATE TO shifaa_f012_review_mutation_executor USING (
    clinical.f012_normal_review_scope_v1() AND lane = 'pharmacist' AND request_id = platform.context_case_id()
    AND EXISTS (SELECT FROM clinical.override_requests request
      WHERE request.id = request_id AND request.pathway = 'normal')
  ) WITH CHECK (
    clinical.f012_normal_review_scope_v1() AND lane = 'pharmacist' AND request_id = platform.context_case_id()
    AND EXISTS (SELECT FROM clinical.override_requests request
      WHERE request.id = request_id AND request.pathway = 'normal')
  );
CREATE POLICY f012_normal_review_effect_assignments ON clinical.override_review_assignments
  FOR SELECT TO shifaa_f012_review_mutation_executor USING (
    clinical.f012_normal_review_scope_v1() AND EXISTS (
      SELECT FROM clinical.override_review_lanes lane
      WHERE lane.id = clinical.override_review_assignments.lane_id
        AND lane.request_id = platform.context_case_id()
        AND (lane.current_assignment_id = clinical.override_review_assignments.id
          OR (lane.lane = 'pharmacist' AND (
            (released_at IS NULL AND invalidated_at IS NULL)
            OR (assignee_person_id = platform.context_person_id() AND clinical.override_review_assignments.id::text =
              pg_catalog.current_setting('shifaa.f012_normal_review_ended_assignment', true))
          )))
    )
  );
CREATE POLICY f012_normal_review_lock_assignment ON clinical.override_review_assignments
  FOR UPDATE TO shifaa_f012_review_mutation_executor USING (
    clinical.f012_normal_review_scope_v1() AND EXISTS (
      SELECT FROM clinical.override_review_lanes lane
      WHERE lane.id = clinical.override_review_assignments.lane_id AND lane.lane = 'pharmacist'
        AND lane.request_id = platform.context_case_id() AND lane.current_assignment_id = clinical.override_review_assignments.id
    )
  ) WITH CHECK (
    clinical.f012_normal_review_scope_v1() AND platform.context_action() = 'transitionOverrideReviewAssignment'
    AND EXISTS (
      SELECT FROM clinical.override_review_lanes lane
      WHERE lane.id = clinical.override_review_assignments.lane_id AND lane.lane = 'pharmacist'
        AND lane.request_id = platform.context_case_id() AND lane.current_assignment_id = clinical.override_review_assignments.id
    )
  );
CREATE POLICY f012_normal_review_insert_assignment ON clinical.override_review_assignments
  FOR INSERT TO shifaa_f012_review_mutation_executor WITH CHECK (
    clinical.f012_normal_review_scope_v1() AND platform.context_action() = 'transitionOverrideReviewAssignment'
    AND assignee_person_id = platform.context_person_id()
    AND assignee_user_id::text = pg_catalog.current_setting('shifaa.principal', true)
    AND designation_id::text = pg_catalog.current_setting('shifaa.f012_normal_review_designation', true)
    AND EXISTS (
      SELECT FROM clinical.override_review_lanes lane
      WHERE lane.id = clinical.override_review_assignments.lane_id AND lane.lane = 'pharmacist'
        AND lane.request_id = platform.context_case_id() AND lane.decision_state = 'pending'
    )
  );
CREATE POLICY f012_normal_review_case_decision ON clinical.override_review_decisions
  FOR SELECT TO shifaa_f012_review_mutation_executor USING (
    clinical.f012_normal_review_scope_v1() AND EXISTS (
      SELECT FROM clinical.override_review_lanes lane WHERE lane.id = clinical.override_review_decisions.lane_id
        AND lane.lane = 'pharmacist' AND lane.request_id = platform.context_case_id()
    )
  );
CREATE POLICY f012_normal_review_case_prescription ON clinical.prescriptions
  FOR SELECT TO shifaa_f012_review_mutation_executor USING (
    EXISTS (SELECT FROM clinical.override_requests request
      WHERE (request.prescription_id, request.patient_id, request.facility_id)
        = (clinical.prescriptions.id, clinical.prescriptions.patient_id, clinical.prescriptions.facility_id))
  );
CREATE POLICY f012_normal_review_case_encounter ON clinical.encounters
  FOR SELECT TO shifaa_f012_review_mutation_executor USING (
    EXISTS (SELECT FROM clinical.prescriptions prescription
      WHERE (prescription.encounter_id, prescription.patient_id, prescription.facility_id)
        = (clinical.encounters.id, clinical.encounters.patient_person_id, clinical.encounters.facility_id))
  );
CREATE POLICY f012_normal_review_case_patient ON identity.patients
  FOR SELECT TO shifaa_f012_review_mutation_executor USING (
    EXISTS (SELECT FROM clinical.override_requests request WHERE request.patient_id = identity.patients.person_id)
  );
CREATE POLICY f012_normal_review_lock_prescription ON clinical.prescriptions
  FOR UPDATE TO shifaa_f012_review_mutation_executor USING (
    clinical.f012_normal_review_scope_v1() AND EXISTS (
      SELECT FROM clinical.override_requests request WHERE request.prescription_id = clinical.prescriptions.id
    )
  ) WITH CHECK (false);
CREATE POLICY f012_normal_review_lock_encounter ON clinical.encounters
  FOR UPDATE TO shifaa_f012_review_mutation_executor USING (
    clinical.f012_normal_review_scope_v1() AND EXISTS (
      SELECT FROM clinical.prescriptions root WHERE root.encounter_id = clinical.encounters.id
    )
  ) WITH CHECK (false);
CREATE POLICY f012_normal_review_lock_patient ON identity.patients
  FOR UPDATE TO shifaa_f012_review_mutation_executor USING (
    clinical.f012_normal_review_scope_v1() AND EXISTS (
      SELECT FROM clinical.override_requests request WHERE request.patient_id = identity.patients.person_id
    )
  ) WITH CHECK (false);
CREATE POLICY f012_normal_review_people ON identity.people
  FOR SELECT TO shifaa_f012_review_mutation_executor USING (
    clinical.f012_normal_review_scope_v1() AND (
      id = platform.context_person_id()
      OR id::text = pg_catalog.current_setting('shifaa.f012_normal_review_holder', true)
    )
  );
CREATE POLICY f012_normal_review_lock_people ON identity.people
  FOR UPDATE TO shifaa_f012_review_mutation_executor USING (
    clinical.f012_normal_review_scope_v1() AND (
      id = platform.context_person_id()
      OR id::text = pg_catalog.current_setting('shifaa.f012_normal_review_holder', true)
    )
  ) WITH CHECK (false);
CREATE POLICY f012_normal_review_own_recovery ON identity.continuity_cases
  FOR SELECT TO shifaa_f012_review_mutation_executor USING (
    clinical.f012_normal_review_scope_v1() AND subject_person_id = platform.context_person_id()
    AND restriction_scope = 'mfa_enrollment_only'
    AND ((status = 'proof_required' AND bound_native_session_id IS NULL)
      OR (status IN ('restricted_enrollment','expired')
        AND bound_native_session_id::text = pg_catalog.current_setting('shifaa.session_id', true)))
  );
CREATE POLICY f012_normal_review_evidence_issue ON clinical.detected_issues
  FOR SELECT TO shifaa_f012_review_mutation_executor USING (
    clinical.f012_normal_review_scope_v1() AND EXISTS (
      SELECT FROM clinical.override_requests request
      WHERE (request.issue_id, request.prescription_id, request.evidence_digest) =
        (clinical.detected_issues.id, clinical.detected_issues.prescription_id, clinical.detected_issues.evidence_digest)
    )
  );
CREATE POLICY f012_normal_review_evidence_check ON clinical.prescription_safety_checks
  FOR SELECT TO shifaa_f012_review_mutation_executor USING (
    EXISTS (SELECT FROM clinical.detected_issues issue
      WHERE (issue.safety_check_id, issue.prescription_id, issue.prescription_revision_id)
        = (clinical.prescription_safety_checks.id, clinical.prescription_safety_checks.prescription_id,
           clinical.prescription_safety_checks.prescription_revision_id))
  );
CREATE POLICY f012_normal_review_evidence_snapshot ON clinical.f012_evidence_snapshots
  FOR SELECT TO shifaa_f012_review_mutation_executor USING (
    EXISTS (SELECT FROM clinical.prescription_safety_checks check_row
      JOIN clinical.override_requests request ON request.prescription_id = check_row.prescription_id
      WHERE (check_row.evidence_snapshot_id, check_row.prescription_revision_id, request.patient_id)
        = (clinical.f012_evidence_snapshots.id, clinical.f012_evidence_snapshots.prescription_revision_id,
           clinical.f012_evidence_snapshots.patient_id))
  );
CREATE POLICY f012_normal_review_chosen_designation ON clinical.f012_reviewer_designations
  FOR SELECT TO shifaa_f012_review_mutation_executor USING (
    clinical.f012_normal_review_scope_v1() AND person_id = platform.context_person_id()
    AND user_id::text = pg_catalog.current_setting('shifaa.principal', true)
    AND facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true) AND lane = 'pharmacist'
    AND id::text = pg_catalog.current_setting('shifaa.f012_normal_review_designation', true)
  );
CREATE POLICY f012_normal_review_chosen_roster ON clinical.f012_reviewer_roster_versions
  FOR SELECT TO shifaa_f012_review_mutation_executor USING (
    EXISTS (SELECT FROM clinical.f012_reviewer_designations designation
      WHERE designation.roster_version_id = clinical.f012_reviewer_roster_versions.id)
  );

-- Unlike a failed self-eligibility lookup, an exact original designation plus
-- a complete later roster chain can prove loss of another holder's authority.
CREATE FUNCTION clinical.f012_normal_review_roster_v1(
  p_deployment uuid, p_epoch uuid, p_person uuid, p_subject uuid, p_facility uuid, p_attending uuid,
  p_instant timestamptz, p_original uuid, p_original_version integer, p_original_roster integer,
  p_holder uuid, p_holder_subject uuid, p_claimed_at timestamptz
) RETURNS TABLE (designation_id uuid, designation_version integer, roster_revision integer,
  designation_from timestamptz, designation_ends timestamptz, holder_roster_status text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  original record;
BEGIN
  IF clinical.f012_normal_review_scope_v1() IS NOT TRUE THEN RETURN; END IF;
  SELECT d.id, d.designation_version, v.revision, d.valid_from, d.valid_until
    INTO designation_id, designation_version, roster_revision, designation_from, designation_ends
  FROM clinical.f012_roster_eligible_v1(
    p_deployment, p_epoch, p_person, p_subject, p_facility, 'pharmacist', p_attending, NULL, p_instant
  ) eligible
  JOIN clinical.f012_reviewer_roster_versions v
    ON (v.deployment_id, v.admission_epoch, v.revision, v.manifest_digest) =
      (p_deployment, p_epoch, eligible.roster_revision, eligible.manifest_digest)
  JOIN clinical.f012_reviewer_designations d
    ON (d.roster_version_id, d.person_id, d.user_id, d.facility_id, d.lane, d.designation_version) =
      (v.id, p_person, p_subject, p_facility, 'pharmacist', eligible.designation_version);
  IF NOT FOUND THEN RETURN; END IF;

  holder_roster_status := 'unknown';
  IF p_original IS NULL THEN
    RETURN NEXT;
    RETURN;
  END IF;
  SELECT d.valid_from, d.valid_until, d.revoked_at, v.revision INTO original
  FROM clinical.f012_reviewer_designations d
  JOIN clinical.f012_reviewer_roster_versions v ON v.id = d.roster_version_id
  WHERE d.id = p_original
    AND (d.person_id, d.user_id, d.facility_id, d.lane, d.designation_version) =
      (p_holder, p_holder_subject, p_facility, 'pharmacist', p_original_version)
    AND (v.deployment_id, v.admission_epoch, v.revision) = (p_deployment, p_epoch, p_original_roster)
    AND v.revision <= roster_revision AND d.valid_from <= p_claimed_at AND p_claimed_at < d.valid_until;
  IF FOUND THEN
    holder_roster_status := CASE
      WHEN original.revoked_at IS NOT NULL OR EXISTS (
        SELECT FROM clinical.f012_reviewer_designations revoked
        JOIN clinical.f012_reviewer_roster_versions v ON v.id = revoked.roster_version_id
        WHERE (v.deployment_id, v.admission_epoch) = (p_deployment, p_epoch)
          AND (revoked.person_id, revoked.user_id, revoked.facility_id, revoked.lane, revoked.designation_version) =
            (p_holder, p_holder_subject, p_facility, 'pharmacist', p_original_version)
          AND revoked.revoked_at IS NOT NULL
      ) THEN 'designation_revoked'
      WHEN p_instant < original.valid_from OR p_instant >= original.valid_until OR EXISTS (
        SELECT FROM clinical.f012_reviewer_roster_versions later
        WHERE (later.deployment_id, later.admission_epoch) = (p_deployment, p_epoch)
          AND later.revision > original.revision AND NOT EXISTS (
            SELECT FROM clinical.f012_reviewer_designations continued
            WHERE continued.roster_version_id = later.id AND continued.revoked_at IS NULL
              AND (continued.person_id, continued.user_id, continued.facility_id, continued.lane,
                   continued.designation_version, continued.valid_from, continued.valid_until) =
                (p_holder, p_holder_subject, p_facility, 'pharmacist', p_original_version,
                 original.valid_from, original.valid_until)
          )
      ) THEN 'designation_out_of_scope'
      ELSE 'current'
    END;
  END IF;
  RETURN NEXT;
END;
$fn$;

CREATE FUNCTION clinical.f012_normal_review_case_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_subject uuid, p_session uuid, p_person uuid,
  p_jwt_exp bigint, p_totp bigint, p_facility uuid, p_case uuid, p_lock boolean
) RETURNS TABLE (
  encounter_id uuid, patient_id uuid, managed_patient_id uuid, prescription_id uuid,
  prescription_ends timestamptz,
  requester_id uuid, attending_id uuid, lane_id uuid, request_state text, lane_state text,
  request_version integer, assignment_version integer, request_ends timestamptz, request_updated_at timestamptz,
  evidence_digest bytea, payload_digest bytea, assignment_id uuid, holder_id uuid, holder_user uuid,
  holder_designation uuid, holder_designation_version integer, holder_original_roster integer,
  holder_ends timestamptz, holder_status text, holder_invalidity text,
  designation_id uuid, designation_version integer, roster_revision integer,
  designation_from timestamptz, designation_ends timestamptz
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  SET shifaa.f012_normal_review_case = '' SET shifaa.f012_normal_review_holder = ''
AS $fn$
DECLARE
  operation text := platform.context_action();
  checked_at timestamptz;
  candidate record;
  review record;
  roster record;
  holder_person record;
BEGIN
  IF p_facility IS NULL OR p_case IS NULL OR p_lock IS NULL
    OR operation IS NULL OR operation NOT IN ('transitionOverrideReviewAssignment', 'decideOverride')
    OR platform.context_role() IS DISTINCT FROM 'PHA'
    OR platform.context_purposes() IS DISTINCT FROM ARRAY['care']::text[]
  THEN RETURN; END IF;
  PERFORM platform.f012_require_retained_admission_v1(p_deployment, p_epoch, p_lock);
  PERFORM platform.f012_retain_native_authority_v1(
    p_deployment, p_epoch, p_instance, p_subject, p_session, p_person, 2, p_jwt_exp, p_totp,
    'workforce_sensitive', operation, p_facility, 'care', p_case
  );
  PERFORM pg_catalog.set_config('shifaa.f012_normal_review_case', p_case::text, true);

  SELECT root.id AS root_id, origin.id AS origin_id, origin.responsible_clinician_id, patient.id AS patient_key
    INTO candidate
  FROM clinical.override_requests request
  JOIN clinical.prescriptions root ON (root.id, root.facility_id, root.patient_id) =
    (request.prescription_id, request.facility_id, request.patient_id)
  JOIN clinical.encounters origin ON (origin.id, origin.facility_id, origin.patient_person_id) =
    (root.encounter_id, root.facility_id, root.patient_id)
  JOIN identity.patients patient ON patient.person_id = request.patient_id
  JOIN clinical.override_review_lanes lane ON lane.request_id = request.id AND lane.lane = 'pharmacist'
  LEFT JOIN clinical.override_review_assignments assignment ON (assignment.lane_id, assignment.id) =
    (lane.id, lane.current_assignment_id)
  WHERE (request.id, request.facility_id, request.pathway) = (p_case, p_facility, 'normal')
    AND p_person NOT IN (request.requester_person_id, root.prescriber_person_id, origin.responsible_clinician_id)
    AND (operation <> 'decideOverride'
      OR (assignment.assignee_person_id, assignment.assignee_user_id) = (p_person, p_subject))
    AND request.expires_at > pg_catalog.clock_timestamp();
  IF NOT FOUND OR EXISTS (SELECT FROM identity.continuity_cases) THEN RETURN; END IF;
  PERFORM 1 FROM clinical.f012_roster_eligible_v1(p_deployment, p_epoch, p_person, p_subject,
    p_facility, 'pharmacist', candidate.responsible_clinician_id, NULL, pg_catalog.clock_timestamp());
  IF NOT FOUND THEN RETURN; END IF;

  IF p_lock THEN
    -- Admission excludes participating producer and roster writers throughout
    -- this transaction. Take mutable case and authority rows in contract order.
    PERFORM root.id FROM clinical.prescriptions root WHERE root.id = candidate.root_id FOR UPDATE;
    PERFORM request.id FROM clinical.override_requests request WHERE request.id = p_case FOR UPDATE;
    PERFORM lane.id FROM clinical.override_review_lanes lane
      WHERE lane.request_id = p_case AND lane.lane = 'pharmacist' FOR UPDATE;
    PERFORM assignment.id FROM clinical.override_review_lanes lane
      JOIN clinical.override_review_assignments assignment ON (assignment.lane_id, assignment.id) =
        (lane.id, lane.current_assignment_id)
      WHERE lane.request_id = p_case AND lane.lane = 'pharmacist' FOR UPDATE OF assignment;
    PERFORM origin.id FROM clinical.encounters origin WHERE origin.id = candidate.origin_id FOR SHARE;
    PERFORM patient.id FROM identity.patients patient WHERE patient.id = candidate.patient_key FOR SHARE;
  END IF;

  SELECT origin.id AS origin_id, root.patient_id, patient.id AS patient_key, root.id AS root_id,
    root.expires_at AS root_ends,
    request.requester_person_id, root.prescriber_person_id, origin.responsible_clinician_id,
    lane.id AS lane_id, request.state, lane.decision_state, request.version, lane.assignment_version,
    request.expires_at AS request_ends, request.updated_at, request.evidence_digest, request.request_payload_digest,
    lane.current_assignment_id, assignment.id AS assignment_id, assignment.assignee_person_id,
    assignment.assignee_user_id, assignment.designation_id, assignment.designation_version, assignment.roster_revision,
    assignment.claimed_at, assignment.expires_at AS assignment_ends, assignment.released_at, assignment.invalidated_at,
    lane.decision_id
  INTO review
  FROM clinical.override_requests request
  JOIN clinical.prescriptions root ON (root.id, root.facility_id, root.patient_id) =
    (request.prescription_id, request.facility_id, request.patient_id)
  JOIN clinical.encounters origin ON (origin.id, origin.facility_id, origin.patient_person_id) =
    (root.encounter_id, root.facility_id, root.patient_id)
  JOIN identity.patients patient ON patient.person_id = request.patient_id
  JOIN clinical.detected_issues issue ON (issue.id, issue.prescription_id) = (request.issue_id, root.id)
  JOIN clinical.override_review_lanes lane ON lane.request_id = request.id AND lane.lane = 'pharmacist'
  LEFT JOIN clinical.override_review_assignments assignment ON (assignment.lane_id, assignment.id) =
    (lane.id, lane.current_assignment_id)
  WHERE (request.id, request.facility_id, request.pathway) = (p_case, p_facility, 'normal')
    AND (root.id, origin.id, patient.id) = (candidate.root_id, candidate.origin_id, candidate.patient_key)
    AND root.status IN ('draft', 'safety_review', 'signature_pending') AND root.signed_revision_id IS NULL
    AND origin.status = 'open' AND patient.record_status = 'active'
    AND p_person NOT IN (request.requester_person_id, root.prescriber_person_id, origin.responsible_clinician_id)
    AND NOT EXISTS (
      SELECT FROM clinical.override_review_lanes other WHERE other.request_id = p_case AND other.lane <> 'pharmacist'
    )
    AND (operation <> 'decideOverride'
      OR (assignment.assignee_person_id, assignment.assignee_user_id) = (p_person, p_subject));
  IF NOT FOUND OR EXISTS (SELECT FROM identity.continuity_cases) THEN RETURN; END IF;

  PERFORM pg_catalog.set_config('shifaa.f012_normal_review_holder', COALESCE(review.assignee_person_id::text, ''), true);
  IF p_lock THEN
    PERFORM person.id FROM identity.people person
      WHERE person.id IN (p_person, review.assignee_person_id) ORDER BY person.id FOR SHARE;
  END IF;
  SELECT person.user_id, person.profile_status INTO holder_person
    FROM identity.people person WHERE person.id = review.assignee_person_id;
  checked_at := pg_catalog.clock_timestamp();
  SELECT * INTO roster FROM clinical.f012_normal_review_roster_v1(
    p_deployment, p_epoch, p_person, p_subject, p_facility, review.responsible_clinician_id,
    checked_at, review.designation_id, review.designation_version, review.roster_revision,
    review.assignee_person_id, review.assignee_user_id, review.claimed_at
  );
  IF NOT FOUND OR checked_at >= LEAST(review.request_ends, review.root_ends) THEN RETURN; END IF;

  holder_invalidity := CASE
    WHEN review.assignment_id IS NULL THEN NULL
    WHEN review.released_at IS NOT NULL THEN 'released'
    WHEN review.invalidated_at IS NOT NULL THEN 'invalidated'
    WHEN checked_at >= review.assignment_ends THEN 'lease_expired'
    WHEN review.assignee_person_id IN (review.requester_person_id, review.prescriber_person_id,
      review.responsible_clinician_id) THEN 'independence_lost'
    WHEN holder_person.profile_status IS NOT NULL AND (holder_person.profile_status <> 'active'
      OR holder_person.user_id IS DISTINCT FROM review.assignee_user_id) THEN 'identity_out_of_scope'
    WHEN roster.holder_roster_status IN ('designation_revoked','designation_out_of_scope')
      THEN roster.holder_roster_status
  END;
  holder_status := CASE
    WHEN review.current_assignment_id IS NULL THEN 'unassigned'
    WHEN holder_invalidity IS NOT NULL THEN 'invalid'
    WHEN roster.holder_roster_status = 'current' AND holder_person.profile_status = 'active'
      AND holder_person.user_id = review.assignee_user_id THEN 'held'
    ELSE 'unknown'
  END;

  IF operation = 'decideOverride' AND (
    holder_status <> 'held' OR review.state NOT IN ('live', 'rejected')
    OR (review.decision_state <> 'pending' AND NOT EXISTS (
      SELECT FROM clinical.override_review_decisions decision
      WHERE (decision.id, decision.assignment_id, decision.actor_person_id, decision.actor_user_id) =
        (review.decision_id, review.assignment_id, p_person, p_subject)
    ))
  ) THEN RETURN; END IF;
  PERFORM platform.f012_retain_native_authority_v1(
    p_deployment, p_epoch, p_instance, p_subject, p_session, p_person, 2, p_jwt_exp, p_totp,
    'workforce_sensitive', operation, p_facility, 'care', p_case
  );
  checked_at := pg_catalog.clock_timestamp();
  IF checked_at >= LEAST(review.request_ends, review.root_ends, roster.designation_ends)
    OR (operation = 'decideOverride' AND checked_at >= review.assignment_ends) THEN RETURN; END IF;

  encounter_id := review.origin_id;
  patient_id := review.patient_id;
  managed_patient_id := review.patient_key;
  prescription_id := review.root_id;
  prescription_ends := review.root_ends;
  requester_id := review.requester_person_id;
  attending_id := review.responsible_clinician_id;
  lane_id := review.lane_id;
  request_state := review.state;
  lane_state := review.decision_state;
  request_version := review.version;
  assignment_version := review.assignment_version;
  request_ends := review.request_ends;
  request_updated_at := review.updated_at;
  evidence_digest := review.evidence_digest;
  payload_digest := review.request_payload_digest;
  assignment_id := review.assignment_id;
  holder_id := review.assignee_person_id;
  holder_user := review.assignee_user_id;
  holder_designation := review.designation_id;
  holder_designation_version := review.designation_version;
  holder_original_roster := review.roster_revision;
  holder_ends := review.assignment_ends;
  designation_id := roster.designation_id;
  designation_version := roster.designation_version;
  roster_revision := roster.roster_revision;
  designation_from := roster.designation_from;
  designation_ends := roster.designation_ends;
  RETURN NEXT;
END;
$fn$;

CREATE FUNCTION clinical.f012_normal_review_evidence_v1(p_deployment uuid, p_epoch uuid, p_case uuid)
RETURNS TABLE (source_status text, eligible_from timestamptz, eligible_until timestamptz)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $fn$
DECLARE
  capture record;
  proof record;
  checked_at timestamptz;
BEGIN
  SELECT snapshot.id, snapshot.source_set_digest, snapshot.source_set_revision,
    request.patient_id, patient.id AS managed_patient_id
  INTO capture
  FROM clinical.override_requests request
  JOIN clinical.prescriptions root ON (root.id, root.facility_id, root.patient_id) =
    (request.prescription_id, request.facility_id, request.patient_id)
  JOIN identity.patients patient ON patient.person_id = request.patient_id
  JOIN clinical.detected_issues issue ON (issue.id, issue.prescription_id, issue.prescription_revision_id) =
    (request.issue_id, root.id, root.current_revision_id)
  JOIN clinical.prescription_safety_checks safety ON (safety.id, safety.prescription_id, safety.prescription_revision_id) =
    (issue.safety_check_id, root.id, root.current_revision_id)
  JOIN clinical.f012_evidence_snapshots snapshot ON (snapshot.id, snapshot.patient_id, snapshot.prescription_revision_id) =
    (safety.evidence_snapshot_id, request.patient_id, root.current_revision_id)
  WHERE clinical.f012_normal_review_scope_v1()
    AND request.id = p_case AND p_case = platform.context_case_id() AND request.pathway = 'normal'
    AND issue.evidence_digest = request.evidence_digest
    AND (issue.issue_status, issue.category, issue.mechanism_context) = ('open', 'contraindicated', 'N')
    AND (safety.mechanism_context, safety.mechanism_approval_ref) = ('N', issue.mechanism_approval_ref)
    AND (snapshot.mechanism_context, snapshot.mechanism_approval_ref) = ('N', issue.mechanism_approval_ref)
    AND safety.check_outcome = 'mechanism_complete' AND snapshot.technical_level = 'T2'
    AND snapshot.captured_at <= pg_catalog.clock_timestamp()
    AND snapshot.source_set_revision ~ '^[a-f0-9]{64}$';
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'stale'::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;

  SELECT * INTO STRICT proof FROM clinical.f012_review_capture_currentness_v1(
    p_deployment, p_epoch, capture.id, capture.source_set_digest, capture.source_set_revision,
    capture.patient_id, capture.managed_patient_id
  );
  checked_at := pg_catalog.clock_timestamp();
  RETURN QUERY SELECT CASE
    WHEN proof.status = 'invalid' OR checked_at < proof.eligible_from OR checked_at >= proof.eligible_until THEN 'stale'
    WHEN proof.status = 'valid' THEN 'current'
    ELSE 'unavailable'
  END, proof.eligible_from, proof.eligible_until;
END;
$fn$;

CREATE FUNCTION clinical.f012_resolve_review_assignment_scope_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_subject uuid, p_session uuid, p_person uuid,
  p_jwt_exp bigint, p_totp bigint, p_facility uuid, p_case uuid
) RETURNS TABLE ("encounterId" uuid, "patientId" uuid, "managedPatientId" uuid,
  "facilityId" uuid, "prescriptionId" uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT review.encounter_id, review.patient_id, review.managed_patient_id, p_facility, review.prescription_id
  FROM clinical.f012_normal_review_case_v1(
    p_deployment, p_epoch, p_instance, p_subject, p_session, p_person, p_jwt_exp, p_totp,
    p_facility, p_case, false
  ) review;
$fn$;

CREATE FUNCTION clinical.f012_lock_review_assignment_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_subject uuid, p_session uuid, p_person uuid,
  p_jwt_exp bigint, p_totp bigint, p_facility uuid, p_case uuid
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  PERFORM 1 FROM clinical.f012_normal_review_case_v1(
    p_deployment, p_epoch, p_instance, p_subject, p_session, p_person, p_jwt_exp, p_totp,
    p_facility, p_case, true
  );
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Current normal pharmacist case authority required' USING ERRCODE = '42501';
  END IF;
END;
$fn$;

CREATE FUNCTION clinical.f012_read_review_assignment_basis_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_subject uuid, p_session uuid, p_person uuid,
  p_jwt_exp bigint, p_totp bigint, p_facility uuid, p_case uuid
) RETURNS TABLE ("overrideId" uuid, "facilityId" uuid, lane text, "laneId" uuid, pathway text,
  policy jsonb, "requestPayloadDigest" text, "currentAssignment" jsonb, designation jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET shifaa.f012_normal_review_case = '' AS $fn$
DECLARE
  review record;
  proof record;
  checked_at timestamptz;
  revision text;
BEGIN
  SELECT * INTO review FROM clinical.f012_normal_review_case_v1(
    p_deployment, p_epoch, p_instance, p_subject, p_session, p_person, p_jwt_exp, p_totp, p_facility, p_case, true
  );
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM pg_catalog.set_config('shifaa.f012_normal_review_case', p_case::text, true);
  SELECT * INTO STRICT proof FROM clinical.f012_normal_review_evidence_v1(p_deployment, p_epoch, p_case);
  PERFORM platform.f012_retain_native_authority_v1(
    p_deployment, p_epoch, p_instance, p_subject, p_session, p_person, 2, p_jwt_exp, p_totp,
    'workforce_sensitive', platform.context_action(), p_facility, 'care', p_case
  );
  checked_at := pg_catalog.clock_timestamp();
  IF checked_at >= LEAST(review.request_ends, review.prescription_ends, review.designation_ends)
    OR (platform.context_action() = 'decideOverride' AND checked_at >= review.holder_ends) THEN RETURN; END IF;
  IF checked_at < proof.eligible_from OR checked_at >= proof.eligible_until THEN proof.source_status := 'stale'; END IF;
  IF review.holder_status = 'held' AND checked_at >= review.holder_ends THEN review.holder_status := 'invalid'; END IF;

  revision := pg_catalog.encode(review.evidence_digest, 'hex');
  "overrideId" := p_case;
  "facilityId" := p_facility;
  lane := 'pharmacist';
  "laneId" := review.lane_id;
  pathway := 'normal';
  policy := pg_catalog.jsonb_build_object(
    'now', pg_catalog.floor(EXTRACT(epoch FROM checked_at) * 1000),
    'requestState', review.request_state,
    'requestExpiresAt', pg_catalog.floor(EXTRACT(epoch FROM review.request_ends) * 1000),
    'decisionState', review.lane_state,
    'binding', pg_catalog.jsonb_build_object('requestVersion', review.request_version,
      'assignmentVersion', review.assignment_version, 'rosterRevision', review.roster_revision, 'evidenceRevision', revision),
    'evidence', CASE WHEN proof.source_status = 'current'
      THEN pg_catalog.jsonb_build_object('status', 'current', 'revision', revision)
      ELSE pg_catalog.jsonb_build_object('status', proof.source_status) END,
    'requesterPersonId', review.requester_id,
    'attendingPersonId', review.attending_id,
    'reviewer', pg_catalog.jsonb_build_object('personId', p_person, 'accountId', p_subject, 'authority', 'current'),
    'holder', CASE WHEN review.holder_status = 'held' THEN pg_catalog.jsonb_build_object(
      'status', 'held', 'personId', review.holder_id, 'accountId', review.holder_user,
      'assignmentRef', review.assignment_id, 'leaseExpiresAt', pg_catalog.floor(EXTRACT(epoch FROM review.holder_ends) * 1000)
    ) ELSE pg_catalog.jsonb_build_object('status', review.holder_status) END
  );
  "requestPayloadDigest" := COALESCE(pg_catalog.encode(review.payload_digest, 'hex'), '');
  IF (review.holder_id, review.holder_user) = (p_person, p_subject) THEN
    "currentAssignment" := pg_catalog.jsonb_build_object(
      'id', review.assignment_id, 'version', review.assignment_version, 'designationId', review.holder_designation,
      'designationVersion', review.holder_designation_version, 'originalRosterRevision', review.holder_original_roster,
      'expiresAt', review.holder_ends::text
    );
  END IF;
  designation := pg_catalog.jsonb_build_object('id', review.designation_id, 'version', review.designation_version,
    'rosterRevision', review.roster_revision, 'expiresAt', review.designation_ends::text);
  RETURN NEXT;
END;
$fn$;

CREATE FUNCTION clinical.f012_apply_review_assignment_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_subject uuid, p_session uuid, p_person uuid,
  p_jwt_exp bigint, p_totp bigint, p_facility uuid, p_case uuid, p_transition text,
  p_request_version integer, p_assignment_version integer, p_roster_revision integer,
  p_evidence_revision text, p_target_assignment uuid, p_request_trace uuid
) RETURNS TABLE ("actionAt" text, "assignmentExpiresAt" text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  SET shifaa.f012_normal_review_case = '' SET shifaa.f012_normal_review_designation = ''
  SET shifaa.f012_normal_review_ended_assignment = ''
AS $fn$
DECLARE
  review record;
  proof record;
  claimed_at timestamptz := pg_catalog.statement_timestamp();
  action_at timestamptz;
  checked_at timestamptz;
  assignment_ends timestamptz;
  cutoff timestamptz;
  next_state text;
BEGIN
  IF platform.context_action() IS DISTINCT FROM 'transitionOverrideReviewAssignment' THEN
    RAISE EXCEPTION 'Normal pharmacist assignment required' USING ERRCODE = '42501';
  END IF;
  IF p_transition IS NULL OR p_transition NOT IN ('claim', 'release_own', 'takeover_invalid')
    OR p_target_assignment IS NULL OR p_request_trace IS NULL
    OR p_request_version IS NULL OR p_request_version NOT BETWEEN 1 AND 2147483646
    OR p_assignment_version IS NULL OR p_assignment_version NOT BETWEEN 1 AND 2147483646
    OR p_roster_revision IS NULL OR p_roster_revision < 1
    OR p_evidence_revision IS NULL OR p_evidence_revision !~ '^[a-f0-9]{64}$'
  THEN RAISE EXCEPTION 'Invalid assignment transition binding' USING ERRCODE = '22023'; END IF;
  SELECT * INTO review FROM clinical.f012_normal_review_case_v1(
    p_deployment, p_epoch, p_instance, p_subject, p_session, p_person, p_jwt_exp, p_totp, p_facility, p_case, true
  );
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Current normal pharmacist case authority required' USING ERRCODE = '42501';
  END IF;
  IF (review.request_version, review.assignment_version, review.roster_revision, pg_catalog.encode(review.evidence_digest, 'hex'))
    IS DISTINCT FROM (p_request_version, p_assignment_version, p_roster_revision, p_evidence_revision)
  THEN RAISE EXCEPTION 'Review revisions changed' USING ERRCODE = '40001'; END IF;
  PERFORM pg_catalog.set_config('shifaa.f012_normal_review_case', p_case::text, true);
  SELECT * INTO STRICT proof FROM clinical.f012_normal_review_evidence_v1(p_deployment, p_epoch, p_case);
  IF proof.source_status = 'stale' THEN
    RAISE EXCEPTION 'Review evidence changed' USING ERRCODE = '40001';
  ELSIF proof.source_status IS DISTINCT FROM 'current' OR proof.eligible_from IS NULL OR proof.eligible_until IS NULL
    OR review.holder_status = 'unknown' THEN
    RAISE EXCEPTION 'Current assignment proof unavailable' USING ERRCODE = '55000';
  END IF;
  PERFORM platform.f012_retain_native_authority_v1(
    p_deployment, p_epoch, p_instance, p_subject, p_session, p_person, 2, p_jwt_exp, p_totp,
    'workforce_sensitive', 'transitionOverrideReviewAssignment', p_facility, 'care', p_case
  );
  action_at := pg_catalog.clock_timestamp();
  cutoff := LEAST(review.request_ends, review.prescription_ends, review.designation_ends, proof.eligible_until);
  IF action_at < proof.eligible_from OR action_at >= cutoff THEN
    RAISE EXCEPTION 'Review authority window elapsed' USING ERRCODE = '40001';
  END IF;
  IF review.holder_status = 'held' AND action_at >= review.holder_ends THEN
    review.holder_status := 'invalid';
    review.holder_invalidity := 'lease_expired';
  END IF;

  SET CONSTRAINTS clinical.f012_review_commit DEFERRED;
  next_state := review.request_state;
  IF p_transition = 'release_own' THEN
    IF review.holder_status <> 'held'
      OR (review.assignment_id, review.holder_id, review.holder_user) IS DISTINCT FROM
        (p_target_assignment, p_person, p_subject)
      OR review.request_state NOT IN ('live', 'rejected')
      OR (review.lane_state <> 'pending' AND NOT EXISTS (
        SELECT FROM clinical.override_review_lanes lane
        JOIN clinical.override_review_decisions decision ON (decision.id, decision.lane_id) = (lane.decision_id, lane.id)
        WHERE lane.id = review.lane_id AND (decision.assignment_id, decision.actor_person_id, decision.actor_user_id) =
          (p_target_assignment, p_person, p_subject)
      ))
    THEN RAISE EXCEPTION 'Current own assignment required' USING ERRCODE = '42501'; END IF;
    assignment_ends := review.holder_ends;
    cutoff := LEAST(cutoff, assignment_ends);
    PERFORM pg_catalog.set_config('shifaa.f012_normal_review_ended_assignment', p_target_assignment::text, true);
    UPDATE clinical.override_review_assignments assignment SET released_at = action_at
      WHERE assignment.id = p_target_assignment AND assignment.released_at IS NULL AND assignment.invalidated_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'Review assignment changed' USING ERRCODE = '40001'; END IF;
    -- Loss of an approval's binding invalidates reliance and enables only
    -- corrected, linked history. Its original terminal decision stays intact.
    IF review.lane_state = 'approved' THEN next_state := 'invalidated'; END IF;
  ELSE
    IF review.request_state <> 'live' OR review.lane_state <> 'pending'
      OR NOT (review.holder_status = 'invalid' OR (p_transition = 'claim' AND review.holder_status = 'unassigned'))
      OR (review.holder_status = 'invalid' AND (review.assignment_id IS NULL OR review.holder_invalidity IS NULL))
      OR review.assignment_id IS NOT DISTINCT FROM p_target_assignment
    THEN RAISE EXCEPTION 'Assignment transition denied' USING ERRCODE = '42501'; END IF;
    assignment_ends := LEAST(claimed_at + interval '5 minutes', review.request_ends, review.designation_ends);
    cutoff := LEAST(cutoff, assignment_ends);
    IF claimed_at < review.designation_from OR action_at >= cutoff THEN
      RAISE EXCEPTION 'Assignment window elapsed' USING ERRCODE = '40001';
    END IF;
    IF review.holder_status = 'invalid' AND review.holder_invalidity NOT IN ('released', 'invalidated') THEN
      UPDATE clinical.override_review_assignments assignment
      SET invalidated_at = action_at, invalidity_reason = review.holder_invalidity
      WHERE assignment.id = review.assignment_id AND assignment.released_at IS NULL AND assignment.invalidated_at IS NULL;
      IF NOT FOUND THEN RAISE EXCEPTION 'Review assignment changed' USING ERRCODE = '40001'; END IF;
    END IF;
    PERFORM pg_catalog.set_config('shifaa.f012_normal_review_designation', review.designation_id::text, true);
    INSERT INTO clinical.override_review_assignments (id, lane_id, assignee_person_id, assignee_user_id,
      designation_id, designation_version, roster_revision, claimed_at, expires_at)
    VALUES (p_target_assignment, review.lane_id, p_person, p_subject, review.designation_id,
      review.designation_version, review.roster_revision, claimed_at, assignment_ends);
  END IF;
  UPDATE clinical.override_review_lanes lane
    SET current_assignment_id = CASE WHEN p_transition = 'release_own' THEN NULL ELSE p_target_assignment END,
      assignment_version = p_assignment_version + 1
    WHERE lane.id = review.lane_id AND lane.assignment_version = p_assignment_version
      AND lane.current_assignment_id IS NOT DISTINCT FROM review.assignment_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Review lane changed' USING ERRCODE = '40001'; END IF;
  UPDATE clinical.override_requests request
    SET version = p_request_version + 1, updated_at = action_at, state = next_state
    WHERE request.id = p_case AND request.version = p_request_version;
  IF NOT FOUND THEN RAISE EXCEPTION 'Review request changed' USING ERRCODE = '40001'; END IF;

  -- T032 is invoker-only. Drain its structural obligations while the exact
  -- case and ended assignment remain visible. T035 receipt checks stay deferred.
  SET CONSTRAINTS clinical.f012_review_commit IMMEDIATE;
  SET CONSTRAINTS clinical.f012_review_commit DEFERRED;
  PERFORM clinical.f012_stage_review_audit_v1(
    p_deployment, p_epoch, p_request_trace, review.managed_patient_id, p_target_assignment, p_request_version + 1
  );
  PERFORM platform.f012_retain_native_authority_v1(
    p_deployment, p_epoch, p_instance, p_subject, p_session, p_person, 2, p_jwt_exp, p_totp,
    'workforce_sensitive', 'transitionOverrideReviewAssignment', p_facility, 'care', p_case
  );
  checked_at := pg_catalog.clock_timestamp();
  IF checked_at < proof.eligible_from OR checked_at >= cutoff THEN
    RAISE EXCEPTION 'Review authority window elapsed' USING ERRCODE = '40001';
  END IF;
  RETURN QUERY SELECT action_at::text, assignment_ends::text;
END;
$fn$;

CREATE FUNCTION clinical.f012_authorize_review_assignment_receipt_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_subject uuid, p_session uuid, p_person uuid,
  p_jwt_exp bigint, p_totp bigint, p_facility uuid, p_case uuid, p_transition text,
  p_target_assignment uuid, p_request_version integer, p_assignment_version integer,
  p_roster_revision integer, p_evidence_revision text
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  SET shifaa.f012_normal_review_case = '' SET shifaa.f012_normal_review_ended_assignment = ''
AS $fn$
DECLARE
  review record;
  released record;
  roster record;
  proof record;
  checked_at timestamptz;
  assignment_ends timestamptz;
BEGIN
  IF platform.context_action() IS DISTINCT FROM 'transitionOverrideReviewAssignment'
    OR p_transition IS NULL OR p_transition NOT IN ('claim', 'release_own', 'takeover_invalid')
    OR p_target_assignment IS NULL THEN RETURN false; END IF;
  SELECT * INTO review FROM clinical.f012_normal_review_case_v1(
    p_deployment, p_epoch, p_instance, p_subject, p_session, p_person, p_jwt_exp, p_totp, p_facility, p_case, true
  );
  IF NOT FOUND OR (review.request_version, review.assignment_version, review.roster_revision,
    pg_catalog.encode(review.evidence_digest, 'hex'))
    IS DISTINCT FROM (p_request_version, p_assignment_version, p_roster_revision, p_evidence_revision)
  THEN RETURN false; END IF;
  PERFORM pg_catalog.set_config('shifaa.f012_normal_review_case', p_case::text, true);
  IF p_transition = 'release_own' THEN
    IF review.holder_status <> 'unassigned' THEN RETURN false; END IF;
    PERFORM pg_catalog.set_config('shifaa.f012_normal_review_ended_assignment', p_target_assignment::text, true);
    SELECT assignment.designation_id, assignment.designation_version, assignment.roster_revision,
      assignment.claimed_at, assignment.expires_at INTO released
    FROM clinical.override_review_assignments assignment
    WHERE (assignment.id, assignment.lane_id, assignment.assignee_person_id, assignment.assignee_user_id) =
      (p_target_assignment, review.lane_id, p_person, p_subject)
      AND assignment.released_at = review.request_updated_at;
    IF NOT FOUND THEN RETURN false; END IF;
    SELECT * INTO roster FROM clinical.f012_normal_review_roster_v1(
      p_deployment, p_epoch, p_person, p_subject, p_facility, review.attending_id, pg_catalog.clock_timestamp(),
      released.designation_id, released.designation_version, released.roster_revision, p_person, p_subject, released.claimed_at
    );
    IF NOT FOUND OR roster.holder_roster_status IS DISTINCT FROM 'current' THEN RETURN false; END IF;
    assignment_ends := released.expires_at;
  ELSE
    IF review.holder_status <> 'held' OR review.request_state <> 'live' OR review.lane_state <> 'pending'
      OR (review.assignment_id, review.holder_id, review.holder_user) IS DISTINCT FROM
        (p_target_assignment, p_person, p_subject) THEN RETURN false; END IF;
    assignment_ends := review.holder_ends;
  END IF;
  SELECT * INTO STRICT proof FROM clinical.f012_normal_review_evidence_v1(p_deployment, p_epoch, p_case);
  PERFORM platform.f012_retain_native_authority_v1(
    p_deployment, p_epoch, p_instance, p_subject, p_session, p_person, 2, p_jwt_exp, p_totp,
    'workforce_sensitive', 'transitionOverrideReviewAssignment', p_facility, 'care', p_case
  );
  checked_at := pg_catalog.clock_timestamp();
  RETURN proof.source_status = 'current' AND proof.eligible_until IS NOT NULL AND checked_at >= proof.eligible_from
    AND checked_at <
      LEAST(review.request_ends, review.prescription_ends, review.designation_ends, assignment_ends, proof.eligible_until);
END;
$fn$;

GRANT CREATE ON SCHEMA clinical TO shifaa_f012_review_mutation_executor, shifaa_f012_fence_executor;
DO $migration$
DECLARE
  routine regprocedure;
BEGIN
  FOREACH routine IN ARRAY ARRAY[
    'clinical.f012_normal_review_scope_v1()',
    'clinical.f012_normal_review_case_v1(uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,uuid,uuid,boolean)',
    'clinical.f012_normal_review_evidence_v1(uuid,uuid,uuid)',
    'clinical.f012_resolve_review_assignment_scope_v1(uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,uuid,uuid)',
    'clinical.f012_lock_review_assignment_v1(uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,uuid,uuid)',
    'clinical.f012_read_review_assignment_basis_v1(uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,uuid,uuid)',
    'clinical.f012_apply_review_assignment_v1(uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,uuid,uuid,text,integer,integer,integer,text,uuid,uuid)',
    'clinical.f012_authorize_review_assignment_receipt_v1(uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,uuid,uuid,text,uuid,integer,integer,integer,text)'
  ]::regprocedure[]
  LOOP
    EXECUTE pg_catalog.format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role, shifaa_worker, shifaa_api', routine);
    EXECUTE pg_catalog.format('ALTER FUNCTION %s OWNER TO shifaa_f012_review_mutation_executor', routine);
  END LOOP;
END;
$migration$;
REVOKE ALL ON FUNCTION clinical.f012_normal_review_roster_v1(
  uuid,uuid,uuid,uuid,uuid,uuid,timestamptz,uuid,integer,integer,uuid,uuid,timestamptz
) FROM PUBLIC, anon, authenticated, service_role, shifaa_worker, shifaa_api;
ALTER FUNCTION clinical.f012_normal_review_roster_v1(
  uuid,uuid,uuid,uuid,uuid,uuid,timestamptz,uuid,integer,integer,uuid,uuid,timestamptz
) OWNER TO shifaa_f012_fence_executor;
REVOKE CREATE ON SCHEMA clinical FROM shifaa_f012_review_mutation_executor, shifaa_f012_fence_executor;
GRANT EXECUTE ON FUNCTION platform.context_case_id(), platform.context_role(),
  platform.context_action(), platform.context_aal(), platform.context_purposes() TO shifaa_f012_fence_executor;
GRANT EXECUTE ON FUNCTION clinical.f012_normal_review_scope_v1() TO shifaa_f012_fence_executor;
GRANT EXECUTE ON FUNCTION clinical.f012_normal_review_roster_v1(
  uuid,uuid,uuid,uuid,uuid,uuid,timestamptz,uuid,integer,integer,uuid,uuid,timestamptz
) TO shifaa_f012_review_mutation_executor;
GRANT EXECUTE ON FUNCTION
  clinical.f012_resolve_review_assignment_scope_v1(uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,uuid,uuid),
  clinical.f012_lock_review_assignment_v1(uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,uuid,uuid),
  clinical.f012_read_review_assignment_basis_v1(uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,uuid,uuid),
  clinical.f012_apply_review_assignment_v1(
    uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,uuid,uuid,text,integer,integer,integer,text,uuid,uuid),
  clinical.f012_authorize_review_assignment_receipt_v1(
    uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,uuid,uuid,text,uuid,integer,integer,integer,text)
  TO shifaa_api;

COMMIT;
