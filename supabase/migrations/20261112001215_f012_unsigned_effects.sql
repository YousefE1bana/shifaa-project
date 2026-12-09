-- T026 attaches the unsigned outcome to the existing audit chain, outbox and
-- protected idempotency record on the same transaction.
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
       CHECK ((%s) OR event_type IN (%L, %L))',
    old_check, 'clinical.prescription.changed.v1', 'clinical.prescription_safety.checked.v1'
  );
END
$migration$;

CREATE TABLE clinical.f012_unsigned_commit_obligations (
  check_id uuid PRIMARY KEY REFERENCES clinical.prescription_safety_checks(id) ON DELETE RESTRICT,
  prescription_id uuid NOT NULL REFERENCES clinical.prescriptions(id) ON DELETE RESTRICT,
  receipt_record_id uuid NOT NULL UNIQUE REFERENCES platform.idempotency_records(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('createPrescription', 'updatePrescription', 'runPrescriptionSafety')),
  audit_event_id uuid NOT NULL,
  audit_at timestamptz NOT NULL,
  outbox_event_id uuid UNIQUE REFERENCES platform.outbox_events(id) ON DELETE RESTRICT,
  FOREIGN KEY (audit_at, audit_event_id) REFERENCES audit.events(occurred_at, id) ON DELETE RESTRICT
);

ALTER TABLE clinical.f012_unsigned_commit_obligations ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical.f012_unsigned_commit_obligations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON clinical.f012_unsigned_commit_obligations FROM PUBLIC, anon, authenticated, service_role, shifaa_api;
GRANT SELECT, INSERT, UPDATE (outbox_event_id) ON clinical.f012_unsigned_commit_obligations
  TO shifaa_f012_prescribing_executor;
CREATE POLICY f012_unsigned_commit_exact_scope ON clinical.f012_unsigned_commit_obligations
  FOR ALL TO shifaa_f012_prescribing_executor USING (
    session_user = 'shifaa_api' AND action = platform.context_action()
    AND prescription_id = NULLIF(pg_catalog.current_setting('shifaa.f012_prescribing_root', true), '')::uuid
    AND receipt_record_id = NULLIF(pg_catalog.current_setting('shifaa.f012_reservation_id', true), '')::uuid
  ) WITH CHECK (
    session_user = 'shifaa_api' AND action = platform.context_action()
    AND prescription_id = NULLIF(pg_catalog.current_setting('shifaa.f012_prescribing_root', true), '')::uuid
    AND receipt_record_id = NULLIF(pg_catalog.current_setting('shifaa.f012_reservation_id', true), '')::uuid
  );

GRANT SELECT (id, state, resource_type, resource_id, principal_hash, method, route_template, response_status)
  ON platform.idempotency_records TO shifaa_f012_prescribing_executor;
CREATE POLICY f012_unsigned_commit_receipt ON platform.idempotency_records
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    session_user = 'shifaa_api' AND resource_type = 'f012-canonical-receipt'
    AND id = NULLIF(pg_catalog.current_setting('shifaa.f012_reservation_id', true), '')::uuid
    AND principal_hash = NULLIF(pg_catalog.current_setting('shifaa.principal_hash', true), '')
    AND (
      (platform.context_action() = 'createPrescription' AND method = 'POST'
        AND route_template = '/v1/encounters/{encounterId}/prescriptions')
      OR (platform.context_action() = 'updatePrescription' AND method = 'PATCH'
        AND route_template = '/v1/prescriptions/{prescriptionId}')
      OR (platform.context_action() = 'runPrescriptionSafety' AND method = 'POST'
        AND route_template = '/v1/prescriptions/{prescriptionId}/safety-checks')
    )
  );

GRANT SELECT (id, prescription_id, prescription_revision_id, created_by_person_id)
  ON clinical.prescription_safety_checks TO shifaa_f012_prescribing_executor;
CREATE POLICY f012_unsigned_commit_exact_check ON clinical.prescription_safety_checks
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    session_user = 'shifaa_api' AND created_by_person_id = platform.context_person_id()
    AND prescription_id = NULLIF(pg_catalog.current_setting('shifaa.f012_prescribing_root', true), '')::uuid
  );
GRANT INSERT (id, aggregate_type, aggregate_id, aggregate_version, event_type, payload)
  ON platform.outbox_events TO shifaa_f012_prescribing_executor;
CREATE POLICY f012_unsigned_commit_minimal_outbox ON platform.outbox_events
  FOR INSERT TO shifaa_f012_prescribing_executor WITH CHECK (
    session_user = 'shifaa_api' AND payload = '{}'::jsonb AND (
      (platform.context_action() IN ('createPrescription', 'updatePrescription')
        AND event_type = 'clinical.prescription.changed.v1' AND aggregate_type = 'clinical.prescription'
        AND aggregate_id = NULLIF(pg_catalog.current_setting('shifaa.f012_prescribing_root', true), '')::uuid)
      OR
      (platform.context_action() = 'runPrescriptionSafety'
        AND event_type = 'clinical.prescription_safety.checked.v1'
        AND aggregate_type = 'clinical.prescription_safety_check' AND aggregate_version = 1)
    )
  );

GRANT USAGE ON SCHEMA audit TO shifaa_f012_prescribing_executor;
GRANT EXECUTE ON FUNCTION audit.append_event_v1(uuid, text, text, text, text,
  uuid, uuid, smallint, uuid, uuid, text, uuid, integer, text, inet, text)
  TO shifaa_f012_prescribing_executor;

CREATE FUNCTION audit.f012_append_prescribing_event_v1(
  p_deployment uuid, p_epoch uuid, p_managed_patient uuid, p_root uuid, p_version integer,
  p_request uuid, p_check uuid
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  action text := platform.context_action();
  reservation uuid := NULLIF(pg_catalog.current_setting('shifaa.f012_reservation_id', true), '')::uuid;
  facility uuid := NULLIF(pg_catalog.current_setting('shifaa.facility_id', true), '')::uuid;
  event record;
BEGIN
  PERFORM clinical.f012_require_unsigned_context_v1(p_deployment, p_epoch);
  IF p_managed_patient IS DISTINCT FROM NULLIF(pg_catalog.current_setting('shifaa.f012_prescribing_managed_patient', true), '')::uuid
    OR p_root IS DISTINCT FROM NULLIF(pg_catalog.current_setting('shifaa.f012_prescribing_root', true), '')::uuid
    OR NOT EXISTS (
      SELECT FROM clinical.prescription_safety_checks safety
      JOIN clinical.prescriptions root ON root.id = safety.prescription_id
        AND root.current_revision_id = safety.prescription_revision_id
      WHERE safety.id = p_check AND root.id = p_root AND root.version = p_version
    )
    OR NOT EXISTS (SELECT FROM platform.idempotency_records receipt WHERE receipt.id = reservation
      AND receipt.state = 'processing' AND receipt.resource_id IS NULL)
  THEN
    RAISE EXCEPTION 'Current prescribing effect required' USING ERRCODE = '42501';
  END IF;
  SELECT appended.event_id, appended.event_occurred_at INTO STRICT event
  FROM audit.append_event_v1(p_request, p_request::text,
    CASE action WHEN 'createPrescription' THEN 'prescription.draft.created'
      WHEN 'updatePrescription' THEN 'prescription.draft.updated'
      ELSE 'prescription.safety.checked' END,
    'clinical.prescription', 'success',
    p_actor_person_id => platform.context_person_id(),
    p_authentication_aal => 2::smallint,
    p_facility_id => facility, p_patient_id => p_managed_patient, p_purpose_code => 'care',
    p_resource_id => p_root, p_resource_version => p_version, p_user_agent_class => 'service'
  ) appended;
  INSERT INTO clinical.f012_unsigned_commit_obligations(
    check_id, prescription_id, receipt_record_id, action, audit_event_id, audit_at
  ) VALUES (p_check, p_root, reservation, action, event.event_id, event.event_occurred_at);
END;
$function$;

CREATE FUNCTION platform.f012_append_prescribing_outbox_v1(
  p_deployment uuid, p_epoch uuid, p_root uuid, p_version integer, p_check uuid
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  check_only boolean := platform.context_action() = 'runPrescriptionSafety';
  event uuid := gen_random_uuid();
BEGIN
  PERFORM clinical.f012_require_unsigned_context_v1(p_deployment, p_epoch);
  IF NOT EXISTS (
    SELECT FROM clinical.f012_unsigned_commit_obligations obligation
    JOIN clinical.prescriptions root ON root.id = obligation.prescription_id
    WHERE obligation.check_id = p_check AND obligation.prescription_id = p_root
      AND obligation.outbox_event_id IS NULL AND root.version = p_version
  ) THEN
    RAISE EXCEPTION 'Current prescribing effect required' USING ERRCODE = '42501';
  END IF;
  INSERT INTO platform.outbox_events(id, aggregate_type, aggregate_id, aggregate_version, event_type, payload)
  VALUES (event,
    CASE WHEN check_only THEN 'clinical.prescription_safety_check' ELSE 'clinical.prescription' END,
    CASE WHEN check_only THEN p_check ELSE p_root END, CASE WHEN check_only THEN 1 ELSE p_version END,
    CASE WHEN check_only THEN 'clinical.prescription_safety.checked.v1' ELSE 'clinical.prescription.changed.v1' END,
    '{}'::jsonb
  );
  UPDATE clinical.f012_unsigned_commit_obligations
  SET outbox_event_id = event
  WHERE check_id = p_check AND prescription_id = p_root AND outbox_event_id IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Current prescribing effect required' USING ERRCODE = '42501'; END IF;
END;
$function$;

CREATE FUNCTION clinical.f012_require_unsigned_commit_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  IF session_user = 'shifaa_api' AND NOT EXISTS (
    SELECT FROM clinical.f012_unsigned_commit_obligations obligation
    JOIN platform.idempotency_records receipt ON receipt.id = obligation.receipt_record_id
    WHERE obligation.check_id = NEW.id AND obligation.prescription_id = NEW.prescription_id
      AND obligation.outbox_event_id IS NOT NULL AND receipt.state = 'completed'
      AND receipt.resource_id = NEW.prescription_id AND receipt.resource_type = 'f012-canonical-receipt'
      AND receipt.response_status = CASE WHEN obligation.action = 'createPrescription' THEN 201 ELSE 200 END
  ) THEN
    RAISE EXCEPTION 'Incomplete unsigned prescribing commit' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$function$;
CREATE CONSTRAINT TRIGGER f012_unsigned_check_requires_commit
  AFTER INSERT ON clinical.prescription_safety_checks DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION clinical.f012_require_unsigned_commit_v1();

REVOKE ALL ON FUNCTION audit.f012_append_prescribing_event_v1(uuid, uuid, uuid, uuid, integer, uuid, uuid),
  platform.f012_append_prescribing_outbox_v1(uuid, uuid, uuid, integer, uuid),
  clinical.f012_require_unsigned_commit_v1() FROM PUBLIC, anon, authenticated, service_role, shifaa_worker;
GRANT CREATE ON SCHEMA audit, clinical, platform TO shifaa_f012_prescribing_executor;
ALTER FUNCTION audit.f012_append_prescribing_event_v1(uuid, uuid, uuid, uuid, integer, uuid, uuid)
  OWNER TO shifaa_f012_prescribing_executor;
ALTER FUNCTION platform.f012_append_prescribing_outbox_v1(uuid, uuid, uuid, integer, uuid)
  OWNER TO shifaa_f012_prescribing_executor;
ALTER FUNCTION clinical.f012_require_unsigned_commit_v1() OWNER TO shifaa_f012_prescribing_executor;
REVOKE CREATE ON SCHEMA audit, clinical, platform FROM shifaa_f012_prescribing_executor;
GRANT EXECUTE ON FUNCTION audit.f012_append_prescribing_event_v1(uuid, uuid, uuid, uuid, integer, uuid, uuid),
  platform.f012_append_prescribing_outbox_v1(uuid, uuid, uuid, integer, uuid) TO shifaa_api;

COMMIT;
