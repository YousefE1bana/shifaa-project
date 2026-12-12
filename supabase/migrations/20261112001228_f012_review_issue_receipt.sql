-- T035 reauthorizes prescriber receipt targets under the exact current issue
-- and matched immutable effect before any idempotency response is disclosed.
BEGIN;

GRANT SELECT (id, issue_id, actor_person_id, actor_user_id, evidence_digest)
  ON clinical.warning_acknowledgements TO shifaa_f012_prescribing_executor;
CREATE POLICY f012_review_exact_warning_readback ON clinical.warning_acknowledgements
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    clinical.f012_review_issue_context_v1() AND platform.context_action() = 'acknowledgeWarning'
    AND issue_id = platform.context_case_id() AND actor_person_id = platform.context_person_id()
    AND actor_user_id::text = pg_catalog.current_setting('shifaa.principal', true)
    AND id::text = pg_catalog.current_setting('shifaa.f012_review_readback_target', true)
  );

CREATE POLICY f012_review_issue_original_receipt ON clinical.f012_review_commit_obligations
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    clinical.f012_review_issue_context_v1() AND action = platform.context_action()
    AND case_id = platform.context_case_id() AND actor_person_id = platform.context_person_id()
    AND actor_user_id::text = pg_catalog.current_setting('shifaa.principal', true)
    AND target_id::text = pg_catalog.current_setting('shifaa.f012_review_readback_target', true)
    AND receipt_record_id::text = pg_catalog.current_setting('shifaa.f012_reservation_id', true)
  );
CREATE FUNCTION clinical.f012_authorize_review_issue_receipt_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_subject uuid, p_session uuid, p_person uuid,
  p_jwt_exp bigint, p_totp bigint, p_action text, p_facility uuid, p_issue uuid,
  p_target uuid, p_expected_evidence text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  SET shifaa.f012_review_issue = '' SET shifaa.f012_review_issue_mode = ''
  SET shifaa.f012_review_normal_scope = '' SET shifaa.f012_review_normal_target = ''
  SET shifaa.f012_review_readback_target = ''
AS $fn$
DECLARE
  basis record;
BEGIN
  IF p_target IS NULL OR p_action IS NULL
    OR p_action NOT IN ('acknowledgeWarning', 'requestContraindicatedOverride')
    OR platform.context_action() IS DISTINCT FROM p_action THEN RETURN false; END IF;
  SELECT * INTO STRICT basis FROM clinical.f012_read_review_issue_basis_v1(
    p_deployment, p_epoch, p_instance, p_subject, p_session, p_person, p_jwt_exp, p_totp,
    p_action, p_facility, p_issue
  );
  IF basis."sourceStatus" IS DISTINCT FROM 'current'
    OR (p_expected_evidence IS NOT NULL AND p_expected_evidence <> basis."evidenceRevision")
    OR (pg_catalog.clock_timestamp() < basis."reviewExpiresAt"::timestamptz) IS NOT TRUE
  THEN RETURN false; END IF;
  PERFORM pg_catalog.set_config('shifaa.f012_review_readback_target', p_target::text, true);
  IF NOT EXISTS (SELECT FROM clinical.f012_review_commit_obligations effect
    WHERE effect.target_id = p_target AND effect.case_id = p_issue AND effect.action = p_action
      AND effect.actor_person_id = p_person AND effect.actor_user_id = p_subject
      AND effect.receipt_record_id::text = pg_catalog.current_setting('shifaa.f012_reservation_id', true))
  THEN RETURN false; END IF;
  IF p_action = 'acknowledgeWarning' THEN
    RETURN EXISTS (
      SELECT FROM clinical.warning_acknowledgements effect
      WHERE (effect.id, effect.issue_id, effect.actor_person_id, effect.actor_user_id)
        = (p_target, p_issue, p_person, p_subject)
        AND pg_catalog.encode(effect.evidence_digest, 'hex') = basis."evidenceRevision"
    );
  END IF;
  PERFORM clinical.f012_bind_review_normal_lineage_v1(p_issue, basis."prescriptionId",
    basis."prescriptionRevisionId", basis."patientId", basis."encounterId", basis."facilityId");
  PERFORM pg_catalog.set_config('shifaa.f012_review_normal_scope',
    (pg_catalog.current_setting('shifaa.f012_review_normal_scope')::jsonb
      || pg_catalog.jsonb_build_object('completeness_target', p_target))::text, true);
  RETURN EXISTS (
    SELECT FROM clinical.override_requests effect
    WHERE (effect.id, effect.issue_id, effect.requester_person_id) = (p_target, p_issue, p_person)
      AND effect.state = 'live' AND pg_catalog.clock_timestamp() < effect.expires_at
      AND pg_catalog.encode(effect.evidence_digest, 'hex') = basis."evidenceRevision"
  );
END;
$fn$;

REVOKE ALL ON FUNCTION clinical.f012_authorize_review_issue_receipt_v1(
  uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,text,uuid,uuid,uuid,text
) FROM PUBLIC, anon, authenticated, service_role, shifaa_worker, shifaa_api;
GRANT CREATE ON SCHEMA clinical TO shifaa_f012_prescribing_executor;
ALTER FUNCTION clinical.f012_authorize_review_issue_receipt_v1(
  uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,text,uuid,uuid,uuid,text
) OWNER TO shifaa_f012_prescribing_executor;
REVOKE CREATE ON SCHEMA clinical FROM shifaa_f012_prescribing_executor;
GRANT EXECUTE ON FUNCTION clinical.f012_authorize_review_issue_receipt_v1(
  uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,text,uuid,uuid,uuid,text
) TO shifaa_api;

COMMIT;
