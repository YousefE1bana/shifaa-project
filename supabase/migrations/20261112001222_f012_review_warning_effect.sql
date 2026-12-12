-- T035 prescriber warning effect under the same native and producer gates
-- as the issue basis. The API has no direct acknowledgement-table grants.
BEGIN;

GRANT INSERT (
  id, issue_id, evidence_digest, actor_user_id, actor_person_id, structured_reason,
  justification_contract_id, justification_key_ref, justification_nonce,
  justification_ciphertext, justification_auth_tag, monitoring_contract_id,
  monitoring_key_ref, monitoring_nonce, monitoring_ciphertext, monitoring_auth_tag,
  mechanism_context, acknowledgement_digest, created_at
) ON clinical.warning_acknowledgements TO shifaa_f012_prescribing_executor;
CREATE POLICY f012_review_exact_warning_effect ON clinical.warning_acknowledgements
  FOR INSERT TO shifaa_f012_prescribing_executor WITH CHECK (
    clinical.f012_review_issue_context_v1() AND platform.context_action() = 'acknowledgeWarning'
    AND issue_id = platform.context_case_id() AND actor_person_id = platform.context_person_id()
    AND EXISTS (
      SELECT FROM clinical.detected_issues issue WHERE issue.id = warning_acknowledgements.issue_id
        AND issue.evidence_digest = warning_acknowledgements.evidence_digest
        AND issue.mechanism_context = warning_acknowledgements.mechanism_context
    )
  );

CREATE FUNCTION clinical.f012_review_sealed_envelope_v1(p_envelope jsonb, p_limit integer)
RETURNS TABLE (contract_id text, key_ref text, nonce bytea, ciphertext bytea, auth_tag bytea)
LANGUAGE plpgsql IMMUTABLE STRICT SET search_path = '' AS $fn$
BEGIN
  IF pg_catalog.jsonb_typeof(p_envelope) <> 'object'
    OR (p_envelope - ARRAY['contractId','keyRef','nonce','ciphertext','authTag']) <> '{}'::jsonb
    OR EXISTS (
      SELECT FROM pg_catalog.unnest(ARRAY['contractId','keyRef','nonce','ciphertext','authTag']) AS entry(key)
      WHERE pg_catalog.jsonb_typeof(p_envelope->entry.key) IS DISTINCT FROM 'string'
    )
  THEN RAISE EXCEPTION 'Invalid protected review envelope' USING ERRCODE = '22023'; END IF;
  contract_id := p_envelope->>'contractId';
  key_ref := p_envelope->>'keyRef';
  IF contract_id <> 'F012_PAYLOAD_AES_256_GCM_V1' OR pg_catalog.length(pg_catalog.btrim(key_ref)) NOT BETWEEN 1 AND 200
    OR pg_catalog.length(p_envelope->>'nonce') <> 16
    OR pg_catalog.length(p_envelope->>'authTag') <> 24
    OR pg_catalog.length(p_envelope->>'ciphertext') NOT BETWEEN 4 AND p_limit
  THEN RAISE EXCEPTION 'Invalid protected review envelope' USING ERRCODE = '22023'; END IF;
  nonce := pg_catalog.decode(p_envelope->>'nonce', 'base64');
  ciphertext := pg_catalog.decode(p_envelope->>'ciphertext', 'base64');
  auth_tag := pg_catalog.decode(p_envelope->>'authTag', 'base64');
  IF octet_length(nonce) <> 12 OR octet_length(ciphertext) = 0 OR octet_length(auth_tag) <> 16 THEN
    RAISE EXCEPTION 'Invalid protected review envelope' USING ERRCODE = '22023';
  END IF;
  RETURN NEXT;
END;
$fn$;

CREATE FUNCTION clinical.f012_apply_review_warning_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_subject uuid, p_session uuid, p_person uuid,
  p_jwt_exp bigint, p_totp bigint, p_facility uuid, p_issue uuid, p_request uuid, p_ack uuid,
  p_evidence text, p_context text, p_reason text, p_digest bytea, p_payload jsonb
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  SET shifaa.f012_review_issue = '' SET shifaa.f012_review_issue_mode = '' AS $fn$
DECLARE
  basis record;
  justification record;
  monitoring record;
  action_at timestamptz;
BEGIN
  IF platform.context_action() IS DISTINCT FROM 'acknowledgeWarning' OR p_ack IS NULL
    OR p_reason IS NULL OR pg_catalog.length(pg_catalog.btrim(p_reason)) = 0
    OR pg_catalog.length(p_reason) > 200 OR p_digest IS NULL OR octet_length(p_digest) <> 32
    OR pg_catalog.jsonb_typeof(p_payload) IS DISTINCT FROM 'object'
    OR (p_payload - ARRAY['justification','monitoring']) <> '{}'::jsonb
    OR NOT (p_payload ? 'justification')
  THEN RAISE EXCEPTION 'Invalid warning effect' USING ERRCODE = '22023'; END IF;
  SELECT * INTO STRICT basis FROM clinical.f012_read_review_issue_basis_v1(
    p_deployment, p_epoch, p_instance, p_subject, p_session, p_person, p_jwt_exp, p_totp,
    'acknowledgeWarning', p_facility, p_issue
  );
  IF basis."mechanismContext" IS DISTINCT FROM p_context THEN
    RAISE EXCEPTION 'Current review issue authority required' USING ERRCODE = '42501';
  END IF;
  IF basis."sourceStatus" = 'stale' OR basis."evidenceRevision" IS DISTINCT FROM p_evidence THEN
    RAISE EXCEPTION 'Review evidence changed' USING ERRCODE = '40001';
  END IF;
  IF basis."sourceStatus" IS DISTINCT FROM 'current' THEN
    RAISE EXCEPTION 'Current review evidence unavailable' USING ERRCODE = '55000';
  END IF;
  IF p_context = 'W-M' AND NOT (p_payload ? 'monitoring') THEN
    RAISE EXCEPTION 'Invalid warning effect' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO STRICT justification FROM clinical.f012_review_sealed_envelope_v1(p_payload->'justification', 50000);
  SELECT * INTO monitoring FROM clinical.f012_review_sealed_envelope_v1(p_payload->'monitoring', 50000);
  PERFORM pg_catalog.set_config('shifaa.f012_review_issue', p_issue::text, true);
  PERFORM pg_catalog.set_config('shifaa.f012_review_issue_mode', 'mutation', true);

  action_at := pg_catalog.clock_timestamp();
  IF action_at >= basis."reviewExpiresAt"::timestamptz THEN
    RAISE EXCEPTION 'Review evidence changed' USING ERRCODE = '40001';
  END IF;
  INSERT INTO clinical.warning_acknowledgements(
    id, issue_id, evidence_digest, actor_user_id, actor_person_id, structured_reason,
    justification_contract_id, justification_key_ref, justification_nonce, justification_ciphertext, justification_auth_tag,
    monitoring_contract_id, monitoring_key_ref, monitoring_nonce, monitoring_ciphertext, monitoring_auth_tag,
    mechanism_context, acknowledgement_digest, created_at
  ) VALUES (
    p_ack, p_issue, pg_catalog.decode(p_evidence, 'hex'), p_subject, p_person, p_reason,
    justification.contract_id, justification.key_ref, justification.nonce, justification.ciphertext, justification.auth_tag,
    monitoring.contract_id, monitoring.key_ref, monitoring.nonce, monitoring.ciphertext, monitoring.auth_tag,
    p_context, p_digest, action_at
  );
  PERFORM clinical.f012_stage_review_audit_v1(p_deployment, p_epoch, p_request, basis."managedPatientId", p_ack, 1);
  RETURN action_at::text;
END;
$fn$;

REVOKE ALL ON FUNCTION clinical.f012_review_sealed_envelope_v1(jsonb, integer),
  clinical.f012_apply_review_warning_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid,
    uuid, uuid, text, text, text, bytea, jsonb)
  FROM PUBLIC, authenticated, anon, service_role, shifaa_worker, shifaa_api;
GRANT EXECUTE ON FUNCTION clinical.f012_review_sealed_envelope_v1(jsonb, integer)
  TO shifaa_f012_prescribing_executor, shifaa_f012_review_executor;
GRANT CREATE ON SCHEMA clinical TO shifaa_f012_prescribing_executor;
ALTER FUNCTION clinical.f012_apply_review_warning_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint,
  uuid, uuid, uuid, uuid, text, text, text, bytea, jsonb) OWNER TO shifaa_f012_prescribing_executor;
REVOKE CREATE ON SCHEMA clinical FROM shifaa_f012_prescribing_executor;
GRANT EXECUTE ON FUNCTION clinical.f012_apply_review_warning_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint,
  uuid, uuid, uuid, uuid, text, text, text, bytea, jsonb) TO shifaa_api;

COMMIT;
