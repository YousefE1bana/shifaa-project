-- T035: bounded prescriber issue scope and saved evidence binding.
BEGIN;

CREATE FUNCTION clinical.f012_review_issue_context_v1() RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $fn$
  SELECT session_user = 'shifaa_api'
    AND platform.context_role() = 'CLN'
    AND platform.context_aal() = 2
    AND platform.context_purposes() = ARRAY['care']::text[]
    AND platform.context_action() IN ('acknowledgeWarning', 'requestContraindicatedOverride')
    AND platform.context_case_id() IS NOT NULL
    AND platform.context_person_id() IS NOT NULL
    AND EXISTS (SELECT FROM identity.people actor
      WHERE actor.id = platform.context_person_id() AND actor.profile_status = 'active');
$fn$;
REVOKE ALL ON FUNCTION clinical.f012_review_issue_context_v1() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION clinical.f012_review_issue_context_v1() TO shifaa_f012_prescribing_executor;

GRANT SELECT (id, prescription_id, prescription_revision_id, safety_check_id, evidence_digest,
  issue_status, category, mechanism_context, mechanism_approval_ref)
  ON clinical.detected_issues TO shifaa_f012_prescribing_executor;
CREATE POLICY f012_prescribing_review_exact_issue ON clinical.detected_issues
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    clinical.f012_review_issue_context_v1()
    AND id = platform.context_case_id()
    AND id::text = pg_catalog.current_setting('shifaa.f012_review_issue', true)
    AND CASE platform.context_action()
      WHEN 'acknowledgeWarning' THEN category = 'warning' AND mechanism_context IN ('W-M', 'W-NA')
        AND issue_status IN ('open', 'acknowledged')
      WHEN 'requestContraindicatedOverride' THEN category = 'contraindicated' AND mechanism_context = 'N'
        AND issue_status = 'open'
      ELSE false
    END
  );

CREATE POLICY f012_prescribing_review_exact_root ON clinical.prescriptions
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    CASE pg_catalog.current_setting('shifaa.f012_review_issue_mode', true)
      WHEN 'hint' THEN COALESCE(NULLIF(pg_catalog.current_setting('shifaa.facility_id', true), ''),
        facility_id::text) = facility_id::text
      WHEN 'mutation' THEN facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true)
      ELSE false
    END
    AND status IN ('draft', 'safety_review', 'signature_pending') AND signed_revision_id IS NULL
    AND expires_at > pg_catalog.clock_timestamp()
    AND (
      (prescriber_person_id = platform.context_person_id()
        AND clinical.feature_010_current_encounter_clinician_v1(encounter_id, false))
      OR (platform.context_action() = 'requestContraindicatedOverride'
        AND clinical.feature_010_current_encounter_clinician_v1(encounter_id, true))
    )
    AND EXISTS (SELECT FROM clinical.detected_issues issue
      WHERE (issue.prescription_id, issue.prescription_revision_id)
        = (clinical.prescriptions.id, clinical.prescriptions.current_revision_id))
  );
CREATE POLICY f012_prescribing_review_lock_root ON clinical.prescriptions
  FOR UPDATE TO shifaa_f012_prescribing_executor USING (
    pg_catalog.current_setting('shifaa.f012_review_issue_mode', true) = 'mutation'
    AND facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true)
    AND EXISTS (SELECT FROM clinical.detected_issues issue
      WHERE (issue.prescription_id, issue.prescription_revision_id)
        = (clinical.prescriptions.id, clinical.prescriptions.current_revision_id))
  ) WITH CHECK (false);

CREATE POLICY f012_prescribing_review_origin ON clinical.encounters
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    clinical.f012_review_issue_context_v1() AND status = 'open'
    AND EXISTS (SELECT FROM clinical.prescriptions root
      JOIN clinical.detected_issues issue ON issue.prescription_id = root.id
      WHERE (root.encounter_id, root.patient_id, root.facility_id)
        = (clinical.encounters.id, clinical.encounters.patient_person_id, clinical.encounters.facility_id))
  );
CREATE POLICY f012_prescribing_review_patient ON identity.patients
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    clinical.f012_review_issue_context_v1() AND record_status = 'active'
    AND EXISTS (SELECT FROM clinical.encounters origin
      JOIN clinical.prescriptions root ON root.encounter_id = origin.id
      JOIN clinical.detected_issues issue ON issue.prescription_id = root.id
      WHERE origin.patient_person_id = identity.patients.person_id)
  );

CREATE POLICY f012_prescribing_review_current_revision ON clinical.prescription_revisions
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    pg_catalog.current_setting('shifaa.f012_review_issue_mode', true) = 'mutation'
    AND EXISTS (SELECT FROM clinical.prescriptions root
      JOIN clinical.detected_issues issue ON issue.prescription_id = root.id
      WHERE (root.id, root.current_revision_id, root.version)
        = (clinical.prescription_revisions.prescription_id, clinical.prescription_revisions.id,
           clinical.prescription_revisions.prescription_version))
  );
GRANT SELECT (id, prescription_id, prescription_revision_id, evidence_snapshot_id,
  check_outcome, mechanism_context, mechanism_approval_ref)
  ON clinical.prescription_safety_checks TO shifaa_f012_prescribing_executor;
CREATE POLICY f012_prescribing_review_exact_check ON clinical.prescription_safety_checks
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    pg_catalog.current_setting('shifaa.f012_review_issue_mode', true) = 'mutation'
    AND EXISTS (SELECT FROM clinical.detected_issues issue
      JOIN clinical.prescriptions root ON (root.id, root.current_revision_id)
        = (issue.prescription_id, issue.prescription_revision_id)
      WHERE (issue.safety_check_id, root.id, root.current_revision_id)
        = (clinical.prescription_safety_checks.id, clinical.prescription_safety_checks.prescription_id,
           clinical.prescription_safety_checks.prescription_revision_id))
  );
GRANT SELECT (id, patient_id, prescription_revision_id, technical_level, overall_assessment,
  mechanism_context, mechanism_approval_ref, captured_at, source_set_revision, source_set_digest)
  ON clinical.f012_evidence_snapshots TO shifaa_f012_prescribing_executor;
CREATE POLICY f012_prescribing_review_exact_capture ON clinical.f012_evidence_snapshots
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    pg_catalog.current_setting('shifaa.f012_review_issue_mode', true) = 'mutation'
    AND EXISTS (SELECT FROM clinical.prescription_safety_checks safety
      JOIN clinical.prescriptions root ON (root.id, root.current_revision_id)
        = (safety.prescription_id, safety.prescription_revision_id)
      WHERE (safety.prescription_revision_id, safety.evidence_snapshot_id, root.patient_id)
        = (clinical.f012_evidence_snapshots.prescription_revision_id, clinical.f012_evidence_snapshots.id,
           clinical.f012_evidence_snapshots.patient_id))
  );

GRANT SELECT (subject_person_id, bound_native_session_id, restriction_scope, status)
  ON identity.continuity_cases TO shifaa_f012_prescribing_executor;
CREATE POLICY f012_prescribing_review_own_restriction ON identity.continuity_cases
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    clinical.f012_review_issue_context_v1()
    AND subject_person_id = platform.context_person_id()
    AND restriction_scope = 'mfa_enrollment_only'
    AND ((status = 'proof_required' AND bound_native_session_id IS NULL)
      OR (status IN ('restricted_enrollment', 'expired')
        AND bound_native_session_id::text = pg_catalog.current_setting('shifaa.session_id', true)))
  );
GRANT EXECUTE ON FUNCTION platform.f012_retain_native_authority_v1(
  uuid, uuid, uuid, uuid, uuid, uuid, integer, bigint, bigint, text, text, uuid, text, uuid
) TO shifaa_f012_prescribing_executor;

-- A short reader transaction can resolve routing IDs before the coordinator
-- starts the mutation. This result does not authorize an effect or replay.
CREATE FUNCTION clinical.f012_resolve_review_issue_scope_v1(p_deployment uuid, p_epoch uuid)
RETURNS TABLE ("encounterId" uuid, "patientId" uuid, "managedPatientId" uuid,
  "facilityId" uuid, "prescriptionId" uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  SET shifaa.f012_review_issue = '' SET shifaa.f012_review_issue_mode = '' AS $fn$
BEGIN
  IF clinical.f012_review_issue_context_v1() IS NOT TRUE THEN RETURN; END IF;
  PERFORM platform.f012_require_retained_admission_v1(p_deployment, p_epoch, false);
  IF EXISTS (SELECT FROM identity.continuity_cases) THEN RETURN; END IF;
  PERFORM pg_catalog.set_config('shifaa.f012_review_issue', platform.context_case_id()::text, true);
  PERFORM pg_catalog.set_config('shifaa.f012_review_issue_mode', 'hint', true);
  RETURN QUERY
    SELECT origin.id, root.patient_id, patient.id, root.facility_id, root.id
    FROM clinical.detected_issues issue
    JOIN clinical.prescriptions root ON (root.id, root.current_revision_id)
      = (issue.prescription_id, issue.prescription_revision_id)
    JOIN clinical.encounters origin ON (origin.id, origin.patient_person_id, origin.facility_id)
      = (root.encounter_id, root.patient_id, root.facility_id)
    JOIN identity.patients patient ON patient.person_id = root.patient_id
    WHERE issue.id = platform.context_case_id() AND origin.status = 'open' AND patient.record_status = 'active';
END;
$fn$;

-- The coordinator retains native authority and producer ranks first. Lock
-- the exact aggregate before any request rows and the origin authority rank.
CREATE FUNCTION clinical.f012_lock_review_issue_v1(p_deployment uuid, p_epoch uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  SET shifaa.f012_review_issue = '' SET shifaa.f012_review_issue_mode = '' AS $fn$
BEGIN
  IF clinical.f012_review_issue_context_v1() IS NOT TRUE
    OR NULLIF(pg_catalog.current_setting('shifaa.session_id', true), '') IS NULL
  THEN
    RAISE EXCEPTION 'Current review issue authority required' USING ERRCODE = '42501';
  END IF;
  PERFORM platform.f012_require_retained_admission_v1(p_deployment, p_epoch, true);
  PERFORM pg_catalog.set_config('shifaa.f012_review_issue', platform.context_case_id()::text, true);
  PERFORM pg_catalog.set_config('shifaa.f012_review_issue_mode', 'mutation', true);
  PERFORM root.id
    FROM clinical.detected_issues issue
    JOIN clinical.prescriptions root ON (root.id, root.current_revision_id)
      = (issue.prescription_id, issue.prescription_revision_id)
    WHERE issue.id = platform.context_case_id() FOR UPDATE OF root;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Current review issue authority required' USING ERRCODE = '42501';
  END IF;
END;
$fn$;

-- Reassert the same aggregate, retain the origin, and check NAC-1 after waits.
-- Recheck the captured producer facts before returning the minimum current cutoff.
CREATE FUNCTION clinical.f012_read_review_issue_basis_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_subject uuid, p_session uuid, p_person uuid,
  p_jwt_exp bigint, p_totp bigint, p_action text, p_facility uuid, p_issue uuid
) RETURNS TABLE ("encounterId" uuid, "patientId" uuid, "managedPatientId" uuid, "facilityId" uuid,
  "prescriptionId" uuid, "prescriptionVersion" integer, "prescriptionRevisionId" uuid,
  "prescriptionExpiresAt" text, category text, "mechanismContext" text,
  "evidenceId" uuid, "evidenceRevision" text, "sourceSetRevision" text, "sourceSetDigest" text,
  "sourceStatus" text, "reviewExpiresAt" text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  SET shifaa.f012_review_issue = '' SET shifaa.f012_review_issue_mode = ''
  SET shifaa.f012_prescribing_encounter = '' AS $fn$
DECLARE
  retained_root record;
  currentness record;
  checked_at timestamptz;
BEGIN
  IF clinical.f012_review_issue_context_v1() IS NOT TRUE OR p_issue IS NULL
    OR p_issue IS DISTINCT FROM platform.context_case_id()
  THEN
    RAISE EXCEPTION 'Current review issue authority required' USING ERRCODE = '42501';
  END IF;
  PERFORM platform.f012_require_retained_admission_v1(p_deployment, p_epoch, true);
  PERFORM platform.f012_retain_native_authority_v1(p_deployment, p_epoch, p_instance,
    p_subject, p_session, p_person, 2, p_jwt_exp, p_totp, 'workforce_sensitive',
    p_action, p_facility, 'care', p_issue);
  PERFORM pg_catalog.set_config('shifaa.f012_review_issue', p_issue::text, true);
  PERFORM pg_catalog.set_config('shifaa.f012_review_issue_mode', 'mutation', true);
  SELECT root.id, root.current_revision_id, root.patient_id, root.encounter_id, root.facility_id
    INTO retained_root FROM clinical.detected_issues issue
    JOIN clinical.prescriptions root ON (root.id, root.current_revision_id)
      = (issue.prescription_id, issue.prescription_revision_id)
    WHERE issue.id = p_issue FOR UPDATE OF root;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Current review issue authority required' USING ERRCODE = '42501';
  END IF;
  IF p_action = 'requestContraindicatedOverride' THEN
    -- T035 normal lineage can retain one same-root request before the encounter rank.
    PERFORM clinical.f012_retain_review_normal_predecessor_v1(p_issue, retained_root.id,
      retained_root.current_revision_id, retained_root.patient_id, retained_root.encounter_id,
      retained_root.facility_id);
  END IF;
  PERFORM pg_catalog.set_config('shifaa.f012_prescribing_encounter', retained_root.encounter_id::text, true);
  PERFORM origin.id FROM clinical.encounters origin
    WHERE origin.id = retained_root.encounter_id AND origin.status = 'open' FOR SHARE;
  IF NOT FOUND OR EXISTS (SELECT FROM identity.continuity_cases) THEN
    RAISE EXCEPTION 'Current review issue authority required' USING ERRCODE = '42501';
  END IF;
  PERFORM platform.f012_retain_native_authority_v1(p_deployment, p_epoch, p_instance,
    p_subject, p_session, p_person, 2, p_jwt_exp, p_totp, 'workforce_sensitive',
    p_action, p_facility, 'care', p_issue);
  SELECT origin.id, root.patient_id, patient.id, root.facility_id, root.id, root.version, revision.id,
      root.expires_at::text, issue.category, issue.mechanism_context, capture.id,
      pg_catalog.encode(issue.evidence_digest, 'hex'), capture.source_set_revision,
      pg_catalog.encode(capture.source_set_digest, 'hex')
    INTO "encounterId", "patientId", "managedPatientId", "facilityId", "prescriptionId",
      "prescriptionVersion", "prescriptionRevisionId", "prescriptionExpiresAt", category,
      "mechanismContext", "evidenceId", "evidenceRevision", "sourceSetRevision", "sourceSetDigest"
    FROM clinical.detected_issues issue
    JOIN clinical.prescriptions root ON (root.id, root.current_revision_id)
      = (issue.prescription_id, issue.prescription_revision_id)
    JOIN clinical.prescription_revisions revision ON (revision.prescription_id, revision.id, revision.prescription_version)
      = (root.id, root.current_revision_id, root.version)
    JOIN clinical.encounters origin ON (origin.id, origin.patient_person_id, origin.facility_id)
      = (root.encounter_id, root.patient_id, root.facility_id)
    JOIN identity.patients patient ON patient.person_id = root.patient_id
    JOIN clinical.prescription_safety_checks safety ON (safety.id, safety.prescription_id, safety.prescription_revision_id)
      = (issue.safety_check_id, root.id, revision.id)
    JOIN clinical.f012_evidence_snapshots capture ON (capture.id, capture.patient_id, capture.prescription_revision_id)
      = (safety.evidence_snapshot_id, root.patient_id, revision.id)
    WHERE issue.id = p_issue AND origin.id = retained_root.encounter_id AND origin.status = 'open'
      AND patient.record_status = 'active'
      AND safety.check_outcome = 'mechanism_complete' AND capture.technical_level = 'T2'
      AND capture.overall_assessment = 'not_fully_checked' AND capture.captured_at <= pg_catalog.clock_timestamp()
      AND capture.source_set_revision ~ '^[a-f0-9]{64}$'
      AND (safety.mechanism_context, safety.mechanism_approval_ref)
        = (issue.mechanism_context, issue.mechanism_approval_ref)
      AND (capture.mechanism_context, capture.mechanism_approval_ref)
        = (issue.mechanism_context, issue.mechanism_approval_ref);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Current review issue authority required' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO STRICT currentness FROM clinical.f012_review_capture_currentness_v1(
    p_deployment, p_epoch, "evidenceId", pg_catalog.decode("sourceSetDigest", 'hex'), "sourceSetRevision",
    "patientId", "managedPatientId"
  );
  PERFORM platform.f012_retain_native_authority_v1(p_deployment, p_epoch, p_instance,
    p_subject, p_session, p_person, 2, p_jwt_exp, p_totp, 'workforce_sensitive',
    p_action, p_facility, 'care', p_issue);
  checked_at := pg_catalog.clock_timestamp();
  "sourceStatus" := CASE
    WHEN currentness.status = 'invalid' OR checked_at >= "prescriptionExpiresAt"::timestamptz
      OR checked_at < currentness.eligible_from OR checked_at >= currentness.eligible_until THEN 'stale'
    WHEN currentness.status = 'valid' THEN 'current'
    ELSE 'unavailable'
  END;
  "reviewExpiresAt" := LEAST("prescriptionExpiresAt"::timestamptz, currentness.eligible_until)::text;
  RETURN NEXT;
END;
$fn$;

REVOKE ALL ON FUNCTION clinical.f012_resolve_review_issue_scope_v1(uuid, uuid),
  clinical.f012_lock_review_issue_v1(uuid, uuid),
  clinical.f012_read_review_issue_basis_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, text, uuid, uuid)
  FROM PUBLIC, authenticated, anon, service_role, shifaa_worker;
GRANT CREATE ON SCHEMA clinical TO shifaa_f012_prescribing_executor;
ALTER FUNCTION clinical.f012_resolve_review_issue_scope_v1(uuid, uuid) OWNER TO shifaa_f012_prescribing_executor;
ALTER FUNCTION clinical.f012_lock_review_issue_v1(uuid, uuid) OWNER TO shifaa_f012_prescribing_executor;
ALTER FUNCTION clinical.f012_read_review_issue_basis_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, text, uuid, uuid)
  OWNER TO shifaa_f012_prescribing_executor;
REVOKE CREATE ON SCHEMA clinical FROM shifaa_f012_prescribing_executor;
GRANT EXECUTE ON FUNCTION clinical.f012_resolve_review_issue_scope_v1(uuid, uuid),
  clinical.f012_lock_review_issue_v1(uuid, uuid),
  clinical.f012_read_review_issue_basis_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, text, uuid, uuid)
  TO shifaa_api;

COMMIT;
