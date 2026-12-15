BEGIN;

-- Keep the prescriber view on the existing read-only executor. Policies use an
-- exact root bound inside the native-authorized function, never a client filter.
GRANT USAGE ON SCHEMA identity TO shifaa_f012_care_read_executor;
GRANT SELECT (prescriber_person_id, current_revision_id, status, expires_at)
  ON clinical.prescriptions TO shifaa_f012_care_read_executor;
GRANT EXECUTE ON FUNCTION clinical.f012_review_capture_currentness_v1(uuid, uuid, uuid, bytea, text, uuid, uuid)
  TO shifaa_f012_care_read_executor;

GRANT SELECT (id, person_id, record_status) ON identity.patients TO shifaa_f012_care_read_executor;
CREATE POLICY f012_prescriber_safety_exact_patient ON identity.patients
  FOR SELECT TO shifaa_f012_care_read_executor USING (
    record_status = 'active'
    AND person_id::text = pg_catalog.current_setting('shifaa.f012_prescriber_safety_patient', true)
  );

GRANT SELECT (id, prescription_id, prescription_revision_id, evidence_snapshot_id, created_at,
  check_outcome, mechanism_context, mechanism_approval_ref)
  ON clinical.prescription_safety_checks TO shifaa_f012_care_read_executor;
CREATE POLICY f012_prescriber_safety_exact_check ON clinical.prescription_safety_checks
  FOR SELECT TO shifaa_f012_care_read_executor USING (
    prescription_id::text = pg_catalog.current_setting('shifaa.f012_prescriber_safety_root', true)
  );

GRANT SELECT (id, patient_id, prescription_revision_id, source_set_digest, source_set_revision,
  captured_at, technical_level, overall_assessment, mechanism_context, mechanism_approval_ref)
  ON clinical.f012_evidence_snapshots TO shifaa_f012_care_read_executor;
CREATE POLICY f012_prescriber_safety_exact_capture ON clinical.f012_evidence_snapshots
  FOR SELECT TO shifaa_f012_care_read_executor USING (
    patient_id::text = pg_catalog.current_setting('shifaa.f012_prescriber_safety_patient', true)
    AND EXISTS (SELECT FROM clinical.prescription_safety_checks check_row
      WHERE check_row.evidence_snapshot_id = f012_evidence_snapshots.id)
  );

GRANT SELECT (id, prescription_id, prescription_revision_id, item_id, safety_check_id,
  evidence_digest, issue_status, category, mechanism_context, mechanism_approval_ref)
  ON clinical.detected_issues TO shifaa_f012_care_read_executor;
CREATE POLICY f012_prescriber_safety_exact_issue ON clinical.detected_issues
  FOR SELECT TO shifaa_f012_care_read_executor USING (
    prescription_id::text = pg_catalog.current_setting('shifaa.f012_prescriber_safety_root', true)
  );

GRANT SELECT (issue_id, evidence_digest, mechanism_context, actor_person_id, actor_user_id,
  monitoring_contract_id, created_at)
  ON clinical.warning_acknowledgements TO shifaa_f012_care_read_executor;
CREATE POLICY f012_prescriber_safety_exact_ack ON clinical.warning_acknowledgements
  FOR SELECT TO shifaa_f012_care_read_executor USING (
    actor_person_id = platform.context_person_id()
    AND actor_user_id::text = pg_catalog.current_setting('shifaa.principal', true)
    AND EXISTS (SELECT FROM clinical.detected_issues issue WHERE issue.id = warning_acknowledgements.issue_id)
  );

GRANT SELECT (id, issue_id, prescription_id, requester_person_id, pathway, state, evidence_digest,
  expires_at, predecessor_request_id, created_at, version)
  ON clinical.override_requests TO shifaa_f012_care_read_executor;
CREATE POLICY f012_prescriber_safety_exact_request ON clinical.override_requests
  FOR SELECT TO shifaa_f012_care_read_executor USING (
    pathway = 'normal' AND requester_person_id = platform.context_person_id()
    AND prescription_id::text = pg_catalog.current_setting('shifaa.f012_prescriber_safety_root', true)
  );

GRANT SELECT (id, request_id, lane, decision_state, current_assignment_id)
  ON clinical.override_review_lanes TO shifaa_f012_care_read_executor;
CREATE POLICY f012_prescriber_safety_exact_lane ON clinical.override_review_lanes
  FOR SELECT TO shifaa_f012_care_read_executor USING (
    lane = 'pharmacist' AND EXISTS (SELECT FROM clinical.override_requests request
      WHERE request.id = override_review_lanes.request_id)
  );

GRANT SELECT (id, lane_id, expires_at, released_at, invalidated_at)
  ON clinical.override_review_assignments TO shifaa_f012_care_read_executor;
CREATE POLICY f012_prescriber_safety_exact_assignment ON clinical.override_review_assignments
  FOR SELECT TO shifaa_f012_care_read_executor USING (
    EXISTS (SELECT FROM clinical.override_review_lanes lane
      WHERE (lane.id, lane.current_assignment_id) = (override_review_assignments.lane_id, override_review_assignments.id))
  );

CREATE FUNCTION clinical.f012_read_prescriber_safety_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_subject uuid, p_session uuid,
  p_person uuid, p_jwt_exp bigint, p_totp bigint, p_facility uuid, p_root uuid
)
RETURNS TABLE ("issueRef" uuid, "itemRef" uuid, "evidenceRevision" text, context text, state text,
  "requestExpiresAt" timestamptz, "replacementRequestRef" uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET shifaa.test_now = ''
  SET shifaa.f012_prescriber_safety_root = '' SET shifaa.f012_prescriber_safety_patient = ''
  SET shifaa.f012_care_link_patient = '' SET shifaa.f012_care_predecessor = ''
  SET shifaa.f012_care_successor_of = ''
AS $fn$
DECLARE
  root record;
  captured record;
  managed_patient uuid;
  proof record;
  read_at timestamptz;
  current_capture boolean := false;
BEGIN
  PERFORM platform.f012_retain_native_authority_v1(p_deployment, p_epoch, p_instance, p_subject,
    p_session, p_person, 2, p_jwt_exp, p_totp, 'workforce_sensitive', 'getPrescription',
    p_facility, 'care', p_root);
  SELECT origin.patient_id, origin.current_revision_id, origin.expires_at INTO root
  FROM clinical.prescriptions origin WHERE origin.id = p_root AND origin.facility_id = p_facility
    AND origin.prescriber_person_id = p_person
    AND origin.status IN ('draft', 'safety_review', 'signature_pending');
  IF NOT FOUND THEN RETURN; END IF;

  PERFORM pg_catalog.set_config('shifaa.f012_prescriber_safety_root', p_root::text, true);
  PERFORM pg_catalog.set_config('shifaa.f012_prescriber_safety_patient', root.patient_id::text, true);
  SELECT patient.id INTO managed_patient FROM identity.patients patient
    WHERE patient.person_id = root.patient_id AND patient.record_status = 'active';
  SELECT latest.id AS check_id, latest.mechanism_context, latest.mechanism_approval_ref,
    capture.id AS capture_id, capture.source_set_digest, capture.source_set_revision, capture.captured_at
  INTO captured
  FROM (
    SELECT check_row.id, check_row.evidence_snapshot_id, check_row.check_outcome,
      check_row.mechanism_context, check_row.mechanism_approval_ref
    FROM clinical.prescription_safety_checks check_row
    WHERE (check_row.prescription_id, check_row.prescription_revision_id) = (p_root, root.current_revision_id)
    ORDER BY check_row.created_at DESC, check_row.id DESC LIMIT 1
  ) latest
  JOIN clinical.f012_evidence_snapshots capture
    ON (capture.id, capture.patient_id, capture.prescription_revision_id)
      = (latest.evidence_snapshot_id, root.patient_id, root.current_revision_id)
  WHERE latest.check_outcome = 'mechanism_complete' AND capture.technical_level = 'T2'
    AND capture.overall_assessment = 'not_fully_checked'
    AND latest.mechanism_context IN ('W-M', 'W-NA', 'N')
    AND (latest.mechanism_context, latest.mechanism_approval_ref)
      = (capture.mechanism_context, capture.mechanism_approval_ref)
    AND capture.source_set_revision ~ '^[a-f0-9]{64}$';
  IF NOT FOUND THEN RETURN; END IF;

  IF managed_patient IS NOT NULL THEN
    SELECT * INTO proof FROM clinical.f012_review_capture_currentness_v1(
      p_deployment, p_epoch, captured.capture_id, captured.source_set_digest,
      captured.source_set_revision, root.patient_id, managed_patient);
    read_at := pg_catalog.clock_timestamp();
    current_capture := (proof.status = 'valid' AND captured.captured_at <= read_at
      AND read_at >= proof.eligible_from AND read_at < proof.eligible_until) IS TRUE;
  ELSE
    read_at := pg_catalog.clock_timestamp();
  END IF;
  IF read_at >= root.expires_at THEN RETURN; END IF;

  RETURN QUERY
  SELECT issue.id, issue.item_id, pg_catalog.encode(issue.evidence_digest, 'hex'), issue.mechanism_context,
    CASE
      WHEN NOT current_capture THEN 'unavailable'
      WHEN issue.category = 'warning' AND EXISTS (
        SELECT FROM clinical.warning_acknowledgements ack
        WHERE (ack.issue_id, ack.evidence_digest, ack.mechanism_context)
          = (issue.id, issue.evidence_digest, issue.mechanism_context)
          AND ack.created_at BETWEEN captured.captured_at AND read_at
          AND (issue.mechanism_context <> 'W-M' OR ack.monitoring_contract_id IS NOT NULL)
      ) THEN 'acknowledged'
      WHEN issue.category = 'warning' AND issue.issue_status = 'open' THEN 'warning_required'
      WHEN issue.category = 'warning' THEN 'unavailable'
      WHEN tip.id IS NULL THEN 'review_required'
      WHEN tip.tip_count <> 1 THEN 'unavailable'
      WHEN tip.is_current AND tip.state = 'rejected' THEN 'rejected'
      WHEN tip.is_current AND tip.state IN ('cancelled', 'invalidated') THEN 'invalidated'
      WHEN tip.is_current AND (tip.state = 'expired' OR tip.expires_at <= read_at) THEN 'expired'
      WHEN tip.is_current AND lane.decision_state = 'pending' THEN 'review_pending'
      WHEN tip.is_current AND lane.decision_state = 'approved'
        AND held.released_at IS NULL AND held.invalidated_at IS NULL
        AND held.expires_at > read_at THEN 'approval_recorded'
      WHEN tip.is_current AND lane.decision_state = 'approved' THEN 'invalidated'
      WHEN tip.replacement_ready THEN 'review_required'
      ELSE 'unavailable'
    END,
    CASE WHEN current_capture AND tip.is_current AND tip.tip_count = 1 THEN tip.expires_at END,
    CASE WHEN current_capture AND NOT tip.is_current AND tip.tip_count = 1 AND tip.replacement_ready
      THEN tip.id END
  FROM clinical.detected_issues issue
  LEFT JOIN LATERAL (
    WITH history AS MATERIALIZED (
      SELECT request.id, request.issue_id, request.evidence_digest, request.state, request.expires_at,
        request.predecessor_request_id, request.version, old_issue.prescription_revision_id,
        old_issue.safety_check_id, old_issue.mechanism_context, old_issue.mechanism_approval_ref
      FROM clinical.override_requests request
      JOIN clinical.detected_issues old_issue ON old_issue.id = request.issue_id
        AND old_issue.item_id = issue.item_id AND old_issue.evidence_digest = request.evidence_digest
    )
    SELECT prior.*, count(*) OVER () AS tip_count,
      (prior.issue_id, prior.evidence_digest) = (issue.id, issue.evidence_digest) AS is_current,
      CASE
        WHEN NOT current_capture OR prior.issue_id = issue.id OR prior.evidence_digest = issue.evidence_digest
          OR EXISTS (SELECT FROM history other
            WHERE other.id <> prior.id AND other.state = 'live' AND other.expires_at > read_at)
          THEN false
        WHEN prior.state <> 'live' THEN true
        WHEN prior.version = 2147483647 THEN false
        WHEN prior.expires_at <= read_at OR prior.prescription_revision_id <> root.current_revision_id THEN true
        ELSE EXISTS (
          SELECT FROM clinical.prescription_safety_checks old_check
          JOIN clinical.f012_evidence_snapshots old_capture
            ON (old_capture.id, old_capture.patient_id, old_capture.prescription_revision_id)
              = (old_check.evidence_snapshot_id, root.patient_id, root.current_revision_id)
          CROSS JOIN LATERAL clinical.f012_review_capture_currentness_v1(
            p_deployment, p_epoch, old_capture.id, old_capture.source_set_digest,
            old_capture.source_set_revision, root.patient_id, managed_patient
          ) old_proof
          WHERE (old_check.id, old_check.prescription_id, old_check.prescription_revision_id)
            = (prior.safety_check_id, p_root, root.current_revision_id)
            AND old_check.check_outcome = 'mechanism_complete' AND old_capture.technical_level = 'T2'
            AND old_capture.overall_assessment = 'not_fully_checked' AND old_capture.captured_at <= read_at
            AND old_capture.source_set_revision ~ '^[a-f0-9]{64}$'
            AND (old_check.mechanism_context, old_check.mechanism_approval_ref)
              = (prior.mechanism_context, prior.mechanism_approval_ref)
            AND (old_capture.mechanism_context, old_capture.mechanism_approval_ref)
              = (prior.mechanism_context, prior.mechanism_approval_ref)
            AND old_proof.status = 'invalid'
        )
      END AS replacement_ready
    FROM history prior
    WHERE NOT EXISTS (SELECT FROM history successor WHERE successor.predecessor_request_id = prior.id)
    LIMIT 1
  ) tip ON issue.category = 'contraindicated'
  LEFT JOIN clinical.override_review_lanes lane ON lane.request_id = tip.id AND lane.lane = 'pharmacist'
  LEFT JOIN clinical.override_review_assignments held ON (held.lane_id, held.id) = (lane.id, lane.current_assignment_id)
  WHERE (issue.prescription_id, issue.prescription_revision_id, issue.safety_check_id)
    = (p_root, root.current_revision_id, captured.check_id)
    AND (issue.mechanism_context, issue.mechanism_approval_ref)
      = (captured.mechanism_context, captured.mechanism_approval_ref)
    AND (issue.category = 'warning' AND issue.mechanism_context IN ('W-M', 'W-NA')
         AND issue.issue_status IN ('open', 'acknowledged')
      OR issue.category = 'contraindicated' AND issue.mechanism_context = 'N' AND issue.issue_status = 'open')
  ORDER BY issue.id;
END;
$fn$;

REVOKE ALL ON FUNCTION clinical.f012_read_prescriber_safety_v1(uuid, uuid, uuid, uuid, uuid, uuid,
  bigint, bigint, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role, shifaa_worker, shifaa_api;
GRANT CREATE ON SCHEMA clinical TO shifaa_f012_care_read_executor;
ALTER FUNCTION clinical.f012_read_prescriber_safety_v1(uuid, uuid, uuid, uuid, uuid, uuid,
  bigint, bigint, uuid, uuid) OWNER TO shifaa_f012_care_read_executor;
REVOKE CREATE ON SCHEMA clinical FROM shifaa_f012_care_read_executor;
GRANT EXECUTE ON FUNCTION clinical.f012_read_prescriber_safety_v1(uuid, uuid, uuid, uuid, uuid, uuid,
  bigint, bigint, uuid, uuid) TO shifaa_api;

COMMIT;
