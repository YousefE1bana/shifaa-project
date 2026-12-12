-- T035 assigned R1 detail. Only the admitted API can call the projection.
BEGIN;

DO $migration$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'shifaa_f012_detail_executor') THEN
    CREATE ROLE shifaa_f012_detail_executor NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
      NOINHERIT NOREPLICATION NOBYPASSRLS;
  END IF;
  IF EXISTS (
    SELECT FROM pg_catalog.pg_roles WHERE rolname = 'shifaa_f012_detail_executor'
      AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolinherit
        OR rolreplication OR rolbypassrls)
  ) OR EXISTS (
    SELECT FROM pg_catalog.pg_auth_members membership
    WHERE 'shifaa_f012_detail_executor'::regrole IN (membership.roleid, membership.member)
  ) OR EXISTS (
    SELECT FROM pg_catalog.pg_class relation WHERE relation.relowner = 'shifaa_f012_detail_executor'::regrole
  ) THEN
    RAISE EXCEPTION 'Ineligible F012 detail executor';
  END IF;
END;
$migration$;

GRANT USAGE ON SCHEMA clinical, identity, platform TO shifaa_f012_detail_executor;
GRANT EXECUTE ON FUNCTION platform.context_case_id(), platform.context_action(), platform.context_role(),
  platform.context_aal(), platform.context_purposes(), platform.context_person_id(),
  clinical.f012_validate_review_detail_selector_v1(
    uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, integer, integer, text),
  clinical.f012_roster_eligible_v1(uuid, uuid, uuid, uuid, uuid, text, uuid, uuid, timestamptz)
  TO shifaa_f012_detail_executor;

GRANT SELECT (id, issue_id, patient_id, prescription_id, facility_id, requester_person_id, pathway,
  state, evidence_digest, created_at, expires_at, version, request_payload_digest,
  rationale_contract_id, rationale_key_ref, rationale_nonce, rationale_ciphertext, rationale_auth_tag,
  alternatives_contract_id, alternatives_key_ref, alternatives_nonce, alternatives_ciphertext, alternatives_auth_tag,
  monitoring_contract_id, monitoring_key_ref, monitoring_nonce, monitoring_ciphertext, monitoring_auth_tag)
  ON clinical.override_requests TO shifaa_f012_detail_executor;
CREATE POLICY f012_detail_request ON clinical.override_requests
  FOR SELECT TO shifaa_f012_detail_executor USING (
    session_user = 'shifaa_api'
    AND platform.context_action() = 'getOverrideReviewCases'
    AND platform.context_role() = 'PHA' AND platform.context_aal() = 2
    AND platform.context_purposes() = ARRAY['care']::text[]
    AND pathway = 'normal' AND id = platform.context_case_id()
    AND facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true)
    AND id::text = pg_catalog.current_setting('shifaa.f012_detail_case', true)
  );

GRANT SELECT (id, request_id, lane, current_assignment_id, assignment_version, decision_id, decision_state)
  ON clinical.override_review_lanes TO shifaa_f012_detail_executor;
CREATE POLICY f012_detail_lane ON clinical.override_review_lanes
  FOR SELECT TO shifaa_f012_detail_executor USING (
    lane = 'pharmacist' AND EXISTS (SELECT FROM clinical.override_requests request
      WHERE request.id = override_review_lanes.request_id)
  );

GRANT SELECT (id, lane_id, assignee_person_id, assignee_user_id, expires_at, released_at, invalidated_at)
  ON clinical.override_review_assignments TO shifaa_f012_detail_executor;
CREATE POLICY f012_detail_assignment ON clinical.override_review_assignments
  FOR SELECT TO shifaa_f012_detail_executor USING (
    assignee_person_id = platform.context_person_id()
    AND assignee_user_id::text = pg_catalog.current_setting('shifaa.principal', true)
    AND EXISTS (SELECT FROM clinical.override_review_lanes lane
      WHERE (lane.id, lane.current_assignment_id) =
        (override_review_assignments.lane_id, override_review_assignments.id))
  );

GRANT SELECT (id, lane_id, request_id, assignment_id, actor_person_id, actor_user_id, decision,
  evidence_digest, created_at) ON clinical.override_review_decisions TO shifaa_f012_detail_executor;
CREATE POLICY f012_detail_decision ON clinical.override_review_decisions
  FOR SELECT TO shifaa_f012_detail_executor USING (
    actor_person_id = platform.context_person_id()
    AND actor_user_id::text = pg_catalog.current_setting('shifaa.principal', true)
    AND EXISTS (SELECT FROM clinical.override_review_lanes lane
      WHERE (lane.request_id, lane.id, lane.current_assignment_id, lane.decision_id) =
        (override_review_decisions.request_id, override_review_decisions.lane_id,
          override_review_decisions.assignment_id, override_review_decisions.id))
  );

GRANT SELECT (id, patient_id, facility_id, encounter_id, current_revision_id, version, status)
  ON clinical.prescriptions TO shifaa_f012_detail_executor;
CREATE POLICY f012_detail_prescription ON clinical.prescriptions
  FOR SELECT TO shifaa_f012_detail_executor USING (
    EXISTS (SELECT FROM clinical.override_requests request
      WHERE (request.prescription_id, request.patient_id, request.facility_id) =
        (prescriptions.id, prescriptions.patient_id, prescriptions.facility_id))
  );

GRANT SELECT (id, person_id, record_status) ON identity.patients TO shifaa_f012_detail_executor;
CREATE POLICY f012_detail_patient ON identity.patients
  FOR SELECT TO shifaa_f012_detail_executor USING (
    record_status = 'active'
    AND EXISTS (SELECT FROM clinical.override_requests request WHERE request.patient_id = patients.person_id)
  );

GRANT SELECT (id, patient_person_id, facility_id, responsible_clinician_id)
  ON clinical.encounters TO shifaa_f012_detail_executor;
CREATE POLICY f012_detail_encounter ON clinical.encounters
  FOR SELECT TO shifaa_f012_detail_executor USING (
    EXISTS (SELECT FROM clinical.prescriptions origin
      WHERE (origin.encounter_id, origin.patient_id, origin.facility_id) =
        (encounters.id, encounters.patient_person_id, encounters.facility_id))
  );

GRANT SELECT (id, prescription_id, prescription_revision_id, item_id, safety_check_id, category,
  issue_status, source_version, evidence_digest, mechanism_context, mechanism_approval_ref)
  ON clinical.detected_issues TO shifaa_f012_detail_executor;
CREATE POLICY f012_detail_issue ON clinical.detected_issues
  FOR SELECT TO shifaa_f012_detail_executor USING (
    EXISTS (SELECT FROM clinical.override_requests request
      WHERE (request.issue_id, request.prescription_id, request.evidence_digest) =
        (detected_issues.id, detected_issues.prescription_id, detected_issues.evidence_digest))
  );

GRANT SELECT (id, prescription_id, prescription_version)
  ON clinical.prescription_revisions TO shifaa_f012_detail_executor;
CREATE POLICY f012_detail_current_revision ON clinical.prescription_revisions
  FOR SELECT TO shifaa_f012_detail_executor USING (
    EXISTS (SELECT FROM clinical.prescriptions origin
      WHERE (origin.id, origin.current_revision_id, origin.version) =
        (prescription_revisions.prescription_id, prescription_revisions.id, prescription_revisions.prescription_version))
  );

GRANT SELECT (id, prescription_revision_id, item_id, immutable_input_digest,
  payload_contract_id, payload_key_ref, payload_nonce, payload_ciphertext, payload_auth_tag)
  ON clinical.prescription_items TO shifaa_f012_detail_executor;
CREATE POLICY f012_detail_implicated_item ON clinical.prescription_items
  FOR SELECT TO shifaa_f012_detail_executor USING (
    EXISTS (SELECT FROM clinical.detected_issues issue
      JOIN clinical.prescription_revisions revision ON revision.id = issue.prescription_revision_id
      WHERE (issue.prescription_revision_id, issue.item_id) =
        (prescription_items.prescription_revision_id, prescription_items.item_id))
  );

GRANT SELECT (id, prescription_id, prescription_revision_id, evidence_snapshot_id,
  mechanism_context, mechanism_approval_ref, check_outcome)
  ON clinical.prescription_safety_checks TO shifaa_f012_detail_executor;
CREATE POLICY f012_detail_check ON clinical.prescription_safety_checks
  FOR SELECT TO shifaa_f012_detail_executor USING (
    EXISTS (SELECT FROM clinical.detected_issues issue
      JOIN clinical.prescription_revisions revision ON revision.id = issue.prescription_revision_id
      WHERE (issue.safety_check_id, issue.prescription_id, issue.prescription_revision_id) =
        (prescription_safety_checks.id, prescription_safety_checks.prescription_id,
          prescription_safety_checks.prescription_revision_id))
  );

GRANT SELECT (id, patient_id, prescription_revision_id, technical_level, captured_at,
  mechanism_context, mechanism_approval_ref, mechanism_manifest_digest)
  ON clinical.f012_evidence_snapshots TO shifaa_f012_detail_executor;
CREATE POLICY f012_detail_snapshot ON clinical.f012_evidence_snapshots
  FOR SELECT TO shifaa_f012_detail_executor USING (
    EXISTS (SELECT FROM clinical.prescription_safety_checks basis
      WHERE (basis.evidence_snapshot_id, basis.prescription_revision_id) =
        (f012_evidence_snapshots.id, f012_evidence_snapshots.prescription_revision_id))
  );

GRANT SELECT (snapshot_id, source_kind, projection_scope, source_id, source_revision_id, source_version,
  source_state, page_set_digest, captured_at, source_updated_at, completeness, freshness, required)
  ON clinical.f012_evidence_members TO shifaa_f012_detail_executor;
CREATE POLICY f012_detail_capture_members ON clinical.f012_evidence_members
  FOR SELECT TO shifaa_f012_detail_executor USING (
    EXISTS (SELECT FROM clinical.f012_evidence_snapshots snapshot
      WHERE snapshot.id = f012_evidence_members.snapshot_id)
  );

CREATE FUNCTION clinical.f012_read_review_detail_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_subject uuid, p_session uuid, p_person uuid,
  p_jwt_exp bigint, p_totp bigint, p_facility uuid, p_case uuid,
  p_request_version integer, p_assignment_version integer, p_evidence_revision text
) RETURNS TABLE (detail jsonb, request_payload jsonb, request_digest text,
  item_payload jsonb, item_row_id uuid, item_ref uuid, item_digest text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET TimeZone = 'UTC'
  SET shifaa.f012_detail_case = ''
AS $fn$
DECLARE
  proof record;
  held record;
  capture record;
BEGIN
  -- The installed selector retains shared admission and native authority,
  -- validates the exact holder and versions, and runs current S4.
  SELECT * INTO STRICT proof FROM clinical.f012_validate_review_detail_selector_v1(
    p_deployment, p_epoch, p_instance, p_subject, p_session, p_person, p_jwt_exp, p_totp,
    p_facility, p_case, p_request_version, p_assignment_version, p_evidence_revision
  );
  IF (proof.status, proof.binding) IS DISTINCT FROM ('valid'::text, p_evidence_revision) THEN RETURN; END IF;
  PERFORM pg_catalog.set_config('shifaa.f012_detail_case', p_case::text, true);

  SELECT request.created_at AS request_created_at, request.expires_at AS request_expires_at,
    request.requester_person_id, assignment.expires_at AS assignment_expires_at,
    lane.decision_state, decision.id AS decision_ref, decision.created_at AS decided_at, decision.decision,
    origin.id AS prescription_ref, revision.id AS revision_ref, revision.prescription_version,
    patient.id AS patient_ref, issue.id AS issue_ref, issue.source_version, issue.item_id,
    snapshot.id AS snapshot_id, snapshot.captured_at, snapshot.mechanism_approval_ref,
    snapshot.mechanism_manifest_digest, roster.roster_revision,
    CASE
      -- Opaque UUID for the existing T003 acceptance record at c91167b.
      -- UUIDv8 uses the first 16 SHA-256 bytes of the representation label,
      -- NUL, and the record SHA-256 (bdec8d03db2b93861babc26e968ab425d9f9c820d151bb0d012fdffc562222c5).
      WHEN snapshot.mechanism_approval_ref = 't003-reusable-nonclinical-acceptance-2026-11-22'
        AND snapshot.mechanism_manifest_digest =
          pg_catalog.decode('794d2e272d6455ff048441389730a111233134301aa44583b463e135c019e13f', 'hex')
        THEN 'bfcf90d6-b90f-838b-bfc6-62513efbb76f'::uuid
      WHEN snapshot.mechanism_approval_ref ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
        THEN snapshot.mechanism_approval_ref::uuid
    END AS approval_wire_ref
    INTO held
    FROM clinical.override_requests request
    JOIN clinical.override_review_lanes lane ON lane.request_id = request.id AND lane.lane = 'pharmacist'
    JOIN clinical.override_review_assignments assignment
      ON (assignment.lane_id, assignment.id) = (lane.id, lane.current_assignment_id)
    JOIN clinical.prescriptions origin ON origin.id = request.prescription_id
    JOIN clinical.prescription_revisions revision ON revision.id = origin.current_revision_id
    JOIN clinical.encounters encounter ON encounter.id = origin.encounter_id
    JOIN identity.patients patient ON patient.person_id = request.patient_id
    JOIN clinical.detected_issues issue ON (issue.id, issue.prescription_revision_id) = (request.issue_id, revision.id)
    JOIN clinical.prescription_safety_checks basis ON basis.id = issue.safety_check_id
    JOIN clinical.f012_evidence_snapshots snapshot ON snapshot.id = basis.evidence_snapshot_id
    JOIN LATERAL clinical.f012_roster_eligible_v1(
      p_deployment, p_epoch, p_person, p_subject, p_facility, 'pharmacist',
      encounter.responsible_clinician_id, NULL, pg_catalog.clock_timestamp()
    ) roster ON true
    LEFT JOIN clinical.override_review_decisions decision
      ON (decision.lane_id, decision.id, decision.assignment_id) = (lane.id, lane.decision_id, assignment.id)
      AND decision.evidence_digest = request.evidence_digest
    WHERE request.id = p_case AND request.facility_id = p_facility AND request.pathway = 'normal'
      AND (request.version, lane.assignment_version) = (p_request_version, p_assignment_version)
      AND request.evidence_digest = pg_catalog.decode(p_evidence_revision, 'hex')
      AND request.request_payload_digest IS NOT NULL
      AND (assignment.assignee_person_id, assignment.assignee_user_id) = (p_person, p_subject)
      AND assignment.released_at IS NULL AND assignment.invalidated_at IS NULL
      AND ((request.state = 'live' AND lane.decision_state = 'pending')
        OR (request.state = 'live' AND lane.decision_state = 'approved' AND decision.decision = 'approve')
        OR (request.state = 'rejected' AND lane.decision_state = 'rejected' AND decision.decision = 'reject'))
      AND origin.status IN ('draft', 'safety_review', 'signature_pending')
      AND issue.category = 'contraindicated' AND issue.issue_status = 'open'
      AND issue.mechanism_context = 'N' AND basis.mechanism_context = 'N' AND snapshot.mechanism_context = 'N'
      AND issue.mechanism_approval_ref = basis.mechanism_approval_ref
      AND basis.mechanism_approval_ref = snapshot.mechanism_approval_ref
      AND basis.check_outcome = 'mechanism_complete' AND snapshot.technical_level = 'T2'
      AND snapshot.patient_id = request.patient_id;
  IF NOT FOUND OR held.approval_wire_ref IS NULL THEN RETURN; END IF;

  -- T2 makes declared zero meaningful within this synthetic scope. Positive
  -- history members lack captured coding, status and issue-necessity evidence.
  -- Producer member IDs and raw snapshot bytes never leave this function.
  WITH members AS (
    SELECT member.source_kind,
      CASE
        WHEN member.required AND member.captured_at = held.captured_at
          AND member.completeness = 'complete_within_declared_scope' AND member.freshness = 'current'
          AND member.page_set_digest IS NOT NULL
        THEN CASE
          WHEN member.source_kind = 'mechanism' AND member.projection_scope = 'f011_content_status'
            AND member.source_state = 'present'
          THEN pg_catalog.jsonb_build_object('context', 'N',
            'scenarioApprovalRef', held.approval_wire_ref,
            'mechanismManifestDigest', pg_catalog.encode(held.mechanism_manifest_digest, 'hex'))
          WHEN member.source_state = 'verified_empty' AND member.source_id IS NULL
            AND member.source_revision_id IS NULL AND member.source_version IS NOT NULL
            AND (member.source_kind, member.projection_scope) IN (
              ('allergy', 'f011_allergy'), ('medication', 'f012_prescribed_statements'))
          THEN '{}'::jsonb
        END
      END AS necessary,
      -- Mechanism rows store content-member versions, not a source revision.
      pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
        'sourceId', member.projection_scope, 'knownScope', member.projection_scope,
        'sourceState', member.source_state, 'freshness', member.freshness, 'completeness', member.completeness,
        'capturedAt', member.captured_at, 'overallAssessment', 'not_fully_checked',
        'sourceRevision', CASE WHEN member.source_kind <> 'mechanism' THEN member.source_version END,
        'sourceUpdatedAt', CASE WHEN member.source_kind <> 'mechanism' THEN member.source_updated_at END
      )) AS source
    FROM clinical.f012_evidence_members member WHERE member.snapshot_id = held.snapshot_id
  )
  SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('sourceKind', source_kind, 'source', source)
    || necessary ORDER BY source_kind) AS evidence
    INTO capture
    FROM members
    HAVING count(*) = 3 AND count(DISTINCT source_kind) = 3 AND pg_catalog.bool_and(necessary IS NOT NULL);
  IF NOT FOUND THEN RETURN; END IF;

  SELECT
    pg_catalog.jsonb_build_object(
      'rationale', pg_catalog.jsonb_build_object('contractId', request.rationale_contract_id,
        'keyRef', request.rationale_key_ref, 'nonce', pg_catalog.encode(request.rationale_nonce, 'base64'),
        'ciphertext', pg_catalog.encode(request.rationale_ciphertext, 'base64'),
        'authTag', pg_catalog.encode(request.rationale_auth_tag, 'base64')),
      'alternatives', pg_catalog.jsonb_build_object('contractId', request.alternatives_contract_id,
        'keyRef', request.alternatives_key_ref, 'nonce', pg_catalog.encode(request.alternatives_nonce, 'base64'),
        'ciphertext', pg_catalog.encode(request.alternatives_ciphertext, 'base64'),
        'authTag', pg_catalog.encode(request.alternatives_auth_tag, 'base64')),
      'monitoring', pg_catalog.jsonb_build_object('contractId', request.monitoring_contract_id,
        'keyRef', request.monitoring_key_ref, 'nonce', pg_catalog.encode(request.monitoring_nonce, 'base64'),
        'ciphertext', pg_catalog.encode(request.monitoring_ciphertext, 'base64'),
        'authTag', pg_catalog.encode(request.monitoring_auth_tag, 'base64'))
    ), pg_catalog.encode(request.request_payload_digest, 'hex'),
    pg_catalog.jsonb_build_object('contractId', item.payload_contract_id, 'keyRef', item.payload_key_ref,
      'nonce', pg_catalog.encode(item.payload_nonce, 'base64'),
      'ciphertext', pg_catalog.encode(item.payload_ciphertext, 'base64'),
      'authTag', pg_catalog.encode(item.payload_auth_tag, 'base64')),
    item.id, item.item_id, pg_catalog.encode(item.immutable_input_digest, 'hex')
    INTO request_payload, request_digest, item_payload, item_row_id, item_ref, item_digest
    FROM clinical.override_requests request
    JOIN clinical.prescription_items item ON (item.prescription_revision_id, item.item_id) = (held.revision_ref, held.item_id)
    WHERE request.id = p_case AND request.version = p_request_version;
  IF NOT FOUND THEN RETURN; END IF;

  detail := pg_catalog.jsonb_build_object(
    'case', pg_catalog.jsonb_build_object(
      'overrideRef', p_case, 'originatingFacilityRef', p_facility, 'lane', 'pharmacist', 'pathway', 'normal',
      'requestVersion', p_request_version, 'assignmentVersion', p_assignment_version,
      'evidenceRevision', p_evidence_revision,
      'state', CASE held.decision_state WHEN 'approved' THEN 'approved_own'
        WHEN 'rejected' THEN 'rejected' ELSE 'held_own' END,
      'createdAt', held.request_created_at, 'expiresAt', held.request_expires_at,
      'assignmentExpiresAt', held.assignment_expires_at,
      'allowedActions', CASE
        WHEN p_request_version = 2147483647 OR p_assignment_version = 2147483647 THEN ARRAY['detail']
        WHEN held.decision_state = 'pending' THEN ARRAY['detail', 'release_own', 'approve', 'reject']
        ELSE ARRAY['detail', 'release_own'] END
    ),
    'syntheticPatientRef', held.patient_ref, 'prescriptionRef', held.prescription_ref,
    'prescriptionVersion', held.prescription_version, 'evidence', capture.evidence,
    'issue', pg_catalog.jsonb_build_object(
      'issueRef', held.issue_ref, 'category', 'contraindicated', 'status', 'open',
      'sourceVersion', held.source_version, 'evidenceRevision', p_evidence_revision,
      'checkCompleteness', 'mechanism_complete'
    ),
    'requesterPersonRef', held.requester_person_id, 'reviewerPersonRef', p_person,
    'decisionProvenance', CASE WHEN held.decision_ref IS NULL THEN '[]'::jsonb
      ELSE pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'decisionRef', held.decision_ref, 'lane', 'pharmacist', 'decidedAt', held.decided_at,
        'decision', held.decision, 'evidenceRevision', p_evidence_revision
      )) END,
    'overallAssessment', 'not_fully_checked', 'rosterRevision', held.roster_revision
  );
  -- Recheck native and database time after the protected reads. The caller
  -- still revalidates independently after opening and checking the DTO.
  SELECT * INTO STRICT proof FROM clinical.f012_validate_review_detail_selector_v1(
    p_deployment, p_epoch, p_instance, p_subject, p_session, p_person, p_jwt_exp, p_totp,
    p_facility, p_case, p_request_version, p_assignment_version, p_evidence_revision
  );
  IF (proof.status, proof.binding) = ('valid'::text, p_evidence_revision) THEN RETURN NEXT; END IF;
END;
$fn$;

REVOKE ALL ON FUNCTION clinical.f012_read_review_detail_v1(
  uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, integer, integer, text
) FROM PUBLIC, anon, authenticated, service_role, shifaa_worker;
GRANT CREATE ON SCHEMA clinical TO shifaa_f012_detail_executor;
ALTER FUNCTION clinical.f012_read_review_detail_v1(
  uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, integer, integer, text
) OWNER TO shifaa_f012_detail_executor;
REVOKE CREATE ON SCHEMA clinical FROM shifaa_f012_detail_executor;
GRANT EXECUTE ON FUNCTION clinical.f012_read_review_detail_v1(
  uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, integer, integer, text
) TO shifaa_api;

COMMIT;
