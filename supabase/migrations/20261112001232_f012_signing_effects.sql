-- T039: separate guarded signing and its protected commit binding.
BEGIN;

CREATE ROLE shifaa_f012_signing_executor NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA clinical, identity, platform, audit TO shifaa_f012_signing_executor;
GRANT EXECUTE ON FUNCTION platform.context_person_id(), platform.context_case_id(),
  platform.context_role(), platform.context_aal(), platform.context_purposes(), platform.context_action(),
  platform.f012_require_retained_admission_v1(uuid, uuid, boolean),
  platform.f012_retain_native_authority_v1(
    uuid, uuid, uuid, uuid, uuid, uuid, integer, bigint, bigint, text, text, uuid, text, uuid),
  clinical.feature_010_current_encounter_clinician_v1(uuid, boolean),
  clinical.f012_read_generation_v1(uuid, uuid, text, text, text, boolean),
  clinical.f012_review_capture_currentness_v1(uuid, uuid, uuid, bytea, text, uuid, uuid),
  clinical.f012_normal_reliance_digest_v1(bytea, uuid, bytea, uuid, integer, uuid, integer, integer),
  audit.append_event_v1(uuid, text, text, text, text, uuid, uuid, smallint, uuid, uuid, text, uuid,
    integer, text, inet, text)
  TO shifaa_f012_signing_executor;

CREATE FUNCTION clinical.f012_signing_context_v1() RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $fn$
  SELECT session_user = 'shifaa_api'
    AND platform.context_action() = 'signPrescription'
    AND platform.context_role() = 'CLN'
    AND platform.context_aal() = 2
    AND platform.context_purposes() = ARRAY['care']::text[]
    AND platform.context_person_id() IS NOT NULL
    AND platform.context_case_id() IS NOT NULL;
$fn$;
REVOKE ALL ON FUNCTION clinical.f012_signing_context_v1()
  FROM PUBLIC, anon, authenticated, service_role, shifaa_worker, shifaa_api;
GRANT EXECUTE ON FUNCTION clinical.f012_signing_context_v1() TO shifaa_f012_signing_executor;

GRANT SELECT (id, user_id, profile_status) ON identity.people TO shifaa_f012_signing_executor;
CREATE POLICY f012_signing_people ON identity.people FOR SELECT TO shifaa_f012_signing_executor USING (
  clinical.f012_signing_context_v1()
  AND (
    (id = platform.context_person_id() AND user_id::text = pg_catalog.current_setting('shifaa.principal', true))
    OR id::text = pg_catalog.current_setting('shifaa.f012_sign_reviewer', true)
  )
);
GRANT SELECT (subject_person_id, bound_native_session_id, restriction_scope, status)
  ON identity.continuity_cases TO shifaa_f012_signing_executor;
CREATE POLICY f012_signing_current_restriction ON identity.continuity_cases
  FOR SELECT TO shifaa_f012_signing_executor USING (
    clinical.f012_signing_context_v1()
    AND subject_person_id = platform.context_person_id() AND restriction_scope = 'mfa_enrollment_only'
    AND ((status = 'proof_required' AND bound_native_session_id IS NULL)
      OR (status IN ('restricted_enrollment', 'expired')
        AND bound_native_session_id::text = pg_catalog.current_setting('shifaa.session_id', true)))
  );

GRANT SELECT ON clinical.prescriptions TO shifaa_f012_signing_executor;
GRANT UPDATE (status, signed_revision_id, supersedes_prescription_id, version, updated_at)
  ON clinical.prescriptions TO shifaa_f012_signing_executor;
CREATE POLICY f012_signing_exact_roots ON clinical.prescriptions
  FOR SELECT TO shifaa_f012_signing_executor USING (
    clinical.f012_signing_context_v1()
    AND prescriber_person_id = platform.context_person_id()
    AND ((pg_catalog.current_setting('shifaa.f012_sign_hint', true) = 'true'
      AND NULLIF(pg_catalog.current_setting('shifaa.facility_id', true), '') IS NULL)
      OR facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true))
    AND (id = platform.context_case_id()
      OR id::text = pg_catalog.current_setting('shifaa.f012_sign_predecessor', true))
    AND clinical.feature_010_current_encounter_clinician_v1(encounter_id, false)
  );
CREATE POLICY f012_signing_exact_root_updates ON clinical.prescriptions
  FOR UPDATE TO shifaa_f012_signing_executor USING (
    clinical.f012_signing_context_v1() AND prescriber_person_id = platform.context_person_id()
    AND facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true)
    AND (id = platform.context_case_id()
      OR id::text = pg_catalog.current_setting('shifaa.f012_sign_predecessor', true))
  ) WITH CHECK (
    clinical.f012_signing_context_v1() AND prescriber_person_id = platform.context_person_id()
    AND facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true)
    AND pg_catalog.current_setting('shifaa.f012_sign_effect', true) = 'true'
    AND ((id = platform.context_case_id() AND status = 'signed')
      OR (id::text = pg_catalog.current_setting('shifaa.f012_sign_predecessor', true)
        AND status = 'superseded'))
  );

GRANT SELECT (id, patient_person_id, facility_id, status, responsible_clinician_id), UPDATE (id)
  ON clinical.encounters TO shifaa_f012_signing_executor;
CREATE POLICY f012_signing_exact_encounters ON clinical.encounters
  FOR SELECT TO shifaa_f012_signing_executor USING (
    clinical.f012_signing_context_v1() AND id::text IN (
      pg_catalog.current_setting('shifaa.f012_sign_encounter', true),
      pg_catalog.current_setting('shifaa.f012_sign_previous_encounter', true))
    AND patient_person_id::text = pg_catalog.current_setting('shifaa.f012_sign_patient', true)
    AND clinical.feature_010_current_encounter_clinician_v1(id, false)
  );
CREATE POLICY f012_signing_lock_encounters ON clinical.encounters
  FOR UPDATE TO shifaa_f012_signing_executor USING (
    clinical.f012_signing_context_v1() AND id::text IN (
      pg_catalog.current_setting('shifaa.f012_sign_encounter', true),
      pg_catalog.current_setting('shifaa.f012_sign_previous_encounter', true))
    AND patient_person_id::text = pg_catalog.current_setting('shifaa.f012_sign_patient', true)
  ) WITH CHECK (false);

GRANT SELECT (id, person_id, record_status) ON identity.patients TO shifaa_f012_signing_executor;
CREATE POLICY f012_signing_exact_patient ON identity.patients FOR SELECT TO shifaa_f012_signing_executor USING (
  clinical.f012_signing_context_v1()
  AND person_id::text = pg_catalog.current_setting('shifaa.f012_sign_patient', true)
  AND record_status = 'active'
);
GRANT SELECT (deployment_id, admission_epoch, incoming_encounter_id, predecessor_prescription_id,
  patient_id, facility_id, prescribing_person_id, valid_from, valid_until, revoked_at)
  ON clinical.f012_correction_permissions TO shifaa_f012_signing_executor;
CREATE POLICY f012_signing_exact_correction ON clinical.f012_correction_permissions
  FOR SELECT TO shifaa_f012_signing_executor USING (
    clinical.f012_signing_context_v1() AND prescribing_person_id = platform.context_person_id()
    AND incoming_encounter_id::text = pg_catalog.current_setting('shifaa.f012_sign_encounter', true)
    AND predecessor_prescription_id::text = pg_catalog.current_setting('shifaa.f012_sign_predecessor', true)
    AND patient_id::text = pg_catalog.current_setting('shifaa.f012_sign_patient', true)
    AND facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true)
  );

GRANT SELECT (id, prescription_id, prescription_version, content_digest, payload_contract_id,
  payload_key_ref, payload_nonce, payload_ciphertext, payload_auth_tag)
  ON clinical.prescription_revisions TO shifaa_f012_signing_executor;
CREATE POLICY f012_signing_exact_revision ON clinical.prescription_revisions
  FOR SELECT TO shifaa_f012_signing_executor USING (
    clinical.f012_signing_context_v1() AND prescription_id = platform.context_case_id()
    AND EXISTS (SELECT FROM clinical.prescriptions root WHERE root.id = prescription_id
      AND root.current_revision_id = clinical.prescription_revisions.id)
  );
GRANT SELECT (prescription_revision_id, item_id) ON clinical.prescription_items
  TO shifaa_f012_signing_executor;
CREATE POLICY f012_signing_exact_items ON clinical.prescription_items
  FOR SELECT TO shifaa_f012_signing_executor USING (
    clinical.f012_signing_context_v1() AND EXISTS (
      SELECT FROM clinical.prescription_revisions revision WHERE revision.id = prescription_revision_id)
  );

GRANT SELECT (id, prescription_id, prescription_revision_id, evidence_snapshot_id,
  check_outcome, mechanism_context, mechanism_approval_ref, created_at)
  ON clinical.prescription_safety_checks TO shifaa_f012_signing_executor;
CREATE POLICY f012_signing_exact_check ON clinical.prescription_safety_checks
  FOR SELECT TO shifaa_f012_signing_executor USING (
    clinical.f012_signing_context_v1() AND prescription_id = platform.context_case_id()
    AND EXISTS (SELECT FROM clinical.prescription_revisions revision WHERE revision.id = prescription_revision_id)
  );
GRANT SELECT (id, patient_id, prescription_revision_id, technical_level, overall_assessment,
  mechanism_context, mechanism_approval_ref, captured_at, source_set_revision, source_set_digest)
  ON clinical.f012_evidence_snapshots TO shifaa_f012_signing_executor;
CREATE POLICY f012_signing_exact_capture ON clinical.f012_evidence_snapshots
  FOR SELECT TO shifaa_f012_signing_executor USING (
    clinical.f012_signing_context_v1()
    AND patient_id::text = pg_catalog.current_setting('shifaa.f012_sign_patient', true)
    AND EXISTS (SELECT FROM clinical.prescription_safety_checks safety
      WHERE safety.evidence_snapshot_id = clinical.f012_evidence_snapshots.id
        AND safety.prescription_revision_id = clinical.f012_evidence_snapshots.prescription_revision_id)
  );
GRANT SELECT (snapshot_id, source_kind, source_state, completeness, freshness, required)
  ON clinical.f012_evidence_members TO shifaa_f012_signing_executor;
CREATE POLICY f012_signing_exact_capture_members ON clinical.f012_evidence_members
  FOR SELECT TO shifaa_f012_signing_executor USING (
    clinical.f012_signing_context_v1()
    AND EXISTS (SELECT FROM clinical.f012_evidence_snapshots snapshot WHERE snapshot.id = snapshot_id)
  );
GRANT SELECT (id, prescription_id, prescription_revision_id, safety_check_id, evidence_digest,
  issue_status, category, mechanism_context, mechanism_approval_ref)
  ON clinical.detected_issues TO shifaa_f012_signing_executor;
CREATE POLICY f012_signing_exact_issue ON clinical.detected_issues FOR SELECT TO shifaa_f012_signing_executor USING (
  clinical.f012_signing_context_v1() AND prescription_id = platform.context_case_id()
  AND EXISTS (SELECT FROM clinical.prescription_safety_checks safety WHERE safety.id = safety_check_id)
);

GRANT SELECT (issue_id, evidence_digest, actor_user_id, actor_person_id, mechanism_context, monitoring_contract_id,
  created_at) ON clinical.warning_acknowledgements TO shifaa_f012_signing_executor;
CREATE POLICY f012_signing_exact_acknowledgement ON clinical.warning_acknowledgements
  FOR SELECT TO shifaa_f012_signing_executor USING (
    clinical.f012_signing_context_v1() AND actor_person_id = platform.context_person_id()
    AND actor_user_id::text = pg_catalog.current_setting('shifaa.principal', true)
    AND EXISTS (SELECT FROM clinical.detected_issues issue WHERE issue.id = issue_id)
  );

GRANT SELECT (id, issue_id, patient_id, prescription_id, facility_id, requester_person_id,
  pathway, state, evidence_digest, expires_at, version, request_payload_digest), UPDATE (id)
  ON clinical.override_requests TO shifaa_f012_signing_executor;
CREATE POLICY f012_signing_exact_review_request ON clinical.override_requests
  FOR SELECT TO shifaa_f012_signing_executor USING (
    clinical.f012_signing_context_v1() AND prescription_id = platform.context_case_id()
    AND patient_id::text = pg_catalog.current_setting('shifaa.f012_sign_patient', true)
    AND facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true)
    AND EXISTS (SELECT FROM clinical.detected_issues issue WHERE issue.id = issue_id)
  );
CREATE POLICY f012_signing_lock_review_request ON clinical.override_requests
  FOR UPDATE TO shifaa_f012_signing_executor USING (
    clinical.f012_signing_context_v1() AND prescription_id = platform.context_case_id()
  ) WITH CHECK (false);

GRANT SELECT (id, request_id, lane, decision_state, assignment_version, current_assignment_id, decision_id),
  UPDATE (id) ON clinical.override_review_lanes TO shifaa_f012_signing_executor;
CREATE POLICY f012_signing_exact_review_lane ON clinical.override_review_lanes
  FOR SELECT TO shifaa_f012_signing_executor USING (
    clinical.f012_signing_context_v1()
    AND EXISTS (SELECT FROM clinical.override_requests request WHERE request.id = request_id)
  );
CREATE POLICY f012_signing_lock_review_lane ON clinical.override_review_lanes
  FOR UPDATE TO shifaa_f012_signing_executor USING (
    clinical.f012_signing_context_v1()
    AND EXISTS (SELECT FROM clinical.override_requests request WHERE request.id = request_id)
  ) WITH CHECK (false);
GRANT SELECT (id, lane_id, assignee_person_id, assignee_user_id, designation_id, designation_version,
  roster_revision, claimed_at, expires_at, released_at, invalidated_at), UPDATE (id)
  ON clinical.override_review_assignments TO shifaa_f012_signing_executor;
CREATE POLICY f012_signing_exact_assignment ON clinical.override_review_assignments
  FOR SELECT TO shifaa_f012_signing_executor USING (
    clinical.f012_signing_context_v1()
    AND EXISTS (SELECT FROM clinical.override_review_lanes lane
      WHERE (lane.id, lane.current_assignment_id)
        = (clinical.override_review_assignments.lane_id, clinical.override_review_assignments.id))
  );
CREATE POLICY f012_signing_lock_assignment ON clinical.override_review_assignments
  FOR UPDATE TO shifaa_f012_signing_executor USING (
    clinical.f012_signing_context_v1()
    AND EXISTS (SELECT FROM clinical.override_review_lanes lane
      WHERE (lane.id, lane.current_assignment_id)
        = (clinical.override_review_assignments.lane_id, clinical.override_review_assignments.id))
  ) WITH CHECK (false);

GRANT SELECT (id, request_id, lane_id, assignment_id, actor_user_id, actor_person_id,
  decision, evidence_digest, reliance_digest, request_version_at_decision, assignment_version_at_decision,
  designation_version, roster_revision, signature_evidence_id, created_at)
  ON clinical.override_review_decisions TO shifaa_f012_signing_executor;
CREATE POLICY f012_signing_exact_review_decision ON clinical.override_review_decisions
  FOR SELECT TO shifaa_f012_signing_executor USING (
    clinical.f012_signing_context_v1()
    AND EXISTS (SELECT FROM clinical.override_review_lanes lane
      WHERE (lane.request_id, lane.id, lane.decision_id) = (clinical.override_review_decisions.request_id,
        clinical.override_review_decisions.lane_id, clinical.override_review_decisions.id))
  );

-- The accepted reviewer helpers bind the designation to the caller. Signing
-- must instead validate a distinct reviewer selected by the exact decision.
CREATE FUNCTION clinical.f012_signing_designation_v1(
  p_deployment uuid, p_epoch uuid, p_facility uuid, p_person uuid, p_user uuid,
  p_designation uuid, p_version integer, p_roster integer, p_claimed timestamptz, p_at timestamptz
) RETURNS TABLE (roster_revision integer, valid_until timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT latest.revision, original.valid_until
  FROM clinical.f012_reviewer_designations original
  JOIN clinical.f012_reviewer_roster_versions origin ON origin.id = original.roster_version_id
  CROSS JOIN LATERAL (
    SELECT roster.revision FROM clinical.f012_reviewer_roster_versions roster
    WHERE (roster.deployment_id, roster.admission_epoch) = (p_deployment, p_epoch)
    ORDER BY roster.revision DESC LIMIT 1
  ) latest
  WHERE clinical.f012_signing_context_v1()
    AND platform.f012_holds_admission_v1(p_deployment, p_epoch, true)
    AND p_person <> platform.context_person_id()
    AND p_person::text = pg_catalog.current_setting('shifaa.f012_sign_reviewer', true)
    AND p_facility::text = pg_catalog.current_setting('shifaa.facility_id', true)
    AND (origin.deployment_id, origin.admission_epoch, origin.revision) = (p_deployment, p_epoch, p_roster)
    AND (original.id, original.person_id, original.user_id, original.facility_id,
         original.lane, original.designation_version)
      = (p_designation, p_person, p_user, p_facility, 'pharmacist', p_version)
    AND original.revoked_at IS NULL
    AND p_claimed >= original.valid_from AND p_claimed < original.valid_until
    AND p_at >= original.valid_from AND p_at < original.valid_until
    AND NOT EXISTS (
      SELECT FROM clinical.f012_reviewer_designations revoked
      JOIN clinical.f012_reviewer_roster_versions roster ON roster.id = revoked.roster_version_id
      WHERE (roster.deployment_id, roster.admission_epoch) = (p_deployment, p_epoch)
        AND (revoked.person_id, revoked.user_id, revoked.facility_id, revoked.lane, revoked.designation_version)
          = (p_person, p_user, p_facility, 'pharmacist', p_version)
        AND revoked.revoked_at IS NOT NULL
    )
    AND NOT EXISTS (
      SELECT FROM clinical.f012_reviewer_roster_versions later
      WHERE (later.deployment_id, later.admission_epoch) = (p_deployment, p_epoch)
        AND later.revision > origin.revision
        AND NOT EXISTS (
          SELECT FROM clinical.f012_reviewer_designations continued
          WHERE continued.roster_version_id = later.id AND continued.revoked_at IS NULL
            AND (continued.person_id, continued.user_id, continued.facility_id, continued.lane,
                 continued.designation_version, continued.valid_from, continued.valid_until)
              = (p_person, p_user, p_facility, 'pharmacist', p_version, original.valid_from, original.valid_until)
        )
    );
$fn$;
REVOKE ALL ON FUNCTION clinical.f012_signing_designation_v1(uuid, uuid, uuid, uuid, uuid,
  uuid, integer, integer, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated, service_role, shifaa_worker,
  shifaa_api;
GRANT EXECUTE ON FUNCTION clinical.f012_signing_context_v1(), platform.context_person_id()
  TO shifaa_f012_fence_executor;
GRANT CREATE ON SCHEMA clinical TO shifaa_f012_fence_executor;
ALTER FUNCTION clinical.f012_signing_designation_v1(uuid, uuid, uuid, uuid, uuid,
  uuid, integer, integer, timestamptz, timestamptz) OWNER TO shifaa_f012_fence_executor;
REVOKE CREATE ON SCHEMA clinical FROM shifaa_f012_fence_executor;
GRANT EXECUTE ON FUNCTION clinical.f012_signing_designation_v1(uuid, uuid, uuid, uuid, uuid,
  uuid, integer, integer, timestamptz, timestamptz) TO shifaa_f012_signing_executor;

CREATE FUNCTION clinical.f012_resolve_signing_scope_v1(p_deployment uuid, p_epoch uuid)
RETURNS TABLE ("encounterId" uuid, "patientId" uuid, "managedPatientId" uuid, "facilityId" uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET shifaa.test_now = ''
  SET shifaa.f012_sign_hint = 'true' SET shifaa.f012_sign_predecessor = ''
  SET shifaa.f012_sign_encounter = '' SET shifaa.f012_sign_patient = ''
  SET shifaa.f012_sign_previous_encounter = '' SET shifaa.f012_sign_reviewer = ''
AS $fn$
DECLARE
  root record;
BEGIN
  IF clinical.f012_signing_context_v1() IS NOT TRUE OR NOT EXISTS (
    SELECT FROM identity.people actor WHERE actor.id = platform.context_person_id() AND actor.profile_status = 'active'
  ) THEN RETURN; END IF;
  PERFORM platform.f012_require_retained_admission_v1(p_deployment, p_epoch, false);
  SELECT prescription.encounter_id, prescription.patient_id, prescription.facility_id INTO root
  FROM clinical.prescriptions prescription WHERE prescription.id = platform.context_case_id();
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM pg_catalog.set_config('shifaa.f012_sign_encounter', root.encounter_id::text, true);
  PERFORM pg_catalog.set_config('shifaa.f012_sign_patient', root.patient_id::text, true);
  RETURN QUERY SELECT origin.id, root.patient_id, patient.id, root.facility_id
    FROM clinical.encounters origin
    JOIN identity.patients patient ON patient.person_id = origin.patient_person_id
    WHERE (origin.id, origin.patient_person_id, origin.facility_id)
      = (root.encounter_id, root.patient_id, root.facility_id);
END;
$fn$;

-- The callers pin all scope settings at their entry. This invoker helper
-- propagates only derived settings to its immediate signing caller.
CREATE FUNCTION clinical.f012_retain_signing_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_subject uuid, p_session uuid, p_person uuid,
  p_jwt_exp bigint, p_totp bigint, p_facility uuid, p_root uuid, p_replay boolean, p_receipt boolean DEFAULT false
) RETURNS clinical.prescriptions
LANGUAGE plpgsql SET search_path = '' AS $fn$
DECLARE
  scope record;
  root clinical.prescriptions;
  predecessor clinical.prescriptions;
  retained uuid[];
  producer record;
  checked_at timestamptz;
BEGIN
  IF clinical.f012_signing_context_v1() IS NOT TRUE OR p_replay IS NULL
    OR p_root IS DISTINCT FROM platform.context_case_id()
    OR p_facility IS NULL OR p_facility::text IS DISTINCT FROM pg_catalog.current_setting('shifaa.facility_id', true)
  THEN RAISE EXCEPTION 'Current signing authority required' USING ERRCODE = '42501'; END IF;
  PERFORM platform.f012_require_retained_admission_v1(p_deployment, p_epoch, true);
  PERFORM platform.f012_retain_native_authority_v1(p_deployment, p_epoch, p_instance, p_subject, p_session,
    p_person, 2, p_jwt_exp, p_totp, 'workforce_sensitive', 'signPrescription', p_facility, 'care', p_root);

  SELECT * INTO scope FROM clinical.f012_resolve_signing_scope_v1(p_deployment, p_epoch);
  IF NOT FOUND OR scope."facilityId" IS DISTINCT FROM p_facility THEN
    RAISE EXCEPTION 'Current signing authority required' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('shifaa.f012_sign_encounter', scope."encounterId"::text, true);
  PERFORM pg_catalog.set_config('shifaa.f012_sign_patient', scope."patientId"::text, true);
  IF NOT p_replay AND NOT p_receipt THEN
    -- Enforce rank 3 even when the SQL entry point is invoked independently.
    FOR producer IN
      SELECT * FROM (VALUES ('f011_allergy', scope."managedPatientId"::text),
        ('f011_content_status', 'deployment'), ('f012_prescribed_statements', scope."patientId"::text),
        ('f012_reviewer_roster', 'deployment')) AS scopes(producer_key, scope_key)
      ORDER BY producer_key, scope_key
    LOOP
      PERFORM clinical.f012_read_generation_v1(p_deployment, p_epoch,
        producer.producer_key, producer.scope_key, '1', true);
    END LOOP;
  END IF;

  SELECT * INTO root FROM clinical.prescriptions prescription WHERE prescription.id = p_root;
  IF NOT FOUND THEN RAISE EXCEPTION 'Current signing authority required' USING ERRCODE = '42501'; END IF;
  IF NOT p_replay THEN
    PERFORM pg_catalog.set_config('shifaa.f012_sign_predecessor',
      COALESCE(root.replacement_intent_predecessor_id::text, ''), true);
  END IF;
  SELECT pg_catalog.array_agg(acquired.id) INTO retained FROM (
    SELECT prescription.id FROM clinical.prescriptions prescription
    WHERE prescription.id = p_root OR (NOT p_replay AND prescription.id = root.replacement_intent_predecessor_id)
    ORDER BY prescription.id FOR UPDATE
  ) acquired;
  IF NOT COALESCE(p_root = ANY(retained), false)
    OR (NOT p_replay AND root.replacement_intent_predecessor_id IS NOT NULL
      AND NOT COALESCE(root.replacement_intent_predecessor_id = ANY(retained), false))
  THEN RAISE EXCEPTION 'Current signing authority required' USING ERRCODE = '42501'; END IF;
  SELECT * INTO STRICT root FROM clinical.prescriptions prescription WHERE prescription.id = p_root;
  IF NOT p_replay AND root.replacement_intent_predecessor_id IS NOT NULL THEN
    SELECT * INTO predecessor FROM clinical.prescriptions prescription
    WHERE prescription.id = root.replacement_intent_predecessor_id;
    IF NOT FOUND OR (predecessor.patient_id, predecessor.facility_id, predecessor.prescriber_person_id)
      IS DISTINCT FROM (root.patient_id, root.facility_id, p_person)
    THEN RAISE EXCEPTION 'Current signing authority required' USING ERRCODE = '42501'; END IF;
    PERFORM pg_catalog.set_config('shifaa.f012_sign_previous_encounter', predecessor.encounter_id::text, true);
  END IF;

  IF NOT p_replay AND root.signed_revision_id IS NULL THEN
    PERFORM request.id FROM clinical.override_requests request
      WHERE request.prescription_id = p_root AND request.state = 'live' ORDER BY request.id FOR SHARE;
    PERFORM lane.id FROM clinical.override_review_lanes lane
      JOIN clinical.override_requests request ON request.id = lane.request_id
      WHERE request.prescription_id = p_root AND request.state = 'live'
      ORDER BY lane.request_id, lane.lane FOR SHARE OF lane;
    PERFORM assignment.id FROM clinical.override_review_assignments assignment
      JOIN clinical.override_review_lanes lane ON lane.current_assignment_id = assignment.id
      JOIN clinical.override_requests request ON request.id = lane.request_id
      WHERE request.prescription_id = p_root AND request.state = 'live'
      ORDER BY assignment.id FOR SHARE OF assignment;
  END IF;

  PERFORM origin.id FROM clinical.encounters origin
    WHERE origin.id IN (root.encounter_id, predecessor.encounter_id) ORDER BY origin.id FOR SHARE;
  PERFORM platform.f012_retain_native_authority_v1(p_deployment, p_epoch, p_instance, p_subject, p_session,
    p_person, 2, p_jwt_exp, p_totp, 'workforce_sensitive', 'signPrescription', p_facility, 'care', p_root);
  IF NOT EXISTS (
    SELECT FROM clinical.encounters origin WHERE (origin.id, origin.patient_person_id, origin.facility_id)
      = (root.encounter_id, root.patient_id, p_facility) AND (p_replay OR origin.status = 'open')
  ) OR NOT EXISTS (
    SELECT FROM identity.patients patient
    WHERE patient.id = scope."managedPatientId" AND patient.person_id = root.patient_id
  ) OR NOT EXISTS (
    SELECT FROM identity.people actor WHERE (actor.id, actor.user_id, actor.profile_status) = (p_person, p_subject, 'active')
  ) OR EXISTS (SELECT FROM identity.continuity_cases)
  THEN RAISE EXCEPTION 'Current signing authority required' USING ERRCODE = '42501'; END IF;

  checked_at := pg_catalog.clock_timestamp();
  IF predecessor.id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT FROM clinical.encounters origin WHERE (origin.id, origin.patient_person_id, origin.facility_id)
        = (predecessor.encounter_id, root.patient_id, p_facility)
    ) OR NOT EXISTS (
      SELECT FROM clinical.f012_correction_permissions permission
      WHERE (permission.deployment_id, permission.admission_epoch, permission.patient_id,
        permission.facility_id, permission.prescribing_person_id, permission.incoming_encounter_id,
        permission.predecessor_prescription_id)
        = (p_deployment, p_epoch, root.patient_id, p_facility, p_person, root.encounter_id, predecessor.id)
        AND permission.revoked_at IS NULL
        AND checked_at >= permission.valid_from AND checked_at < permission.valid_until
    ) THEN RAISE EXCEPTION 'Current signing authority required' USING ERRCODE = '42501'; END IF;
    IF NOT p_replay AND root.signed_revision_id IS NULL AND (
      predecessor.status <> 'signed' OR predecessor.signed_revision_id IS NULL
      OR predecessor.version <> root.replacement_intent_expected_version OR checked_at >= predecessor.expires_at
    ) THEN RAISE EXCEPTION 'Current signing version required' USING ERRCODE = 'P0412'; END IF;
  END IF;
  RETURN root;
END;
$fn$;

GRANT SELECT (id, resource_type, resource_id, resource_version, signer_person_id, signer_role,
  decision, artifact_digest, signed_at) ON audit.signature_evidence TO shifaa_f012_signing_executor;
GRANT INSERT (id, resource_type, resource_id, resource_version, signer_person_id, signer_role, decision,
  artifact_digest, signed_at, audit_event_id, audit_event_occurred_at)
  ON audit.signature_evidence TO shifaa_f012_signing_executor;
CREATE POLICY f012_signing_exact_signature_evidence ON audit.signature_evidence
  FOR SELECT TO shifaa_f012_signing_executor USING (
    clinical.f012_signing_context_v1()
    AND ((resource_type = 'clinical.prescription_revision' AND signer_person_id = platform.context_person_id()
      AND EXISTS (SELECT FROM clinical.prescription_revisions revision WHERE revision.id = resource_id))
      OR (resource_type = 'clinical.override_review_decisions'
        AND EXISTS (SELECT FROM clinical.override_review_decisions decision
          WHERE (decision.id, decision.signature_evidence_id) = (resource_id, audit.signature_evidence.id))))
  );
CREATE POLICY f012_signing_insert_signature_evidence ON audit.signature_evidence
  FOR INSERT TO shifaa_f012_signing_executor WITH CHECK (
    clinical.f012_signing_context_v1() AND pg_catalog.current_setting('shifaa.f012_sign_effect', true) = 'true'
    AND resource_type = 'clinical.prescription_revision' AND signer_role = 'prescriber'
    AND signer_person_id = platform.context_person_id() AND decision = 'approved'
    AND EXISTS (SELECT FROM clinical.prescription_revisions revision
      WHERE (revision.id, revision.prescription_version, revision.content_digest)
        = (resource_id, resource_version, artifact_digest))
  );

GRANT SELECT, INSERT ON clinical.f012_prescription_signatures TO shifaa_f012_signing_executor;
CREATE POLICY f012_signing_exact_clinical_signature ON clinical.f012_prescription_signatures
  FOR SELECT TO shifaa_f012_signing_executor USING (
    clinical.f012_signing_context_v1() AND prescription_id = platform.context_case_id()
    AND signer_person_id = platform.context_person_id()
    AND facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true)
  );
CREATE POLICY f012_signing_insert_clinical_signature ON clinical.f012_prescription_signatures
  FOR INSERT TO shifaa_f012_signing_executor WITH CHECK (
    clinical.f012_signing_context_v1() AND pg_catalog.current_setting('shifaa.f012_sign_effect', true) = 'true'
    AND prescription_id = platform.context_case_id() AND signer_person_id = platform.context_person_id()
    AND signer_user_id::text = pg_catalog.current_setting('shifaa.principal', true)
    AND facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true)
    AND patient_id::text = pg_catalog.current_setting('shifaa.f012_sign_patient', true)
  );
GRANT SELECT (deployment_id, prescription_id, signed_revision_id, signed_item_id)
  ON clinical.medication_statements TO shifaa_f012_signing_executor;
CREATE POLICY f012_signing_check_emitted_statements ON clinical.medication_statements
  FOR SELECT TO shifaa_f012_signing_executor USING (
    clinical.f012_signing_context_v1() AND pg_catalog.current_setting('shifaa.f012_sign_effect', true) = 'true'
    AND prescription_id = platform.context_case_id()
  );
GRANT SELECT (deployment_id, prescription_id, signed_revision_id, version)
  ON clinical.projection_controls TO shifaa_f012_signing_executor;
CREATE POLICY f012_signing_check_projection_root ON clinical.projection_controls
  FOR SELECT TO shifaa_f012_signing_executor USING (
    clinical.f012_signing_context_v1() AND pg_catalog.current_setting('shifaa.f012_sign_effect', true) = 'true'
    AND prescription_id = platform.context_case_id()
  );

GRANT INSERT (id, aggregate_type, aggregate_id, aggregate_version, event_type, payload)
  ON platform.outbox_events TO shifaa_f012_signing_executor;
CREATE POLICY f012_signing_minimal_outbox ON platform.outbox_events
  FOR INSERT TO shifaa_f012_signing_executor WITH CHECK (
    clinical.f012_signing_context_v1() AND pg_catalog.current_setting('shifaa.f012_sign_effect', true) = 'true'
    AND event_type = 'clinical.prescription.changed.v1' AND aggregate_type = 'clinical.prescription'
    AND payload = '{}'::jsonb
    AND (aggregate_id = platform.context_case_id()
      OR aggregate_id::text = pg_catalog.current_setting('shifaa.f012_sign_predecessor', true))
  );

-- This binds the immutable historical response to the sign effect and original
-- idempotency reservation without keeping another clinical response copy.
CREATE TABLE clinical.f012_signing_commits (
  signature_id uuid PRIMARY KEY REFERENCES clinical.f012_prescription_signatures(id) ON DELETE RESTRICT,
  prescription_id uuid NOT NULL UNIQUE REFERENCES clinical.prescriptions(id) ON DELETE RESTRICT,
  receipt_id uuid NOT NULL UNIQUE REFERENCES platform.idempotency_records(id) ON DELETE RESTRICT,
  outbox_id uuid NOT NULL UNIQUE REFERENCES platform.outbox_events(id) ON DELETE RESTRICT,
  predecessor_outbox_id uuid UNIQUE REFERENCES platform.outbox_events(id) ON DELETE RESTRICT,
  signed_version integer NOT NULL CHECK (signed_version > 1),
  evidence_digest bytea NOT NULL CHECK (pg_catalog.octet_length(evidence_digest) = 32),
  source_set_digest bytea NOT NULL CHECK (pg_catalog.octet_length(source_set_digest) = 32),
  assignment_id uuid REFERENCES clinical.override_review_assignments(id) ON DELETE RESTRICT,
  roster_revision integer CHECK (roster_revision > 0),
  eligible_until timestamptz NOT NULL,
  applied_xid xid8 NOT NULL DEFAULT pg_catalog.pg_current_xact_id(),
  CHECK ((assignment_id IS NULL) = (roster_revision IS NULL))
);
ALTER TABLE clinical.f012_signing_commits ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical.f012_signing_commits FORCE ROW LEVEL SECURITY;
REVOKE ALL ON clinical.f012_signing_commits FROM PUBLIC, anon, authenticated, service_role, shifaa_worker, shifaa_api;
GRANT SELECT, INSERT ON clinical.f012_signing_commits TO shifaa_f012_signing_executor;
CREATE POLICY f012_signing_exact_commit ON clinical.f012_signing_commits
  FOR SELECT TO shifaa_f012_signing_executor USING (
    clinical.f012_signing_context_v1() AND prescription_id = platform.context_case_id()
    AND receipt_id::text = pg_catalog.current_setting('shifaa.f012_reservation_id', true)
  );
CREATE POLICY f012_signing_append_commit ON clinical.f012_signing_commits
  FOR INSERT TO shifaa_f012_signing_executor WITH CHECK (
    clinical.f012_signing_context_v1() AND pg_catalog.current_setting('shifaa.f012_sign_effect', true) = 'true'
    AND prescription_id = platform.context_case_id()
    AND receipt_id::text = pg_catalog.current_setting('shifaa.f012_reservation_id', true)
    AND applied_xid = pg_catalog.pg_current_xact_id()
  );
CREATE TRIGGER f012_signing_commit_immutable BEFORE UPDATE OR DELETE ON clinical.f012_signing_commits
  FOR EACH ROW EXECUTE FUNCTION clinical.f012_signing_history_immutable_v1();

GRANT SELECT (id, principal_type, principal_hash, method, route_template, state, resource_type, resource_id,
  response_status, response_body, expires_at) ON platform.idempotency_records TO shifaa_f012_signing_executor;
CREATE POLICY f012_signing_exact_receipt ON platform.idempotency_records
  FOR SELECT TO shifaa_f012_signing_executor USING (
    clinical.f012_signing_context_v1() AND id::text = pg_catalog.current_setting('shifaa.f012_reservation_id', true)
    AND principal_type = 'sha256-v1'
    AND principal_hash = pg_catalog.current_setting('shifaa.principal_hash', true)
    AND method = 'POST' AND route_template = '/v1/prescriptions/{prescriptionId}/sign'
    AND resource_type = 'f012-canonical-receipt' AND expires_at = 'infinity'::timestamptz
  );

CREATE FUNCTION clinical.f012_signing_receipt_ready_v1(p_receipt uuid, p_root uuid, p_version integer)
RETURNS boolean LANGUAGE sql SET search_path = '' AS $fn$
  SELECT EXISTS (
    SELECT FROM platform.idempotency_records receipt
    WHERE (receipt.id, receipt.state, receipt.resource_id, receipt.response_status)
      = (p_receipt, 'completed', p_root, 200)
      AND pg_catalog.jsonb_typeof(receipt.response_body) = 'object'
      AND receipt.response_body->'version' = pg_catalog.to_jsonb(p_version)
      AND receipt.response_body->>'contractId' = 'F012_PAYLOAD_AES_256_GCM_V1'
      AND receipt.response_body - ARRAY['version','contractId','keyRef','nonce','ciphertext','authTag'] = '{}'::jsonb
      AND NOT EXISTS (
        SELECT FROM pg_catalog.unnest(ARRAY['contractId','keyRef','nonce','ciphertext','authTag']) AS field(name)
        WHERE pg_catalog.jsonb_typeof(receipt.response_body->field.name) IS DISTINCT FROM 'string'
      )
      AND receipt.response_body->>'keyRef' <> ''
      AND receipt.response_body->>'nonce' ~ '^[A-Za-z0-9_-]{16}$'
      AND receipt.response_body->>'ciphertext' ~ '^[A-Za-z0-9_-]+$'
      AND receipt.response_body->>'authTag' ~ '^[A-Za-z0-9_-]{22}$'
  );
$fn$;

CREATE FUNCTION clinical.f012_signing_require_commit_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  IF clinical.f012_signing_receipt_ready_v1(NEW.receipt_id, NEW.prescription_id, NEW.signed_version) IS NOT TRUE THEN
    RAISE EXCEPTION 'Incomplete signing commit' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$fn$;
CREATE CONSTRAINT TRIGGER f012_signing_commit_requires_receipt
  AFTER INSERT ON clinical.f012_signing_commits DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION clinical.f012_signing_require_commit_v1();

CREATE FUNCTION clinical.f012_lock_signing_target_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_subject uuid, p_session uuid, p_person uuid,
  p_jwt_exp bigint, p_totp bigint, p_facility uuid, p_root uuid, p_replay boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET shifaa.test_now = ''
  SET shifaa.f012_sign_hint = '' SET shifaa.f012_sign_predecessor = '' SET shifaa.f012_sign_encounter = ''
  SET shifaa.f012_sign_patient = '' SET shifaa.f012_sign_previous_encounter = '' SET shifaa.f012_sign_reviewer = ''
AS $fn$
DECLARE
  root clinical.prescriptions;
  result jsonb;
BEGIN
  root := clinical.f012_retain_signing_v1(p_deployment, p_epoch, p_instance, p_subject, p_session,
    p_person, p_jwt_exp, p_totp, p_facility, p_root, p_replay);
  SELECT pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
    'id', root.id, 'revisionId', revision.id, 'revisionVersion', revision.prescription_version,
    'patientId', root.patient_id, 'managedPatientId', patient.id, 'encounterId', root.encounter_id,
    'version', root.version, 'status', root.status, 'expiresAt', root.expires_at,
    'substitutionAllowed', root.substitution_allowed,
    'contentHash', pg_catalog.encode(revision.content_digest, 'hex'),
    'content', pg_catalog.jsonb_build_object('contractId', revision.payload_contract_id,
      'keyRef', revision.payload_key_ref, 'nonce', pg_catalog.encode(revision.payload_nonce, 'base64'),
      'ciphertext', pg_catalog.encode(revision.payload_ciphertext, 'base64'),
      'authTag', pg_catalog.encode(revision.payload_auth_tag, 'base64')),
    'replacementIntent', CASE WHEN NOT p_replay AND root.replacement_intent_predecessor_id IS NOT NULL THEN
      pg_catalog.jsonb_build_object('predecessorPrescriptionRef', root.replacement_intent_predecessor_id,
        'expectedPredecessorVersion', root.replacement_intent_expected_version) END
  )) INTO result FROM clinical.prescription_revisions revision
  JOIN identity.patients patient ON patient.person_id = root.patient_id
  WHERE revision.id = root.current_revision_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Current signing revision unavailable' USING ERRCODE = '55000'; END IF;
  RETURN result;
END;
$fn$;

CREATE FUNCTION clinical.f012_signing_evidence_v1(
  p_deployment uuid, p_epoch uuid, p_root clinical.prescriptions, p_evidence text
) RETURNS TABLE (evidence_digest bytea, source_set_digest bytea, assignment_id uuid,
  roster_revision integer, eligible_until timestamptz)
LANGUAGE plpgsql SET search_path = '' AS $fn$
DECLARE
  captured record;
  source_proof record;
  review record;
  designation record;
  managed_patient uuid;
  attending uuid;
  checked_at timestamptz;
  expected_evidence bytea;
BEGIN
  IF p_evidence IS NULL OR p_evidence !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid signing evidence selector' USING ERRCODE = '22023';
  END IF;
  SELECT patient.id INTO STRICT managed_patient FROM identity.patients patient WHERE patient.person_id = p_root.patient_id;
  SELECT origin.responsible_clinician_id INTO STRICT attending FROM clinical.encounters origin
  WHERE origin.id = p_root.encounter_id;

  -- A new check supersedes prior reliance for this immutable revision.
  SELECT snapshot.id, snapshot.source_set_digest, snapshot.source_set_revision, snapshot.captured_at,
    snapshot.technical_level, snapshot.overall_assessment, snapshot.mechanism_context,
    snapshot.mechanism_approval_ref, safety.id AS check_id, safety.check_outcome,
    safety.mechanism_context AS check_context, safety.mechanism_approval_ref AS check_approval
    INTO captured
  FROM clinical.prescription_safety_checks safety
  JOIN clinical.f012_evidence_snapshots snapshot ON (snapshot.id, snapshot.patient_id, snapshot.prescription_revision_id)
    = (safety.evidence_snapshot_id, p_root.patient_id, p_root.current_revision_id)
  WHERE (safety.prescription_id, safety.prescription_revision_id) = (p_root.id, p_root.current_revision_id)
  ORDER BY safety.created_at DESC, safety.id DESC LIMIT 1;
  IF NOT FOUND OR captured.technical_level <> 'T2' OR captured.overall_assessment <> 'not_fully_checked'
    OR captured.check_outcome <> 'mechanism_complete' OR captured.source_set_revision IS NULL
    OR captured.source_set_revision !~ '^[a-f0-9]{64}$'
    OR (captured.mechanism_context, captured.mechanism_approval_ref)
      IS DISTINCT FROM (captured.check_context, captured.check_approval)
    OR (SELECT count(DISTINCT member.source_kind) FROM clinical.f012_evidence_members member
        WHERE member.snapshot_id = captured.id AND member.required) <> 3
    OR EXISTS (
      SELECT FROM clinical.f012_evidence_members member WHERE member.snapshot_id = captured.id AND member.required
        AND (member.completeness <> 'complete_within_declared_scope' OR member.freshness <> 'current'
          OR member.source_state NOT IN ('present', 'verified_empty')
          OR (member.source_kind = 'mechanism' AND member.source_state <> 'present'))
    )
  THEN RAISE EXCEPTION 'Current signing evidence unavailable' USING ERRCODE = '55000'; END IF;

  expected_evidence := pg_catalog.decode(p_evidence, 'hex');
  evidence_digest := expected_evidence;
  source_set_digest := captured.source_set_digest;
  IF NOT EXISTS (
    SELECT FROM clinical.detected_issues issue WHERE issue.safety_check_id = captured.check_id
      AND issue.evidence_digest = expected_evidence AND issue.issue_status IN ('open', 'acknowledged')
      AND (issue.mechanism_context, issue.mechanism_approval_ref)
        = (captured.mechanism_context, captured.mechanism_approval_ref)
  ) OR EXISTS (
    SELECT FROM clinical.detected_issues issue WHERE issue.safety_check_id = captured.check_id
      AND issue.issue_status IN ('open', 'acknowledged')
      AND (issue.evidence_digest, issue.mechanism_context, issue.mechanism_approval_ref)
        IS DISTINCT FROM (expected_evidence, captured.mechanism_context, captured.mechanism_approval_ref)
  ) THEN RAISE EXCEPTION 'Current signing evidence required' USING ERRCODE = 'P0412'; END IF;

  SELECT * INTO STRICT source_proof FROM clinical.f012_review_capture_currentness_v1(
    p_deployment, p_epoch, captured.id, source_set_digest, captured.source_set_revision,
    p_root.patient_id, managed_patient);
  checked_at := pg_catalog.clock_timestamp();
  IF source_proof.status = 'invalid' OR captured.captured_at > checked_at
    OR checked_at < source_proof.eligible_from OR checked_at >= source_proof.eligible_until
  THEN RAISE EXCEPTION 'Current signing evidence required' USING ERRCODE = 'P0412'; END IF;
  IF source_proof.status IS DISTINCT FROM 'valid' THEN
    RAISE EXCEPTION 'Current signing evidence unavailable' USING ERRCODE = '55000';
  END IF;
  eligible_until := LEAST(p_root.expires_at, source_proof.eligible_until);

  IF captured.mechanism_context IN ('W-M', 'W-NA') THEN
    IF NOT EXISTS (
      SELECT FROM clinical.detected_issues issue WHERE issue.safety_check_id = captured.check_id
        AND issue.issue_status IN ('open', 'acknowledged') AND issue.category = 'warning'
    ) OR EXISTS (
      SELECT FROM clinical.detected_issues issue WHERE issue.safety_check_id = captured.check_id
        AND issue.issue_status IN ('open', 'acknowledged')
        AND (issue.category = 'contraindicated' OR (issue.category = 'warning' AND NOT EXISTS (
          SELECT FROM clinical.warning_acknowledgements acknowledgement
          WHERE (acknowledgement.issue_id, acknowledgement.evidence_digest, acknowledgement.mechanism_context)
            = (issue.id, issue.evidence_digest, issue.mechanism_context)
            AND acknowledgement.actor_person_id = platform.context_person_id()
            AND acknowledgement.created_at >= captured.captured_at AND acknowledgement.created_at <= checked_at
            AND (issue.mechanism_context <> 'W-M' OR acknowledgement.monitoring_contract_id IS NOT NULL)
        )))
    ) THEN RAISE EXCEPTION 'Current signing review required' USING ERRCODE = '42501'; END IF;
  ELSIF captured.mechanism_context = 'N' THEN
    -- The normal receipt carries one assignment. Fail closed when no exact
    -- approved current issue exists or more than one issue would need reliance.
    IF (SELECT count(*) FROM clinical.detected_issues issue WHERE issue.safety_check_id = captured.check_id
        AND issue.issue_status IN ('open', 'acknowledged') AND issue.category <> 'informational') <> 1
    THEN RAISE EXCEPTION 'Current signing review required' USING ERRCODE = '42501'; END IF;
    SELECT assignment.id AS assignment_id, assignment.assignee_person_id, assignment.assignee_user_id,
      assignment.designation_id, assignment.designation_version, assignment.roster_revision,
      assignment.claimed_at, decision.roster_revision AS decision_roster, LEAST(request.expires_at, assignment.expires_at) AS review_until
      INTO review
    FROM clinical.detected_issues issue
    JOIN clinical.override_requests request ON (request.issue_id, request.evidence_digest) = (issue.id, issue.evidence_digest)
    JOIN clinical.override_review_lanes lane ON lane.request_id = request.id AND lane.lane = 'pharmacist'
    JOIN clinical.override_review_assignments assignment
      ON (assignment.lane_id, assignment.id) = (lane.id, lane.current_assignment_id)
    JOIN clinical.override_review_decisions decision
      ON (decision.request_id, decision.lane_id, decision.id, decision.assignment_id)
        = (request.id, lane.id, lane.decision_id, assignment.id)
    JOIN audit.signature_evidence evidence
      ON (evidence.id, evidence.resource_type, evidence.resource_id, evidence.resource_version)
        = (decision.signature_evidence_id, 'clinical.override_review_decisions', decision.id, 1)
    WHERE issue.safety_check_id = captured.check_id AND issue.issue_status = 'open' AND issue.category = 'contraindicated'
      AND (request.prescription_id, request.patient_id, request.facility_id) = (p_root.id, p_root.patient_id, p_root.facility_id)
      AND request.pathway = 'normal' AND request.state = 'live' AND lane.decision_state = 'approved'
      AND decision.decision = 'approve' AND decision.evidence_digest = issue.evidence_digest
      AND request.version::bigint = decision.request_version_at_decision::bigint + 1
      AND lane.assignment_version::bigint = decision.assignment_version_at_decision::bigint + 1
      AND (decision.actor_person_id, decision.actor_user_id, decision.designation_version)
        = (assignment.assignee_person_id, assignment.assignee_user_id, assignment.designation_version)
      AND decision.roster_revision >= assignment.roster_revision
      AND assignment.assignee_person_id NOT IN (platform.context_person_id(), request.requester_person_id, attending)
      AND assignment.released_at IS NULL AND assignment.invalidated_at IS NULL
      AND decision.created_at >= assignment.claimed_at AND decision.created_at <= checked_at
      AND checked_at < LEAST(request.expires_at, assignment.expires_at)
      AND (evidence.signer_role, evidence.signer_person_id, evidence.decision, evidence.signed_at)
        = ('pharmacist', decision.actor_person_id, 'approved', decision.created_at)
      AND evidence.artifact_digest = decision.reliance_digest
      AND evidence.artifact_digest = clinical.f012_normal_reliance_digest_v1(
        issue.evidence_digest, request.id, request.request_payload_digest, assignment.id,
        decision.assignment_version_at_decision, assignment.designation_id,
        assignment.designation_version, assignment.roster_revision);
    IF NOT FOUND THEN RAISE EXCEPTION 'Current signing review required' USING ERRCODE = '42501'; END IF;
    PERFORM pg_catalog.set_config('shifaa.f012_sign_reviewer', review.assignee_person_id::text, true);
    IF NOT EXISTS (
      SELECT FROM identity.people reviewer
      WHERE (reviewer.id, reviewer.user_id, reviewer.profile_status)
        = (review.assignee_person_id, review.assignee_user_id, 'active')
    ) THEN RAISE EXCEPTION 'Current signing review required' USING ERRCODE = '42501'; END IF;
    SELECT * INTO designation FROM clinical.f012_signing_designation_v1(p_deployment, p_epoch,
      p_root.facility_id, review.assignee_person_id, review.assignee_user_id, review.designation_id,
      review.designation_version, review.roster_revision, review.claimed_at, checked_at);
    IF NOT FOUND OR designation.roster_revision < review.decision_roster THEN
      RAISE EXCEPTION 'Current signing review required' USING ERRCODE = '42501';
    END IF;
    assignment_id := review.assignment_id;
    roster_revision := designation.roster_revision;
    eligible_until := LEAST(eligible_until, review.review_until, designation.valid_until);
  ELSE
    -- Emergency reliance is introduced by the separate emergency task.
    RAISE EXCEPTION 'Current signing review required' USING ERRCODE = '42501';
  END IF;
  IF pg_catalog.clock_timestamp() >= eligible_until THEN
    RAISE EXCEPTION 'Current signing evidence required' USING ERRCODE = 'P0412';
  END IF;
  RETURN NEXT;
END;
$fn$;

CREATE FUNCTION clinical.f012_require_signing_version_v1(root clinical.prescriptions, expected integer)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $fn$
BEGIN
  IF expected IS NULL OR expected < 1 OR expected >= 2147483647 THEN
    RAISE EXCEPTION 'Invalid signing version' USING ERRCODE = '22023';
  END IF;
  IF root.version <> expected OR root.signed_revision_id IS NOT NULL
    OR root.status NOT IN ('draft', 'safety_review', 'signature_pending')
    OR pg_catalog.clock_timestamp() >= root.expires_at
  THEN RAISE EXCEPTION 'Current signing version required' USING ERRCODE = 'P0412'; END IF;
END;
$fn$;

CREATE FUNCTION clinical.f012_inspect_signing_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_subject uuid, p_session uuid, p_person uuid,
  p_jwt_exp bigint, p_totp bigint, p_facility uuid, p_root uuid, p_expected_version integer,
  p_evidence text, p_phase text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET shifaa.test_now = ''
  SET shifaa.f012_sign_hint = '' SET shifaa.f012_sign_predecessor = '' SET shifaa.f012_sign_encounter = ''
  SET shifaa.f012_sign_patient = '' SET shifaa.f012_sign_previous_encounter = '' SET shifaa.f012_sign_reviewer = ''
AS $fn$
DECLARE
  root clinical.prescriptions;
  proof record;
  committed record;
BEGIN
  IF p_phase IS NULL OR p_phase NOT IN ('effect', 'receipt', 'replay')
    OR (p_phase <> 'replay' AND (
      p_expected_version IS NULL OR p_expected_version < 1 OR p_expected_version >= 2147483647
      OR p_evidence IS NULL OR p_evidence !~ '^[a-f0-9]{64}$'
    ))
  THEN RAISE EXCEPTION 'Invalid signing inspection' USING ERRCODE = '22023'; END IF;
  root := clinical.f012_retain_signing_v1(p_deployment, p_epoch, p_instance, p_subject, p_session,
    p_person, p_jwt_exp, p_totp, p_facility, p_root, p_phase = 'replay', p_phase = 'receipt');
  IF p_phase = 'effect' THEN
    PERFORM clinical.f012_require_signing_version_v1(root, p_expected_version);
    SELECT * INTO STRICT proof FROM clinical.f012_signing_evidence_v1(p_deployment, p_epoch, root, p_evidence);
    RETURN pg_catalog.jsonb_build_object('evidenceDigest', pg_catalog.encode(proof.evidence_digest, 'hex'),
      'sourceSetDigest', pg_catalog.encode(proof.source_set_digest, 'hex'),
      'assignmentId', proof.assignment_id, 'rosterRevision', proof.roster_revision);
  END IF;

  SELECT signature.signed_revision_id, signature.id, binding.signed_version, binding.receipt_id,
    binding.evidence_digest, binding.source_set_digest, binding.assignment_id, binding.roster_revision,
    binding.eligible_until, binding.applied_xid INTO committed
  FROM clinical.f012_prescription_signatures signature
  JOIN clinical.f012_signing_commits binding ON binding.signature_id = signature.id
  JOIN clinical.prescription_revisions revision ON revision.id = signature.signed_revision_id
  JOIN audit.signature_evidence evidence ON evidence.id = signature.signature_evidence_id
  WHERE (signature.prescription_id, signature.signed_revision_id, signature.deployment_id,
         signature.patient_id, signature.facility_id, signature.signer_person_id)
    = (p_root, root.signed_revision_id, p_deployment, root.patient_id, p_facility, p_person)
    AND binding.prescription_id = p_root
    AND (evidence.resource_type, evidence.resource_id, evidence.resource_version, evidence.artifact_digest,
         evidence.signer_person_id, evidence.signer_role, evidence.decision, evidence.signed_at)
      = ('clinical.prescription_revision', revision.id, revision.prescription_version, revision.content_digest,
        p_person, 'prescriber', 'approved', signature.signed_at)
    AND CASE WHEN p_phase = 'replay' THEN true ELSE
      binding.signed_version = p_expected_version + 1 AND binding.evidence_digest = pg_catalog.decode(p_evidence, 'hex')
    END;
  IF NOT FOUND THEN RAISE EXCEPTION 'Current signing receipt authority required' USING ERRCODE = '42501'; END IF;

  IF p_phase = 'receipt' THEN
    -- Recheck current authority and time bounds, without comparing the
    -- already advanced prescribed-statement generation to its pre-sign value.
    IF committed.applied_xid <> pg_catalog.pg_current_xact_id() OR root.status <> 'signed'
      OR root.version <> committed.signed_version OR pg_catalog.clock_timestamp() >= committed.eligible_until
      OR NOT EXISTS (SELECT FROM clinical.encounters origin WHERE origin.id = root.encounter_id AND origin.status = 'open')
    THEN RAISE EXCEPTION 'Current signing receipt authority required' USING ERRCODE = '42501'; END IF;
  ELSIF clinical.f012_signing_receipt_ready_v1(committed.receipt_id, p_root, committed.signed_version) IS NOT TRUE THEN
    RAISE EXCEPTION 'Current signing receipt authority required' USING ERRCODE = '42501';
  END IF;
  RETURN pg_catalog.jsonb_build_object('signedRevisionId', committed.signed_revision_id,
    'signatureId', committed.id, 'signedVersion', committed.signed_version,
    'evidenceDigest', pg_catalog.encode(committed.evidence_digest, 'hex'),
    'sourceSetDigest', pg_catalog.encode(committed.source_set_digest, 'hex'),
    'assignmentId', committed.assignment_id, 'rosterRevision', committed.roster_revision);
END;
$fn$;

CREATE FUNCTION clinical.f012_apply_signing_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_subject uuid, p_session uuid, p_person uuid,
  p_jwt_exp bigint, p_totp bigint, p_facility uuid, p_root uuid, p_expected_version integer,
  p_evidence text, p_prescribed_generation bigint, p_signature uuid, p_request_trace uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET shifaa.test_now = ''
  SET shifaa.f012_sign_hint = '' SET shifaa.f012_sign_predecessor = '' SET shifaa.f012_sign_encounter = ''
  SET shifaa.f012_sign_patient = '' SET shifaa.f012_sign_previous_encounter = '' SET shifaa.f012_sign_reviewer = ''
  SET shifaa.f012_sign_effect = ''
AS $fn$
DECLARE
  reservation uuid := NULLIF(pg_catalog.current_setting('shifaa.f012_reservation_id', true), '')::uuid;
  root clinical.prescriptions;
  proof record;
  revision record;
  event record;
  action_at timestamptz;
  signed_version integer;
  managed_patient uuid;
  outbox_id uuid := pg_catalog.gen_random_uuid();
  predecessor_outbox_id uuid;
BEGIN
  IF p_signature IS NULL OR p_request_trace IS NULL OR p_prescribed_generation IS NULL
    OR p_prescribed_generation < 1 OR p_prescribed_generation >= 9223372036854775807
  THEN RAISE EXCEPTION 'Invalid signing effect' USING ERRCODE = '22023'; END IF;
  PERFORM platform.f012_require_retained_admission_v1(p_deployment, p_epoch, true);
  PERFORM receipt.id FROM platform.idempotency_records receipt
    WHERE receipt.id = reservation AND receipt.state = 'processing'
      AND receipt.resource_id IS NULL AND receipt.response_body IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Current signing reservation required' USING ERRCODE = '42501'; END IF;

  root := clinical.f012_retain_signing_v1(p_deployment, p_epoch, p_instance, p_subject, p_session,
    p_person, p_jwt_exp, p_totp, p_facility, p_root, false);
  PERFORM clinical.f012_require_signing_version_v1(root, p_expected_version);
  SELECT * INTO STRICT proof FROM clinical.f012_signing_evidence_v1(p_deployment, p_epoch, root, p_evidence);
  IF p_prescribed_generation <> clinical.f012_read_generation_v1(
    p_deployment, p_epoch, 'f012_prescribed_statements', root.patient_id::text, '1', false)
  THEN RAISE EXCEPTION 'Current signing evidence required' USING ERRCODE = 'P0412'; END IF;
  SELECT revision_row.id, revision_row.prescription_version, revision_row.content_digest INTO revision
    FROM clinical.prescription_revisions revision_row
    WHERE (revision_row.id, revision_row.prescription_version) = (root.current_revision_id, root.version);
  IF NOT FOUND THEN RAISE EXCEPTION 'Current signing revision unavailable' USING ERRCODE = '55000'; END IF;
  SELECT patient.id INTO STRICT managed_patient FROM identity.patients patient WHERE patient.person_id = root.patient_id;

  signed_version := root.version + 1;
  SELECT event_id, event_occurred_at INTO STRICT event FROM audit.append_event_v1(
    p_request_trace, p_request_trace::text, 'prescription.signed', 'clinical.prescription', 'success',
    p_actor_person_id => p_person, p_authentication_aal => 2::smallint, p_facility_id => p_facility,
    p_patient_id => managed_patient, p_purpose_code => 'care', p_resource_id => p_root,
    p_resource_version => signed_version, p_user_agent_class => 'service'
  );

  -- Audit append may wait. Recheck authority and all evidence time bounds
  -- against the pre-sign state before the first signed write.
  root := clinical.f012_retain_signing_v1(p_deployment, p_epoch, p_instance, p_subject, p_session,
    p_person, p_jwt_exp, p_totp, p_facility, p_root, false);
  PERFORM clinical.f012_require_signing_version_v1(root, p_expected_version);
  SELECT * INTO STRICT proof FROM clinical.f012_signing_evidence_v1(p_deployment, p_epoch, root, p_evidence);
  action_at := pg_catalog.clock_timestamp();
  IF action_at >= proof.eligible_until THEN
    RAISE EXCEPTION 'Current signing evidence required' USING ERRCODE = 'P0412';
  END IF;
  PERFORM pg_catalog.set_config('shifaa.f012_sign_effect', 'true', true);

  -- The established T038 reciprocal checks run inside this executor before
  -- returning, so the API role never needs a raw signature/P3/control read.
  SET CONSTRAINTS clinical.f012_signing_components_required, clinical.f012_signing_root_signature_required DEFERRED;
  INSERT INTO audit.signature_evidence(id, resource_type, resource_id, resource_version, signer_person_id,
    signer_role, decision, artifact_digest, signed_at, audit_event_id, audit_event_occurred_at)
  VALUES (p_signature, 'clinical.prescription_revision', revision.id, revision.prescription_version,
    p_person, 'prescriber', 'approved', revision.content_digest, action_at, event.event_id, event.event_occurred_at);
  UPDATE clinical.prescriptions prescription SET status = 'signed', signed_revision_id = revision.id,
    supersedes_prescription_id = root.replacement_intent_predecessor_id, version = signed_version, updated_at = action_at
  WHERE prescription.id = p_root AND prescription.version = p_expected_version
    AND prescription.current_revision_id = revision.id AND prescription.signed_revision_id IS NULL
    AND prescription.status IN ('draft', 'safety_review', 'signature_pending') AND action_at < prescription.expires_at;
  IF NOT FOUND THEN RAISE EXCEPTION 'Current signing version required' USING ERRCODE = 'P0412'; END IF;

  IF root.replacement_intent_predecessor_id IS NOT NULL THEN
    UPDATE clinical.prescriptions predecessor SET status = 'superseded',
      version = predecessor.version + 1, updated_at = action_at
    WHERE predecessor.id = root.replacement_intent_predecessor_id
      AND predecessor.version = root.replacement_intent_expected_version
      AND predecessor.status = 'signed' AND predecessor.signed_revision_id IS NOT NULL
      AND action_at < predecessor.expires_at
      AND EXISTS (
        SELECT FROM clinical.f012_correction_permissions permission
        WHERE (permission.deployment_id, permission.admission_epoch, permission.incoming_encounter_id,
          permission.predecessor_prescription_id, permission.patient_id,
          permission.facility_id, permission.prescribing_person_id)
          = (p_deployment, p_epoch, root.encounter_id, predecessor.id, root.patient_id, p_facility, p_person)
          AND permission.revoked_at IS NULL AND action_at >= permission.valid_from AND action_at < permission.valid_until
      );
    IF NOT FOUND THEN RAISE EXCEPTION 'Current signing version required' USING ERRCODE = 'P0412'; END IF;
    predecessor_outbox_id := pg_catalog.gen_random_uuid();
  END IF;

  -- T038 emits the exact P3 statements, initializes the no-release root and
  -- advances the already locked generation once from p_prescribed_generation.
  INSERT INTO clinical.f012_prescription_signatures(id, deployment_id, admission_epoch, prescription_id,
    signed_revision_id, patient_id, facility_id, signer_person_id, signer_user_id, signature_evidence_id,
    statement_generation, signed_at)
  VALUES (p_signature, p_deployment, p_epoch, p_root, revision.id, root.patient_id, p_facility,
    p_person, p_subject, p_signature, p_prescribed_generation + 1, action_at);
  SET CONSTRAINTS clinical.f012_signing_components_required, clinical.f012_signing_root_signature_required IMMEDIATE;
  SET CONSTRAINTS clinical.f012_signing_components_required, clinical.f012_signing_root_signature_required DEFERRED;

  INSERT INTO platform.outbox_events(id, aggregate_type, aggregate_id, aggregate_version, event_type, payload)
  VALUES (outbox_id, 'clinical.prescription', p_root, signed_version, 'clinical.prescription.changed.v1', '{}'::jsonb);
  IF predecessor_outbox_id IS NOT NULL THEN
    INSERT INTO platform.outbox_events(id, aggregate_type, aggregate_id, aggregate_version, event_type, payload)
    VALUES (predecessor_outbox_id, 'clinical.prescription', root.replacement_intent_predecessor_id,
      root.replacement_intent_expected_version + 1, 'clinical.prescription.changed.v1', '{}'::jsonb);
  END IF;

  INSERT INTO clinical.f012_signing_commits(signature_id, prescription_id, receipt_id, outbox_id,
    predecessor_outbox_id, signed_version, evidence_digest, source_set_digest, assignment_id, roster_revision, eligible_until)
  VALUES (p_signature, p_root, reservation, outbox_id, predecessor_outbox_id, signed_version,
    proof.evidence_digest, proof.source_set_digest, proof.assignment_id, proof.roster_revision, proof.eligible_until);

  RETURN pg_catalog.jsonb_build_object('signedRevisionId', revision.id, 'signatureId', p_signature,
    'version', signed_version, 'signedAt', action_at, 'evidenceDigest', p_evidence,
    'sourceSetDigest', pg_catalog.encode(proof.source_set_digest, 'hex'),
    'assignmentId', proof.assignment_id, 'rosterRevision', proof.roster_revision);
END;
$fn$;

GRANT UPDATE (id) ON platform.idempotency_records TO shifaa_f012_signing_executor;
CREATE POLICY f012_signing_lock_receipt ON platform.idempotency_records
  FOR UPDATE TO shifaa_f012_signing_executor USING (
    clinical.f012_signing_context_v1() AND id::text = pg_catalog.current_setting('shifaa.f012_reservation_id', true)
    AND principal_hash = pg_catalog.current_setting('shifaa.principal_hash', true)
    AND method = 'POST' AND route_template = '/v1/prescriptions/{prescriptionId}/sign'
    AND resource_type = 'f012-canonical-receipt'
  ) WITH CHECK (false);

REVOKE ALL ON FUNCTION
  clinical.f012_retain_signing_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, boolean, boolean),
  clinical.f012_signing_evidence_v1(uuid, uuid, clinical.prescriptions, text),
  clinical.f012_require_signing_version_v1(clinical.prescriptions, integer),
  clinical.f012_signing_receipt_ready_v1(uuid, uuid, integer),
  clinical.f012_signing_require_commit_v1(),
  clinical.f012_resolve_signing_scope_v1(uuid, uuid),
  clinical.f012_lock_signing_target_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, boolean),
  clinical.f012_inspect_signing_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, integer, text, text),
  clinical.f012_apply_signing_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, integer, text, bigint, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, shifaa_worker, shifaa_api;

GRANT CREATE ON SCHEMA clinical TO shifaa_f012_signing_executor;
ALTER FUNCTION clinical.f012_retain_signing_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid,
  boolean, boolean)
  OWNER TO shifaa_f012_signing_executor;
ALTER FUNCTION clinical.f012_signing_evidence_v1(uuid, uuid, clinical.prescriptions, text)
  OWNER TO shifaa_f012_signing_executor;
ALTER FUNCTION clinical.f012_require_signing_version_v1(clinical.prescriptions, integer)
  OWNER TO shifaa_f012_signing_executor;
ALTER FUNCTION clinical.f012_signing_receipt_ready_v1(uuid, uuid, integer) OWNER TO shifaa_f012_signing_executor;
ALTER FUNCTION clinical.f012_signing_require_commit_v1() OWNER TO shifaa_f012_signing_executor;
ALTER FUNCTION clinical.f012_resolve_signing_scope_v1(uuid, uuid) OWNER TO shifaa_f012_signing_executor;
ALTER FUNCTION clinical.f012_lock_signing_target_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, boolean)
  OWNER TO shifaa_f012_signing_executor;
ALTER FUNCTION clinical.f012_inspect_signing_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid,
  integer, text, text) OWNER TO shifaa_f012_signing_executor;
ALTER FUNCTION clinical.f012_apply_signing_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid,
  integer, text, bigint, uuid, uuid) OWNER TO shifaa_f012_signing_executor;
REVOKE CREATE ON SCHEMA clinical FROM shifaa_f012_signing_executor;

GRANT EXECUTE ON FUNCTION
  clinical.f012_resolve_signing_scope_v1(uuid, uuid),
  clinical.f012_lock_signing_target_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, boolean),
  clinical.f012_inspect_signing_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, integer, text, text),
  clinical.f012_apply_signing_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid,
    integer, text, bigint, uuid, uuid)
  TO shifaa_api;

COMMIT;
