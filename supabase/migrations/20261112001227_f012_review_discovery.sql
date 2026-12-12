-- T035 normal pharmacist discovery over the current originating facility.
BEGIN;

-- The exact-case executor also writes decisions and can read protected request
-- columns for invoker constraints. A facility collection uses column-only reads.
DO $migration$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'shifaa_f012_discovery_executor') THEN
    CREATE ROLE shifaa_f012_discovery_executor NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
      NOINHERIT NOREPLICATION NOBYPASSRLS;
  END IF;
  IF EXISTS (
    SELECT FROM pg_catalog.pg_roles WHERE rolname = 'shifaa_f012_discovery_executor'
      AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolinherit
        OR rolreplication OR rolbypassrls)
  ) OR EXISTS (
    SELECT FROM pg_catalog.pg_auth_members membership
    WHERE 'shifaa_f012_discovery_executor'::regrole IN (membership.roleid, membership.member)
  ) OR EXISTS (
    SELECT FROM pg_catalog.pg_class relation WHERE relation.relowner = 'shifaa_f012_discovery_executor'::regrole
  ) THEN
    RAISE EXCEPTION 'Ineligible F012 discovery executor';
  END IF;
END;
$migration$;

GRANT USAGE ON SCHEMA clinical, identity, platform TO shifaa_f012_discovery_executor;
GRANT EXECUTE ON FUNCTION platform.context_action(), platform.context_case_id(), platform.context_role(),
  platform.context_aal(), platform.context_purposes(), platform.context_person_id(),
  platform.f012_retain_native_authority_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,bigint,bigint,text,text,uuid,text,uuid),
  clinical.f012_review_capture_currentness_v1(uuid,uuid,uuid,bytea,text,uuid,uuid)
  TO shifaa_f012_discovery_executor;

CREATE FUNCTION clinical.f012_discovery_scope_v1() RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $fn$
  SELECT session_user = 'shifaa_api'
    AND platform.context_action() = 'getOverrideReviewCases'
    AND platform.context_case_id() IS NULL
    AND platform.context_role() = 'PHA'
    AND platform.context_aal() = 2
    AND platform.context_purposes() = ARRAY['care']::text[]
    AND NULLIF(pg_catalog.current_setting('shifaa.f012_discovery_facility', true), '')
      = pg_catalog.current_setting('shifaa.facility_id', true);
$fn$;
REVOKE ALL ON FUNCTION clinical.f012_discovery_scope_v1() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION clinical.f012_discovery_scope_v1()
  TO shifaa_f012_discovery_executor, shifaa_f012_fence_executor, shifaa_f012_review_mutation_executor;

GRANT SELECT (id, issue_id, patient_id, prescription_id, facility_id, requester_person_id, pathway, state,
  evidence_digest, created_at, expires_at, version, request_payload_digest)
  ON clinical.override_requests TO shifaa_f012_discovery_executor;
CREATE POLICY f012_discovery_requests ON clinical.override_requests
  FOR SELECT TO shifaa_f012_discovery_executor USING (
    clinical.f012_discovery_scope_v1() AND pathway = 'normal' AND state IN ('live', 'rejected')
    AND facility_id::text = pg_catalog.current_setting('shifaa.f012_discovery_facility', true)
  );

GRANT SELECT (id, request_id, lane, current_assignment_id, assignment_version, decision_id, decision_state)
  ON clinical.override_review_lanes TO shifaa_f012_discovery_executor;
CREATE POLICY f012_discovery_lanes ON clinical.override_review_lanes
  FOR SELECT TO shifaa_f012_discovery_executor USING (
    EXISTS (SELECT FROM clinical.override_requests request WHERE request.id = clinical.override_review_lanes.request_id)
  );

GRANT SELECT (id, lane_id, assignee_person_id, assignee_user_id, designation_id, designation_version,
  roster_revision, claimed_at, expires_at, released_at, invalidated_at)
  ON clinical.override_review_assignments TO shifaa_f012_discovery_executor;
CREATE POLICY f012_discovery_current_assignment ON clinical.override_review_assignments
  FOR SELECT TO shifaa_f012_discovery_executor USING (
    EXISTS (SELECT FROM clinical.override_review_lanes lane
      WHERE (lane.id, lane.current_assignment_id)
        = (clinical.override_review_assignments.lane_id, clinical.override_review_assignments.id)
        AND lane.lane = 'pharmacist')
  );

GRANT SELECT (id, lane_id, assignment_id, actor_person_id, actor_user_id)
  ON clinical.override_review_decisions TO shifaa_f012_discovery_executor;
CREATE POLICY f012_discovery_current_own_decision ON clinical.override_review_decisions
  FOR SELECT TO shifaa_f012_discovery_executor USING (
    actor_person_id = platform.context_person_id()
    AND actor_user_id::text = pg_catalog.current_setting('shifaa.principal', true)
    AND EXISTS (SELECT FROM clinical.override_review_lanes lane
      WHERE (lane.id, lane.decision_id) = (clinical.override_review_decisions.lane_id, clinical.override_review_decisions.id)
        AND lane.lane = 'pharmacist')
  );

GRANT SELECT (id, patient_id, facility_id, encounter_id, prescriber_person_id, current_revision_id,
  signed_revision_id, status, expires_at) ON clinical.prescriptions TO shifaa_f012_discovery_executor;
CREATE POLICY f012_discovery_prescription ON clinical.prescriptions
  FOR SELECT TO shifaa_f012_discovery_executor USING (
    EXISTS (SELECT FROM clinical.override_requests request
      WHERE (request.prescription_id, request.patient_id, request.facility_id)
        = (clinical.prescriptions.id, clinical.prescriptions.patient_id, clinical.prescriptions.facility_id))
  );

GRANT SELECT (id, patient_person_id, facility_id, responsible_clinician_id, status)
  ON clinical.encounters TO shifaa_f012_discovery_executor;
CREATE POLICY f012_discovery_encounter ON clinical.encounters
  FOR SELECT TO shifaa_f012_discovery_executor USING (
    EXISTS (SELECT FROM clinical.prescriptions prescription
      WHERE (prescription.encounter_id, prescription.patient_id, prescription.facility_id)
        = (clinical.encounters.id, patient_person_id, clinical.encounters.facility_id))
  );

GRANT SELECT (id, person_id, record_status) ON identity.patients TO shifaa_f012_discovery_executor;
CREATE POLICY f012_discovery_patient ON identity.patients
  FOR SELECT TO shifaa_f012_discovery_executor USING (
    EXISTS (SELECT FROM clinical.override_requests request WHERE request.patient_id = identity.patients.person_id)
  );

GRANT SELECT (id, user_id, profile_status) ON identity.people TO shifaa_f012_discovery_executor;
CREATE POLICY f012_discovery_candidate_holder ON identity.people
  FOR SELECT TO shifaa_f012_discovery_executor USING (
    clinical.f012_discovery_scope_v1() AND EXISTS (
      SELECT FROM clinical.override_review_lanes lane
      JOIN clinical.override_review_assignments assignment
        ON (assignment.lane_id, assignment.id) = (lane.id, lane.current_assignment_id)
      WHERE lane.request_id::text = pg_catalog.current_setting('shifaa.f012_discovery_case', true)
        AND lane.lane = 'pharmacist' AND assignment.assignee_person_id = identity.people.id
    )
  );

GRANT SELECT (subject_person_id, bound_native_session_id, restriction_scope, status)
  ON identity.continuity_cases TO shifaa_f012_discovery_executor;
CREATE POLICY f012_discovery_own_recovery ON identity.continuity_cases
  FOR SELECT TO shifaa_f012_discovery_executor USING (
    clinical.f012_discovery_scope_v1() AND subject_person_id = platform.context_person_id()
    AND restriction_scope = 'mfa_enrollment_only'
    AND ((status = 'proof_required' AND bound_native_session_id IS NULL)
      OR (status IN ('restricted_enrollment','expired')
        AND bound_native_session_id::text = pg_catalog.current_setting('shifaa.session_id', true)))
  );

-- Only the selected candidate's immutable issue/evidence chain may feed S4.
GRANT SELECT (id, prescription_id, prescription_revision_id, safety_check_id, evidence_digest,
  issue_status, category, mechanism_context, mechanism_approval_ref)
  ON clinical.detected_issues TO shifaa_f012_discovery_executor;
CREATE POLICY f012_discovery_candidate_issue ON clinical.detected_issues
  FOR SELECT TO shifaa_f012_discovery_executor USING (
    clinical.f012_discovery_scope_v1()
    AND EXISTS (SELECT FROM clinical.override_requests request
      WHERE request.id::text = pg_catalog.current_setting('shifaa.f012_discovery_case', true)
        AND request.issue_id = clinical.detected_issues.id
        AND request.evidence_digest = clinical.detected_issues.evidence_digest)
  );

GRANT SELECT (id, prescription_id, prescription_revision_id, evidence_snapshot_id, check_outcome,
  mechanism_context, mechanism_approval_ref) ON clinical.prescription_safety_checks TO shifaa_f012_discovery_executor;
CREATE POLICY f012_discovery_exact_check ON clinical.prescription_safety_checks
  FOR SELECT TO shifaa_f012_discovery_executor USING (
    EXISTS (SELECT FROM clinical.detected_issues issue
      WHERE (issue.safety_check_id, issue.prescription_id, issue.prescription_revision_id)
        = (clinical.prescription_safety_checks.id, clinical.prescription_safety_checks.prescription_id,
           clinical.prescription_safety_checks.prescription_revision_id))
  );

GRANT SELECT (id, patient_id, prescription_revision_id, technical_level, mechanism_context,
  mechanism_approval_ref, captured_at, source_set_digest, source_set_revision)
  ON clinical.f012_evidence_snapshots TO shifaa_f012_discovery_executor;
CREATE POLICY f012_discovery_exact_snapshot ON clinical.f012_evidence_snapshots
  FOR SELECT TO shifaa_f012_discovery_executor USING (
    EXISTS (SELECT FROM clinical.prescription_safety_checks safety
      WHERE (safety.evidence_snapshot_id, safety.prescription_revision_id)
        = (clinical.f012_evidence_snapshots.id, clinical.f012_evidence_snapshots.prescription_revision_id))
  );

-- The facility collection has no attending before case selection. Extract the
-- existing designation predicate so exact-case callers keep their independence check.
CREATE FUNCTION clinical.f012_current_roster_for_actor_v1(
  p_deployment uuid, p_epoch uuid, p_person uuid, p_user uuid,
  p_facility uuid, p_lane text, p_action_at timestamptz
) RETURNS TABLE (status text, roster_revision integer, manifest_digest text,
                 designation_version integer, valid_until timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  IF session_user <> 'shifaa_api'
    OR p_person::text IS DISTINCT FROM NULLIF(pg_catalog.current_setting('shifaa.person_id', true), '')
    OR p_user::text IS DISTINCT FROM NULLIF(pg_catalog.current_setting('shifaa.principal', true), '')
    OR p_facility::text IS DISTINCT FROM NULLIF(pg_catalog.current_setting('shifaa.facility_id', true), '')
    OR p_action_at IS NULL OR NOT pg_catalog.isfinite(p_action_at)
    OR NOT EXISTS (SELECT FROM identity.people person
      WHERE person.id = p_person AND person.user_id = p_user AND person.profile_status = 'active')
  THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::integer, NULL::text, NULL::integer, NULL::timestamptz;
    RETURN;
  END IF;

  PERFORM platform.f012_require_retained_admission_v1(p_deployment, p_epoch, false);
  RETURN QUERY
    SELECT CASE WHEN latest.id IS NULL THEN 'unavailable' WHEN selected.id IS NULL THEN 'invalid'
        ELSE 'valid' END, latest.revision, latest.manifest_digest, selected.designation_version,
        selected.valid_until
    FROM (SELECT 1) actor
    LEFT JOIN LATERAL (
      SELECT roster.id, roster.revision, roster.manifest_digest
      FROM clinical.f012_reviewer_roster_versions roster
      WHERE (roster.deployment_id, roster.admission_epoch) = (p_deployment, p_epoch)
      ORDER BY roster.revision DESC LIMIT 1
    ) latest ON true
    LEFT JOIN clinical.f012_reviewer_designations selected ON selected.roster_version_id = latest.id
      AND (selected.person_id, selected.user_id, selected.facility_id, selected.lane)
        = (p_person, p_user, p_facility, p_lane)
      AND selected.valid_from <= p_action_at AND p_action_at < selected.valid_until
      AND NOT EXISTS (
        SELECT FROM clinical.f012_reviewer_designations revoked
        JOIN clinical.f012_reviewer_roster_versions prior ON prior.id = revoked.roster_version_id
        WHERE (prior.deployment_id, prior.admission_epoch) = (p_deployment, p_epoch)
          AND (revoked.person_id, revoked.user_id, revoked.facility_id, revoked.lane, revoked.designation_version)
            = (p_person, p_user, p_facility, p_lane, selected.designation_version)
          AND revoked.revoked_at IS NOT NULL
      );
END;
$fn$;

REVOKE ALL ON FUNCTION clinical.f012_current_roster_for_actor_v1(uuid,uuid,uuid,uuid,uuid,text,timestamptz)
  FROM PUBLIC, shifaa_api, shifaa_worker, anon, authenticated, service_role;
GRANT CREATE ON SCHEMA clinical TO shifaa_f012_fence_executor;
ALTER FUNCTION clinical.f012_current_roster_for_actor_v1(uuid,uuid,uuid,uuid,uuid,text,timestamptz)
  OWNER TO shifaa_f012_fence_executor;
REVOKE CREATE ON SCHEMA clinical FROM shifaa_f012_fence_executor;
GRANT EXECUTE ON FUNCTION clinical.f012_current_roster_for_actor_v1(uuid,uuid,uuid,uuid,uuid,text,timestamptz)
  TO shifaa_f012_discovery_executor;

CREATE OR REPLACE FUNCTION clinical.f012_roster_eligible_v1(
  p_deployment uuid, p_epoch uuid, p_person uuid, p_user uuid,
  p_facility uuid, p_lane text, p_attending uuid, p_other_reviewer uuid,
  p_action_at timestamptz
) RETURNS TABLE (roster_revision integer, manifest_digest text, designation_version integer,
                 valid_until timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  IF p_attending IS NULL OR p_attending = p_person OR p_other_reviewer = p_person THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT current_roster.roster_revision, current_roster.manifest_digest,
    current_roster.designation_version, current_roster.valid_until
  FROM clinical.f012_current_roster_for_actor_v1(
    p_deployment, p_epoch, p_person, p_user, p_facility, p_lane, p_action_at
  ) current_roster WHERE current_roster.status = 'valid';
END;
$fn$;

-- Share the exact R2 holder proof after discovery selects a current candidate.
CREATE OR REPLACE FUNCTION clinical.f012_normal_review_roster_v1(
  p_deployment uuid, p_epoch uuid, p_person uuid, p_subject uuid, p_facility uuid, p_attending uuid,
  p_instant timestamptz, p_original uuid, p_original_version integer, p_original_roster integer,
  p_holder uuid, p_holder_subject uuid, p_claimed_at timestamptz
) RETURNS TABLE (designation_id uuid, designation_version integer, roster_revision integer,
  designation_from timestamptz, designation_ends timestamptz, holder_roster_status text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  original record;
BEGIN
  IF clinical.f012_normal_review_scope_v1() IS NOT TRUE AND (
    clinical.f012_discovery_scope_v1() IS NOT TRUE
    OR NULLIF(pg_catalog.current_setting('shifaa.f012_discovery_case', true), '') IS NULL
  ) THEN RETURN; END IF;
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

-- Invoker RLS keeps the existing exact-case and collection roles separate.
CREATE OR REPLACE FUNCTION clinical.f012_normal_review_evidence_v1(p_deployment uuid, p_epoch uuid, p_case uuid)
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
  WHERE ((clinical.f012_normal_review_scope_v1() AND p_case = platform.context_case_id())
    OR (clinical.f012_discovery_scope_v1()
      AND p_case::text = pg_catalog.current_setting('shifaa.f012_discovery_case', true)))
    AND request.id = p_case AND request.pathway = 'normal'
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

GRANT EXECUTE ON FUNCTION clinical.f012_normal_review_scope_v1(),
  clinical.f012_normal_review_roster_v1(uuid,uuid,uuid,uuid,uuid,uuid,timestamptz,uuid,integer,integer,uuid,uuid,timestamptz),
  clinical.f012_normal_review_evidence_v1(uuid,uuid,uuid) TO shifaa_f012_discovery_executor;

CREATE FUNCTION clinical.f012_discover_review_cases_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_subject uuid, p_session uuid, p_person uuid,
  p_jwt_exp bigint, p_totp bigint, p_facility uuid, p_lane text, p_scope text, p_limit integer,
  p_cursor_created_at timestamptz, p_cursor_override_id uuid, p_cursor_roster_revision integer
) RETURNS TABLE (status text, roster_revision integer, cases jsonb,
                 next_created_at text, next_override_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  SET shifaa.f012_discovery_facility = '' SET shifaa.f012_discovery_case = ''
AS $fn$
DECLARE
  current_roster record;
  candidate record;
  holder_roster record;
  source_proof record;
  holder_status text;
  action_at timestamptz;
  disclosure_at timestamptz;
  candidate_ends timestamptz;
  candidate_state text;
  allowed_actions text[];
  proved_cases jsonb := '[]'::jsonb;
  page_cases jsonb;
  has_more boolean;
  page_cursor_time text;
  page_cursor_id uuid;
BEGIN
  IF session_user <> 'shifaa_api' OR p_facility IS NULL
    OR p_lane IS DISTINCT FROM 'pharmacist'
    OR p_scope IS NULL OR p_scope NOT IN ('eligible', 'own')
    OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100
    OR (p_cursor_created_at IS NULL) <> (p_cursor_override_id IS NULL)
    OR (p_cursor_created_at IS NULL) <> (p_cursor_roster_revision IS NULL)
    OR (p_cursor_created_at IS NOT NULL AND NOT pg_catalog.isfinite(p_cursor_created_at))
    OR p_cursor_roster_revision < 1
  THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::integer, NULL::jsonb, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  PERFORM platform.f012_retain_native_authority_v1(
    p_deployment, p_epoch, p_instance, p_subject, p_session, p_person, 2, p_jwt_exp, p_totp,
    'workforce_sensitive', 'getOverrideReviewCases', p_facility, 'care', NULL::uuid
  );
  PERFORM pg_catalog.set_config('shifaa.f012_discovery_facility', p_facility::text, true);
  IF clinical.f012_discovery_scope_v1() IS NOT TRUE OR EXISTS (SELECT FROM identity.continuity_cases) THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::integer, NULL::jsonb, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  action_at := pg_catalog.clock_timestamp();
  SELECT * INTO STRICT current_roster FROM clinical.f012_current_roster_for_actor_v1(
    p_deployment, p_epoch, p_person, p_subject, p_facility, p_lane, action_at
  );
  IF current_roster.status <> 'valid' THEN
    RETURN QUERY SELECT current_roster.status, NULL::integer, NULL::jsonb, NULL::text, NULL::uuid;
    RETURN;
  ELSIF p_cursor_roster_revision IS NOT NULL AND p_cursor_roster_revision <> current_roster.roster_revision THEN
    RETURN QUERY SELECT 'conflict'::text, NULL::integer, NULL::jsonb, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  FOR candidate IN
    SELECT request.id, request.created_at, request.expires_at, request.evidence_digest, request.version,
      request.request_payload_digest IS NOT NULL AS has_payload_binding, request.requester_person_id,
      origin.expires_at AS prescription_ends, origin.prescriber_person_id, encounter.responsible_clinician_id,
      lane.assignment_version, lane.decision_state, lane.current_assignment_id,
      assignment.designation_id, assignment.designation_version, assignment.roster_revision,
      assignment.expires_at AS assignment_ends, assignment.released_at, assignment.invalidated_at,
      assignment.assignee_person_id, assignment.assignee_user_id, assignment.claimed_at
    FROM clinical.override_requests request
    JOIN clinical.override_review_lanes lane ON lane.request_id = request.id AND lane.lane = p_lane
    LEFT JOIN clinical.override_review_assignments assignment
      ON (assignment.lane_id, assignment.id) = (lane.id, lane.current_assignment_id)
    JOIN clinical.prescriptions origin
      ON (origin.id, origin.patient_id, origin.facility_id) = (request.prescription_id, request.patient_id, p_facility)
    JOIN clinical.encounters encounter
      ON (encounter.id, encounter.patient_person_id, encounter.facility_id)
        = (origin.encounter_id, request.patient_id, p_facility)
    JOIN identity.patients patient ON patient.person_id = request.patient_id AND patient.record_status = 'active'
    WHERE request.facility_id = p_facility AND request.pathway = 'normal'
      AND origin.status IN ('draft', 'safety_review', 'signature_pending')
      AND origin.signed_revision_id IS NULL AND encounter.status = 'open'
      AND action_at < LEAST(request.expires_at, origin.expires_at)
      AND p_person NOT IN (request.requester_person_id, origin.prescriber_person_id,
                           encounter.responsible_clinician_id)
      AND (p_cursor_created_at IS NULL OR (request.created_at, request.id) > (p_cursor_created_at, p_cursor_override_id))
      AND ((p_scope = 'eligible' AND request.state = 'live' AND lane.decision_state = 'pending'
          AND request.version < 2147483647 AND lane.assignment_version < 2147483647)
        OR (p_scope = 'own' AND (assignment.assignee_person_id, assignment.assignee_user_id) = (p_person, p_subject)
          AND assignment.released_at IS NULL AND assignment.invalidated_at IS NULL
          AND assignment.expires_at > action_at
          AND ((request.state = 'live' AND lane.decision_state = 'pending')
            OR (request.state IN ('live', 'rejected') AND lane.decision_state IN ('approved', 'rejected')
              AND EXISTS (SELECT FROM clinical.override_review_decisions decision
                WHERE (decision.id, decision.assignment_id, decision.actor_person_id, decision.actor_user_id)
                  = (lane.decision_id, assignment.id, p_person, p_subject))))))
      AND NOT EXISTS (SELECT FROM clinical.override_review_lanes other_lane
        WHERE other_lane.request_id = request.id AND other_lane.lane <> 'pharmacist')
    ORDER BY request.created_at, request.id
  LOOP
    candidate_ends := LEAST(candidate.expires_at, candidate.prescription_ends, current_roster.valid_until);
    PERFORM pg_catalog.set_config('shifaa.f012_discovery_case', candidate.id::text, true);
    disclosure_at := pg_catalog.clock_timestamp();
    IF disclosure_at >= candidate_ends THEN
      CONTINUE;
    END IF;
    IF candidate.current_assignment_id IS NULL THEN
      holder_status := 'unassigned';
    ELSIF candidate.released_at IS NOT NULL OR candidate.invalidated_at IS NOT NULL
      OR disclosure_at >= candidate.assignment_ends
      OR candidate.assignee_person_id IN (candidate.requester_person_id, candidate.prescriber_person_id,
                                          candidate.responsible_clinician_id)
    THEN
      holder_status := 'invalid';
    ELSE
      SELECT CASE
        WHEN (person.id IS NOT NULL AND (person.profile_status <> 'active'
            OR person.user_id IS DISTINCT FROM candidate.assignee_user_id))
          OR roster.holder_roster_status IN ('designation_revoked','designation_out_of_scope') THEN 'invalid'
        WHEN roster.holder_roster_status = 'current' AND person.profile_status = 'active' THEN 'held'
        ELSE 'unknown' END AS status, roster.designation_version
        INTO holder_roster
      FROM clinical.f012_normal_review_roster_v1(
        p_deployment, p_epoch, p_person, p_subject, p_facility, candidate.responsible_clinician_id,
        disclosure_at, candidate.designation_id, candidate.designation_version, candidate.roster_revision,
        candidate.assignee_person_id, candidate.assignee_user_id, candidate.claimed_at
      ) roster
      LEFT JOIN identity.people person ON person.id = candidate.assignee_person_id;
      holder_status := COALESCE(holder_roster.status, 'unknown');
      IF p_scope = 'own' AND holder_status = 'held'
        AND candidate.designation_version IS DISTINCT FROM holder_roster.designation_version THEN
        CONTINUE;
      END IF;
    END IF;
    IF (p_scope = 'eligible' AND holder_status = 'held') OR (p_scope = 'own' AND holder_status = 'invalid') THEN
      CONTINUE;
    END IF;
    IF p_scope = 'own' THEN
      candidate_ends := LEAST(candidate_ends, candidate.assignment_ends);
    END IF;

    SELECT * INTO STRICT source_proof FROM clinical.f012_normal_review_evidence_v1(
      p_deployment, p_epoch, candidate.id
    );
    IF source_proof.source_status = 'stale' THEN
      CONTINUE;
    END IF;
    candidate_ends := LEAST(candidate_ends, source_proof.eligible_until);
    disclosure_at := pg_catalog.clock_timestamp();
    IF disclosure_at < source_proof.eligible_from OR disclosure_at >= candidate_ends THEN
      CONTINUE;
    ELSIF source_proof.source_status IS DISTINCT FROM 'current' OR holder_status = 'unknown'
      OR source_proof.eligible_from IS NULL OR source_proof.eligible_until IS NULL THEN
      RETURN QUERY SELECT 'unavailable'::text, NULL::integer, NULL::jsonb, NULL::text, NULL::uuid;
      RETURN;
    END IF;

    IF p_scope = 'eligible' THEN
      candidate_state := 'eligible';
      allowed_actions := ARRAY[CASE WHEN holder_status = 'unassigned' THEN 'claim' ELSE 'takeover_invalid' END];
    ELSE
      candidate_state := CASE candidate.decision_state WHEN 'approved' THEN 'approved_own'
        WHEN 'rejected' THEN 'rejected' ELSE 'held_own' END;
      allowed_actions := ARRAY['detail'];
      IF candidate.version < 2147483647 AND candidate.assignment_version < 2147483647 THEN
        allowed_actions := allowed_actions || ARRAY['release_own'];
        IF candidate.decision_state = 'pending' AND candidate.has_payload_binding THEN
          allowed_actions := allowed_actions || ARRAY['approve','reject'];
        END IF;
      END IF;
    END IF;

    proved_cases := proved_cases || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'validUntil', candidate_ends,
      'case', pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
        'overrideRef', candidate.id, 'originatingFacilityRef', p_facility, 'lane', p_lane, 'pathway', 'normal',
        'requestVersion', candidate.version, 'assignmentVersion', candidate.assignment_version,
        'evidenceRevision', pg_catalog.encode(candidate.evidence_digest, 'hex'), 'state', candidate_state,
        'createdAt', pg_catalog.to_char(candidate.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'expiresAt', pg_catalog.to_char(candidate.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'assignmentExpiresAt', CASE WHEN p_scope = 'own' THEN pg_catalog.to_char(
          candidate.assignment_ends AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END,
        'allowedActions', allowed_actions
      ))
    ));
    EXIT WHEN pg_catalog.jsonb_array_length(proved_cases) > p_limit;
  END LOOP;

  -- Native authority and every buffered lease must still be valid at disclosure.
  PERFORM platform.f012_retain_native_authority_v1(
    p_deployment, p_epoch, p_instance, p_subject, p_session, p_person, 2, p_jwt_exp, p_totp,
    'workforce_sensitive', 'getOverrideReviewCases', p_facility, 'care', NULL::uuid
  );
  disclosure_at := pg_catalog.clock_timestamp();
  SELECT * INTO STRICT current_roster FROM clinical.f012_current_roster_for_actor_v1(
    p_deployment, p_epoch, p_person, p_subject, p_facility, p_lane, disclosure_at
  );
  IF EXISTS (SELECT FROM identity.continuity_cases) THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::integer, NULL::jsonb, NULL::text, NULL::uuid;
    RETURN;
  ELSIF current_roster.status <> 'valid' THEN
    RETURN QUERY SELECT current_roster.status, NULL::integer, NULL::jsonb, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  has_more := pg_catalog.jsonb_array_length(proved_cases) > p_limit;
  SELECT COALESCE(pg_catalog.jsonb_agg(visible.case_data ORDER BY visible.position), '[]'::jsonb)
    INTO page_cases
  FROM (
    SELECT entry.value -> 'case' AS case_data, entry.position
    FROM pg_catalog.jsonb_array_elements(proved_cases) WITH ORDINALITY entry(value, position)
    WHERE (entry.value ->> 'validUntil')::timestamptz > disclosure_at
    ORDER BY entry.position LIMIT p_limit
  ) visible;

  IF has_more THEN
    -- During the scan all buffered rows may expire together. There is no
    -- authorized boundary to sign if the scan stopped before exhaustion.
    IF pg_catalog.jsonb_array_length(page_cases) = 0 THEN
      RETURN QUERY SELECT 'unavailable'::text, NULL::integer, NULL::jsonb, NULL::text, NULL::uuid;
      RETURN;
    END IF;
    page_cursor_time := (page_cases -> -1) ->> 'createdAt';
    page_cursor_id := ((page_cases -> -1) ->> 'overrideRef')::uuid;
  END IF;

  RETURN QUERY SELECT 'valid'::text, current_roster.roster_revision, page_cases, page_cursor_time, page_cursor_id;
EXCEPTION
  WHEN insufficient_privilege THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::integer, NULL::jsonb, NULL::text, NULL::uuid;
  WHEN object_not_in_prerequisite_state THEN
    RETURN QUERY SELECT 'unavailable'::text, NULL::integer, NULL::jsonb, NULL::text, NULL::uuid;
END;
$fn$;

REVOKE ALL ON FUNCTION clinical.f012_discover_review_cases_v1(
  uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,uuid,text,text,integer,timestamptz,uuid,integer
) FROM PUBLIC, anon, authenticated, service_role, shifaa_worker;
GRANT CREATE ON SCHEMA clinical TO shifaa_f012_discovery_executor;
ALTER FUNCTION clinical.f012_discover_review_cases_v1(
  uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,uuid,text,text,integer,timestamptz,uuid,integer
) OWNER TO shifaa_f012_discovery_executor;
REVOKE CREATE ON SCHEMA clinical FROM shifaa_f012_discovery_executor;
GRANT EXECUTE ON FUNCTION clinical.f012_discover_review_cases_v1(
  uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,uuid,text,text,integer,timestamptz,uuid,integer
) TO shifaa_api;

COMMIT;
