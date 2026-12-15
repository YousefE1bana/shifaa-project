-- T040: guarded cancellation and protected terminal receipt binding.
BEGIN;

CREATE ROLE shifaa_f012_cancel_executor NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA clinical, identity, platform, audit TO shifaa_f012_cancel_executor;
GRANT EXECUTE ON FUNCTION platform.context_person_id(), platform.context_case_id(),
  platform.context_role(), platform.context_aal(), platform.context_purposes(), platform.context_action(),
  platform.f012_require_retained_admission_v1(uuid, uuid, boolean),
  platform.f012_retain_native_authority_v1(
    uuid, uuid, uuid, uuid, uuid, uuid, integer, bigint, bigint, text, text, uuid, text, uuid),
  clinical.feature_010_current_encounter_clinician_v1(uuid, boolean),
  audit.append_event_v1(uuid, text, text, text, text, uuid, uuid, smallint, uuid, uuid, text, uuid,
    integer, text, inet, text)
  TO shifaa_f012_cancel_executor;

CREATE FUNCTION clinical.f012_cancel_context_v1() RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $fn$
  SELECT session_user = 'shifaa_api'
    AND platform.context_action() = 'cancelPrescription'
    AND platform.context_role() = 'CLN'
    AND platform.context_aal() = 2
    AND platform.context_purposes() = ARRAY['care']::text[]
    AND platform.context_person_id() IS NOT NULL
    AND platform.context_case_id() IS NOT NULL;
$fn$;

GRANT SELECT (id, user_id, profile_status), UPDATE (id) ON identity.people TO shifaa_f012_cancel_executor;
CREATE POLICY f012_cancel_exact_actor ON identity.people FOR SELECT TO shifaa_f012_cancel_executor USING (
  clinical.f012_cancel_context_v1() AND id = platform.context_person_id()
  AND user_id::text = pg_catalog.current_setting('shifaa.principal', true) AND profile_status = 'active'
);
CREATE POLICY f012_cancel_lock_actor ON identity.people FOR UPDATE TO shifaa_f012_cancel_executor USING (
  clinical.f012_cancel_context_v1() AND id = platform.context_person_id()
  AND user_id::text = pg_catalog.current_setting('shifaa.principal', true)
) WITH CHECK (false);

GRANT SELECT (subject_person_id, bound_native_session_id, restriction_scope, status)
  ON identity.continuity_cases TO shifaa_f012_cancel_executor;
CREATE POLICY f012_cancel_current_restriction ON identity.continuity_cases
  FOR SELECT TO shifaa_f012_cancel_executor USING (
    clinical.f012_cancel_context_v1()
    AND subject_person_id = platform.context_person_id() AND restriction_scope = 'mfa_enrollment_only'
    AND ((status = 'proof_required' AND bound_native_session_id IS NULL)
      OR (status IN ('restricted_enrollment', 'expired')
        AND bound_native_session_id::text = pg_catalog.current_setting('shifaa.session_id', true)))
  );

GRANT SELECT (id, encounter_id, patient_id, facility_id, prescriber_person_id, current_revision_id,
  signed_revision_id, version, status, expires_at, substitution_allowed), UPDATE (status, version, updated_at)
  ON clinical.prescriptions TO shifaa_f012_cancel_executor;
CREATE POLICY f012_cancel_exact_root ON clinical.prescriptions FOR SELECT TO shifaa_f012_cancel_executor USING (
  clinical.f012_cancel_context_v1() AND id = platform.context_case_id()
  AND prescriber_person_id = platform.context_person_id()
  AND ((pg_catalog.current_setting('shifaa.f012_cancel_hint', true) = 'true'
    AND NULLIF(pg_catalog.current_setting('shifaa.facility_id', true), '') IS NULL)
    OR facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true))
  AND clinical.feature_010_current_encounter_clinician_v1(encounter_id, false)
);
CREATE POLICY f012_cancel_exact_root_update ON clinical.prescriptions
  FOR UPDATE TO shifaa_f012_cancel_executor USING (
    clinical.f012_cancel_context_v1() AND id = platform.context_case_id()
    AND prescriber_person_id = platform.context_person_id()
    AND facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true)
  ) WITH CHECK (
    clinical.f012_cancel_context_v1() AND id = platform.context_case_id()
    AND prescriber_person_id = platform.context_person_id()
    AND facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true)
    AND status = 'cancelled' AND pg_catalog.current_setting('shifaa.f012_cancel_effect', true) = 'true'
  );

GRANT SELECT (id, patient_person_id, facility_id), UPDATE (id) ON clinical.encounters
  TO shifaa_f012_cancel_executor;
CREATE POLICY f012_cancel_exact_encounter ON clinical.encounters FOR SELECT TO shifaa_f012_cancel_executor USING (
  clinical.f012_cancel_context_v1()
  AND id::text = pg_catalog.current_setting('shifaa.f012_cancel_encounter', true)
  AND patient_person_id::text = pg_catalog.current_setting('shifaa.f012_cancel_patient', true)
  AND clinical.feature_010_current_encounter_clinician_v1(id, false)
);
CREATE POLICY f012_cancel_lock_encounter ON clinical.encounters FOR UPDATE TO shifaa_f012_cancel_executor USING (
  clinical.f012_cancel_context_v1()
  AND id::text = pg_catalog.current_setting('shifaa.f012_cancel_encounter', true)
  AND facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true)
  AND patient_person_id::text = pg_catalog.current_setting('shifaa.f012_cancel_patient', true)
) WITH CHECK (false);

GRANT SELECT (id, person_id, record_status), UPDATE (id) ON identity.patients TO shifaa_f012_cancel_executor;
CREATE POLICY f012_cancel_exact_patient ON identity.patients FOR SELECT TO shifaa_f012_cancel_executor USING (
  clinical.f012_cancel_context_v1()
  AND person_id::text = pg_catalog.current_setting('shifaa.f012_cancel_patient', true)
  AND record_status = 'active'
);
CREATE POLICY f012_cancel_lock_patient ON identity.patients FOR UPDATE TO shifaa_f012_cancel_executor USING (
  clinical.f012_cancel_context_v1()
  AND person_id::text = pg_catalog.current_setting('shifaa.f012_cancel_patient', true)
) WITH CHECK (false);

GRANT SELECT (id, prescription_id, prescription_version, content_digest, payload_contract_id,
  payload_key_ref, payload_nonce, payload_ciphertext, payload_auth_tag) ON clinical.prescription_revisions
  TO shifaa_f012_cancel_executor;
CREATE POLICY f012_cancel_exact_revision ON clinical.prescription_revisions
  FOR SELECT TO shifaa_f012_cancel_executor USING (
    clinical.f012_cancel_context_v1() AND prescription_id = platform.context_case_id()
    AND EXISTS (SELECT FROM clinical.prescriptions root WHERE root.id = prescription_id
      AND root.current_revision_id = clinical.prescription_revisions.id)
  );

GRANT SELECT (prescription_id, signed_revision_id, patient_id, facility_id, signer_person_id, signed_at)
  ON clinical.f012_prescription_signatures TO shifaa_f012_cancel_executor;
CREATE POLICY f012_cancel_exact_signature_time ON clinical.f012_prescription_signatures
  FOR SELECT TO shifaa_f012_cancel_executor USING (
    clinical.f012_cancel_context_v1() AND prescription_id = platform.context_case_id()
    AND patient_id::text = pg_catalog.current_setting('shifaa.f012_cancel_patient', true)
    AND facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true)
    AND signer_person_id = platform.context_person_id()
  );

-- The existing T032 invoker trigger reads the request row type. Its SELECT
-- stays confined to this private role and the exact prescription under RLS.
GRANT SELECT, UPDATE (state, version, updated_at)
  ON clinical.override_requests TO shifaa_f012_cancel_executor;
CREATE POLICY f012_cancel_exact_review_cases ON clinical.override_requests
  FOR SELECT TO shifaa_f012_cancel_executor USING (
    clinical.f012_cancel_context_v1() AND prescription_id = platform.context_case_id()
    AND patient_id::text = pg_catalog.current_setting('shifaa.f012_cancel_patient', true)
    AND facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true)
    AND (state = 'live' OR (pathway = 'normal' AND state = 'cancelled'))
  );
CREATE POLICY f012_cancel_exact_review_update ON clinical.override_requests
  FOR UPDATE TO shifaa_f012_cancel_executor USING (
    clinical.f012_cancel_context_v1() AND prescription_id = platform.context_case_id()
    AND patient_id::text = pg_catalog.current_setting('shifaa.f012_cancel_patient', true)
    AND facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true) AND state = 'live'
  ) WITH CHECK (
    clinical.f012_cancel_context_v1() AND prescription_id = platform.context_case_id()
    AND patient_id::text = pg_catalog.current_setting('shifaa.f012_cancel_patient', true)
    AND facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true)
    AND pathway = 'normal' AND state = 'cancelled'
    AND pg_catalog.current_setting('shifaa.f012_cancel_effect', true) = 'true'
  );

GRANT SELECT (request_id, lane, decision_state) ON clinical.override_review_lanes
  TO shifaa_f012_cancel_executor;
CREATE POLICY f012_cancel_review_structure ON clinical.override_review_lanes
  FOR SELECT TO shifaa_f012_cancel_executor USING (
    clinical.f012_cancel_context_v1()
    AND pg_catalog.current_setting('shifaa.f012_cancel_effect', true) = 'true'
    AND EXISTS (
      SELECT FROM clinical.override_requests request
      WHERE request.id = clinical.override_review_lanes.request_id
        AND request.prescription_id = platform.context_case_id()
        AND request.pathway = 'normal' AND request.state = 'cancelled'
    )
  );

GRANT INSERT (id, aggregate_type, aggregate_id, aggregate_version, event_type, payload)
  ON platform.outbox_events TO shifaa_f012_cancel_executor;
CREATE POLICY f012_cancel_minimal_outbox ON platform.outbox_events
  FOR INSERT TO shifaa_f012_cancel_executor WITH CHECK (
    clinical.f012_cancel_context_v1() AND pg_catalog.current_setting('shifaa.f012_cancel_effect', true) = 'true'
    AND payload = '{}'::jsonb
    AND (
      (aggregate_type = 'clinical.prescription' AND event_type = 'clinical.prescription.changed.v1'
        AND aggregate_id = platform.context_case_id() AND EXISTS (
          SELECT FROM clinical.prescriptions root
          WHERE root.id = aggregate_id AND root.version = aggregate_version AND root.status = 'cancelled'
        ))
      OR (aggregate_type = 'clinical.override_requests' AND event_type = 'clinical.prescription_review.changed.v1'
        AND EXISTS (
          SELECT FROM clinical.override_requests request
          WHERE request.id = aggregate_id AND request.version = aggregate_version
            AND request.pathway = 'normal' AND request.state = 'cancelled'
        ))
    )
  );

-- The cancellation reference is the attributable audit event ID. The reason
-- is independently protected. There is no additional copy of the response.
CREATE TABLE clinical.f012_prescription_cancellations (
  id uuid PRIMARY KEY,
  prescription_id uuid NOT NULL UNIQUE,
  patient_id uuid NOT NULL,
  facility_id uuid NOT NULL,
  deployment_id uuid NOT NULL,
  admission_epoch uuid NOT NULL,
  actor_person_id uuid NOT NULL REFERENCES identity.people(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL,
  prior_status text NOT NULL CHECK (prior_status IN ('draft', 'safety_review', 'signature_pending', 'signed')),
  cancelled_version integer NOT NULL CHECK (cancelled_version > 1),
  cancelled_at timestamptz NOT NULL CHECK (pg_catalog.isfinite(cancelled_at)),
  audit_at timestamptz NOT NULL,
  receipt_id uuid NOT NULL UNIQUE REFERENCES platform.idempotency_records(id) ON DELETE RESTRICT,
  outbox_id uuid NOT NULL UNIQUE REFERENCES platform.outbox_events(id) ON DELETE RESTRICT,
  reason_contract_id text NOT NULL CHECK (reason_contract_id = 'F012_PAYLOAD_AES_256_GCM_V1'),
  reason_key_ref text NOT NULL CHECK (pg_catalog.btrim(reason_key_ref) <> ''),
  reason_nonce bytea NOT NULL CHECK (pg_catalog.octet_length(reason_nonce) = 12),
  reason_ciphertext bytea NOT NULL CHECK (pg_catalog.octet_length(reason_ciphertext) > 0),
  reason_auth_tag bytea NOT NULL CHECK (pg_catalog.octet_length(reason_auth_tag) = 16),
  applied_xid xid8 NOT NULL DEFAULT pg_catalog.pg_current_xact_id(),
  retention_class text NOT NULL DEFAULT 'PRESCRIPTION_DISPENSE' CHECK (retention_class = 'PRESCRIPTION_DISPENSE'),
  FOREIGN KEY (audit_at, id) REFERENCES audit.events(occurred_at, id) ON DELETE RESTRICT,
  FOREIGN KEY (prescription_id, patient_id, facility_id)
    REFERENCES clinical.prescriptions(id, patient_id, facility_id) ON DELETE RESTRICT,
  FOREIGN KEY (deployment_id, admission_epoch)
    REFERENCES platform.f012_source_admission(deployment_id, admission_epoch) ON DELETE RESTRICT
);
ALTER TABLE clinical.f012_prescription_cancellations ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical.f012_prescription_cancellations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON clinical.f012_prescription_cancellations FROM PUBLIC, anon, authenticated, service_role,
  shifaa_worker, shifaa_api;
GRANT SELECT (id, prescription_id, patient_id, facility_id, deployment_id, admission_epoch, actor_person_id,
  cancelled_version, cancelled_at, receipt_id, applied_xid),
  INSERT (id, prescription_id, patient_id, facility_id, deployment_id, admission_epoch, actor_person_id,
    actor_user_id, prior_status, cancelled_version, cancelled_at, audit_at, receipt_id, outbox_id,
    reason_contract_id, reason_key_ref, reason_nonce, reason_ciphertext, reason_auth_tag)
  ON clinical.f012_prescription_cancellations TO shifaa_f012_cancel_executor;
CREATE POLICY f012_cancel_exact_commit ON clinical.f012_prescription_cancellations
  FOR SELECT TO shifaa_f012_cancel_executor USING (
    clinical.f012_cancel_context_v1() AND prescription_id = platform.context_case_id()
    AND actor_person_id = platform.context_person_id()
    AND facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true)
    AND receipt_id::text = pg_catalog.current_setting('shifaa.f012_reservation_id', true)
  );
CREATE POLICY f012_cancel_append_commit ON clinical.f012_prescription_cancellations
  FOR INSERT TO shifaa_f012_cancel_executor WITH CHECK (
    clinical.f012_cancel_context_v1() AND prescription_id = platform.context_case_id()
    AND actor_person_id = platform.context_person_id()
    AND actor_user_id::text = pg_catalog.current_setting('shifaa.principal', true)
    AND facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true)
    AND receipt_id::text = pg_catalog.current_setting('shifaa.f012_reservation_id', true)
    AND applied_xid = pg_catalog.pg_current_xact_id()
    AND pg_catalog.current_setting('shifaa.f012_cancel_effect', true) = 'true'
  );
CREATE TRIGGER f012_cancel_commit_immutable BEFORE UPDATE OR DELETE ON clinical.f012_prescription_cancellations
  FOR EACH ROW EXECUTE FUNCTION clinical.f012_signing_history_immutable_v1();

CREATE FUNCTION clinical.f012_cancel_receipt_scope_v1(
  p_receipt uuid, p_principal_type text, p_principal_hash text, p_method text, p_route text,
  p_resource_type text, p_expires timestamptz
) RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $fn$
  -- Match idempotencyScopeHash('principal', personId) using the canonical UUID's 36 UTF-8 bytes.
  SELECT clinical.f012_cancel_context_v1()
    AND p_receipt::text = pg_catalog.current_setting('shifaa.f012_reservation_id', true)
    AND p_principal_type = 'sha256-v1'
    AND p_principal_hash = pg_catalog.current_setting('shifaa.principal_hash', true)
    AND p_principal_hash = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
      'shifaa:idempotency:principal:v1:36:' || platform.context_person_id()::text, 'UTF8')), 'hex')
    AND p_method = 'POST' AND p_route = '/v1/prescriptions/{prescriptionId}/cancel'
    AND p_resource_type = 'f012-canonical-receipt' AND p_expires = 'infinity'::timestamptz;
$fn$;

GRANT SELECT (id, principal_type, principal_hash, method, route_template, state, resource_type, resource_id,
  response_status, response_body, expires_at), UPDATE (id)
  ON platform.idempotency_records TO shifaa_f012_cancel_executor;
CREATE POLICY f012_cancel_exact_receipt ON platform.idempotency_records
  FOR SELECT TO shifaa_f012_cancel_executor USING (
    clinical.f012_cancel_receipt_scope_v1(id, principal_type, principal_hash, method, route_template,
      resource_type, expires_at)
  );
CREATE POLICY f012_cancel_lock_receipt ON platform.idempotency_records
  FOR UPDATE TO shifaa_f012_cancel_executor USING (
    clinical.f012_cancel_receipt_scope_v1(id, principal_type, principal_hash, method, route_template,
      resource_type, expires_at)
  ) WITH CHECK (false);

CREATE FUNCTION clinical.f012_cancel_receipt_ready_v1(p_receipt uuid, p_root uuid, p_version integer)
RETURNS boolean LANGUAGE sql SET search_path = '' AS $fn$
  SELECT EXISTS (
    SELECT FROM platform.idempotency_records receipt
    WHERE (receipt.id, receipt.state, receipt.resource_id, receipt.response_status) = (p_receipt, 'completed', p_root, 200)
      AND pg_catalog.jsonb_typeof(receipt.response_body) = 'object'
      AND receipt.response_body->'version' = pg_catalog.to_jsonb(p_version)
      AND receipt.response_body->>'contractId' = 'F012_PAYLOAD_AES_256_GCM_V1'
      AND receipt.response_body - ARRAY['version','contractId','keyRef','nonce','ciphertext','authTag'] = '{}'::jsonb
      AND NOT EXISTS (
        SELECT FROM pg_catalog.unnest(ARRAY['contractId','keyRef','nonce','ciphertext','authTag']) AS field(name)
        WHERE pg_catalog.jsonb_typeof(receipt.response_body->field.name) IS DISTINCT FROM 'string'
      )
      AND pg_catalog.btrim(receipt.response_body->>'keyRef') <> ''
      AND receipt.response_body->>'nonce' ~ '^[A-Za-z0-9_-]{16}$'
      AND receipt.response_body->>'ciphertext' ~ '^[A-Za-z0-9_-]+$'
      AND receipt.response_body->>'authTag' ~ '^[A-Za-z0-9_-]{22}$'
  );
$fn$;

CREATE FUNCTION clinical.f012_cancel_require_commit_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  IF clinical.f012_cancel_receipt_ready_v1(NEW.receipt_id, NEW.prescription_id, NEW.cancelled_version) IS NOT TRUE THEN
    RAISE EXCEPTION 'Incomplete cancellation commit' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$fn$;

CREATE CONSTRAINT TRIGGER f012_cancel_commit_requires_receipt
  AFTER INSERT ON clinical.f012_prescription_cancellations DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION clinical.f012_cancel_require_commit_v1();

-- Trusted route lookup under shared admission. Full native/context authority
-- is rechecked under exclusive admission before returning a clinical value.
CREATE FUNCTION clinical.f012_resolve_cancel_scope_v1(p_deployment uuid, p_epoch uuid)
RETURNS TABLE ("encounterId" uuid, "patientId" uuid, "managedPatientId" uuid, "facilityId" uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET shifaa.test_now = ''
  SET shifaa.f012_cancel_hint = 'true' SET shifaa.f012_cancel_encounter = '' SET shifaa.f012_cancel_patient = ''
AS $fn$
DECLARE
  root record;
BEGIN
  IF clinical.f012_cancel_context_v1() IS NOT TRUE OR NOT EXISTS (
    SELECT FROM identity.people actor WHERE actor.id = platform.context_person_id()
  ) OR EXISTS (SELECT FROM identity.continuity_cases) THEN RETURN; END IF;

  PERFORM platform.f012_require_retained_admission_v1(p_deployment, p_epoch, false);
  SELECT prescription.encounter_id, prescription.patient_id, prescription.facility_id INTO root
    FROM clinical.prescriptions prescription WHERE prescription.id = platform.context_case_id();
  IF NOT FOUND THEN RETURN; END IF;

  PERFORM pg_catalog.set_config('shifaa.f012_cancel_encounter', root.encounter_id::text, true);
  PERFORM pg_catalog.set_config('shifaa.f012_cancel_patient', root.patient_id::text, true);
  RETURN QUERY
    SELECT origin.id, root.patient_id, patient.id, root.facility_id
    FROM clinical.encounters origin JOIN identity.patients patient ON patient.person_id = origin.patient_person_id
    WHERE (origin.id, origin.patient_person_id, origin.facility_id) = (root.encounter_id, root.patient_id, root.facility_id);
END;
$fn$;

-- An invoker helper so derived root scope is available to the enclosing
-- guarded caller. Each entry point resets these settings on entry and exit.
CREATE FUNCTION clinical.f012_retain_cancel_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_subject uuid, p_session uuid, p_person uuid,
  p_jwt_exp bigint, p_totp bigint, p_facility uuid, p_root uuid, p_lock_cases boolean
) RETURNS TABLE (root_id uuid, patient_id uuid, managed_patient_id uuid, encounter_id uuid,
  revision_id uuid, signed_revision_id uuid, version integer, status text,
  expires_at timestamptz, substitution_allowed boolean)
LANGUAGE plpgsql SET search_path = '' AS $fn$
DECLARE
  root record;
BEGIN
  IF clinical.f012_cancel_context_v1() IS NOT TRUE OR p_lock_cases IS NULL
    OR p_root IS DISTINCT FROM platform.context_case_id()
    OR p_facility IS NULL OR p_facility::text IS DISTINCT FROM pg_catalog.current_setting('shifaa.facility_id', true)
  THEN RAISE EXCEPTION 'Current cancellation authority required' USING ERRCODE = '42501'; END IF;
  PERFORM platform.f012_require_retained_admission_v1(p_deployment, p_epoch, true);
  PERFORM platform.f012_retain_native_authority_v1(p_deployment, p_epoch, p_instance, p_subject, p_session,
    p_person, 2, p_jwt_exp, p_totp, 'workforce_sensitive', 'cancelPrescription', p_facility, 'care', p_root);

  -- No source generation is consumed or advanced. Sign and cancellation share
  -- exclusive admission and the same prescription root; review follows root.
  SELECT prescription.id, prescription.patient_id, prescription.encounter_id, prescription.current_revision_id,
    prescription.signed_revision_id, prescription.version, prescription.status, prescription.expires_at,
    prescription.substitution_allowed
  INTO root FROM clinical.prescriptions prescription WHERE prescription.id = p_root FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Current cancellation authority required' USING ERRCODE = '42501'; END IF;

  PERFORM pg_catalog.set_config('shifaa.f012_cancel_patient', root.patient_id::text, true);
  PERFORM pg_catalog.set_config('shifaa.f012_cancel_encounter', root.encounter_id::text, true);
  IF p_lock_cases THEN
    PERFORM request.id FROM clinical.override_requests request
      WHERE request.prescription_id = p_root AND request.state = 'live' ORDER BY request.id FOR UPDATE;
  END IF;

  PERFORM origin.id FROM clinical.encounters origin
    WHERE (origin.id, origin.patient_person_id, origin.facility_id) = (root.encounter_id, root.patient_id, p_facility)
    FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Current cancellation authority required' USING ERRCODE = '42501'; END IF;
  SELECT patient.id INTO managed_patient_id FROM identity.patients patient
    WHERE patient.person_id = root.patient_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Current cancellation authority required' USING ERRCODE = '42501'; END IF;
  PERFORM actor.id FROM identity.people actor WHERE (actor.id, actor.user_id) = (p_person, p_subject) FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Current cancellation authority required' USING ERRCODE = '42501'; END IF;

  PERFORM platform.f012_retain_native_authority_v1(p_deployment, p_epoch, p_instance, p_subject, p_session,
    p_person, 2, p_jwt_exp, p_totp, 'workforce_sensitive', 'cancelPrescription', p_facility, 'care', p_root);
  IF clinical.feature_010_current_encounter_clinician_v1(root.encounter_id, false) IS NOT TRUE
    OR EXISTS (SELECT FROM identity.continuity_cases)
  THEN RAISE EXCEPTION 'Current cancellation authority required' USING ERRCODE = '42501'; END IF;

  root_id := root.id;
  patient_id := root.patient_id;
  encounter_id := root.encounter_id;
  revision_id := root.current_revision_id;
  signed_revision_id := root.signed_revision_id;
  version := root.version;
  status := root.status;
  expires_at := root.expires_at;
  substitution_allowed := root.substitution_allowed;
  RETURN NEXT;
END;
$fn$;

CREATE FUNCTION clinical.f012_lock_cancel_target_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_subject uuid, p_session uuid, p_person uuid,
  p_jwt_exp bigint, p_totp bigint, p_facility uuid, p_root uuid, p_replay boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET shifaa.test_now = ''
  SET shifaa.f012_cancel_hint = '' SET shifaa.f012_cancel_encounter = '' SET shifaa.f012_cancel_patient = ''
AS $fn$
DECLARE
  root record;
  revision record;
  signed_at timestamptz;
  target jsonb;
BEGIN
  SELECT * INTO STRICT root FROM clinical.f012_retain_cancel_v1(p_deployment, p_epoch, p_instance,
    p_subject, p_session, p_person, p_jwt_exp, p_totp, p_facility, p_root, NOT p_replay);

  target := pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
    'id', root.root_id, 'patientId', root.patient_id, 'managedPatientId', root.managed_patient_id,
    'encounterId', root.encounter_id, 'version', root.version, 'status', root.status,
    'revisionId', root.revision_id, 'signedRevisionId', root.signed_revision_id
  ));
  IF p_replay THEN RETURN target; END IF;

  SELECT stored.prescription_version, stored.content_digest, stored.payload_contract_id, stored.payload_key_ref,
    stored.payload_nonce, stored.payload_ciphertext, stored.payload_auth_tag
  INTO revision FROM clinical.prescription_revisions stored
  WHERE (stored.prescription_id, stored.id) = (p_root, root.revision_id);
  IF NOT FOUND THEN RAISE EXCEPTION 'Current cancellation revision unavailable' USING ERRCODE = '55000'; END IF;

  IF root.signed_revision_id IS NOT NULL THEN
    SELECT signature.signed_at INTO signed_at FROM clinical.f012_prescription_signatures signature
      WHERE (signature.prescription_id, signature.signed_revision_id) = (p_root, root.signed_revision_id);
    IF NOT FOUND THEN RAISE EXCEPTION 'Current cancellation signature unavailable' USING ERRCODE = '55000'; END IF;
  END IF;

  RETURN target || pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
    'revisionVersion', revision.prescription_version, 'expiresAt', root.expires_at,
    'signedAt', signed_at, 'substitutionAllowed', root.substitution_allowed,
    'contentHash', pg_catalog.encode(revision.content_digest, 'hex'),
    'content', pg_catalog.jsonb_build_object('contractId', revision.payload_contract_id,
      'keyRef', revision.payload_key_ref, 'nonce', pg_catalog.encode(revision.payload_nonce, 'base64'),
      'ciphertext', pg_catalog.encode(revision.payload_ciphertext, 'base64'),
      'authTag', pg_catalog.encode(revision.payload_auth_tag, 'base64'))
  ));
END;
$fn$;

CREATE FUNCTION clinical.f012_authorize_cancel_replay_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_subject uuid, p_session uuid, p_person uuid,
  p_jwt_exp bigint, p_totp bigint, p_facility uuid, p_root uuid, p_expected_version integer, p_phase text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET shifaa.test_now = ''
  SET shifaa.f012_cancel_hint = '' SET shifaa.f012_cancel_encounter = '' SET shifaa.f012_cancel_patient = ''
AS $fn$
DECLARE
  root record;
  committed record;
BEGIN
  IF p_phase IS NULL OR p_phase NOT IN ('committing', 'replay') OR (p_phase = 'committing'
    AND (p_expected_version IS NULL OR p_expected_version < 1 OR p_expected_version >= 2147483647))
  THEN RAISE EXCEPTION 'Invalid cancellation receipt phase' USING ERRCODE = '22023'; END IF;
  SELECT * INTO STRICT root FROM clinical.f012_retain_cancel_v1(p_deployment, p_epoch, p_instance,
    p_subject, p_session, p_person, p_jwt_exp, p_totp, p_facility, p_root, false);

  SELECT cancellation.id, cancellation.receipt_id, cancellation.cancelled_version, cancellation.cancelled_at,
    cancellation.applied_xid INTO committed
  FROM clinical.f012_prescription_cancellations cancellation
  WHERE (cancellation.prescription_id, cancellation.patient_id, cancellation.facility_id,
         cancellation.actor_person_id, cancellation.deployment_id, cancellation.admission_epoch,
         cancellation.cancelled_version)
    = (p_root, root.patient_id, p_facility, p_person, p_deployment, p_epoch, root.version);
  IF NOT FOUND OR root.status <> 'cancelled' THEN
    RAISE EXCEPTION 'Current cancellation receipt authority required' USING ERRCODE = '42501';
  END IF;
  IF p_phase = 'committing' THEN
    IF committed.applied_xid <> pg_catalog.pg_current_xact_id()
      OR committed.cancelled_version <> p_expected_version + 1
    THEN RAISE EXCEPTION 'Current cancellation receipt authority required' USING ERRCODE = '42501'; END IF;
  -- The coordinator compares the incoming version as part of the request hash
  -- after proving receipt access. A legitimate changed-body retry gets 409.
  ELSIF clinical.f012_cancel_receipt_ready_v1(committed.receipt_id, p_root, committed.cancelled_version) IS NOT TRUE
  THEN RAISE EXCEPTION 'Current cancellation receipt authority required' USING ERRCODE = '42501'; END IF;

  RETURN pg_catalog.jsonb_build_object('cancellationId', committed.id, 'version', committed.cancelled_version,
    'cancelledAt', committed.cancelled_at);
END;
$fn$;

CREATE FUNCTION clinical.f012_apply_cancel_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_subject uuid, p_session uuid, p_person uuid,
  p_jwt_exp bigint, p_totp bigint, p_facility uuid, p_root uuid, p_expected_version integer,
  p_reason_contract_id text, p_reason_key_ref text, p_reason_nonce bytea, p_reason_ciphertext bytea,
  p_reason_auth_tag bytea, p_request_trace uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET shifaa.test_now = ''
  SET shifaa.f012_cancel_hint = '' SET shifaa.f012_cancel_encounter = '' SET shifaa.f012_cancel_patient = ''
  SET shifaa.f012_cancel_effect = ''
AS $fn$
DECLARE
  root record;
  reservation uuid;
  event record;
  review_case record;
  outbox_id uuid := pg_catalog.gen_random_uuid();
  next_version integer;
  action_at timestamptz;
BEGIN
  IF p_expected_version IS NULL OR p_expected_version < 1 OR p_expected_version >= 2147483647
    OR p_reason_contract_id IS DISTINCT FROM 'F012_PAYLOAD_AES_256_GCM_V1'
    OR NULLIF(pg_catalog.btrim(p_reason_key_ref), '') IS NULL
    OR pg_catalog.octet_length(p_reason_nonce) IS DISTINCT FROM 12
    OR COALESCE(pg_catalog.octet_length(p_reason_ciphertext), 0) = 0
    OR pg_catalog.octet_length(p_reason_auth_tag) IS DISTINCT FROM 16 OR p_request_trace IS NULL
  THEN RAISE EXCEPTION 'Invalid cancellation effect' USING ERRCODE = '22023'; END IF;
  PERFORM platform.f012_require_retained_admission_v1(p_deployment, p_epoch, true);
  SELECT receipt.id INTO reservation FROM platform.idempotency_records receipt
    WHERE receipt.state = 'processing' AND receipt.resource_id IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Current cancellation reservation required' USING ERRCODE = '42501'; END IF;

  SELECT * INTO STRICT root FROM clinical.f012_retain_cancel_v1(p_deployment, p_epoch, p_instance,
    p_subject, p_session, p_person, p_jwt_exp, p_totp, p_facility, p_root, true);
  IF root.version <> p_expected_version OR root.status NOT IN ('draft', 'safety_review', 'signature_pending', 'signed')
    OR pg_catalog.clock_timestamp() >= root.expires_at
  THEN RAISE EXCEPTION 'Current cancellation version required' USING ERRCODE = 'P0412'; END IF;

  -- US3 owns the durable obligation and its terminal transition. A live
  -- emergency case here cannot be cancelled without proving that transition.
  IF EXISTS (
    SELECT FROM clinical.override_requests request
      WHERE request.prescription_id = p_root AND request.state = 'live' AND request.pathway = 'emergency'
  ) THEN RAISE EXCEPTION 'Current cancellation obligation unavailable' USING ERRCODE = '55000'; END IF;

  next_version := root.version + 1;
  SELECT event_id, event_occurred_at INTO STRICT event FROM audit.append_event_v1(
    p_request_trace, p_request_trace::text, 'prescription.cancelled', 'clinical.prescription', 'success',
    p_actor_person_id => p_person, p_authentication_aal => 2::smallint, p_facility_id => p_facility,
    p_patient_id => root.managed_patient_id, p_purpose_code => 'care', p_resource_id => p_root,
    p_resource_version => next_version, p_user_agent_class => 'service'
  );

  -- Audit append can wait. Recheck native/current care and the expiry boundary
  -- against the locked pre-effect state before writing any domain row.
  SELECT * INTO STRICT root FROM clinical.f012_retain_cancel_v1(p_deployment, p_epoch, p_instance,
    p_subject, p_session, p_person, p_jwt_exp, p_totp, p_facility, p_root, true);
  action_at := pg_catalog.clock_timestamp();
  IF action_at >= root.expires_at THEN
    RAISE EXCEPTION 'Current cancellation version required' USING ERRCODE = 'P0412';
  END IF;
  PERFORM pg_catalog.set_config('shifaa.f012_cancel_effect', 'true', true);

  UPDATE clinical.prescriptions prescription SET status = 'cancelled', version = next_version, updated_at = action_at
  WHERE prescription.id = p_root AND prescription.version = p_expected_version AND prescription.status = root.status;
  IF NOT FOUND THEN RAISE EXCEPTION 'Current cancellation version required' USING ERRCODE = 'P0412'; END IF;

  -- Request terminality removes all further reliance, claims and decisions.
  -- Lanes, assignments and decisions remain historical at their original values.
  FOR review_case IN
    UPDATE clinical.override_requests request
      SET state = 'cancelled', version = request.version + 1, updated_at = action_at
    WHERE request.prescription_id = p_root AND request.pathway = 'normal' AND request.state = 'live'
    RETURNING request.id, request.version
  LOOP
    INSERT INTO platform.outbox_events(id, aggregate_type, aggregate_id, aggregate_version, event_type, payload)
    VALUES (pg_catalog.gen_random_uuid(), 'clinical.override_requests', review_case.id, review_case.version,
      'clinical.prescription_review.changed.v1', '{}'::jsonb);
  END LOOP;

  -- The T032 invoker sees the terminal request and its existing lane only
  -- inside this effect. The cancellation receipt obligation stays deferred.
  SET CONSTRAINTS clinical.f012_review_commit IMMEDIATE;
  SET CONSTRAINTS clinical.f012_review_commit DEFERRED;

  INSERT INTO platform.outbox_events(id, aggregate_type, aggregate_id, aggregate_version, event_type, payload)
  VALUES (outbox_id, 'clinical.prescription', p_root, next_version, 'clinical.prescription.changed.v1', '{}'::jsonb);
  INSERT INTO clinical.f012_prescription_cancellations(
    id, prescription_id, patient_id, facility_id, deployment_id, admission_epoch, actor_person_id, actor_user_id,
    prior_status, cancelled_version, cancelled_at, audit_at, receipt_id, outbox_id,
    reason_contract_id, reason_key_ref, reason_nonce, reason_ciphertext, reason_auth_tag
  ) VALUES (
    event.event_id, p_root, root.patient_id, p_facility, p_deployment, p_epoch, p_person, p_subject,
    root.status, next_version, action_at, event.event_occurred_at, reservation, outbox_id,
    p_reason_contract_id, p_reason_key_ref, p_reason_nonce, p_reason_ciphertext, p_reason_auth_tag
  );

  RETURN pg_catalog.jsonb_build_object('cancellationId', event.event_id, 'version', next_version,
    'cancelledAt', action_at);
END;
$fn$;

REVOKE ALL ON FUNCTION clinical.f012_cancel_context_v1(),
  clinical.f012_cancel_receipt_scope_v1(uuid, text, text, text, text, text, timestamptz),
  clinical.f012_cancel_receipt_ready_v1(uuid, uuid, integer),
  clinical.f012_cancel_require_commit_v1(),
  clinical.f012_retain_cancel_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, boolean),
  clinical.f012_resolve_cancel_scope_v1(uuid, uuid),
  clinical.f012_lock_cancel_target_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, boolean),
  clinical.f012_apply_cancel_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, integer,
    text, text, bytea, bytea, bytea, uuid),
  clinical.f012_authorize_cancel_replay_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, integer, text)
  FROM PUBLIC, anon, authenticated, service_role, shifaa_worker, shifaa_api;

GRANT CREATE ON SCHEMA clinical TO shifaa_f012_cancel_executor;
ALTER FUNCTION clinical.f012_cancel_context_v1() OWNER TO shifaa_f012_cancel_executor;
ALTER FUNCTION clinical.f012_cancel_receipt_scope_v1(uuid, text, text, text, text, text, timestamptz)
  OWNER TO shifaa_f012_cancel_executor;
ALTER FUNCTION clinical.f012_cancel_receipt_ready_v1(uuid, uuid, integer) OWNER TO shifaa_f012_cancel_executor;
ALTER FUNCTION clinical.f012_cancel_require_commit_v1() OWNER TO shifaa_f012_cancel_executor;
ALTER FUNCTION clinical.f012_retain_cancel_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, boolean)
  OWNER TO shifaa_f012_cancel_executor;
ALTER FUNCTION clinical.f012_resolve_cancel_scope_v1(uuid, uuid) OWNER TO shifaa_f012_cancel_executor;
ALTER FUNCTION clinical.f012_lock_cancel_target_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, boolean)
  OWNER TO shifaa_f012_cancel_executor;
ALTER FUNCTION clinical.f012_apply_cancel_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, integer,
  text, text, bytea, bytea, bytea, uuid) OWNER TO shifaa_f012_cancel_executor;
ALTER FUNCTION clinical.f012_authorize_cancel_replay_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid,
  integer, text) OWNER TO shifaa_f012_cancel_executor;
REVOKE CREATE ON SCHEMA clinical FROM shifaa_f012_cancel_executor;

GRANT EXECUTE ON FUNCTION clinical.f012_resolve_cancel_scope_v1(uuid, uuid),
  clinical.f012_lock_cancel_target_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, boolean),
  clinical.f012_apply_cancel_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, integer,
    text, text, bytea, bytea, bytea, uuid),
  clinical.f012_authorize_cancel_replay_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, integer, text)
  TO shifaa_api;
COMMIT;
