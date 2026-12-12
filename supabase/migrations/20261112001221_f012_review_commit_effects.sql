-- T035 binds each normal review effect to its audit chain, outbox event and
-- canonical protected receipt within the same database transaction.
BEGIN;

DO $migration$
DECLARE
  old_check text;
BEGIN
  SELECT pg_catalog.pg_get_expr(conbin, conrelid) INTO STRICT old_check
  FROM pg_catalog.pg_constraint
  WHERE conrelid = 'platform.outbox_events'::regclass AND conname = 'outbox_events_event_type_check';
  ALTER TABLE platform.outbox_events DROP CONSTRAINT outbox_events_event_type_check;
  EXECUTE pg_catalog.format(
    'ALTER TABLE platform.outbox_events ADD CONSTRAINT outbox_events_event_type_check
       CHECK ((%s) OR event_type = %L)', old_check, 'clinical.prescription_review.changed.v1'
  );
END;
$migration$;

-- Existing API outbox grants include other features. Only this event is
-- reserved for the review executor.
CREATE POLICY f012_review_no_direct_outbox ON platform.outbox_events
  AS RESTRICTIVE FOR INSERT TO shifaa_api, shifaa_worker, anon, authenticated, service_role
  WITH CHECK (event_type <> 'clinical.prescription_review.changed.v1');

CREATE FUNCTION clinical.f012_review_receipt_route_v1(p_action text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path = '' AS $fn$
  SELECT CASE p_action
    WHEN 'acknowledgeWarning' THEN '/v1/detected-issues/{issueId}/acknowledgements'
    WHEN 'requestContraindicatedOverride' THEN '/v1/detected-issues/{issueId}/override-requests'
    WHEN 'transitionOverrideReviewAssignment' THEN '/v1/override-requests/{overrideId}/assignment-transitions'
    WHEN 'decideOverride' THEN '/v1/override-requests/{overrideId}/decisions'
  END;
$fn$;

CREATE TABLE clinical.f012_review_commit_obligations (
  receipt_record_id uuid PRIMARY KEY REFERENCES platform.idempotency_records(id) ON DELETE RESTRICT,
  effect_xid xid8 NOT NULL UNIQUE,
  actor_person_id uuid NOT NULL REFERENCES identity.people(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL,
  case_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN (
    'acknowledgeWarning', 'requestContraindicatedOverride',
    'transitionOverrideReviewAssignment', 'decideOverride'
  )),
  target_id uuid NOT NULL,
  target_version integer NOT NULL CHECK (target_version > 0),
  audit_event_id uuid NOT NULL,
  audit_at timestamptz NOT NULL,
  outbox_event_id uuid UNIQUE REFERENCES platform.outbox_events(id) ON DELETE RESTRICT,
  FOREIGN KEY (audit_at, audit_event_id) REFERENCES audit.events(occurred_at, id) ON DELETE RESTRICT,
  UNIQUE (action, target_id, target_version)
);

ALTER TABLE clinical.f012_review_commit_obligations ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical.f012_review_commit_obligations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON clinical.f012_review_commit_obligations FROM PUBLIC, anon, authenticated,
  service_role, shifaa_api, shifaa_worker;
GRANT SELECT, INSERT, UPDATE (outbox_event_id) ON clinical.f012_review_commit_obligations
  TO shifaa_f012_prescribing_executor;

CREATE FUNCTION clinical.f012_review_commit_scope_v1(
  p_reservation uuid, p_xid xid8, p_actor uuid, p_case uuid, p_action text
) RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $fn$
  SELECT session_user = 'shifaa_api'
    AND p_xid = pg_catalog.pg_current_xact_id_if_assigned()
    AND p_actor = platform.context_person_id()
    AND p_case = platform.context_case_id()
    AND p_action = platform.context_action()
    AND p_reservation::text = pg_catalog.current_setting('shifaa.f012_reservation_id', true)
    AND platform.context_purposes() = ARRAY['care']::text[]
    AND platform.context_aal() = 2;
$fn$;
CREATE POLICY f012_review_commit_exact_scope ON clinical.f012_review_commit_obligations
  FOR ALL TO shifaa_f012_prescribing_executor
  USING (clinical.f012_review_commit_scope_v1(receipt_record_id, effect_xid, actor_person_id, case_id, action))
  WITH CHECK (clinical.f012_review_commit_scope_v1(receipt_record_id, effect_xid, actor_person_id, case_id, action));

GRANT SELECT (response_body) ON platform.idempotency_records TO shifaa_f012_prescribing_executor;
CREATE POLICY f012_review_commit_exact_receipt ON platform.idempotency_records
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    session_user = 'shifaa_api' AND resource_type = 'f012-canonical-receipt'
    AND id::text = pg_catalog.current_setting('shifaa.f012_reservation_id', true)
    AND principal_hash = pg_catalog.current_setting('shifaa.principal_hash', true)
    AND method = 'POST' AND route_template = clinical.f012_review_receipt_route_v1(platform.context_action())
  );

CREATE POLICY f012_review_commit_minimal_outbox ON platform.outbox_events
  FOR INSERT TO shifaa_f012_prescribing_executor WITH CHECK (
    session_user = 'shifaa_api' AND event_type = 'clinical.prescription_review.changed.v1'
    AND payload = '{}'::jsonb
    AND EXISTS (
      SELECT FROM clinical.f012_review_commit_obligations effect
      WHERE effect.outbox_event_id IS NULL
        AND effect.target_id = platform.outbox_events.aggregate_id
        AND effect.target_version = platform.outbox_events.aggregate_version
        AND platform.outbox_events.aggregate_type = CASE effect.action
          WHEN 'acknowledgeWarning' THEN 'clinical.warning_acknowledgements'
          WHEN 'requestContraindicatedOverride' THEN 'clinical.override_requests'
          WHEN 'transitionOverrideReviewAssignment' THEN 'clinical.override_review_assignments'
          WHEN 'decideOverride' THEN 'clinical.override_review_decisions'
        END
    )
  );

-- Called only by authorized, action-specific domain routines. A decision
-- needs the event before its signature evidence and immutable row are inserted.
CREATE FUNCTION clinical.f012_stage_review_audit_v1(
  p_deployment uuid, p_epoch uuid, p_request uuid, p_managed_patient uuid,
  p_target uuid, p_version integer
) RETURNS TABLE (event_id uuid, event_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  v_action text := platform.context_action();
  v_case uuid := platform.context_case_id();
  v_actor uuid := platform.context_person_id();
  v_actor_user uuid := NULLIF(pg_catalog.current_setting('shifaa.principal', true), '')::uuid;
  v_xid xid8 := pg_catalog.pg_current_xact_id();
  v_reservation uuid := NULLIF(pg_catalog.current_setting('shifaa.f012_reservation_id', true), '')::uuid;
  v_facility uuid := NULLIF(pg_catalog.current_setting('shifaa.facility_id', true), '')::uuid;
BEGIN
  PERFORM platform.f012_require_retained_admission_v1(p_deployment, p_epoch, true);
  IF clinical.f012_review_commit_scope_v1(v_reservation, v_xid, v_actor, v_case, v_action) IS NOT TRUE
    OR p_target IS NULL OR p_version IS NULL OR p_version < 1
    OR p_request IS NULL OR p_managed_patient IS NULL OR v_facility IS NULL OR v_actor_user IS NULL
    OR NOT EXISTS (SELECT FROM platform.idempotency_records receipt
      WHERE receipt.id = v_reservation AND receipt.state = 'processing' AND receipt.resource_id IS NULL)
  THEN
    RAISE EXCEPTION 'Current review effect required' USING ERRCODE = '42501';
  END IF;
  SELECT appended.event_id, appended.event_occurred_at INTO STRICT event_id, event_at
  FROM audit.append_event_v1(p_request, p_request::text,
    CASE v_action WHEN 'acknowledgeWarning' THEN 'prescription.warning.acknowledged'
      WHEN 'requestContraindicatedOverride' THEN 'prescription.override.requested'
      WHEN 'transitionOverrideReviewAssignment' THEN 'prescription.override.assignment.changed'
      WHEN 'decideOverride' THEN 'prescription.override.decided' END,
    CASE v_action WHEN 'acknowledgeWarning' THEN 'clinical.warning_acknowledgements'
      WHEN 'requestContraindicatedOverride' THEN 'clinical.override_requests'
      WHEN 'transitionOverrideReviewAssignment' THEN 'clinical.override_review_assignments'
      WHEN 'decideOverride' THEN 'clinical.override_review_decisions' END,
    'success', p_actor_person_id => v_actor, p_authentication_aal => 2::smallint,
    p_facility_id => v_facility, p_patient_id => p_managed_patient, p_purpose_code => 'care',
    p_resource_id => p_target, p_resource_version => p_version, p_user_agent_class => 'service'
  ) appended;
  INSERT INTO clinical.f012_review_commit_obligations(
    receipt_record_id, effect_xid, actor_person_id, actor_user_id, case_id, action, target_id, target_version, audit_event_id, audit_at
  ) VALUES (v_reservation, v_xid, v_actor, v_actor_user, v_case, v_action, p_target, p_version, event_id, event_at);
  RETURN NEXT;
END;
$fn$;

CREATE FUNCTION clinical.f012_assert_review_audit_v1(
  p_deployment uuid, p_epoch uuid, p_target uuid, p_version integer
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  PERFORM platform.f012_require_retained_admission_v1(p_deployment, p_epoch, true);
  IF NOT EXISTS (
    SELECT FROM clinical.f012_review_commit_obligations effect
    WHERE (effect.target_id, effect.target_version) = (p_target, p_version)
  ) THEN
    RAISE EXCEPTION 'Current review effect required' USING ERRCODE = '42501';
  END IF;
END;
$fn$;

CREATE FUNCTION platform.f012_append_review_outbox_v1(
  p_deployment uuid, p_epoch uuid, p_target uuid, p_version integer
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  v_event uuid := pg_catalog.gen_random_uuid();
  v_type text;
BEGIN
  PERFORM clinical.f012_assert_review_audit_v1(p_deployment, p_epoch, p_target, p_version);
  SELECT CASE effect.action
    WHEN 'acknowledgeWarning' THEN 'clinical.warning_acknowledgements'
    WHEN 'requestContraindicatedOverride' THEN 'clinical.override_requests'
    WHEN 'transitionOverrideReviewAssignment' THEN 'clinical.override_review_assignments'
    WHEN 'decideOverride' THEN 'clinical.override_review_decisions'
  END INTO v_type
  FROM clinical.f012_review_commit_obligations effect
  WHERE (effect.target_id, effect.target_version) = (p_target, p_version)
    AND effect.outbox_event_id IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Current review effect required' USING ERRCODE = '42501'; END IF;
  INSERT INTO platform.outbox_events(id, aggregate_type, aggregate_id, aggregate_version, event_type, payload)
  VALUES (v_event, v_type, p_target, p_version, 'clinical.prescription_review.changed.v1', '{}'::jsonb);
  UPDATE clinical.f012_review_commit_obligations effect SET outbox_event_id = v_event
  WHERE (effect.target_id, effect.target_version) = (p_target, p_version) AND effect.outbox_event_id IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Current review effect required' USING ERRCODE = '42501'; END IF;
END;
$fn$;

CREATE FUNCTION clinical.f012_require_review_commit_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  IF NOT EXISTS (
    SELECT FROM clinical.f012_review_commit_obligations effect
    JOIN platform.idempotency_records receipt ON receipt.id = effect.receipt_record_id
    WHERE effect.receipt_record_id = NEW.receipt_record_id AND effect.outbox_event_id IS NOT NULL
      AND receipt.state = 'completed' AND receipt.resource_id = effect.target_id
      AND pg_catalog.jsonb_typeof(receipt.response_body) = 'object'
      AND (receipt.response_body - ARRAY['version','contractId','keyRef','nonce','ciphertext','authTag']) = '{}'::jsonb
      AND receipt.response_body->'version' = pg_catalog.to_jsonb(effect.target_version)
      AND receipt.response_body->>'contractId' = 'F012_PAYLOAD_AES_256_GCM_V1'
      AND pg_catalog.length(pg_catalog.btrim(receipt.response_body->>'keyRef')) BETWEEN 1 AND 200
      AND receipt.response_body->>'nonce' ~ '^[a-zA-Z0-9_-]{16}$'
      AND receipt.response_body->>'ciphertext' ~ '^[a-zA-Z0-9_-]+$'
      AND receipt.response_body->>'authTag' ~ '^[a-zA-Z0-9_-]{22}$'
      AND receipt.response_status = CASE effect.action
        WHEN 'acknowledgeWarning' THEN 201 WHEN 'requestContraindicatedOverride' THEN 201 ELSE 200 END
  ) THEN
    RAISE EXCEPTION 'Incomplete review commit' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$fn$;
CREATE CONSTRAINT TRIGGER f012_review_requires_complete_commit
  AFTER INSERT ON clinical.f012_review_commit_obligations DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION clinical.f012_require_review_commit_v1();

REVOKE ALL ON FUNCTION clinical.f012_review_receipt_route_v1(text),
  clinical.f012_review_commit_scope_v1(uuid, xid8, uuid, uuid, text),
  clinical.f012_stage_review_audit_v1(uuid, uuid, uuid, uuid, uuid, integer),
  clinical.f012_assert_review_audit_v1(uuid, uuid, uuid, integer),
  platform.f012_append_review_outbox_v1(uuid, uuid, uuid, integer),
  clinical.f012_require_review_commit_v1() FROM PUBLIC, anon, authenticated, service_role, shifaa_api, shifaa_worker;
GRANT EXECUTE ON FUNCTION clinical.f012_review_receipt_route_v1(text),
  clinical.f012_review_commit_scope_v1(uuid, xid8, uuid, uuid, text) TO shifaa_f012_prescribing_executor;
GRANT CREATE ON SCHEMA clinical, platform TO shifaa_f012_prescribing_executor;
ALTER FUNCTION clinical.f012_stage_review_audit_v1(uuid, uuid, uuid, uuid, uuid, integer)
  OWNER TO shifaa_f012_prescribing_executor;
ALTER FUNCTION clinical.f012_assert_review_audit_v1(uuid, uuid, uuid, integer)
  OWNER TO shifaa_f012_prescribing_executor;
ALTER FUNCTION platform.f012_append_review_outbox_v1(uuid, uuid, uuid, integer)
  OWNER TO shifaa_f012_prescribing_executor;
ALTER FUNCTION clinical.f012_require_review_commit_v1() OWNER TO shifaa_f012_prescribing_executor;
REVOKE CREATE ON SCHEMA clinical, platform FROM shifaa_f012_prescribing_executor;
GRANT EXECUTE ON FUNCTION clinical.f012_stage_review_audit_v1(uuid, uuid, uuid, uuid, uuid, integer)
  TO shifaa_f012_review_executor;
GRANT EXECUTE ON FUNCTION clinical.f012_assert_review_audit_v1(uuid, uuid, uuid, integer),
  platform.f012_append_review_outbox_v1(uuid, uuid, uuid, integer) TO shifaa_api;

COMMIT;
