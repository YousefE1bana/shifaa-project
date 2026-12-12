-- T035 normal request and pharmacist lane. The current issue supplies the
-- lineage scope; the caller supplies neither a prior subject nor an item ID.
BEGIN;

CREATE FUNCTION clinical.f012_review_normal_scope_v1()
RETURNS TABLE (patient_id uuid, encounter_id uuid, facility_id uuid, item_id uuid,
  prescription_ids uuid[], prescription_id uuid, evidence_digest bytea,
  completeness_target uuid, expiry_target uuid, revision_id uuid, terminal_state text)
LANGUAGE sql STABLE SET search_path = '' AS $fn$
  SELECT scope.patient_id, scope.encounter_id, scope.facility_id, scope.item_id,
    scope.prescription_ids, scope.prescription_id, scope.evidence_digest,
    scope.completeness_target, scope.expiry_target, scope.revision_id, scope.terminal_state
  -- Issue-basis and routing routines use mutation/hint mode. They must never
  -- authorize a current root using the historical lineage policy.
  FROM pg_catalog.jsonb_to_record(CASE
    WHEN pg_catalog.current_setting('shifaa.f012_review_issue_mode', true) = ''
    THEN NULLIF(pg_catalog.current_setting('shifaa.f012_review_normal_scope', true), '')::jsonb
  END) AS scope(issue_id uuid, patient_id uuid, encounter_id uuid, facility_id uuid,
    item_id uuid, prescription_ids uuid[], prescription_id uuid, evidence_digest bytea,
    completeness_target uuid, expiry_target uuid, revision_id uuid, terminal_state text)
  WHERE clinical.f012_review_issue_context_v1()
    AND platform.context_action() = 'requestContraindicatedOverride'
    AND scope.issue_id = platform.context_case_id()
    AND scope.facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true);
$fn$;

GRANT SELECT (item_id) ON clinical.detected_issues TO shifaa_f012_prescribing_executor;
CREATE POLICY f012_normal_lineage_origins ON clinical.prescriptions
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    EXISTS (SELECT FROM clinical.f012_review_normal_scope_v1() scope
      WHERE (scope.patient_id, scope.encounter_id, scope.facility_id)
        = (prescriptions.patient_id, prescriptions.encounter_id, prescriptions.facility_id)
        AND (scope.prescription_ids IS NULL OR prescriptions.id = ANY(scope.prescription_ids)))
  );
CREATE POLICY f012_normal_lineage_issues ON clinical.detected_issues
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    category = 'contraindicated' AND mechanism_context = 'N'
    AND EXISTS (SELECT FROM clinical.f012_review_normal_scope_v1() scope
      WHERE scope.item_id = detected_issues.item_id
        AND detected_issues.prescription_id = ANY(scope.prescription_ids))
  );

-- Only the exact same-revision predecessor check and capture are visible
-- while the private lineage verifier evaluates source currentness.
CREATE POLICY f012_normal_predecessor_check ON clinical.prescription_safety_checks
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    EXISTS (SELECT FROM clinical.f012_review_normal_scope_v1() scope
      JOIN clinical.detected_issues issue
        ON (issue.prescription_id, issue.prescription_revision_id, issue.item_id)
          = (scope.prescription_id, scope.revision_id, scope.item_id)
      WHERE issue.id::text = pg_catalog.current_setting('shifaa.f012_review_prior_issue', true)
        AND issue.id <> platform.context_case_id()
        AND (issue.safety_check_id, issue.prescription_id, issue.prescription_revision_id)
          = (prescription_safety_checks.id, prescription_safety_checks.prescription_id,
             prescription_safety_checks.prescription_revision_id))
  );
CREATE POLICY f012_normal_predecessor_capture ON clinical.f012_evidence_snapshots
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    EXISTS (SELECT FROM clinical.f012_review_normal_scope_v1() scope
      JOIN clinical.detected_issues issue
        ON (issue.prescription_id, issue.prescription_revision_id, issue.item_id)
          = (scope.prescription_id, scope.revision_id, scope.item_id)
      JOIN clinical.prescription_safety_checks safety
        ON (safety.id, safety.prescription_id, safety.prescription_revision_id)
          = (issue.safety_check_id, scope.prescription_id, scope.revision_id)
      WHERE issue.id::text = pg_catalog.current_setting('shifaa.f012_review_prior_issue', true)
        AND (safety.evidence_snapshot_id, issue.prescription_revision_id, scope.patient_id)
          = (f012_evidence_snapshots.id, f012_evidence_snapshots.prescription_revision_id,
             f012_evidence_snapshots.patient_id))
  );

-- T032 loads full request and lane rows in its invoker completeness trigger.
-- The enclosing routines expose only lineage metadata or the effect timestamp.
GRANT SELECT ON clinical.override_requests, clinical.override_review_lanes
  TO shifaa_f012_prescribing_executor;
GRANT SELECT (id, lane_id, released_at, invalidated_at)
  ON clinical.override_review_assignments TO shifaa_f012_prescribing_executor;
GRANT SELECT (id, lane_id, decision)
  ON clinical.override_review_decisions TO shifaa_f012_prescribing_executor;
GRANT INSERT (id, issue_id, patient_id, prescription_id, facility_id, requester_person_id,
  pathway, evidence_digest, expires_at, predecessor_request_id, request_payload_digest,
  rationale_contract_id, rationale_key_ref, rationale_nonce, rationale_ciphertext, rationale_auth_tag,
  alternatives_contract_id, alternatives_key_ref, alternatives_nonce, alternatives_ciphertext, alternatives_auth_tag,
  monitoring_contract_id, monitoring_key_ref, monitoring_nonce, monitoring_ciphertext, monitoring_auth_tag)
  ON clinical.override_requests TO shifaa_f012_prescribing_executor;
GRANT INSERT (id, request_id, lane) ON clinical.override_review_lanes TO shifaa_f012_prescribing_executor;
-- Only the predecessor expiry policy below lets this executor take a request
-- row lock and change its guarded state metadata.
GRANT UPDATE (state, version, updated_at) ON clinical.override_requests TO shifaa_f012_prescribing_executor;

CREATE POLICY f012_normal_lineage_requests ON clinical.override_requests
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    pathway = 'normal'
    AND EXISTS (SELECT FROM clinical.f012_review_normal_scope_v1() scope
      JOIN clinical.detected_issues issue ON issue.item_id = scope.item_id
      WHERE (scope.patient_id, scope.facility_id) = (override_requests.patient_id, override_requests.facility_id)
        AND override_requests.prescription_id = ANY(scope.prescription_ids)
        AND (scope.completeness_target IS NULL OR override_requests.id = scope.completeness_target)
        AND (issue.id, issue.prescription_id, issue.evidence_digest)
          = (override_requests.issue_id, override_requests.prescription_id, override_requests.evidence_digest))
  );
CREATE POLICY f012_normal_request_insert ON clinical.override_requests
  FOR INSERT TO shifaa_f012_prescribing_executor WITH CHECK (
    pathway = 'normal' AND issue_id = platform.context_case_id()
    AND requester_person_id = platform.context_person_id()
    AND id::text = pg_catalog.current_setting('shifaa.f012_review_normal_target', true)
    AND EXISTS (SELECT FROM clinical.f012_review_normal_scope_v1() scope
      JOIN clinical.detected_issues issue ON issue.item_id = scope.item_id
      WHERE (scope.patient_id, scope.facility_id) = (override_requests.patient_id, override_requests.facility_id)
        AND override_requests.prescription_id = ANY(scope.prescription_ids)
        AND (issue.id, issue.prescription_id, issue.evidence_digest)
          = (override_requests.issue_id, override_requests.prescription_id, override_requests.evidence_digest)
        AND issue.issue_status = 'open')
  );
CREATE POLICY f012_normal_predecessor_expiry ON clinical.override_requests
  FOR UPDATE TO shifaa_f012_prescribing_executor USING (
    pathway = 'normal' AND state = 'live' AND issue_id <> platform.context_case_id()
    AND EXISTS (SELECT FROM clinical.f012_review_normal_scope_v1() scope
      WHERE (scope.expiry_target, scope.prescription_id, scope.patient_id, scope.facility_id)
        = (override_requests.id, override_requests.prescription_id, override_requests.patient_id,
           override_requests.facility_id)
        AND scope.evidence_digest <> override_requests.evidence_digest)
  ) WITH CHECK (
    EXISTS (SELECT FROM clinical.f012_review_normal_scope_v1() scope
      JOIN clinical.detected_issues issue ON issue.id = override_requests.issue_id
      WHERE scope.expiry_target = override_requests.id
        AND (scope.prescription_id, scope.patient_id, scope.facility_id)
          = (override_requests.prescription_id, override_requests.patient_id, override_requests.facility_id)
        AND scope.evidence_digest <> override_requests.evidence_digest
        AND (state = 'expired' AND expires_at <= pg_catalog.clock_timestamp()
          OR state = 'invalidated' AND (issue.prescription_revision_id <> scope.revision_id
            OR scope.terminal_state = 'invalidated')))
  );
CREATE POLICY f012_normal_request_exact_lanes ON clinical.override_review_lanes
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    request_id::text = pg_catalog.current_setting('shifaa.f012_review_normal_target', true)
    AND EXISTS (SELECT FROM clinical.override_requests origin WHERE origin.id = override_review_lanes.request_id
      AND origin.issue_id = platform.context_case_id())
  );
-- The invoker commit guard checks the exact transitioned request's existing
-- lane before this scope is cleared. Its lane and lease are never updated.
CREATE POLICY f012_normal_expiry_check_lane ON clinical.override_review_lanes
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    EXISTS (SELECT FROM clinical.f012_review_normal_scope_v1() scope
      JOIN clinical.override_requests origin ON origin.id = scope.expiry_target
      WHERE origin.id = override_review_lanes.request_id AND origin.state IN ('expired', 'invalidated')
        AND scope.completeness_target = scope.expiry_target)
  );
CREATE POLICY f012_normal_request_insert_lane ON clinical.override_review_lanes
  FOR INSERT TO shifaa_f012_prescribing_executor WITH CHECK (
    lane = 'pharmacist'
    AND request_id::text = pg_catalog.current_setting('shifaa.f012_review_normal_target', true)
    AND EXISTS (SELECT FROM clinical.override_requests origin WHERE origin.id = override_review_lanes.request_id
      AND origin.issue_id = platform.context_case_id() AND origin.xmin = pg_catalog.pg_current_xact_id()::xid)
  );
CREATE POLICY f012_normal_request_check_assignments ON clinical.override_review_assignments
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    EXISTS (SELECT FROM clinical.override_review_lanes lane WHERE lane.id = override_review_assignments.lane_id)
  );
CREATE POLICY f012_normal_request_check_decisions ON clinical.override_review_decisions
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    EXISTS (SELECT FROM clinical.override_review_lanes lane WHERE lane.id = override_review_decisions.lane_id)
  );

CREATE FUNCTION clinical.f012_bind_review_normal_lineage_v1(
  p_issue uuid, p_prescription uuid, p_revision uuid, p_patient uuid, p_encounter uuid, p_facility uuid
) RETURNS void LANGUAGE plpgsql SET search_path = '' AS $fn$
DECLARE
  stable_item uuid;
  current_evidence bytea;
  lineage_roots uuid[];
  lineage_scope jsonb;
BEGIN
  PERFORM pg_catalog.set_config('shifaa.f012_review_issue', p_issue::text, true);
  PERFORM pg_catalog.set_config('shifaa.f012_review_issue_mode', 'mutation', true);
  SELECT issue.item_id, issue.evidence_digest INTO STRICT stable_item, current_evidence
  FROM clinical.detected_issues issue
  WHERE (issue.id, issue.prescription_id, issue.prescription_revision_id) = (p_issue, p_prescription, p_revision)
    AND issue.category = 'contraindicated' AND issue.mechanism_context = 'N' AND issue.issue_status = 'open';
  PERFORM pg_catalog.set_config('shifaa.f012_review_issue_mode', '', true);

  lineage_scope := pg_catalog.jsonb_build_object('issue_id', p_issue, 'item_id', stable_item,
    'patient_id', p_patient, 'encounter_id', p_encounter, 'facility_id', p_facility,
    'prescription_id', p_prescription, 'evidence_digest', current_evidence, 'revision_id', p_revision);
  PERFORM pg_catalog.set_config('shifaa.f012_review_normal_scope', lineage_scope::text, true);
  -- Resolve candidate roots by the authorized encounter tuple before permitting
  -- any historical issue lookup. A matching item UUID outside it is irrelevant.
  SELECT pg_catalog.array_agg(origin.id) INTO lineage_roots
  FROM clinical.prescriptions origin
  WHERE (origin.patient_id, origin.encounter_id, origin.facility_id) = (p_patient, p_encounter, p_facility);
  IF (p_prescription = ANY(lineage_roots)) IS NOT TRUE THEN
    RAISE EXCEPTION 'Current normal review issue required' USING ERRCODE = '42501';
  END IF;
  lineage_scope := lineage_scope || pg_catalog.jsonb_build_object('prescription_ids', lineage_roots);
  PERFORM pg_catalog.set_config('shifaa.f012_review_normal_scope', lineage_scope::text, true);
END;
$fn$;

CREATE FUNCTION clinical.f012_review_prior_capture_stale_v1(
  p_issue uuid, p_deployment uuid, p_epoch uuid, p_managed_patient uuid
) RETURNS boolean LANGUAGE plpgsql SET search_path = ''
  SET shifaa.f012_review_prior_issue = '' AS $fn$
DECLARE
  prior record;
BEGIN
  PERFORM pg_catalog.set_config('shifaa.f012_review_prior_issue', p_issue::text, true);
  SELECT capture.id, capture.source_set_digest, capture.source_set_revision, scope.patient_id
    INTO prior
  FROM clinical.f012_review_normal_scope_v1() scope
  JOIN clinical.detected_issues issue
    ON (issue.prescription_id, issue.prescription_revision_id, issue.item_id)
      = (scope.prescription_id, scope.revision_id, scope.item_id)
  JOIN clinical.prescription_safety_checks safety
    ON (safety.id, safety.prescription_id, safety.prescription_revision_id)
      = (issue.safety_check_id, scope.prescription_id, scope.revision_id)
  JOIN clinical.f012_evidence_snapshots capture
    ON (capture.id, capture.patient_id, capture.prescription_revision_id)
      = (safety.evidence_snapshot_id, scope.patient_id, scope.revision_id)
  WHERE issue.id = p_issue AND issue.id <> platform.context_case_id()
    AND safety.check_outcome = 'mechanism_complete' AND capture.technical_level = 'T2'
    AND capture.overall_assessment = 'not_fully_checked'
    AND capture.captured_at <= pg_catalog.clock_timestamp()
    AND capture.source_set_revision ~ '^[a-f0-9]{64}$'
    AND (safety.mechanism_context, safety.mechanism_approval_ref)
      = (issue.mechanism_context, issue.mechanism_approval_ref)
    AND (capture.mechanism_context, capture.mechanism_approval_ref)
      = (issue.mechanism_context, issue.mechanism_approval_ref);
  IF NOT FOUND THEN RETURN false; END IF;
  RETURN EXISTS (SELECT FROM clinical.f012_review_capture_currentness_v1(
    p_deployment, p_epoch, prior.id, prior.source_set_digest, prior.source_set_revision,
    prior.patient_id, p_managed_patient) proof WHERE proof.status = 'invalid');
END;
$fn$;

CREATE FUNCTION clinical.f012_review_normal_history_v1(p_checked_at timestamptz,
  p_deployment uuid, p_epoch uuid, p_managed_patient uuid)
RETURNS TABLE (kind text, ref uuid, "evidenceRevision" text, expiry_candidate uuid, expiry_version integer, terminal_state text)
LANGUAGE sql VOLATILE SET search_path = '' AS $fn$
  WITH request_history AS MATERIALIZED (
    SELECT request.id, request.predecessor_request_id, request.state, request.expires_at,
      request.version, request.evidence_digest, request.prescription_id, request.issue_id
    FROM clinical.override_requests request
  ), latest AS (
    SELECT prior.*, count(*) OVER () AS tip_count
    FROM request_history prior
    WHERE NOT EXISTS (SELECT FROM request_history successor WHERE successor.predecessor_request_id = prior.id)
    LIMIT 1
  ), summarized AS (
    SELECT count(*) AS request_count, bool_or(state = 'live' AND expires_at > p_checked_at) AS has_live
    FROM request_history
  ), candidate AS (
    -- A cross-root clock expiry cannot be persisted on this single-root path.
    SELECT latest.id, CASE
      WHEN latest.expires_at <= p_checked_at THEN 'expired'
      WHEN issue.prescription_revision_id <> scope.revision_id THEN 'invalidated'
      WHEN p_deployment IS NOT NULL AND clinical.f012_review_prior_capture_stale_v1(
        latest.issue_id, p_deployment, p_epoch, p_managed_patient) THEN 'invalidated'
    END AS terminal_state
    FROM latest CROSS JOIN clinical.f012_review_normal_scope_v1() scope
    JOIN clinical.detected_issues issue ON issue.id = latest.issue_id
    WHERE latest.tip_count = 1 AND latest.state = 'live'
      AND latest.prescription_id = scope.prescription_id
      AND latest.issue_id <> platform.context_case_id() AND latest.evidence_digest <> scope.evidence_digest
      AND latest.version < 2147483647
  ), classified AS (
    SELECT CASE
      WHEN summarized.request_count = 0 THEN 'first_request'
      WHEN candidate.terminal_state IS NOT NULL AND NOT EXISTS (
        SELECT FROM request_history other WHERE other.id <> candidate.id
          AND other.state = 'live' AND other.expires_at > p_checked_at
      ) THEN 'terminal_request'
      WHEN summarized.has_live THEN 'live_request'
      WHEN latest.tip_count = 1 AND latest.state <> 'live' THEN 'terminal_request'
      ELSE 'unavailable'
    END AS kind, latest.id, latest.state, latest.version, latest.evidence_digest, candidate.id AS expiry_candidate, candidate.terminal_state
    FROM summarized LEFT JOIN latest ON true LEFT JOIN candidate ON true
  )
  SELECT classified.kind,
    CASE WHEN classified.kind = 'terminal_request' THEN classified.id END,
    CASE WHEN classified.kind = 'terminal_request' THEN pg_catalog.encode(classified.evidence_digest, 'hex') END,
    classified.expiry_candidate,
    CASE WHEN classified.kind = 'terminal_request' AND classified.state = 'live' THEN classified.version END,
    classified.terminal_state
  FROM classified;
$fn$;

CREATE FUNCTION clinical.f012_retain_review_normal_predecessor_v1(
  p_issue uuid, p_prescription uuid, p_revision uuid, p_patient uuid, p_encounter uuid, p_facility uuid
) RETURNS void LANGUAGE plpgsql SET search_path = ''
  SET shifaa.f012_review_issue = '' SET shifaa.f012_review_issue_mode = ''
  SET shifaa.f012_review_normal_scope = '' SET shifaa.f012_review_prior_issue = '' AS $fn$
DECLARE
  candidate uuid;
BEGIN
  PERFORM clinical.f012_bind_review_normal_lineage_v1(p_issue, p_prescription, p_revision,
    p_patient, p_encounter, p_facility);
  SELECT history.expiry_candidate INTO STRICT candidate
    FROM clinical.f012_review_normal_history_v1(pg_catalog.clock_timestamp(), NULL, NULL, NULL) history;
  IF candidate IS NULL THEN RETURN; END IF;

  -- Retain the possible tip even before its deadline so a crossing cannot
  -- introduce a lower-rank lock after the encounter has been retained.
  PERFORM pg_catalog.set_config('shifaa.f012_review_normal_scope',
    (pg_catalog.current_setting('shifaa.f012_review_normal_scope')::jsonb
      || pg_catalog.jsonb_build_object('expiry_target', candidate))::text, true);
  PERFORM prior.id FROM clinical.override_requests prior WHERE prior.id = candidate FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Review request changed' USING ERRCODE = '40001';
  END IF;
END;
$fn$;

CREATE FUNCTION clinical.f012_read_review_normal_history_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_subject uuid, p_session uuid, p_person uuid,
  p_jwt_exp bigint, p_totp bigint, p_action text, p_facility uuid, p_issue uuid
) RETURNS TABLE (kind text, ref uuid, "evidenceRevision" text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  SET shifaa.f012_review_issue = '' SET shifaa.f012_review_issue_mode = ''
  SET shifaa.f012_review_normal_scope = '' SET shifaa.f012_review_normal_target = ''
  SET shifaa.f012_review_prior_issue = '' AS $fn$
DECLARE
  basis record;
  checked_at timestamptz;
BEGIN
  IF p_action IS DISTINCT FROM 'requestContraindicatedOverride'
    OR platform.context_action() IS DISTINCT FROM p_action
  THEN RAISE EXCEPTION 'Current normal review issue required' USING ERRCODE = '42501'; END IF;
  SELECT * INTO STRICT basis FROM clinical.f012_read_review_issue_basis_v1(
    p_deployment, p_epoch, p_instance, p_subject, p_session, p_person, p_jwt_exp, p_totp,
    p_action, p_facility, p_issue
  );
  IF basis."sourceStatus" IS DISTINCT FROM 'current' THEN
    RETURN QUERY SELECT 'unavailable'::text, NULL::uuid, NULL::text;
    RETURN;
  END IF;
  PERFORM clinical.f012_bind_review_normal_lineage_v1(p_issue, basis."prescriptionId",
    basis."prescriptionRevisionId", basis."patientId", basis."encounterId", basis."facilityId");
  checked_at := pg_catalog.clock_timestamp();
  IF (checked_at < basis."reviewExpiresAt"::timestamptz) IS NOT TRUE THEN
    RETURN QUERY SELECT 'unavailable'::text, NULL::uuid, NULL::text;
    RETURN;
  END IF;
  RETURN QUERY SELECT history.kind, history.ref, history."evidenceRevision"
    FROM clinical.f012_review_normal_history_v1(checked_at, p_deployment, p_epoch, basis."managedPatientId") history;
END;
$fn$;

CREATE FUNCTION clinical.f012_apply_review_normal_request_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_subject uuid, p_session uuid, p_person uuid,
  p_jwt_exp bigint, p_totp bigint, p_action text, p_facility uuid, p_issue uuid,
  p_request uuid, p_override uuid, p_lane uuid, p_evidence text, p_expires_at timestamptz,
  p_predecessor uuid, p_payload_digest bytea, p_payload jsonb
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  SET shifaa.f012_review_issue = '' SET shifaa.f012_review_issue_mode = ''
  SET shifaa.f012_review_normal_scope = '' SET shifaa.f012_review_normal_target = ''
  SET shifaa.f012_review_prior_issue = '' AS $fn$
DECLARE
  basis record;
  history record;
  rationale record;
  alternatives record;
  monitoring record;
  lineage_scope jsonb;
  action_at timestamptz;
  review_deadline timestamptz;
BEGIN
  IF p_action IS DISTINCT FROM 'requestContraindicatedOverride'
    OR platform.context_action() IS DISTINCT FROM p_action
  THEN RAISE EXCEPTION 'Current normal review issue required' USING ERRCODE = '42501'; END IF;
  IF p_request IS NULL OR p_override IS NULL OR p_lane IS NULL
    OR p_evidence IS NULL OR p_evidence !~ '^[a-f0-9]{64}$'
    OR p_payload_digest IS NULL OR pg_catalog.octet_length(p_payload_digest) <> 32
    OR pg_catalog.isfinite(p_expires_at) IS NOT TRUE
    OR pg_catalog.jsonb_typeof(p_payload) IS DISTINCT FROM 'object'
    OR NOT (p_payload ?& ARRAY['rationale','alternatives','monitoring'])
    OR (p_payload - ARRAY['rationale','alternatives','monitoring']) <> '{}'::jsonb
  THEN RAISE EXCEPTION 'Invalid normal review request' USING ERRCODE = '22023'; END IF;
  SELECT * INTO STRICT basis FROM clinical.f012_read_review_issue_basis_v1(
    p_deployment, p_epoch, p_instance, p_subject, p_session, p_person, p_jwt_exp, p_totp,
    p_action, p_facility, p_issue
  );
  IF basis."sourceStatus" = 'stale' OR basis."evidenceRevision" IS DISTINCT FROM p_evidence THEN
    RAISE EXCEPTION 'Review evidence changed' USING ERRCODE = '40001';
  END IF;
  IF basis."sourceStatus" IS DISTINCT FROM 'current' THEN
    RAISE EXCEPTION 'Current review evidence unavailable' USING ERRCODE = '55000';
  END IF;
  SELECT * INTO STRICT rationale FROM clinical.f012_review_sealed_envelope_v1(p_payload->'rationale', 50000);
  -- Up to twenty 4,000-character strings can each use six JSON bytes per character.
  SELECT * INTO STRICT alternatives FROM clinical.f012_review_sealed_envelope_v1(p_payload->'alternatives', 650000);
  SELECT * INTO STRICT monitoring FROM clinical.f012_review_sealed_envelope_v1(p_payload->'monitoring', 50000);

  PERFORM clinical.f012_bind_review_normal_lineage_v1(p_issue, basis."prescriptionId",
    basis."prescriptionRevisionId", basis."patientId", basis."encounterId", basis."facilityId");
  PERFORM platform.f012_retain_native_authority_v1(p_deployment, p_epoch, p_instance, p_subject,
    p_session, p_person, 2, p_jwt_exp, p_totp, 'workforce_sensitive', p_action, p_facility, 'care', p_issue);
  review_deadline := basis."reviewExpiresAt"::timestamptz;
  action_at := pg_catalog.clock_timestamp();
  SELECT * INTO STRICT history FROM clinical.f012_review_normal_history_v1(
    action_at, p_deployment, p_epoch, basis."managedPatientId");
  IF history.kind = 'unavailable' THEN
    RAISE EXCEPTION 'Normal review lineage unavailable' USING ERRCODE = '55000';
  END IF;
  IF NOT ((history.kind = 'first_request' AND p_predecessor IS NULL)
    OR (history.kind = 'terminal_request' AND p_predecessor IS NOT DISTINCT FROM history.ref
      AND p_evidence <> history."evidenceRevision"))
  THEN RAISE EXCEPTION 'Current normal review lineage required' USING ERRCODE = '42501'; END IF;
  IF (action_at < review_deadline) IS NOT TRUE THEN
    RAISE EXCEPTION 'Review evidence changed' USING ERRCODE = '40001';
  END IF;
  IF p_expires_at <= action_at OR p_expires_at > review_deadline
    OR p_expires_at > pg_catalog.statement_timestamp() + interval '30 minutes'
  THEN RAISE EXCEPTION 'Invalid normal review expiry' USING ERRCODE = '22023'; END IF;

  SET CONSTRAINTS clinical.f012_review_commit DEFERRED;
  IF history.expiry_version IS NOT NULL THEN
    lineage_scope := pg_catalog.current_setting('shifaa.f012_review_normal_scope')::jsonb;
    PERFORM pg_catalog.set_config('shifaa.f012_review_normal_scope',
      (lineage_scope || pg_catalog.jsonb_build_object('expiry_target', p_predecessor,
        'completeness_target', p_predecessor, 'terminal_state', history.terminal_state))::text, true);
    UPDATE clinical.override_requests prior
    SET state = history.terminal_state, version = prior.version + 1, updated_at = action_at
    WHERE prior.id = p_predecessor AND prior.version = history.expiry_version
      AND prior.state = 'live' AND prior.updated_at <= action_at;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Review request changed' USING ERRCODE = '40001';
    END IF;
    -- Flush the predecessor check while the invoker can see its existing lane.
    -- The successor insertion needs the full lineage scope restored below.
    SET CONSTRAINTS clinical.f012_review_commit IMMEDIATE;
    SET CONSTRAINTS clinical.f012_review_commit DEFERRED;
    PERFORM pg_catalog.set_config('shifaa.f012_review_normal_scope', lineage_scope::text, true);
  END IF;

  PERFORM pg_catalog.set_config('shifaa.f012_review_normal_target', p_override::text, true);
  INSERT INTO clinical.override_requests(id, issue_id, patient_id, prescription_id, facility_id,
    requester_person_id, pathway, evidence_digest, expires_at, predecessor_request_id, request_payload_digest,
    rationale_contract_id, rationale_key_ref, rationale_nonce, rationale_ciphertext, rationale_auth_tag,
    alternatives_contract_id, alternatives_key_ref, alternatives_nonce, alternatives_ciphertext, alternatives_auth_tag,
    monitoring_contract_id, monitoring_key_ref, monitoring_nonce, monitoring_ciphertext, monitoring_auth_tag)
  VALUES (p_override, p_issue, basis."patientId", basis."prescriptionId", basis."facilityId",
    p_person, 'normal', pg_catalog.decode(p_evidence, 'hex'), p_expires_at, p_predecessor, p_payload_digest,
    rationale.contract_id, rationale.key_ref, rationale.nonce, rationale.ciphertext, rationale.auth_tag,
    alternatives.contract_id, alternatives.key_ref, alternatives.nonce, alternatives.ciphertext, alternatives.auth_tag,
    monitoring.contract_id, monitoring.key_ref, monitoring.nonce, monitoring.ciphertext, monitoring.auth_tag);
  INSERT INTO clinical.override_review_lanes(id, request_id, lane) VALUES (p_lane, p_override, 'pharmacist');

  -- These deferred invoker triggers need this executor's exact request guard.
  -- The separate audit/outbox/receipt obligation still runs at commit.
  PERFORM pg_catalog.set_config('shifaa.f012_review_normal_scope',
    (pg_catalog.current_setting('shifaa.f012_review_normal_scope')::jsonb
      || pg_catalog.jsonb_build_object('completeness_target', p_override))::text, true);
  SET CONSTRAINTS clinical.f012_review_commit IMMEDIATE;
  SET CONSTRAINTS clinical.f012_review_commit DEFERRED;
  PERFORM clinical.f012_stage_review_audit_v1(p_deployment, p_epoch, p_request,
    basis."managedPatientId", p_override, 1);
  IF pg_catalog.clock_timestamp() >= p_expires_at THEN
    RAISE EXCEPTION 'Review request expired before completion' USING ERRCODE = '40001';
  END IF;
  RETURN action_at::text;
END;
$fn$;

REVOKE ALL ON FUNCTION clinical.f012_review_normal_scope_v1(),
  clinical.f012_bind_review_normal_lineage_v1(uuid, uuid, uuid, uuid, uuid, uuid),
  clinical.f012_review_prior_capture_stale_v1(uuid, uuid, uuid, uuid),
  clinical.f012_review_normal_history_v1(timestamptz, uuid, uuid, uuid),
  clinical.f012_retain_review_normal_predecessor_v1(uuid, uuid, uuid, uuid, uuid, uuid),
  clinical.f012_read_review_normal_history_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, text, uuid, uuid),
  clinical.f012_apply_review_normal_request_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, text, uuid, uuid,
    uuid, uuid, uuid, text, timestamptz, uuid, bytea, jsonb)
  FROM PUBLIC, authenticated, anon, service_role, shifaa_worker, shifaa_api;
GRANT EXECUTE ON FUNCTION clinical.f012_review_normal_scope_v1(),
  clinical.f012_bind_review_normal_lineage_v1(uuid, uuid, uuid, uuid, uuid, uuid),
  clinical.f012_review_prior_capture_stale_v1(uuid, uuid, uuid, uuid),
  clinical.f012_review_normal_history_v1(timestamptz, uuid, uuid, uuid),
  clinical.f012_retain_review_normal_predecessor_v1(uuid, uuid, uuid, uuid, uuid, uuid)
  TO shifaa_f012_prescribing_executor;
GRANT CREATE ON SCHEMA clinical TO shifaa_f012_prescribing_executor;
ALTER FUNCTION clinical.f012_read_review_normal_history_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint,
  text, uuid, uuid) OWNER TO shifaa_f012_prescribing_executor;
ALTER FUNCTION clinical.f012_apply_review_normal_request_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint,
  text, uuid, uuid, uuid, uuid, uuid, text, timestamptz, uuid, bytea, jsonb) OWNER TO shifaa_f012_prescribing_executor;
REVOKE CREATE ON SCHEMA clinical FROM shifaa_f012_prescribing_executor;
GRANT EXECUTE ON FUNCTION
  clinical.f012_read_review_normal_history_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, text, uuid, uuid),
  clinical.f012_apply_review_normal_request_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, text, uuid, uuid,
    uuid, uuid, uuid, text, timestamptz, uuid, bytea, jsonb) TO shifaa_api;

COMMIT;
