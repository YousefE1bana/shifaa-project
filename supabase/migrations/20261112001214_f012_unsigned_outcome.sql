-- T026 guarded unsigned domain writes. The caller retains admission, the
-- protected idempotency reservation, native authority and affected scope.
BEGIN;

GRANT INSERT (id, patient_id, encounter_id, facility_id, prescriber_user_id,
  prescriber_person_id, status, substitution_allowed, expires_at, current_revision_id,
  replacement_intent_predecessor_id, replacement_intent_expected_version, version)
  ON clinical.prescriptions TO shifaa_f012_prescribing_executor;
GRANT UPDATE (status, substitution_allowed, expires_at, current_revision_id, version, updated_at)
  ON clinical.prescriptions TO shifaa_f012_prescribing_executor;
CREATE POLICY f012_unsigned_root_create ON clinical.prescriptions
  FOR INSERT TO shifaa_f012_prescribing_executor WITH CHECK (
    session_user = 'shifaa_api' AND platform.context_action() = 'createPrescription'
    AND encounter_id = platform.context_case_id()
    AND id = NULLIF(pg_catalog.current_setting('shifaa.f012_prescribing_root', true), '')::uuid
    AND facility_id = NULLIF(pg_catalog.current_setting('shifaa.facility_id', true), '')::uuid
    AND prescriber_person_id = platform.context_person_id()
    AND prescriber_user_id = NULLIF(pg_catalog.current_setting('shifaa.principal', true), '')::uuid
    AND status = 'draft' AND version = 1 AND signed_revision_id IS NULL
    AND supersedes_prescription_id IS NULL AND expires_at > pg_catalog.clock_timestamp()
  );
CREATE POLICY f012_unsigned_root_update ON clinical.prescriptions
  FOR UPDATE TO shifaa_f012_prescribing_executor
  USING (
    session_user = 'shifaa_api' AND platform.context_action() = 'updatePrescription'
    AND id = platform.context_case_id()
    AND facility_id = NULLIF(pg_catalog.current_setting('shifaa.facility_id', true), '')::uuid
    AND prescriber_person_id = platform.context_person_id()
    AND status IN ('draft', 'safety_review', 'signature_pending')
    AND signed_revision_id IS NULL
  ) WITH CHECK (
    session_user = 'shifaa_api' AND platform.context_action() = 'updatePrescription'
    AND id = platform.context_case_id()
    AND facility_id = NULLIF(pg_catalog.current_setting('shifaa.facility_id', true), '')::uuid
    AND prescriber_person_id = platform.context_person_id()
    AND status = 'draft' AND signed_revision_id IS NULL AND supersedes_prescription_id IS NULL
    AND expires_at > pg_catalog.clock_timestamp()
  );

GRANT INSERT ON clinical.prescription_revisions, clinical.prescription_items, clinical.f012_evidence_snapshots,
  clinical.f012_evidence_members, clinical.prescription_safety_checks TO shifaa_f012_prescribing_executor;
CREATE POLICY f012_unsigned_revision_append ON clinical.prescription_revisions
  FOR INSERT TO shifaa_f012_prescribing_executor WITH CHECK (
    platform.context_action() IN ('createPrescription', 'updatePrescription')
    AND actor_person_id = platform.context_person_id()
    AND actor_user_id = NULLIF(pg_catalog.current_setting('shifaa.principal', true), '')::uuid
    AND EXISTS (SELECT FROM clinical.prescriptions root
      WHERE root.id = prescription_id AND root.current_revision_id = clinical.prescription_revisions.id
        AND root.version = prescription_version AND root.status = 'draft')
  );
CREATE POLICY f012_unsigned_item_append ON clinical.prescription_items
  FOR INSERT TO shifaa_f012_prescribing_executor WITH CHECK (
    platform.context_action() IN ('createPrescription', 'updatePrescription')
    AND EXISTS (SELECT FROM clinical.prescription_revisions revision WHERE revision.id = prescription_revision_id)
  );
CREATE POLICY f012_unsigned_snapshot_append ON clinical.f012_evidence_snapshots
  FOR INSERT TO shifaa_f012_prescribing_executor WITH CHECK (
    EXISTS (SELECT FROM clinical.prescription_revisions revision
      JOIN clinical.prescriptions root ON root.id = revision.prescription_id
      WHERE revision.id = prescription_revision_id AND root.patient_id = clinical.f012_evidence_snapshots.patient_id)
  );
CREATE POLICY f012_unsigned_member_append ON clinical.f012_evidence_members
  FOR INSERT TO shifaa_f012_prescribing_executor WITH CHECK (
    snapshot_id = NULLIF(pg_catalog.current_setting('shifaa.f012_prescribing_snapshot', true), '')::uuid
    AND required
  );
CREATE POLICY f012_unsigned_check_append ON clinical.prescription_safety_checks
  FOR INSERT TO shifaa_f012_prescribing_executor WITH CHECK (
    created_by_person_id = platform.context_person_id()
    AND evidence_snapshot_id = NULLIF(pg_catalog.current_setting('shifaa.f012_prescribing_snapshot', true), '')::uuid
    AND EXISTS (SELECT FROM clinical.prescription_revisions revision
      WHERE revision.prescription_id = clinical.prescription_safety_checks.prescription_id
        AND revision.id = prescription_revision_id)
  );

CREATE FUNCTION clinical.f012_store_unsigned_outcome_v1(
  p_deployment uuid, p_epoch uuid, p_encounter uuid, p_patient uuid, p_managed_patient uuid, p_outcome jsonb
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  action text := platform.context_action();
  actor uuid := platform.context_person_id();
  principal uuid := NULLIF(pg_catalog.current_setting('shifaa.principal', true), '')::uuid;
  facility uuid := NULLIF(pg_catalog.current_setting('shifaa.facility_id', true), '')::uuid;
  draft jsonb := p_outcome->'draft';
  root uuid := (draft->>'id')::uuid;
  revision_id uuid := (draft->>'revisionId')::uuid;
  prior_revision uuid := (draft->>'expectedRevisionId')::uuid;
  resulting_version integer := (draft->>'version')::integer;
  prior_version integer := (draft->>'expectedVersion')::integer;
  predecessor uuid := (draft->'replacementIntent'->>'predecessorPrescriptionRef')::uuid;
  predecessor_version integer := (draft->'replacementIntent'->>'expectedPredecessorVersion')::integer;
  revision jsonb := p_outcome->'revision';
  evidence jsonb := p_outcome->'evidence';
  snapshot uuid := (evidence->>'id')::uuid;
  captured_at timestamptz := (evidence->>'capturedAt')::timestamptz;
  mechanism jsonb := evidence->'mechanism';
  check_result jsonb := p_outcome->'check';
  sealed jsonb;
  item jsonb;
  source jsonb;
  member jsonb;
BEGIN
  PERFORM clinical.f012_require_unsigned_context_v1(p_deployment, p_epoch);
  IF root IS NULL OR revision_id IS NULL OR resulting_version IS NULL OR snapshot IS NULL OR captured_at IS NULL
    OR (p_outcome->>'actionAt')::timestamptz IS NULL OR check_result IS NULL
    OR jsonb_array_length(evidence->'sources') IS DISTINCT FROM 3
    OR (action <> 'createPrescription' AND root IS DISTINCT FROM platform.context_case_id())
    OR (action = 'createPrescription' AND (resulting_version <> 1 OR prior_version IS NOT NULL OR prior_revision IS NOT NULL))
  THEN
    RAISE EXCEPTION 'Invalid unsigned prescribing outcome' USING ERRCODE = '23514';
  END IF;
  PERFORM clinical.f012_check_prescribing_authority_v1(
    p_deployment, p_epoch, p_encounter, p_patient, p_managed_patient,
    CASE WHEN action = 'createPrescription' THEN NULL ELSE root END,
    prior_version, prior_revision, predecessor, predecessor_version, 'effect'
  );
  IF action = 'createPrescription' THEN
    PERFORM set_config('shifaa.f012_prescribing_root', root::text, true);
    INSERT INTO clinical.prescriptions(
      id, patient_id, encounter_id, facility_id, prescriber_user_id, prescriber_person_id, status,
      substitution_allowed, expires_at, current_revision_id, version,
      replacement_intent_predecessor_id, replacement_intent_expected_version
    ) VALUES (
      root, p_patient, p_encounter, facility, principal, actor, 'draft',
      (draft->>'substitutionAllowed')::boolean, (draft->>'expiresAt')::timestamptz, revision_id, resulting_version,
      predecessor, predecessor_version
    );
  ELSIF action = 'updatePrescription' THEN
    IF resulting_version IS DISTINCT FROM prior_version + 1 OR revision_id IS NOT DISTINCT FROM prior_revision THEN
      RAISE EXCEPTION 'Current prescribing version required' USING ERRCODE = 'P0412';
    END IF;
    UPDATE clinical.prescriptions target
    SET status = 'draft', substitution_allowed = (draft->>'substitutionAllowed')::boolean,
      expires_at = (draft->>'expiresAt')::timestamptz, current_revision_id = revision_id,
      version = resulting_version, updated_at = clock_timestamp()
    WHERE target.id = root AND target.version = prior_version AND target.current_revision_id = prior_revision
      AND target.status IN ('draft', 'safety_review', 'signature_pending')
      AND target.signed_revision_id IS NULL AND target.expires_at > clock_timestamp();
    IF NOT FOUND THEN RAISE EXCEPTION 'Current prescribing version required' USING ERRCODE = 'P0412'; END IF;
  ELSIF resulting_version IS DISTINCT FROM prior_version OR revision_id IS DISTINCT FROM prior_revision
    OR NOT EXISTS (
      SELECT FROM clinical.prescriptions target
      WHERE target.id = root AND target.status IN ('draft', 'safety_review', 'signature_pending')
        AND target.signed_revision_id IS NULL AND target.expires_at > clock_timestamp()
    )
  THEN
    RAISE EXCEPTION 'Current prescribing version required' USING ERRCODE = 'P0412';
  END IF;

  IF action <> 'runPrescriptionSafety' THEN
    IF COALESCE(jsonb_array_length(p_outcome->'items'), 0) NOT BETWEEN 1 AND 100 THEN
      RAISE EXCEPTION 'Invalid unsigned prescribing outcome' USING ERRCODE = '23514';
    END IF;
    sealed := revision->'payload';
    INSERT INTO clinical.prescription_revisions(
      id, prescription_id, prescription_version, predecessor_revision_id, actor_user_id, actor_person_id,
      content_digest, payload_contract_id, payload_key_ref, payload_nonce, payload_ciphertext, payload_auth_tag
    ) VALUES (
      revision_id, root, resulting_version, prior_revision, principal, actor,
      decode(revision->>'digest', 'hex'), sealed->>'contractId', sealed->>'keyRef',
      decode(sealed->>'nonce', 'base64'), decode(sealed->>'ciphertext', 'base64'),
      decode(sealed->>'authTag', 'base64')
    );
    FOR item IN SELECT value FROM jsonb_array_elements(p_outcome->'items') LOOP
      sealed := item->'payload';
      INSERT INTO clinical.prescription_items(
        id, prescription_revision_id, item_id, fixture_case_id, immutable_input_digest, item_status,
        payload_contract_id, payload_key_ref, payload_nonce, payload_ciphertext, payload_auth_tag
      ) VALUES (
        (item->>'id')::uuid, revision_id, (item->>'ref')::uuid, item->>'caseId',
        decode(item->>'inputSha256', 'hex'), item->>'itemStatus', sealed->>'contractId', sealed->>'keyRef',
        decode(sealed->>'nonce', 'base64'), decode(sealed->>'ciphertext', 'base64'),
        decode(sealed->>'authTag', 'base64')
      );
    END LOOP;
  END IF;

  sealed := evidence->'payload';
  PERFORM set_config('shifaa.f012_prescribing_snapshot', snapshot::text, true);
  INSERT INTO clinical.f012_evidence_snapshots(
    id, patient_id, prescription_revision_id, source_set_digest, mechanism_context,
    mechanism_approval_ref, mechanism_manifest_digest, captured_at, source_set_revision, technical_level,
    payload_contract_id, payload_key_ref, payload_nonce, payload_ciphertext, payload_auth_tag
  ) VALUES (
    snapshot, p_patient, revision_id, decode(evidence->>'sourceSetDigest', 'hex'), mechanism->>'context',
    mechanism->>'approvalRef', decode(mechanism->>'manifestDigest', 'hex'), captured_at,
    evidence->>'sourceSetRevision', evidence->>'technicalLevel', sealed->>'contractId', sealed->>'keyRef',
    decode(sealed->>'nonce', 'base64'), decode(sealed->>'ciphertext', 'base64'),
    decode(sealed->>'authTag', 'base64')
  );
  FOR source IN SELECT value FROM jsonb_array_elements(evidence->'sources') LOOP
    FOR member IN
      SELECT value FROM jsonb_array_elements(source->'members')
      UNION ALL SELECT '{}'::jsonb WHERE jsonb_array_length(source->'members') = 0
    LOOP
      INSERT INTO clinical.f012_evidence_members(
        snapshot_id, source_kind, source_id, projection_scope, source_revision_id, source_version,
        source_state, page_set_digest, captured_at, source_updated_at, completeness, freshness, required
      ) VALUES (
        snapshot, source->>'kind', member->>'sourceId', source->>'projection',
        (member->>'revisionId')::uuid, COALESCE(member->>'version', source->>'sourceRevision'), source->>'sourceState',
        decode(source->>'pageSetDigest', 'hex'), captured_at,
        (COALESCE(member->>'sourceUpdatedAt', source->>'sourceUpdatedAt'))::timestamptz,
        source->>'completeness', source->>'freshness', true
      );
    END LOOP;
  END LOOP;
  INSERT INTO clinical.prescription_safety_checks(
    id, prescription_id, prescription_revision_id, evidence_snapshot_id, check_digest,
    mechanism_context, mechanism_approval_ref, check_outcome, created_by_person_id
  ) VALUES (
    (check_result->>'id')::uuid, root, revision_id, snapshot, decode(check_result->>'digest', 'hex'),
    mechanism->>'context', mechanism->>'approvalRef', check_result->>'outcome', actor
  );
END
$function$;

REVOKE ALL ON FUNCTION clinical.f012_store_unsigned_outcome_v1(uuid, uuid, uuid, uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role, shifaa_worker;
GRANT CREATE ON SCHEMA clinical TO shifaa_f012_prescribing_executor;
ALTER FUNCTION clinical.f012_store_unsigned_outcome_v1(uuid, uuid, uuid, uuid, uuid, jsonb)
  OWNER TO shifaa_f012_prescribing_executor;
REVOKE CREATE ON SCHEMA clinical FROM shifaa_f012_prescribing_executor;
GRANT EXECUTE ON FUNCTION clinical.f012_store_unsigned_outcome_v1(uuid, uuid, uuid, uuid, uuid, jsonb)
  TO shifaa_api;

COMMIT;
