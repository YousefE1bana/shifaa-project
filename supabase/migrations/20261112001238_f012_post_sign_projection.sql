-- F012 T057: post-sign projection metadata (C2 / VP-2/0.2.0).
-- Forward-only after T055. No policy or authority rows are provisioned.
-- Stock API composition remains closed without separate synthetic admission.
BEGIN;
SET LOCAL check_function_bodies = on;

-- A narrowly scoped execution identity; never an API membership or an
-- existing clinical writer. No authority/grant provisioning in this lane.
CREATE ROLE shifaa_f012_post_projection_executor NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB
  NOCREATEROLE NOREPLICATION NOBYPASSRLS;

GRANT USAGE ON SCHEMA clinical, platform, identity, audit TO shifaa_f012_post_projection_executor;
GRANT EXECUTE ON FUNCTION
  platform.context_case_id(), platform.context_person_id(), platform.context_action(),
  platform.context_role(), platform.context_purposes(), platform.context_aal(),
  platform.f012_require_retained_admission_v1(uuid, uuid, boolean),
  platform.f012_retain_native_authority_v1(uuid, uuid, uuid, uuid, uuid, uuid, integer, bigint, bigint,
    text, text, uuid, text, uuid),
  clinical.feature_010_current_encounter_clinician_v1(uuid, boolean),
  clinical.f012_read_generation_v1(uuid, uuid, text, text, text, boolean),
  clinical.f012_advance_generation_v1(uuid, uuid, text, text, text, bigint),
  clinical.f012_projection_current_v1(clinical.f012_projection_events),
  clinical.f012_projection_receipt_v1(clinical.f012_projection_events, boolean),
  clinical.f012_projection_target_v1(uuid, uuid, integer, text, uuid, uuid),
  audit.append_event_v1(uuid, text, text, text, text, uuid, uuid, smallint, uuid, uuid, text, uuid,
    integer, text, inet, text)
  TO shifaa_f012_post_projection_executor;

-- The scope bit is installed only inside the named fixed-path entry points.
-- It confers nothing on the API session itself or any other DB role.
CREATE FUNCTION clinical.f012_post_projection_scope_v1() RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $fn$
  SELECT session_user = 'shifaa_api' AND current_user = 'shifaa_f012_post_projection_executor'
    AND pg_catalog.current_setting('shifaa.f012_post_projection_bound', true) = 'true'
    AND platform.context_action() = 'updatePrescription' AND platform.context_role() = 'CLN'
    AND platform.context_purposes() = ARRAY['care']::text[] AND platform.context_aal() = 2;
$fn$;

GRANT SELECT (id, patient_id, facility_id, encounter_id, prescriber_person_id, prescriber_user_id,
  status, version, current_revision_id, signed_revision_id, expires_at), UPDATE (id)
  ON clinical.prescriptions TO shifaa_f012_post_projection_executor;
CREATE POLICY f012_post_projection_root ON clinical.prescriptions
  FOR SELECT TO shifaa_f012_post_projection_executor USING (
    clinical.f012_post_projection_scope_v1() AND id = platform.context_case_id()
    AND prescriber_person_id = platform.context_person_id()
    AND prescriber_user_id::text = pg_catalog.current_setting('shifaa.principal', true)
    AND facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true)
    AND encounter_id::text = pg_catalog.current_setting('shifaa.f012_post_projection_encounter', true)
    AND patient_id::text = pg_catalog.current_setting('shifaa.f012_post_projection_subject', true)
    AND clinical.feature_010_current_encounter_clinician_v1(encounter_id, false)
  );
CREATE POLICY f012_post_projection_lock_root ON clinical.prescriptions
  FOR UPDATE TO shifaa_f012_post_projection_executor USING (
    clinical.f012_post_projection_scope_v1() AND id = platform.context_case_id()
    AND prescriber_person_id = platform.context_person_id()
    AND prescriber_user_id::text = pg_catalog.current_setting('shifaa.principal', true)
    AND facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true)
    AND clinical.feature_010_current_encounter_clinician_v1(encounter_id, false)
  ) WITH CHECK (false);

GRANT SELECT (id, patient_person_id, facility_id), UPDATE (id) ON clinical.encounters
  TO shifaa_f012_post_projection_executor;
CREATE POLICY f012_post_projection_encounter ON clinical.encounters
  FOR SELECT TO shifaa_f012_post_projection_executor USING (
    clinical.f012_post_projection_scope_v1()
    AND id::text = pg_catalog.current_setting('shifaa.f012_post_projection_encounter', true)
    AND patient_person_id::text = pg_catalog.current_setting('shifaa.f012_post_projection_subject', true)
    AND facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true)
    AND clinical.feature_010_current_encounter_clinician_v1(id, false)
  );
CREATE POLICY f012_post_projection_lock_encounter ON clinical.encounters
  FOR UPDATE TO shifaa_f012_post_projection_executor USING (
    clinical.f012_post_projection_scope_v1()
    AND id::text = pg_catalog.current_setting('shifaa.f012_post_projection_encounter', true)
    AND facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true)
  ) WITH CHECK (false);

GRANT SELECT (id, person_id, record_status), UPDATE (id) ON identity.patients
  TO shifaa_f012_post_projection_executor;
CREATE POLICY f012_post_projection_patient ON identity.patients
  FOR SELECT TO shifaa_f012_post_projection_executor USING (
    clinical.f012_post_projection_scope_v1()
    AND id::text = pg_catalog.current_setting('shifaa.f012_post_projection_patient', true)
    AND person_id::text = pg_catalog.current_setting('shifaa.f012_post_projection_subject', true)
    AND record_status = 'active'
  );
CREATE POLICY f012_post_projection_lock_patient ON identity.patients
  FOR UPDATE TO shifaa_f012_post_projection_executor USING (
    clinical.f012_post_projection_scope_v1()
    AND id::text = pg_catalog.current_setting('shifaa.f012_post_projection_patient', true)
  ) WITH CHECK (false);

GRANT SELECT (id, user_id, profile_status), UPDATE (id) ON identity.people
  TO shifaa_f012_post_projection_executor;
CREATE POLICY f012_post_projection_people ON identity.people
  FOR SELECT TO shifaa_f012_post_projection_executor USING (
    clinical.f012_post_projection_scope_v1() AND profile_status = 'active'
    AND ((id = platform.context_person_id() AND user_id::text = pg_catalog.current_setting('shifaa.principal', true))
      OR id::text = pg_catalog.current_setting('shifaa.f012_post_projection_subject', true))
  );
CREATE POLICY f012_post_projection_lock_people ON identity.people
  FOR UPDATE TO shifaa_f012_post_projection_executor USING (
    clinical.f012_post_projection_scope_v1() AND (id = platform.context_person_id()
      OR id::text = pg_catalog.current_setting('shifaa.f012_post_projection_subject', true))
  ) WITH CHECK (false);

GRANT SELECT (subject_person_id, bound_native_session_id, restriction_scope, status)
  ON identity.continuity_cases TO shifaa_f012_post_projection_executor;
CREATE POLICY f012_post_projection_recovery ON identity.continuity_cases
  FOR SELECT TO shifaa_f012_post_projection_executor USING (
    clinical.f012_post_projection_scope_v1() AND subject_person_id = platform.context_person_id()
    AND restriction_scope = 'mfa_enrollment_only'
    AND ((status = 'proof_required' AND bound_native_session_id IS NULL)
      OR (status IN ('restricted_enrollment','expired')
        AND bound_native_session_id::text = pg_catalog.current_setting('shifaa.session_id', true)))
  );

GRANT SELECT (id, deployment_id, prescription_id, signed_revision_id, patient_id, facility_id,
  signer_person_id, signer_user_id, signed_at, statement_generation) ON clinical.f012_prescription_signatures
  TO shifaa_f012_post_projection_executor;
CREATE POLICY f012_post_projection_signature ON clinical.f012_prescription_signatures
  FOR SELECT TO shifaa_f012_post_projection_executor USING (
    clinical.f012_post_projection_scope_v1() AND prescription_id = platform.context_case_id()
    AND deployment_id::text = pg_catalog.current_setting('shifaa.f012_post_projection_deployment', true)
    AND patient_id::text = pg_catalog.current_setting('shifaa.f012_post_projection_subject', true)
    AND facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true)
    AND signer_person_id = platform.context_person_id()
    AND signer_user_id::text = pg_catalog.current_setting('shifaa.principal', true)
  );

GRANT SELECT (signature_id, prescription_id, receipt_id, applied_xid, signed_version, eligible_until)
  ON clinical.f012_signing_commits TO shifaa_f012_post_projection_executor;
CREATE POLICY f012_post_projection_sign_commit ON clinical.f012_signing_commits
  FOR SELECT TO shifaa_f012_post_projection_executor USING (
    clinical.f012_post_projection_scope_v1() AND prescription_id = platform.context_case_id()
    AND EXISTS (SELECT FROM clinical.f012_prescription_signatures s WHERE s.id = signature_id)
  );

GRANT SELECT (prescription_revision_id, item_id) ON clinical.prescription_items
  TO shifaa_f012_post_projection_executor;
CREATE POLICY f012_post_projection_items ON clinical.prescription_items
  FOR SELECT TO shifaa_f012_post_projection_executor USING (
    clinical.f012_post_projection_scope_v1()
    AND EXISTS (SELECT FROM clinical.f012_prescription_signatures s
      WHERE s.signed_revision_id = prescription_revision_id)
  );

GRANT SELECT (id, deployment_id, patient_id, prescription_id, signed_revision_id, signed_item_id,
  source_id, medication_status), UPDATE (id) ON clinical.medication_statements
  TO shifaa_f012_post_projection_executor;
CREATE POLICY f012_post_projection_statements ON clinical.medication_statements
  FOR SELECT TO shifaa_f012_post_projection_executor USING (
    clinical.f012_post_projection_scope_v1() AND prescription_id = platform.context_case_id()
    AND (deployment_id, prescription_id, signed_revision_id, patient_id) IN (
      SELECT s.deployment_id, s.prescription_id, s.signed_revision_id, s.patient_id
      FROM clinical.f012_prescription_signatures s)
  );
CREATE POLICY f012_post_projection_lock_statements ON clinical.medication_statements
  FOR UPDATE TO shifaa_f012_post_projection_executor USING (
    clinical.f012_post_projection_scope_v1() AND prescription_id = platform.context_case_id()
    AND (deployment_id, prescription_id, signed_revision_id, patient_id) IN (
      SELECT s.deployment_id, s.prescription_id, s.signed_revision_id, s.patient_id
      FROM clinical.f012_prescription_signatures s)
  ) WITH CHECK (false);

GRANT SELECT (id, deployment_id, prescription_id, signed_revision_id, patient_id, version, updated_at),
  UPDATE (version, updated_at) ON clinical.projection_controls TO shifaa_f012_post_projection_executor;
CREATE POLICY f012_post_projection_control_read ON clinical.projection_controls
  FOR SELECT TO shifaa_f012_post_projection_executor USING (
    clinical.f012_post_projection_scope_v1() AND prescription_id = platform.context_case_id()
    AND (deployment_id, prescription_id, signed_revision_id, patient_id) IN (
      SELECT s.deployment_id, s.prescription_id, s.signed_revision_id, s.patient_id
      FROM clinical.f012_prescription_signatures s)
  );
CREATE POLICY f012_post_projection_control_step ON clinical.projection_controls
  FOR UPDATE TO shifaa_f012_post_projection_executor USING (
    clinical.f012_post_projection_scope_v1() AND prescription_id = platform.context_case_id()
    AND (deployment_id, prescription_id, signed_revision_id, patient_id) IN (
      SELECT s.deployment_id, s.prescription_id, s.signed_revision_id, s.patient_id
      FROM clinical.f012_prescription_signatures s)
  ) WITH CHECK (
    clinical.f012_post_projection_scope_v1() AND prescription_id = platform.context_case_id()
  ); -- Existing T055 restrictive event/XID CAS and immutable identity still apply.

GRANT SELECT (deployment_id, admission_epoch, policy_version, policy_revision, valid_from, valid_until, revoked_at)
  ON clinical.f012_projection_policies TO shifaa_f012_post_projection_executor;
CREATE POLICY f012_post_projection_policy ON clinical.f012_projection_policies
  FOR SELECT TO shifaa_f012_post_projection_executor USING (
    clinical.f012_post_projection_scope_v1()
    AND deployment_id::text = pg_catalog.current_setting('shifaa.f012_post_projection_deployment', true)
    AND admission_epoch::text = pg_catalog.current_setting('shifaa.f012_post_projection_epoch', true)
  );
GRANT SELECT (id, grant_revision, deployment_id, admission_epoch, policy_version, policy_revision,
  prescription_id, source_revision_id, patient_id, facility_id, prescriber_person_id, prescriber_user_id,
  target_kind, source_item_id, audience, permission, valid_from, valid_until, revoked_at)
  ON clinical.f012_projection_grants TO shifaa_f012_post_projection_executor;
CREATE POLICY f012_post_projection_grant ON clinical.f012_projection_grants
  FOR SELECT TO shifaa_f012_post_projection_executor USING (
    clinical.f012_post_projection_scope_v1() AND prescription_id = platform.context_case_id()
    AND prescriber_person_id = platform.context_person_id()
    AND prescriber_user_id::text = pg_catalog.current_setting('shifaa.principal', true)
    AND audience = 'subject'
    AND (deployment_id, prescription_id, source_revision_id, patient_id, facility_id) IN (
      SELECT s.deployment_id, s.prescription_id, s.signed_revision_id, s.patient_id, s.facility_id
      FROM clinical.f012_prescription_signatures s)
  );

-- Event row type is consumed by the existing invoker T055 guard. Explicit
-- columns do not silently give this executor a future field.
GRANT SELECT (id, control_id, deployment_id, admission_epoch, policy_version, policy_revision, audience,
  prescription_id, prescription_version, signed_revision_id, patient_id, facility_id, sign_commit_id,
  actor_person_id, actor_user_id, operation, action, confirmed, prescription_selected, statement_refs,
  release_refs, reason_category, prior_version, resulting_version, policy_generation, statement_generation,
  subject_generation, request_digest, receipt_id, audit_event_id, audit_at, outbox_id, issued_at, applied_xid)
  ON clinical.f012_projection_events TO shifaa_f012_post_projection_executor;
GRANT SELECT (id, event_id, control_id, prescription_id, signed_revision_id, patient_id, audience,
  target_kind, target_id, grant_id, grant_revision)
  ON clinical.f012_projection_releases TO shifaa_f012_post_projection_executor;
GRANT SELECT (event_id, control_id, prescription_id, signed_revision_id, patient_id, release_id,
  grant_id, grant_revision) ON clinical.f012_projection_withdrawals TO shifaa_f012_post_projection_executor;
GRANT INSERT (id, control_id, deployment_id, admission_epoch, policy_version, policy_revision, audience,
  prescription_id, prescription_version, signed_revision_id, patient_id, facility_id, sign_commit_id,
  actor_person_id, actor_user_id, operation, action, confirmed, prescription_selected, statement_refs,
  release_refs, reason_category, prior_version, resulting_version, policy_generation, statement_generation,
  subject_generation, request_digest, receipt_id, audit_event_id, audit_at, outbox_id)
  ON clinical.f012_projection_events TO shifaa_f012_post_projection_executor;
GRANT INSERT (id, event_id, control_id, prescription_id, signed_revision_id, patient_id, audience,
  target_kind, target_id, grant_id, grant_revision) ON clinical.f012_projection_releases
  TO shifaa_f012_post_projection_executor;
GRANT INSERT (event_id, control_id, prescription_id, signed_revision_id, patient_id,
  release_id, grant_id, grant_revision) ON clinical.f012_projection_withdrawals
  TO shifaa_f012_post_projection_executor;

CREATE POLICY f012_post_projection_event_history ON clinical.f012_projection_events
  FOR SELECT TO shifaa_f012_post_projection_executor USING (
    clinical.f012_post_projection_scope_v1() AND prescription_id = platform.context_case_id()
    AND deployment_id::text = pg_catalog.current_setting('shifaa.f012_post_projection_deployment', true)
    AND patient_id::text = pg_catalog.current_setting('shifaa.f012_post_projection_subject', true)
    AND facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true)
    AND actor_person_id = platform.context_person_id()
    AND actor_user_id::text = pg_catalog.current_setting('shifaa.principal', true)
  );
CREATE POLICY f012_post_projection_release_history ON clinical.f012_projection_releases
  FOR SELECT TO shifaa_f012_post_projection_executor USING (
    clinical.f012_post_projection_scope_v1() AND prescription_id = platform.context_case_id()
    AND EXISTS (SELECT FROM clinical.f012_projection_events e WHERE e.id = event_id)
  );
CREATE POLICY f012_post_projection_withdraw_history ON clinical.f012_projection_withdrawals
  FOR SELECT TO shifaa_f012_post_projection_executor USING (
    clinical.f012_post_projection_scope_v1() AND prescription_id = platform.context_case_id()
    AND EXISTS (SELECT FROM clinical.f012_projection_events e WHERE e.id = event_id)
  );
CREATE POLICY f012_post_projection_append_event ON clinical.f012_projection_events
  FOR INSERT TO shifaa_f012_post_projection_executor WITH CHECK (
    clinical.f012_post_projection_scope_v1() AND operation = 'updatePrescription'
    AND id::text = pg_catalog.current_setting('shifaa.f012_post_projection_event', true)
    AND prescription_id = platform.context_case_id()
    AND receipt_id::text = pg_catalog.current_setting('shifaa.f012_reservation_id', true)
  );
CREATE POLICY f012_post_projection_append_release ON clinical.f012_projection_releases
  FOR INSERT TO shifaa_f012_post_projection_executor WITH CHECK (
    clinical.f012_post_projection_scope_v1() AND prescription_id = platform.context_case_id()
    AND event_id::text = pg_catalog.current_setting('shifaa.f012_post_projection_event', true)
  );
CREATE POLICY f012_post_projection_append_withdrawal ON clinical.f012_projection_withdrawals
  FOR INSERT TO shifaa_f012_post_projection_executor WITH CHECK (
    clinical.f012_post_projection_scope_v1() AND prescription_id = platform.context_case_id()
    AND event_id::text = pg_catalog.current_setting('shifaa.f012_post_projection_event', true)
  );

-- A top-level transaction witness, neither an API-supplied claim nor a
-- setting. No committed witness is allowed; replay appends no domain effects.
-- There is no foreign key here which would acquire other ranks on insert.
CREATE TABLE clinical.f012_post_projection_witnesses (
  tx_id xid8 PRIMARY KEY,
  deployment_id uuid NOT NULL,
  admission_epoch uuid NOT NULL,
  instance_id uuid NOT NULL,
  actor_person_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  actor_session_id uuid NOT NULL,
  facility_id uuid NOT NULL,
  prescription_id uuid NOT NULL,
  encounter_id uuid NOT NULL,
  subject_person_id uuid NOT NULL,
  managed_patient_id uuid NOT NULL,
  receipt_id uuid NOT NULL,
  key_hash text NOT NULL CHECK (key_hash ~ '^[a-f0-9]{64}$'),
  request_digest text NOT NULL CHECK (request_digest ~ '^[a-f0-9]{64}$'),
  phase text NOT NULL CHECK (phase IN ('reserved','locked','applied','replay_authorized')),
  receipt_state text CHECK (receipt_state IN ('processing','completed')),
  control_id uuid,
  signed_revision_id uuid,
  clinical_version integer,
  prior_control_version integer,
  statement_generation bigint,
  policy_generation bigint,
  subject_generation bigint,
  event_id uuid,
  CHECK (CASE phase WHEN 'reserved' THEN
    control_id IS NULL AND signed_revision_id IS NULL AND clinical_version IS NULL
      AND prior_control_version IS NULL AND statement_generation IS NULL AND policy_generation IS NULL
      AND subject_generation IS NULL AND event_id IS NULL
    ELSE receipt_state IS NOT NULL AND control_id IS NOT NULL AND signed_revision_id IS NOT NULL
      AND clinical_version > 0 AND clinical_version IS NOT NULL
      AND prior_control_version > 0 AND prior_control_version IS NOT NULL
      AND statement_generation > 0 AND statement_generation IS NOT NULL
      AND policy_generation > 0 AND policy_generation IS NOT NULL
      AND subject_generation > 0 AND subject_generation IS NOT NULL
      AND ((phase = 'applied' AND receipt_state = 'processing' AND event_id IS NOT NULL)
        OR (phase = 'replay_authorized' AND receipt_state = 'completed' AND event_id IS NULL)
        OR (phase = 'locked' AND event_id IS NULL))
  END)
);
ALTER TABLE clinical.f012_post_projection_witnesses ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical.f012_post_projection_witnesses FORCE ROW LEVEL SECURITY;
REVOKE ALL ON clinical.f012_post_projection_witnesses
  FROM PUBLIC, anon, authenticated, service_role, shifaa_worker, shifaa_api;
GRANT SELECT (tx_id, deployment_id, admission_epoch, instance_id, actor_person_id, actor_user_id,
  actor_session_id, facility_id, prescription_id, encounter_id, subject_person_id, managed_patient_id,
  receipt_id, key_hash, request_digest, phase, receipt_state, control_id, signed_revision_id,
  clinical_version, prior_control_version, statement_generation, policy_generation, subject_generation, event_id),
  INSERT (tx_id, deployment_id, admission_epoch, instance_id, actor_person_id, actor_user_id,
    actor_session_id, facility_id, prescription_id, encounter_id, subject_person_id, managed_patient_id,
    receipt_id, key_hash, request_digest, phase),
  UPDATE (phase, receipt_state, control_id, signed_revision_id, clinical_version, prior_control_version,
    statement_generation, policy_generation, subject_generation, event_id), DELETE
  ON clinical.f012_post_projection_witnesses TO shifaa_f012_post_projection_executor;
CREATE POLICY f012_post_projection_private_transaction ON clinical.f012_post_projection_witnesses
  TO shifaa_f012_post_projection_executor
  USING (session_user = 'shifaa_api' AND tx_id = pg_catalog.pg_current_xact_id_if_assigned())
  WITH CHECK (session_user = 'shifaa_api' AND tx_id = pg_catalog.pg_current_xact_id_if_assigned());

CREATE FUNCTION clinical.f012_post_projection_no_committed_witness_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  IF session_user IS DISTINCT FROM 'shifaa_api'
    OR NEW.tx_id IS DISTINCT FROM pg_catalog.pg_current_xact_id_if_assigned()
    OR EXISTS (SELECT FROM clinical.f012_post_projection_witnesses w WHERE w.tx_id = NEW.tx_id)
  THEN RAISE EXCEPTION 'Projection transaction incomplete' USING ERRCODE = '55000'; END IF;
  RETURN NULL;
END
$fn$;
CREATE CONSTRAINT TRIGGER f012_post_projection_witness_must_finish
  AFTER INSERT ON clinical.f012_post_projection_witnesses DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION clinical.f012_post_projection_no_committed_witness_v1();

-- Narrow existence only for the three clocks of this bound transaction.
-- No generation column is exposed here; the existing A-DB helper retains
-- the exact rows and keeps its own 42501 behavior for denied access.
GRANT SELECT (deployment_id, admission_epoch, producer_key, scope_key, contract_version)
  ON clinical.safety_source_generations TO shifaa_f012_post_projection_executor;
CREATE POLICY f012_post_projection_exact_required_generations ON clinical.safety_source_generations
  FOR SELECT TO shifaa_f012_post_projection_executor USING (
    clinical.f012_post_projection_scope_v1() AND contract_version = '1' AND EXISTS (
      SELECT FROM clinical.f012_post_projection_witnesses witness
      WHERE witness.phase = 'reserved' AND witness.receipt_state IS NOT NULL
        AND witness.receipt_id::text = pg_catalog.current_setting('shifaa.f012_reservation_id', true)
        AND witness.prescription_id = platform.context_case_id()
        AND witness.actor_person_id = platform.context_person_id()
        AND witness.actor_user_id::text = pg_catalog.current_setting('shifaa.principal', true)
        AND witness.actor_session_id::text = pg_catalog.current_setting('shifaa.session_id', true)
        AND (witness.deployment_id, witness.admission_epoch)
          = (safety_source_generations.deployment_id, safety_source_generations.admission_epoch)
        AND (
          (safety_source_generations.producer_key = 'f012_projection_policy'
            AND safety_source_generations.scope_key = 'deployment')
          OR (safety_source_generations.producer_key IN ('f012_prescribed_statements', 'f012_subject_projection')
            AND safety_source_generations.scope_key = witness.subject_person_id::text)
        )
    )
  );

-- Rank 1 uses the already acquired T017 reservation and independently
-- locks the same exact row. Scope is derived from the database witness plus
-- T017's existing full actor/route/key/request binding, not from a GUC.
GRANT SELECT (id, principal_type, principal_hash, method, route_template, key_hash, request_hash, state,
  resource_type, resource_id, response_status, response_body, expires_at, xmin), UPDATE (id)
  ON platform.idempotency_records TO shifaa_f012_post_projection_executor;
CREATE POLICY f012_post_projection_exact_reservation ON platform.idempotency_records
  FOR SELECT TO shifaa_f012_post_projection_executor USING (
    method = 'PATCH' AND route_template = '/v1/prescriptions/{prescriptionId}'
    AND principal_type = 'sha256-v1' AND resource_type = 'f012-canonical-receipt'
    AND expires_at = 'infinity'::timestamptz
    AND EXISTS (
      SELECT FROM clinical.f012_post_projection_witnesses w
      WHERE (w.receipt_id, w.key_hash, w.request_digest) =
        (idempotency_records.id, idempotency_records.key_hash, idempotency_records.request_hash)
        AND idempotency_records.principal_hash = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
          'shifaa:idempotency:principal:v1:36:' || w.actor_person_id::text, 'UTF8')), 'hex')
    )
  );
CREATE POLICY f012_post_projection_retain_reservation ON platform.idempotency_records
  FOR UPDATE TO shifaa_f012_post_projection_executor USING (
    EXISTS (SELECT FROM clinical.f012_post_projection_witnesses w
      WHERE w.phase = 'reserved' AND (w.receipt_id, w.key_hash, w.request_digest) =
        (idempotency_records.id, idempotency_records.key_hash, idempotency_records.request_hash))
  ) WITH CHECK (false);
CREATE POLICY f012_post_projection_reservation_lock_only ON platform.idempotency_records
  AS RESTRICTIVE FOR UPDATE TO shifaa_f012_post_projection_executor USING (true) WITH CHECK (false);

CREATE FUNCTION clinical.f012_witness_post_projection_reservation_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_account uuid, p_session uuid, p_actor uuid,
  p_exp bigint, p_totp bigint, p_facility uuid, p_root uuid, p_origin uuid, p_subject uuid, p_patient uuid,
  p_receipt uuid, p_key_hash text, p_digest text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  witness_xid xid8 := pg_catalog.pg_current_xact_id();
  prior_state text;
BEGIN
  IF session_user IS DISTINCT FROM 'shifaa_api' OR current_user IS DISTINCT FROM 'shifaa_f012_post_projection_executor'
    OR p_deployment IS NULL OR p_epoch IS NULL OR p_instance IS NULL OR p_account IS NULL
    OR p_session IS NULL OR p_actor IS NULL OR p_facility IS NULL OR p_root IS NULL OR p_origin IS NULL
    OR p_subject IS NULL OR p_patient IS NULL OR p_receipt IS NULL OR p_exp IS NULL OR p_totp IS NULL
    OR (p_key_hash ~ '^[a-f0-9]{64}$' AND p_digest ~ '^[a-f0-9]{64}$') IS NOT TRUE
  THEN RAISE EXCEPTION 'Current projection reservation required' USING ERRCODE = '42501'; END IF;
  PERFORM platform.f012_require_retained_admission_v1(p_deployment, p_epoch, true);

  INSERT INTO clinical.f012_post_projection_witnesses (
    tx_id, deployment_id, admission_epoch, instance_id, actor_person_id, actor_user_id, actor_session_id,
    facility_id, prescription_id, encounter_id, subject_person_id, managed_patient_id, receipt_id,
    key_hash, request_digest, phase
  ) VALUES (witness_xid, p_deployment, p_epoch, p_instance, p_actor, p_account, p_session, p_facility,
    p_root, p_origin, p_subject, p_patient, p_receipt, p_key_hash, p_digest, 'reserved');
  SELECT r.state INTO prior_state FROM platform.idempotency_records r
  WHERE r.id = p_receipt AND (
    (r.state = 'processing' AND r.resource_id IS NULL AND r.response_body IS NULL
      AND r.xmin = witness_xid::xid)
    OR (r.state = 'completed' AND r.resource_id = p_root AND r.response_status BETWEEN 200 AND 299
      AND r.response_body IS NOT NULL)
  ) FOR UPDATE OF r;
  IF NOT FOUND THEN RAISE EXCEPTION 'Current projection reservation required' USING ERRCODE = '42501'; END IF;
  UPDATE clinical.f012_post_projection_witnesses
    SET receipt_state = prior_state WHERE tx_id = witness_xid;
  RETURN true;
END
$fn$;

GRANT SELECT (id, occurred_at, resource_type, resource_id, resource_version, actor_person_id,
  actor_user_id, facility_id, patient_id, purpose_code, authentication_aal, outcome, action_code, xmin)
  ON audit.events TO shifaa_f012_post_projection_executor;
CREATE POLICY f012_post_projection_audit ON audit.events
  FOR SELECT TO shifaa_f012_post_projection_executor USING (
    clinical.f012_post_projection_scope_v1() AND actor_person_id = platform.context_person_id()
    AND actor_user_id::text = pg_catalog.current_setting('shifaa.principal', true)
    AND resource_type = 'clinical.projection_control'
    AND resource_id::text = pg_catalog.current_setting('shifaa.f012_post_projection_control', true)
    AND action_code IN ('prescription.patient_projection.release','prescription.patient_projection.withdraw')
  );

GRANT SELECT (id, aggregate_type, aggregate_id, aggregate_version, event_type, payload, state, xmin),
  INSERT (id, aggregate_type, aggregate_id, aggregate_version, event_type, payload)
  ON platform.outbox_events TO shifaa_f012_post_projection_executor;
CREATE POLICY f012_post_projection_outbox_read ON platform.outbox_events
  FOR SELECT TO shifaa_f012_post_projection_executor USING (
    clinical.f012_post_projection_scope_v1() AND event_type = 'clinical.projection_control.changed.v1'
    AND id::text = pg_catalog.current_setting('shifaa.f012_post_projection_outbox', true)
    AND aggregate_id::text = pg_catalog.current_setting('shifaa.f012_post_projection_control', true)
  );
CREATE POLICY f012_post_projection_outbox_insert ON platform.outbox_events
  FOR INSERT TO shifaa_f012_post_projection_executor WITH CHECK (
    clinical.f012_post_projection_scope_v1() AND event_type = 'clinical.projection_control.changed.v1'
    AND aggregate_type = 'clinical.projection_control' AND payload = '{}'::jsonb
    AND id::text = pg_catalog.current_setting('shifaa.f012_post_projection_outbox', true)
    AND aggregate_id::text = pg_catalog.current_setting('shifaa.f012_post_projection_control', true)
    AND aggregate_version::text = pg_catalog.current_setting('shifaa.f012_post_projection_next', true)
  );
-- Exact exception for this executor to T055's PUBLIC restrictive policy.
-- Use only built-ins here so unrelated outbox paths need no new function grants.
-- The previous denial remains identical for all other principals.
ALTER POLICY f012_projection_no_direct_outbox ON platform.outbox_events WITH CHECK (
  event_type <> 'clinical.projection_control.changed.v1'
  OR (current_user = 'shifaa_f012_post_projection_executor' AND session_user = 'shifaa_api'
    AND pg_catalog.current_setting('shifaa.f012_post_projection_bound', true) = 'true'
    AND aggregate_type = 'clinical.projection_control' AND payload = '{}'::jsonb
    AND id::text = pg_catalog.current_setting('shifaa.f012_post_projection_outbox', true)
    AND aggregate_id::text = pg_catalog.current_setting('shifaa.f012_post_projection_control', true)
    AND aggregate_version::text = pg_catalog.current_setting('shifaa.f012_post_projection_next', true))
);

-- Internal rank-two bind. At higher phases it only rechecks the same
-- native user/session already proven by the witness; it cannot select another.
CREATE FUNCTION clinical.f012_bind_post_sign_projection_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_account uuid, p_session uuid, p_actor uuid,
  p_exp bigint, p_totp bigint, p_facility uuid, p_root uuid, p_origin uuid, p_subject uuid, p_patient uuid,
  p_phases text[]
) RETURNS clinical.f012_post_projection_witnesses LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $fn$
DECLARE
  w clinical.f012_post_projection_witnesses;
BEGIN
  IF session_user <> 'shifaa_api' OR current_user <> 'shifaa_f012_post_projection_executor'
    OR platform.context_action() IS DISTINCT FROM 'updatePrescription'
    OR platform.context_role() IS DISTINCT FROM 'CLN' OR platform.context_aal() IS DISTINCT FROM 2
    OR platform.context_purposes() IS DISTINCT FROM ARRAY['care']::text[]
    OR platform.context_case_id() IS DISTINCT FROM p_root OR platform.context_person_id() IS DISTINCT FROM p_actor
    OR p_facility IS NULL OR pg_catalog.current_setting('shifaa.facility_id', true) IS DISTINCT FROM p_facility::text
    OR p_origin IS NULL OR p_subject IS NULL OR p_patient IS NULL
  THEN RAISE EXCEPTION 'Current projection authority required' USING ERRCODE = '42501'; END IF;
  SELECT witness.* INTO w FROM clinical.f012_post_projection_witnesses witness
  WHERE witness.tx_id = pg_catalog.pg_current_xact_id_if_assigned()
    AND witness.receipt_state IS NOT NULL AND witness.phase = ANY(p_phases)
    AND (witness.deployment_id, witness.admission_epoch, witness.instance_id, witness.actor_user_id,
      witness.actor_session_id, witness.actor_person_id, witness.facility_id, witness.prescription_id,
      witness.encounter_id, witness.subject_person_id, witness.managed_patient_id)
      = (p_deployment, p_epoch, p_instance, p_account, p_session, p_actor, p_facility, p_root,
         p_origin, p_subject, p_patient);
  IF NOT FOUND THEN RAISE EXCEPTION 'Current projection transaction required' USING ERRCODE = '42501'; END IF;

  PERFORM platform.f012_require_retained_admission_v1(p_deployment, p_epoch, true);
  PERFORM platform.f012_retain_native_authority_v1(p_deployment, p_epoch, p_instance,
    p_account, p_session, p_actor, 2, p_exp, p_totp, 'workforce_sensitive',
    'updatePrescription', p_facility, 'care', p_root);
  PERFORM pg_catalog.set_config('shifaa.f012_post_projection_deployment', w.deployment_id::text, true);
  PERFORM pg_catalog.set_config('shifaa.f012_post_projection_epoch', w.admission_epoch::text, true);
  PERFORM pg_catalog.set_config('shifaa.f012_post_projection_encounter', w.encounter_id::text, true);
  PERFORM pg_catalog.set_config('shifaa.f012_post_projection_subject', w.subject_person_id::text, true);
  PERFORM pg_catalog.set_config('shifaa.f012_post_projection_patient', w.managed_patient_id::text, true);
  -- Existing T055 guard inputs are derived from, never evidence for, the witness.
  PERFORM pg_catalog.set_config('shifaa.f012_reservation_id', w.receipt_id::text, true);
  PERFORM pg_catalog.set_config('shifaa.principal_hash', pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    'shifaa:idempotency:principal:v1:36:' || w.actor_person_id::text, 'UTF8')), 'hex'), true);
  PERFORM pg_catalog.set_config('shifaa.f012_projection_instance', w.instance_id::text, true);
  PERFORM pg_catalog.set_config('shifaa.f012_projection_jwt_exp', p_exp::text, true);
  PERFORM pg_catalog.set_config('shifaa.f012_projection_totp', p_totp::text, true);
  PERFORM pg_catalog.set_config('shifaa.f012_post_projection_bound', 'true', true);
  RETURN w;
END
$fn$;

CREATE FUNCTION clinical.f012_post_sign_projection_basis_v1() RETURNS TABLE (
  prescription_id uuid, signed_revision_id uuid, prescription_version integer, prescription_status text,
  expires_at timestamptz, signer_person_id uuid, signer_user_id uuid, signed_at timestamptz,
  signature_id uuid, subject_account uuid, control_id uuid, control_version integer
) LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $fn$
BEGIN
  IF clinical.f012_post_projection_scope_v1() IS NOT TRUE OR EXISTS (SELECT FROM identity.continuity_cases)
    OR NOT EXISTS (
      SELECT FROM clinical.prescriptions p
      JOIN clinical.encounters origin ON (origin.id, origin.patient_person_id, origin.facility_id)
        = (p.encounter_id, p.patient_id, p.facility_id)
      JOIN identity.patients patient ON patient.person_id = p.patient_id
      JOIN identity.people actor ON (actor.id, actor.user_id) = (p.prescriber_person_id, p.prescriber_user_id)
      WHERE p.id = platform.context_case_id()
    )
  THEN RAISE EXCEPTION 'Current projection authority required' USING ERRCODE = '42501'; END IF;

  RETURN QUERY
    SELECT p.id, p.signed_revision_id, p.version, p.status, p.expires_at, s.signer_person_id,
      s.signer_user_id, s.signed_at, s.id, subject.user_id, c.id, c.version
    FROM clinical.prescriptions p
    JOIN clinical.f012_prescription_signatures s
      ON (s.prescription_id, s.signed_revision_id, s.patient_id, s.facility_id, s.signer_person_id, s.signer_user_id)
       = (p.id, p.signed_revision_id, p.patient_id, p.facility_id, p.prescriber_person_id, p.prescriber_user_id)
    JOIN clinical.f012_signing_commits sc ON (sc.signature_id, sc.prescription_id) = (s.id, p.id)
    JOIN clinical.projection_controls c
      ON (c.deployment_id, c.prescription_id, c.signed_revision_id, c.patient_id)
       = (s.deployment_id, s.prescription_id, s.signed_revision_id, s.patient_id)
    JOIN identity.people subject ON subject.id = p.patient_id
    WHERE p.id = platform.context_case_id() AND p.current_revision_id = p.signed_revision_id
      AND sc.applied_xid <> pg_catalog.pg_current_xact_id()
      AND pg_catalog.isfinite(p.expires_at) AND subject.user_id IS NOT NULL
      AND p.status IN ('signed','cancelled','superseded','expired');
  IF NOT FOUND THEN RAISE EXCEPTION 'Current post-sign projection required' USING ERRCODE = 'P0412'; END IF;
END
$fn$;

CREATE FUNCTION clinical.f012_lock_post_sign_projection_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_account uuid, p_session uuid, p_actor uuid,
  p_exp bigint, p_totp bigint, p_facility uuid, p_root uuid, p_origin uuid, p_subject uuid, p_patient uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET shifaa.test_now = ''
  SET shifaa.f012_post_projection_bound = '' SET shifaa.f012_post_projection_deployment = ''
  SET shifaa.f012_post_projection_epoch = '' SET shifaa.f012_post_projection_encounter = ''
  SET shifaa.f012_post_projection_subject = '' SET shifaa.f012_post_projection_patient = ''
  SET shifaa.f012_post_projection_control = '' SET shifaa.f012_post_projection_event = ''
  SET shifaa.f012_post_projection_outbox = '' SET shifaa.f012_post_projection_next = ''
  SET shifaa.f012_projection_instance = '' SET shifaa.f012_projection_jwt_exp = ''
  SET shifaa.f012_projection_totp = '' SET shifaa.f012_reservation_id = ''
  SET shifaa.principal_hash = '' AS $fn$
DECLARE
  w clinical.f012_post_projection_witnesses;
  b record;
  locked record;
  seen_statements bigint;
  seen_policy bigint;
  seen_projection bigint;
  linked_count integer;
BEGIN
  w := clinical.f012_bind_post_sign_projection_v1(p_deployment, p_epoch, p_instance, p_account, p_session, p_actor, p_exp, p_totp,
    p_facility, p_root, p_origin, p_subject, p_patient, ARRAY['reserved']::text[]);

  -- Confirm original-person/current care and the exact existing signed case
  -- before reporting availability, under retained admission and native rows.
  -- The exclusive admission fence serializes participating initializers and
  -- authority writers. This scoped pre-read does not acquire a lower-rank lock.
  SELECT * INTO STRICT b FROM clinical.f012_post_sign_projection_basis_v1();
  IF EXISTS (
    SELECT FROM (VALUES
      ('f012_prescribed_statements', w.subject_person_id::text),
      ('f012_projection_policy', 'deployment'),
      ('f012_subject_projection', w.subject_person_id::text)
    ) AS required(producer, scope_key)
    WHERE NOT EXISTS (
      SELECT FROM clinical.safety_source_generations g
      WHERE (g.deployment_id, g.admission_epoch, g.producer_key, g.scope_key, g.contract_version)
        = (w.deployment_id, w.admission_epoch, required.producer, required.scope_key, '1')
    )
  ) THEN RAISE EXCEPTION 'Current projection source unavailable' USING ERRCODE = 'P0557'; END IF;

  -- Rank 3, sorted by producer/scope. No clinical producer or provisioner.
  seen_statements := clinical.f012_read_generation_v1(w.deployment_id, w.admission_epoch,
    'f012_prescribed_statements', w.subject_person_id::text, '1', true);
  seen_policy := clinical.f012_read_generation_v1(w.deployment_id, w.admission_epoch,
    'f012_projection_policy', 'deployment', '1', true);
  seen_projection := clinical.f012_read_generation_v1(w.deployment_id, w.admission_epoch,
    'f012_subject_projection', w.subject_person_id::text, '1', true);

  -- Rank 5. No predecessor, reviewer or other-patient rows. Lock only the
  -- immutable source-owned P3 collection of this committed signed revision,
  -- in UUID order. It is needed whole to prove current completeness, and a
  -- changed replay request never supplies target locks.
  PERFORM p.id FROM clinical.prescriptions p
    WHERE (p.id, p.signed_revision_id, p.version) = (p_root, b.signed_revision_id, b.prescription_version) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Current projection authority required' USING ERRCODE = '42501'; END IF;
  SELECT count(*) INTO linked_count FROM (
    SELECT m.id FROM clinical.medication_statements m
    WHERE (m.deployment_id, m.prescription_id, m.signed_revision_id, m.patient_id, m.source_id, m.medication_status)
      = (p_deployment, p_root, b.signed_revision_id, p_subject, 'F012-sign', 'prescribed')
      AND EXISTS (SELECT FROM clinical.prescription_items i
        WHERE (i.prescription_revision_id, i.item_id) = (m.signed_revision_id, m.signed_item_id))
    ORDER BY m.id LIMIT 101 FOR SHARE OF m
  ) AS held;
  IF linked_count NOT BETWEEN 1 AND 100 OR linked_count <> (
    SELECT count(*) FROM clinical.prescription_items i WHERE i.prescription_revision_id = b.signed_revision_id)
  THEN RAISE EXCEPTION 'Current prescribed source incomplete' USING ERRCODE = '55000'; END IF;

  -- Rank 6. Scope and current care/workforce/participant predicates are
  -- rechecked below with the exact origin and people held. Other admitted
  -- local authority writers must participate in the exclusive A-DB fence.
  PERFORM origin.id FROM clinical.encounters origin
    WHERE (origin.id, origin.facility_id, origin.patient_person_id) = (p_origin, p_facility, p_subject) FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Current projection authority required' USING ERRCODE = '42501'; END IF;
  PERFORM pat.id FROM identity.patients pat WHERE (pat.id, pat.person_id) = (p_patient, p_subject) FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Current projection authority required' USING ERRCODE = '42501'; END IF;
  PERFORM person.id FROM identity.people person WHERE person.id IN (p_actor, p_subject)
    ORDER BY person.id FOR SHARE;
  SELECT * INTO STRICT locked FROM clinical.f012_post_sign_projection_basis_v1();

  -- Rank 7. A single exact control is the mutable selection fence. The
  -- append-only release/withdrawal rows are read under it, not row-locked;
  -- policy/grant writers are ordered by A-DB plus rank-3 policy generation.
  PERFORM c.id FROM clinical.projection_controls c
  WHERE (c.id, c.version) = (locked.control_id, locked.control_version) FOR UPDATE;
  IF NOT FOUND OR (locked.signed_revision_id, locked.prescription_version, locked.control_id, locked.control_version)
       IS DISTINCT FROM (b.signed_revision_id, b.prescription_version, b.control_id, b.control_version)
  THEN RAISE EXCEPTION 'Current projection control unavailable' USING ERRCODE = '55000'; END IF;

  UPDATE clinical.f012_post_projection_witnesses
  SET phase = 'locked', control_id = locked.control_id, signed_revision_id = locked.signed_revision_id,
    clinical_version = locked.prescription_version, prior_control_version = locked.control_version,
    statement_generation = seen_statements, policy_generation = seen_policy, subject_generation = seen_projection
  WHERE tx_id = w.tx_id AND phase = 'reserved';
  IF NOT FOUND THEN RAISE EXCEPTION 'Current projection transaction required' USING ERRCODE = '42501'; END IF;
  RETURN pg_catalog.jsonb_build_object('statements', seen_statements::text,
    'policy', seen_policy::text, 'subject', seen_projection::text);
END
$fn$;

CREATE FUNCTION clinical.f012_post_projection_ms_v1(timestamptz) RETURNS bigint
LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path = '' AS $fn$
  SELECT pg_catalog.floor(EXTRACT(epoch FROM $1) * 1000)::bigint;
$fn$;

-- T056 validates contiguous case history. The adapter additionally proves
-- each committed event has its exact selected siblings (not a partial page).
CREATE FUNCTION clinical.f012_post_projection_check_history_v1(p_control uuid) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $fn$
DECLARE
  head integer;
BEGIN
  SELECT c.version INTO head FROM clinical.projection_controls c WHERE c.id = p_control;
  -- A signed case has at most 101 exact P/M targets. Terminal withdrawal
  -- means at most 202 events, including sign-time selection if present.
  IF head IS NULL OR head NOT BETWEEN 1 AND 203
    OR (SELECT count(*) FROM clinical.f012_projection_events WHERE control_id = p_control) <> head - 1
    OR EXISTS (
    SELECT FROM clinical.f012_projection_events e
    WHERE e.control_id = p_control AND (
      e.resulting_version <= 1 OR e.resulting_version > head OR
      (e.action = 'release_patient_projection' AND (
        (SELECT count(*) FROM clinical.f012_projection_releases r WHERE r.event_id = e.id)
          <> e.prescription_selected::integer + pg_catalog.cardinality(e.statement_refs)
        OR EXISTS (SELECT FROM clinical.f012_projection_releases r WHERE r.event_id = e.id
          AND ((r.target_kind = 'P' AND NOT e.prescription_selected)
            OR (r.target_kind = 'M' AND NOT (r.target_id = ANY(e.statement_refs)))))
        OR EXISTS (SELECT FROM clinical.f012_projection_withdrawals w WHERE w.event_id = e.id)
      )) OR (e.action = 'withdraw_patient_projection' AND (
        (SELECT count(*) FROM clinical.f012_projection_withdrawals w WHERE w.event_id = e.id)
          <> pg_catalog.cardinality(e.release_refs)
        OR EXISTS (SELECT FROM clinical.f012_projection_withdrawals w
          WHERE w.event_id = e.id AND NOT (w.release_id = ANY(e.release_refs)))
        OR EXISTS (SELECT FROM clinical.f012_projection_releases r WHERE r.event_id = e.id)
      ))
    )
  )
  THEN RAISE EXCEPTION 'Current projection history incomplete' USING ERRCODE = '55000'; END IF;
END
$fn$;

CREATE FUNCTION clinical.f012_inspect_post_sign_projection_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_account uuid, p_session uuid, p_actor uuid,
  p_exp bigint, p_totp bigint, p_facility uuid, p_root uuid, p_origin uuid, p_subject uuid, p_patient uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET shifaa.test_now = ''
  SET shifaa.f012_post_projection_bound = '' SET shifaa.f012_post_projection_deployment = ''
  SET shifaa.f012_post_projection_epoch = '' SET shifaa.f012_post_projection_encounter = ''
  SET shifaa.f012_post_projection_subject = '' SET shifaa.f012_post_projection_patient = ''
  SET shifaa.f012_post_projection_control = '' SET shifaa.f012_post_projection_event = ''
  SET shifaa.f012_post_projection_outbox = '' SET shifaa.f012_post_projection_next = ''
  SET shifaa.f012_projection_instance = '' SET shifaa.f012_projection_jwt_exp = ''
  SET shifaa.f012_projection_totp = '' SET shifaa.f012_reservation_id = ''
  SET shifaa.principal_hash = '' AS $fn$
DECLARE
  w clinical.f012_post_projection_witnesses;
  b record;
  binding jsonb;
  state jsonb;
  sup_policy jsonb;
  signed_items jsonb;
  statements jsonb;
BEGIN
  w := clinical.f012_bind_post_sign_projection_v1(p_deployment, p_epoch, p_instance, p_account, p_session, p_actor, p_exp, p_totp,
    p_facility, p_root, p_origin, p_subject, p_patient, ARRAY['locked']::text[]);
  IF w.receipt_state IS DISTINCT FROM 'processing'
  THEN RAISE EXCEPTION 'Current projection transaction required' USING ERRCODE = '42501'; END IF;
  SELECT * INTO STRICT b FROM clinical.f012_post_sign_projection_basis_v1();
  IF (b.control_id, b.signed_revision_id, b.prescription_version, b.control_version)
       IS DISTINCT FROM (w.control_id, w.signed_revision_id, w.clinical_version, w.prior_control_version)
  THEN RAISE EXCEPTION 'Current projection control unavailable' USING ERRCODE = '55000'; END IF;
  PERFORM clinical.f012_post_projection_check_history_v1(b.control_id);
  binding := pg_catalog.jsonb_build_object('deploymentId', p_deployment, 'prescriptionRef', p_root,
    'signedRevisionRef', b.signed_revision_id, 'subjectPersonId', p_subject, 'facilityId', p_facility);
  SELECT pg_catalog.jsonb_agg(i.item_id ORDER BY i.item_id) INTO signed_items
    FROM clinical.prescription_items i WHERE i.prescription_revision_id = b.signed_revision_id;
  SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'binding', binding, 'ref', m.id, 'signedItemRef', m.signed_item_id,
    'signCommitRef', b.signature_id, 'sourceId', m.source_id, 'status', m.medication_status) ORDER BY m.id)
    INTO statements
    FROM clinical.medication_statements m
    WHERE (m.deployment_id, m.prescription_id, m.signed_revision_id, m.patient_id)
        = (p_deployment, p_root, b.signed_revision_id, p_subject);
  IF signed_items IS NULL OR statements IS NULL
    OR pg_catalog.jsonb_array_length(signed_items) <> pg_catalog.jsonb_array_length(statements)
    OR pg_catalog.jsonb_array_length(signed_items) > 100
  THEN RAISE EXCEPTION 'Current prescribed source incomplete' USING ERRCODE = '55000'; END IF;
  SELECT pg_catalog.jsonb_build_object('deploymentId', p.deployment_id, 'admissionEpoch', p.admission_epoch,
    'version', p.policy_version, 'revision', p.policy_revision, 'revoked', false,
    'validFromMs', clinical.f012_post_projection_ms_v1(p.valid_from),
    'validUntilMs', clinical.f012_post_projection_ms_v1(p.valid_until)) INTO sup_policy
  FROM clinical.f012_projection_policies p
  WHERE (p.deployment_id, p.admission_epoch) = (p_deployment, p_epoch) AND p.revoked_at IS NULL;

  state := pg_catalog.jsonb_build_object(
    'binding', binding,
    'subject', pg_catalog.jsonb_build_object('isolatedSynthetic', true, 'deploymentId', p_deployment,
      'admissionEpoch', p_epoch, 'patient', pg_catalog.jsonb_build_object('active', true,
        'personId', p_subject, 'accountId', b.subject_account)),
    'originalPrescriber', pg_catalog.jsonb_build_object('personId', p_actor, 'accountId', p_account),
    'status', b.prescription_status, 'prescriptionVersion', b.prescription_version,
    'expiresAtMs', clinical.f012_post_projection_ms_v1(b.expires_at),
    'sign', pg_catalog.jsonb_build_object('binding', binding, 'ref', b.signature_id, 'state', 'committed',
      'signedAtMs', clinical.f012_post_projection_ms_v1(b.signed_at),
      'prescriber', pg_catalog.jsonb_build_object('personId', b.signer_person_id, 'accountId', b.signer_user_id),
      'signedItemRefs', signed_items),
    'control', pg_catalog.jsonb_build_object('binding', binding, 'version', b.control_version),
    'statements', statements,
    'grants', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'binding', binding, 'admissionEpoch', g.admission_epoch, 'audience', g.audience,
      'policyVersion', g.policy_version, 'policyRevision', g.policy_revision,
      'ref', g.id, 'revision', g.grant_revision, 'permission', g.permission, 'revoked', g.revoked_at IS NOT NULL,
      'prescriber', pg_catalog.jsonb_build_object('personId', g.prescriber_person_id, 'accountId', g.prescriber_user_id),
      'target', pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
        'kind', g.target_kind, 'signedItemRef', g.source_item_id)),
      'validFromMs', clinical.f012_post_projection_ms_v1(g.valid_from),
      'validUntilMs', clinical.f012_post_projection_ms_v1(g.valid_until)))
      FROM clinical.f012_projection_grants g
      WHERE (g.source_revision_id, g.admission_epoch) = (b.signed_revision_id, p_epoch)
        AND g.revoked_at IS NULL AND g.policy_revision = (sup_policy->>'revision')::integer), '[]'::jsonb),
    'history', pg_catalog.jsonb_build_object('releases', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'binding', binding, 'admissionEpoch', e.admission_epoch, 'audience', r.audience, 'ref', r.id,
        'target', pg_catalog.jsonb_build_object('kind', r.target_kind, 'ref', r.target_id),
        'signCommitRef', e.sign_commit_id,
        'prescriber', pg_catalog.jsonb_build_object('personId', e.actor_person_id, 'accountId', e.actor_user_id),
        'policyVersion', e.policy_version, 'policyRevision', e.policy_revision,
        'grantRef', r.grant_id, 'grantRevision', r.grant_revision,
        'issuedAtMs', clinical.f012_post_projection_ms_v1(e.issued_at), 'resultingControlVersion', e.resulting_version)
        ORDER BY e.resulting_version, r.target_kind, r.target_id)
      FROM clinical.f012_projection_events e JOIN clinical.f012_projection_releases r ON r.event_id = e.id
      WHERE e.control_id = b.control_id), '[]'::jsonb),
      'withdrawals', COALESCE((
        SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('binding', binding, 'releaseRef', withdrawal.release_id,
          'resultingControlVersion', e.resulting_version) ORDER BY e.resulting_version, withdrawal.release_id)
        FROM clinical.f012_projection_events e
        JOIN clinical.f012_projection_withdrawals withdrawal ON withdrawal.event_id = e.id
        WHERE e.control_id = b.control_id), '[]'::jsonb))
  );
  IF sup_policy IS NOT NULL THEN state := state || pg_catalog.jsonb_build_object('policy', sup_policy); END IF;
  RETURN pg_catalog.jsonb_build_object('snapshot', state, 'actor', pg_catalog.jsonb_build_object(
    'native', pg_catalog.jsonb_build_object('kind','current','profile','workforce_sensitive','role','CLN',
      'deploymentId',p_deployment,'admissionEpoch',p_epoch,'sessionId',p_session,'personId',p_actor,
      'accountId',p_account,'expiresAtSeconds',p_exp,'aal',2,'operation','updatePrescription','purpose','care',
      'facilityId',p_facility,'caseRef',p_root),
    'qualifyingTotpAtSeconds',p_totp,
    'care',pg_catalog.jsonb_build_object('kind','current','binding',binding,
      'prescriber',pg_catalog.jsonb_build_object('personId',p_actor,'accountId',p_account))));
END
$fn$;

CREATE FUNCTION clinical.f012_post_projection_grant_v1(
  p_revision uuid, p_policy integer, p_kind text, p_item uuid, p_permission text, p_at timestamptz
) RETURNS TABLE(grant_ref uuid, revision_no integer) LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $fn$
  SELECT g.id, g.grant_revision
  FROM clinical.f012_projection_grants g
  JOIN clinical.f012_projection_policies policy
    ON (policy.deployment_id, policy.admission_epoch, policy.policy_version, policy.policy_revision)
     = (g.deployment_id, g.admission_epoch, g.policy_version, g.policy_revision)
  WHERE g.prescription_id = platform.context_case_id()
    AND g.source_revision_id = p_revision AND g.target_kind = p_kind
    AND g.source_item_id IS NOT DISTINCT FROM p_item AND g.permission = p_permission
    AND g.admission_epoch::text = pg_catalog.current_setting('shifaa.f012_post_projection_epoch', true)
    AND g.policy_version = 'F012-VP-2/0.2.0' AND g.policy_revision = p_policy
    AND g.revoked_at IS NULL AND p_at >= g.valid_from AND p_at < g.valid_until
    AND policy.revoked_at IS NULL AND p_at >= policy.valid_from AND p_at < policy.valid_until;
$fn$;

CREATE FUNCTION clinical.f012_apply_post_sign_projection_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_account uuid, p_session uuid, p_actor uuid,
  p_exp bigint, p_totp bigint, p_facility uuid, p_root uuid, p_origin uuid, p_subject uuid, p_patient uuid,
  p_action text, p_revision uuid, p_clinical_version integer, p_control_version integer,
  p_policy_revision integer, p_select_prescription boolean, p_statements_selected uuid[],
  p_releases_selected uuid[], p_reason text, p_policy_generation bigint, p_statement_generation bigint,
  p_subject_generation bigint, p_trace uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET shifaa.test_now = ''
  SET shifaa.f012_post_projection_bound = '' SET shifaa.f012_post_projection_deployment = ''
  SET shifaa.f012_post_projection_epoch = '' SET shifaa.f012_post_projection_encounter = ''
  SET shifaa.f012_post_projection_subject = '' SET shifaa.f012_post_projection_patient = ''
  SET shifaa.f012_post_projection_control = '' SET shifaa.f012_post_projection_event = ''
  SET shifaa.f012_post_projection_outbox = '' SET shifaa.f012_post_projection_next = ''
  SET shifaa.f012_projection_instance = '' SET shifaa.f012_projection_jwt_exp = ''
  SET shifaa.f012_projection_totp = '' SET shifaa.f012_reservation_id = ''
  SET shifaa.principal_hash = '' AS $fn$
DECLARE
  w clinical.f012_post_projection_witnesses;
  b record;
  r record;
  target record;
  permission record;
  audit_row record;
  at_clock timestamptz;
  issued timestamptz;
  needed integer;
  next_version integer;
  prepared jsonb := '[]'::jsonb;
  effects jsonb;
  event_ref uuid := pg_catalog.gen_random_uuid();
  outbox_ref uuid := pg_catalog.gen_random_uuid();
BEGIN
  w := clinical.f012_bind_post_sign_projection_v1(p_deployment, p_epoch, p_instance, p_account, p_session, p_actor, p_exp, p_totp,
    p_facility, p_root, p_origin, p_subject, p_patient, ARRAY['locked']::text[]);
  IF w.receipt_state IS DISTINCT FROM 'processing'
  THEN RAISE EXCEPTION 'Current projection transaction required' USING ERRCODE = '42501'; END IF;

  IF p_action IS NULL OR p_action NOT IN ('release_patient_projection','withdraw_patient_projection')
    OR p_trace IS NULL OR p_revision IS NULL OR p_clinical_version IS NULL
    OR p_control_version IS NULL OR p_control_version < 1 OR p_control_version >= 2147483647
    OR p_policy_revision IS NULL OR p_policy_revision < 1
    OR p_select_prescription IS NULL OR p_statements_selected IS NULL OR p_releases_selected IS NULL
    OR COALESCE(pg_catalog.array_ndims(p_statements_selected), 1) <> 1
    OR COALESCE(pg_catalog.array_ndims(p_releases_selected), 1) <> 1
    OR pg_catalog.array_position(p_statements_selected, NULL::uuid) IS NOT NULL
    OR pg_catalog.array_position(p_releases_selected, NULL::uuid) IS NOT NULL
    OR pg_catalog.cardinality(p_statements_selected) > 100
    OR pg_catalog.cardinality(p_releases_selected) > 101
    OR pg_catalog.cardinality(p_statements_selected) <> (SELECT count(DISTINCT x) FROM unnest(p_statements_selected) x)
    OR pg_catalog.cardinality(p_releases_selected) <> (SELECT count(DISTINCT x) FROM unnest(p_releases_selected) x)
    OR p_subject_generation IS NULL OR p_subject_generation < 1 OR p_subject_generation >= 9223372036854775807
    OR (p_action = 'release_patient_projection'
      AND (p_reason IS NOT NULL OR pg_catalog.cardinality(p_releases_selected) <> 0
        OR (NOT p_select_prescription AND pg_catalog.cardinality(p_statements_selected) = 0)))
    OR (p_action = 'withdraw_patient_projection'
      AND (p_select_prescription OR pg_catalog.cardinality(p_statements_selected) <> 0
        OR pg_catalog.cardinality(p_releases_selected) < 1
        OR p_reason IS NULL OR p_reason NOT IN ('patient_request','correction','privacy_restriction','synthetic_policy')))
  THEN RAISE EXCEPTION 'Invalid projection command' USING ERRCODE = '22023'; END IF;

  SELECT * INTO STRICT b FROM clinical.f012_post_sign_projection_basis_v1();
  IF (b.control_id, b.signed_revision_id, b.prescription_version, b.control_version)
       IS DISTINCT FROM (w.control_id, w.signed_revision_id, w.clinical_version, w.prior_control_version)
  THEN RAISE EXCEPTION 'Current projection control unavailable' USING ERRCODE = '55000'; END IF;
  PERFORM clinical.f012_post_projection_check_history_v1(b.control_id);
  at_clock := pg_catalog.clock_timestamp();
  IF (b.signed_revision_id, b.prescription_version, b.control_version)
       IS DISTINCT FROM (p_revision, p_clinical_version, p_control_version)
    OR (p_action = 'release_patient_projection' AND
      (b.prescription_status <> 'signed' OR at_clock >= b.expires_at))
  THEN RAISE EXCEPTION 'Current projection version required' USING ERRCODE = 'P0412'; END IF;
  IF (w.statement_generation, w.policy_generation, w.subject_generation)
       IS DISTINCT FROM (p_statement_generation, p_policy_generation, p_subject_generation)
    OR clinical.f012_read_generation_v1(p_deployment, p_epoch,
       'f012_prescribed_statements', p_subject::text, '1', false) IS DISTINCT FROM p_statement_generation
    OR clinical.f012_read_generation_v1(p_deployment, p_epoch,
       'f012_projection_policy', 'deployment', '1', false) IS DISTINCT FROM p_policy_generation
    OR clinical.f012_read_generation_v1(p_deployment, p_epoch,
       'f012_subject_projection', p_subject::text, '1', false) IS DISTINCT FROM p_subject_generation
  THEN RAISE EXCEPTION 'Current projection source clocks required' USING ERRCODE = '55000'; END IF;

  SELECT receipt.id, receipt.request_hash INTO r FROM platform.idempotency_records receipt
  WHERE (receipt.id, receipt.request_hash, receipt.key_hash)
      = (w.receipt_id, w.request_digest, w.key_hash)
    AND receipt.xmin = w.tx_id::xid
    AND receipt.state = 'processing' AND receipt.resource_id IS NULL AND receipt.response_body IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Current projection reservation required' USING ERRCODE = '42501'; END IF;

  -- Select the complete exact owner-derived set before any effects. SQL
  -- selects its own current per-target permission, not a caller grant.
  needed := CASE WHEN p_action = 'release_patient_projection'
    THEN p_select_prescription::integer + pg_catalog.cardinality(p_statements_selected)
    ELSE pg_catalog.cardinality(p_releases_selected) END;
  FOR target IN
    SELECT 'P'::text AS kind, p_root AS ref, NULL::uuid AS source_item,
      NULL::uuid AS existing_release, NULL::uuid AS prior_grant
    WHERE p_action = 'release_patient_projection' AND p_select_prescription
    UNION ALL
    SELECT 'M', m.id, m.signed_item_id, NULL, NULL FROM clinical.medication_statements m
    WHERE p_action = 'release_patient_projection' AND m.id = ANY(p_statements_selected)
      AND (m.deployment_id, m.prescription_id, m.signed_revision_id, m.patient_id, m.source_id, m.medication_status)
       = (p_deployment, p_root, p_revision, p_subject, 'F012-sign', 'prescribed')
    UNION ALL
    SELECT rel.target_kind, rel.target_id, m.signed_item_id, rel.id, rel.grant_id
    FROM clinical.f012_projection_releases rel
    LEFT JOIN clinical.medication_statements m
      ON rel.target_kind = 'M'
      AND (m.id, m.deployment_id, m.prescription_id, m.signed_revision_id, m.patient_id, m.source_id, m.medication_status)
        = (rel.target_id, p_deployment, p_root, p_revision, p_subject, 'F012-sign', 'prescribed')
    WHERE p_action = 'withdraw_patient_projection' AND rel.id = ANY(p_releases_selected)
      AND (rel.control_id, rel.prescription_id, rel.signed_revision_id, rel.patient_id, rel.audience)
        = (b.control_id, p_root, p_revision, p_subject, 'subject')
      AND (rel.target_kind = 'P' OR m.id IS NOT NULL)
    ORDER BY kind, ref
  LOOP
    SELECT * INTO permission FROM clinical.f012_post_projection_grant_v1(p_revision, p_policy_revision,
      target.kind, target.source_item, CASE WHEN p_action = 'release_patient_projection'
        THEN 'prescription.patient_projection.release' ELSE 'prescription.patient_projection.withdraw' END,
      at_clock);
    IF NOT FOUND OR permission.grant_ref IS NOT DISTINCT FROM target.prior_grant
    THEN RAISE EXCEPTION 'Current projection target permission required' USING ERRCODE = '42501'; END IF;
    IF (p_action = 'release_patient_projection' AND EXISTS (
          SELECT FROM clinical.f012_projection_releases rel WHERE (rel.control_id, rel.target_kind, rel.target_id)
            = (b.control_id, target.kind, target.ref)))
      OR (p_action = 'withdraw_patient_projection' AND EXISTS (
          SELECT FROM clinical.f012_projection_withdrawals withdrawal WHERE withdrawal.release_id = target.existing_release))
    THEN RAISE EXCEPTION 'Projection target already issued or withdrawn' USING ERRCODE = 'P0412'; END IF;
    prepared := prepared || pg_catalog.jsonb_build_object('kind', target.kind, 'ref', target.ref,
      'release_ref', COALESCE(target.existing_release, pg_catalog.gen_random_uuid()),
      'grant_ref', permission.grant_ref, 'grant_rev', permission.revision_no);
  END LOOP;
  IF pg_catalog.jsonb_array_length(prepared) <> needed
  THEN RAISE EXCEPTION 'Current projection target required' USING ERRCODE = '42501'; END IF;

  next_version := p_control_version + 1;
  PERFORM pg_catalog.set_config('shifaa.f012_post_projection_control', b.control_id::text, true);
  PERFORM pg_catalog.set_config('shifaa.f012_post_projection_event', event_ref::text, true);
  PERFORM pg_catalog.set_config('shifaa.f012_post_projection_outbox', outbox_ref::text, true);
  PERFORM pg_catalog.set_config('shifaa.f012_post_projection_next', next_version::text, true);
  SELECT event_id, event_occurred_at INTO STRICT audit_row FROM audit.append_event_v1(
    p_trace, p_trace::text, CASE WHEN p_action = 'release_patient_projection'
      THEN 'prescription.patient_projection.release' ELSE 'prescription.patient_projection.withdraw' END,
    'clinical.projection_control', 'success', p_actor_user_id => p_account, p_actor_person_id => p_actor,
    p_authentication_aal => 2::smallint, p_facility_id => p_facility, p_patient_id => p_patient,
    p_purpose_code => 'care', p_resource_id => b.control_id, p_resource_version => next_version,
    p_user_agent_class => 'service'
  );
  INSERT INTO platform.outbox_events(id, aggregate_type, aggregate_id, aggregate_version, event_type, payload)
  VALUES (outbox_ref, 'clinical.projection_control', b.control_id, next_version, 'clinical.projection_control.changed.v1', '{}'::jsonb);

  -- T055 performs independent currentness, receipt and CAS checks and
  -- advances only the already-retained subject projection generation.
  INSERT INTO clinical.f012_projection_events(id, control_id, deployment_id, admission_epoch, policy_version,
    policy_revision, audience, prescription_id, prescription_version, signed_revision_id, patient_id, facility_id,
    sign_commit_id, actor_person_id, actor_user_id, operation, action, confirmed, prescription_selected, statement_refs,
    release_refs, reason_category, prior_version, resulting_version, policy_generation, statement_generation,
    subject_generation, request_digest, receipt_id, audit_event_id, audit_at, outbox_id)
  VALUES (event_ref, b.control_id, p_deployment, p_epoch, 'F012-VP-2/0.2.0', p_policy_revision,
    'subject', p_root, p_clinical_version, p_revision, p_subject, p_facility, b.signature_id, p_actor, p_account,
    'updatePrescription', p_action, true, p_select_prescription, p_statements_selected, p_releases_selected, p_reason,
    p_control_version, next_version, p_policy_generation, p_statement_generation, p_subject_generation + 1,
    r.request_hash, r.id, audit_row.event_id, audit_row.event_occurred_at, outbox_ref)
  RETURNING issued_at INTO issued;

  IF p_action = 'release_patient_projection' THEN
    INSERT INTO clinical.f012_projection_releases(id, event_id, control_id, prescription_id, signed_revision_id,
      patient_id, audience, target_kind, target_id, grant_id, grant_revision)
    SELECT t.release_ref, event_ref, b.control_id, p_root, p_revision, p_subject, 'subject',
      t.kind, t.ref, t.grant_ref, t.grant_rev FROM pg_catalog.jsonb_to_recordset(prepared)
      AS t(kind text, ref uuid, release_ref uuid, grant_ref uuid, grant_rev integer);
  ELSE
    INSERT INTO clinical.f012_projection_withdrawals(event_id, control_id, prescription_id, signed_revision_id,
      patient_id, release_id, grant_id, grant_revision)
    SELECT event_ref, b.control_id, p_root, p_revision, p_subject, t.release_ref, t.grant_ref, t.grant_rev
      FROM pg_catalog.jsonb_to_recordset(prepared)
      AS t(kind text, ref uuid, release_ref uuid, grant_ref uuid, grant_rev integer);
  END IF;
  SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'kind', t.kind, 'ref', t.ref, 'releaseRef', t.release_ref) ORDER BY t.kind, t.ref)
    INTO effects FROM pg_catalog.jsonb_to_recordset(prepared) AS t(kind text, ref uuid, release_ref uuid);
  UPDATE clinical.f012_post_projection_witnesses SET phase = 'applied', event_id = event_ref
    WHERE tx_id = w.tx_id AND phase = 'locked';
  IF NOT FOUND THEN RAISE EXCEPTION 'Projection transaction incomplete' USING ERRCODE = '55000'; END IF;
  RETURN pg_catalog.jsonb_build_object('eventRef', event_ref, 'receiptRef', r.id, 'resourceRef', p_root,
    'signedRevisionRef', p_revision, 'prescriptionVersion', p_clinical_version,
    'priorControlVersion', p_control_version, 'resultingControlVersion', next_version, 'action', p_action,
    'issuedAt', issued, 'changed', effects);
END
$fn$;

CREATE FUNCTION clinical.f012_assert_post_sign_projection_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_account uuid, p_session uuid, p_actor uuid,
  p_exp bigint, p_totp bigint, p_facility uuid, p_root uuid, p_origin uuid, p_subject uuid, p_patient uuid,
  p_phase text, p_event uuid
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET shifaa.test_now = ''
  SET shifaa.f012_post_projection_bound = '' SET shifaa.f012_post_projection_deployment = ''
  SET shifaa.f012_post_projection_epoch = '' SET shifaa.f012_post_projection_encounter = ''
  SET shifaa.f012_post_projection_subject = '' SET shifaa.f012_post_projection_patient = ''
  SET shifaa.f012_post_projection_control = '' SET shifaa.f012_post_projection_event = ''
  SET shifaa.f012_post_projection_outbox = '' SET shifaa.f012_post_projection_next = ''
  SET shifaa.f012_projection_instance = '' SET shifaa.f012_projection_jwt_exp = ''
  SET shifaa.f012_projection_totp = '' SET shifaa.f012_reservation_id = ''
  SET shifaa.principal_hash = '' AS $fn$
DECLARE
  w clinical.f012_post_projection_witnesses;
  e clinical.f012_projection_events;
  b record;
BEGIN
  w := clinical.f012_bind_post_sign_projection_v1(p_deployment, p_epoch, p_instance, p_account, p_session, p_actor, p_exp, p_totp,
    p_facility, p_root, p_origin, p_subject, p_patient, CASE p_phase WHEN 'replay' THEN ARRAY['locked','replay_authorized']::text[]
      WHEN 'receipt' THEN ARRAY['applied']::text[] END);
  SELECT * INTO STRICT b FROM clinical.f012_post_sign_projection_basis_v1();
  IF p_phase = 'replay' AND p_event IS NULL THEN
    IF (b.control_id, b.signed_revision_id, b.prescription_version, b.control_version)
       IS DISTINCT FROM (w.control_id, w.signed_revision_id, w.clinical_version, w.prior_control_version)
    THEN RAISE EXCEPTION 'Current projection control unavailable' USING ERRCODE = '55000'; END IF;
    IF w.receipt_state IS DISTINCT FROM 'completed' THEN RETURN false; END IF;
    -- Before equality, verify only current original-person/care scope.
    -- After authorizeReplay, repeat native/care and close the proof. Neither
    -- phase changes control or writes a replay effect.
    IF w.phase = 'replay_authorized' THEN
      DELETE FROM clinical.f012_post_projection_witnesses WHERE tx_id = w.tx_id AND phase = 'replay_authorized';
      IF NOT FOUND THEN RETURN false; END IF;
    END IF;
    RETURN true;
  END IF;
  IF p_phase IS DISTINCT FROM 'receipt' OR p_event IS DISTINCT FROM w.event_id
    OR (b.control_id, b.signed_revision_id, b.prescription_version, b.control_version)
       IS DISTINCT FROM (w.control_id, w.signed_revision_id, w.clinical_version, w.prior_control_version + 1)
  THEN RETURN false; END IF;
  SELECT event.* INTO e FROM clinical.f012_projection_events event
  WHERE (event.id, event.control_id, event.applied_xid, event.operation, event.receipt_id,
         event.request_digest, event.resulting_version)
      = (w.event_id, w.control_id, w.tx_id, 'updatePrescription', w.receipt_id,
         w.request_digest, b.control_version);
  RETURN FOUND AND clinical.f012_projection_current_v1(e) IS TRUE;
END
$fn$;

CREATE FUNCTION clinical.f012_reauthorize_post_sign_projection_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_account uuid, p_session uuid, p_actor uuid,
  p_exp bigint, p_totp bigint, p_facility uuid, p_root uuid, p_origin uuid, p_subject uuid, p_patient uuid,
  p_action text, p_receipt_version integer
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET shifaa.test_now = ''
  SET shifaa.f012_post_projection_bound = '' SET shifaa.f012_post_projection_deployment = ''
  SET shifaa.f012_post_projection_epoch = '' SET shifaa.f012_post_projection_encounter = ''
  SET shifaa.f012_post_projection_subject = '' SET shifaa.f012_post_projection_patient = ''
  SET shifaa.f012_post_projection_control = '' SET shifaa.f012_post_projection_event = ''
  SET shifaa.f012_post_projection_outbox = '' SET shifaa.f012_post_projection_next = ''
  SET shifaa.f012_projection_instance = '' SET shifaa.f012_projection_jwt_exp = ''
  SET shifaa.f012_projection_totp = '' SET shifaa.f012_reservation_id = ''
  SET shifaa.principal_hash = '' AS $fn$
DECLARE
  w clinical.f012_post_projection_witnesses;
  b record;
  e clinical.f012_projection_events;
  target record;
  source_item uuid;
  n integer := 0;
  allowed bigint;
  at_clock timestamptz;
BEGIN
  w := clinical.f012_bind_post_sign_projection_v1(p_deployment, p_epoch, p_instance, p_account, p_session, p_actor, p_exp, p_totp,
    p_facility, p_root, p_origin, p_subject, p_patient, ARRAY['locked']::text[]);
  IF w.receipt_state IS DISTINCT FROM 'completed' THEN RETURN false; END IF;
  SELECT * INTO STRICT b FROM clinical.f012_post_sign_projection_basis_v1();
  IF (b.control_id, b.signed_revision_id, b.prescription_version, b.control_version)
       IS DISTINCT FROM (w.control_id, w.signed_revision_id, w.clinical_version, w.prior_control_version)
  THEN RAISE EXCEPTION 'Current projection control unavailable' USING ERRCODE = '55000'; END IF;
  PERFORM clinical.f012_post_projection_check_history_v1(b.control_id);
  SELECT event.* INTO e FROM clinical.f012_projection_events event
  JOIN platform.idempotency_records receipt ON receipt.id = event.receipt_id
  WHERE (event.control_id, event.admission_epoch, event.operation, event.action, event.resulting_version)
      = (b.control_id, p_epoch, 'updatePrescription', p_action, p_receipt_version)
    AND (event.receipt_id, event.request_digest) = (w.receipt_id, w.request_digest)
    AND event.resulting_version <= b.control_version AND event.sign_commit_id = b.signature_id
    AND (receipt.state, receipt.resource_id, receipt.response_status, receipt.request_hash)
      = ('completed', p_root, 200, event.request_digest)
    AND receipt.response_body->'version' = pg_catalog.to_jsonb(event.resulting_version);
  IF NOT FOUND THEN RETURN false; END IF;

  -- Reauthorize the committed selection, without comparing the old CAS to
  -- the new head or reapplying a mutation. A release receipt must never
  -- outlive terminal withdrawal or its exact current policy/issuer grant.
  -- Sample once after all waits and binding; every target shares the same
  -- current-time predicates, regardless of target iteration order.
  at_clock := pg_catalog.clock_timestamp();
  FOR target IN
    SELECT rel.target_kind, rel.target_id, rel.grant_id, rel.grant_revision, rel.id AS release_ref
    FROM clinical.f012_projection_releases rel
    WHERE rel.event_id = e.id AND p_action = 'release_patient_projection'
    UNION ALL
    SELECT rel.target_kind, rel.target_id, withdrawal.grant_id, withdrawal.grant_revision, rel.id
    FROM clinical.f012_projection_withdrawals withdrawal
    JOIN clinical.f012_projection_releases rel ON (rel.id, rel.control_id) = (withdrawal.release_id, withdrawal.control_id)
    WHERE withdrawal.event_id = e.id AND p_action = 'withdraw_patient_projection'
    ORDER BY target_kind, target_id
  LOOP
    IF p_action = 'release_patient_projection' AND EXISTS (
      SELECT FROM clinical.f012_projection_withdrawals withdrawal WHERE withdrawal.release_id = target.release_ref
    ) THEN RETURN false; END IF;
    source_item := NULL;
    IF target.target_kind = 'M' THEN
      SELECT m.signed_item_id INTO source_item FROM clinical.medication_statements m
      WHERE (m.id, m.deployment_id, m.prescription_id, m.signed_revision_id, m.patient_id, m.source_id, m.medication_status)
          = (target.target_id, p_deployment, p_root, b.signed_revision_id, p_subject, 'F012-sign', 'prescribed');
      IF NOT FOUND THEN RETURN false; END IF;
    ELSIF target.target_kind IS DISTINCT FROM 'P' OR target.target_id IS DISTINCT FROM p_root
    THEN RETURN false; END IF;
    SELECT count(*) INTO allowed FROM clinical.f012_post_projection_grant_v1(b.signed_revision_id,
      e.policy_revision, target.target_kind, source_item,
      CASE WHEN p_action = 'release_patient_projection' THEN 'prescription.patient_projection.release'
        ELSE 'prescription.patient_projection.withdraw' END, at_clock) g
    WHERE (g.grant_ref, g.revision_no) = (target.grant_id, target.grant_revision);
    IF allowed <> 1 THEN RETURN false; END IF;
    n := n + 1;
  END LOOP;
  IF n < 1 THEN RETURN false; END IF;
  UPDATE clinical.f012_post_projection_witnesses SET phase = 'replay_authorized'
    WHERE tx_id = w.tx_id AND phase = 'locked';
  RETURN FOUND;
END
$fn$;

CREATE FUNCTION clinical.f012_finalize_post_sign_projection_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_account uuid, p_session uuid, p_actor uuid,
  p_exp bigint, p_totp bigint, p_facility uuid, p_root uuid, p_origin uuid, p_subject uuid, p_patient uuid,
  p_receipt uuid, p_receipt_version integer
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET shifaa.test_now = ''
  SET shifaa.f012_post_projection_bound = '' SET shifaa.f012_post_projection_deployment = ''
  SET shifaa.f012_post_projection_epoch = '' SET shifaa.f012_post_projection_encounter = ''
  SET shifaa.f012_post_projection_subject = '' SET shifaa.f012_post_projection_patient = ''
  SET shifaa.f012_post_projection_control = '' SET shifaa.f012_post_projection_event = ''
  SET shifaa.f012_post_projection_outbox = '' SET shifaa.f012_post_projection_next = ''
  SET shifaa.f012_projection_instance = '' SET shifaa.f012_projection_jwt_exp = ''
  SET shifaa.f012_projection_totp = '' SET shifaa.f012_reservation_id = ''
  SET shifaa.principal_hash = '' AS $fn$
DECLARE
  w clinical.f012_post_projection_witnesses;
  e clinical.f012_projection_events;
  b record;
BEGIN
  w := clinical.f012_bind_post_sign_projection_v1(p_deployment, p_epoch, p_instance, p_account, p_session, p_actor, p_exp, p_totp,
    p_facility, p_root, p_origin, p_subject, p_patient, ARRAY['applied']::text[]);
  IF p_receipt IS DISTINCT FROM w.receipt_id OR p_receipt_version IS DISTINCT FROM w.prior_control_version + 1
  THEN RETURN false; END IF;
  SELECT * INTO STRICT b FROM clinical.f012_post_sign_projection_basis_v1();
  SELECT event.* INTO e FROM clinical.f012_projection_events event
  WHERE (event.id, event.control_id, event.applied_xid, event.receipt_id, event.resulting_version,
         event.admission_epoch, event.operation, event.request_digest)
    = (w.event_id, w.control_id, w.tx_id, w.receipt_id, p_receipt_version, w.admission_epoch,
       'updatePrescription', w.request_digest)
    AND (b.control_id, b.signed_revision_id, b.prescription_version, b.control_version)
      = (w.control_id, w.signed_revision_id, w.clinical_version, p_receipt_version);
  IF NOT FOUND OR clinical.f012_projection_receipt_v1(e, true) IS NOT TRUE
    OR clinical.f012_projection_current_v1(e) IS NOT TRUE THEN RETURN false; END IF;
  PERFORM pg_catalog.set_config('shifaa.f012_post_projection_control', e.control_id::text, true);
  PERFORM pg_catalog.set_config('shifaa.f012_post_projection_event', e.id::text, true);
  PERFORM pg_catalog.set_config('shifaa.f012_post_projection_outbox', e.outbox_id::text, true);
  -- This is executed only after the protected original receipt is completed
  -- by T017 on the same connection, not under a broader commit-time role.
  SET CONSTRAINTS platform.f012_projection_outbox_requires_event,
    clinical.f012_projection_event_requires_commit IMMEDIATE;
  SET CONSTRAINTS platform.f012_projection_outbox_requires_event,
    clinical.f012_projection_event_requires_commit DEFERRED;
  DELETE FROM clinical.f012_post_projection_witnesses WHERE tx_id = w.tx_id AND phase = 'applied';
  RETURN FOUND;
END
$fn$;

-- Keep lock-only grants from becoming DML if an unrelated permissive policy
-- changes later. There is no signed/clinical-value write privilege here.
CREATE POLICY f012_post_projection_lock_only_1 ON clinical.prescriptions
  AS RESTRICTIVE FOR UPDATE TO shifaa_f012_post_projection_executor USING (true) WITH CHECK (false);
CREATE POLICY f012_post_projection_lock_only_2 ON clinical.encounters
  AS RESTRICTIVE FOR UPDATE TO shifaa_f012_post_projection_executor USING (true) WITH CHECK (false);
CREATE POLICY f012_post_projection_lock_only_3 ON identity.patients
  AS RESTRICTIVE FOR UPDATE TO shifaa_f012_post_projection_executor USING (true) WITH CHECK (false);
CREATE POLICY f012_post_projection_lock_only_4 ON identity.people
  AS RESTRICTIVE FOR UPDATE TO shifaa_f012_post_projection_executor USING (true) WITH CHECK (false);
CREATE POLICY f012_post_projection_lock_only_5 ON clinical.medication_statements
  AS RESTRICTIVE FOR UPDATE TO shifaa_f012_post_projection_executor USING (true) WITH CHECK (false);

REVOKE ALL ON FUNCTION
  clinical.f012_witness_post_projection_reservation_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, uuid, uuid, uuid, uuid, text, text),
  clinical.f012_post_projection_no_committed_witness_v1(),
  clinical.f012_post_projection_scope_v1(),
  clinical.f012_bind_post_sign_projection_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, uuid, uuid, uuid, text[]),
  clinical.f012_post_sign_projection_basis_v1(),
  clinical.f012_post_projection_ms_v1(timestamptz),
  clinical.f012_post_projection_check_history_v1(uuid),
  clinical.f012_post_projection_grant_v1(uuid, integer, text, uuid, text, timestamptz),
  clinical.f012_lock_post_sign_projection_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, uuid, uuid, uuid),
  clinical.f012_inspect_post_sign_projection_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, uuid, uuid, uuid),
  clinical.f012_apply_post_sign_projection_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, uuid, uuid, uuid, text, uuid, integer, integer, integer, boolean, uuid[], uuid[], text, bigint, bigint, bigint, uuid),
  clinical.f012_assert_post_sign_projection_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, uuid, uuid, uuid, text, uuid),
  clinical.f012_reauthorize_post_sign_projection_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, uuid, uuid, uuid, text, integer),
  clinical.f012_finalize_post_sign_projection_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, uuid, uuid, uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role, shifaa_worker, shifaa_api;
GRANT CREATE ON SCHEMA clinical TO shifaa_f012_post_projection_executor;
ALTER FUNCTION clinical.f012_witness_post_projection_reservation_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, uuid, uuid, uuid, uuid, text, text)
  OWNER TO shifaa_f012_post_projection_executor;
ALTER FUNCTION clinical.f012_post_projection_no_committed_witness_v1()
  OWNER TO shifaa_f012_post_projection_executor;
ALTER FUNCTION clinical.f012_post_projection_scope_v1()
  OWNER TO shifaa_f012_post_projection_executor;
ALTER FUNCTION clinical.f012_bind_post_sign_projection_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, uuid, uuid, uuid, text[])
  OWNER TO shifaa_f012_post_projection_executor;
ALTER FUNCTION clinical.f012_post_sign_projection_basis_v1()
  OWNER TO shifaa_f012_post_projection_executor;
ALTER FUNCTION clinical.f012_post_projection_ms_v1(timestamptz)
  OWNER TO shifaa_f012_post_projection_executor;
ALTER FUNCTION clinical.f012_post_projection_check_history_v1(uuid)
  OWNER TO shifaa_f012_post_projection_executor;
ALTER FUNCTION clinical.f012_post_projection_grant_v1(uuid, integer, text, uuid, text, timestamptz)
  OWNER TO shifaa_f012_post_projection_executor;
ALTER FUNCTION clinical.f012_lock_post_sign_projection_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, uuid, uuid, uuid)
  OWNER TO shifaa_f012_post_projection_executor;
ALTER FUNCTION clinical.f012_inspect_post_sign_projection_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, uuid, uuid, uuid)
  OWNER TO shifaa_f012_post_projection_executor;
ALTER FUNCTION clinical.f012_apply_post_sign_projection_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, uuid, uuid, uuid, text, uuid, integer, integer, integer, boolean, uuid[], uuid[], text, bigint, bigint, bigint, uuid)
  OWNER TO shifaa_f012_post_projection_executor;
ALTER FUNCTION clinical.f012_assert_post_sign_projection_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, uuid, uuid, uuid, text, uuid)
  OWNER TO shifaa_f012_post_projection_executor;
ALTER FUNCTION clinical.f012_reauthorize_post_sign_projection_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, uuid, uuid, uuid, text, integer)
  OWNER TO shifaa_f012_post_projection_executor;
ALTER FUNCTION clinical.f012_finalize_post_sign_projection_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, uuid, uuid, uuid, uuid, integer)
  OWNER TO shifaa_f012_post_projection_executor;
REVOKE CREATE ON SCHEMA clinical FROM shifaa_f012_post_projection_executor;
GRANT EXECUTE ON FUNCTION
  clinical.f012_witness_post_projection_reservation_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, uuid, uuid, uuid, uuid, text, text),
  clinical.f012_lock_post_sign_projection_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, uuid, uuid, uuid),
  clinical.f012_inspect_post_sign_projection_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, uuid, uuid, uuid),
  clinical.f012_apply_post_sign_projection_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, uuid, uuid, uuid, text, uuid, integer, integer, integer, boolean, uuid[], uuid[], text, bigint, bigint, bigint, uuid),
  clinical.f012_assert_post_sign_projection_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, uuid, uuid, uuid, text, uuid),
  clinical.f012_reauthorize_post_sign_projection_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, uuid, uuid, uuid, text, integer),
  clinical.f012_finalize_post_sign_projection_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, uuid, uuid, uuid, uuid, integer)
  TO shifaa_api;

-- NATIVE ADMISSION PLAN (root-owned and not run by this candidate).
-- 1. Pin fresh and retained-restored predecessor installations on the accepted
--    isolated PG17/NAC-1 stack. Generate committed synthetic roots through
--    actual T039 signing in two independent facilities; a T038 structural
--    row is not service provenance. T040 supplies the separate cancel path.
--    Initialize exact scopes and authority under drained, offline T055
--    change control; keep one authorized signed root's subject clock absent.
-- 2. Capture canonical immutable prescription/revision/signature/P2/P3
--    digests, clinical and source versions, control/subject versions and
--    effect counts on an independent connection. Require A-DB writer
--    participation for current encounter/facility/person/care/policy inputs.
-- 3. On real current workforce-sensitive C2, exercise exact P and M selection,
--    mixed targets atomicity, withdrawal, wrong scope 403, authorized missing
--    clock 503, stale clinical/control CAS, unchanged clinical/P2/P3 records,
--    empty witness relation and original envelope replay without new effects.
--    Observe admissible lock phase/role in the private test instrumentation.
--    Serialize both permitted orderings of cancellation, authority changes and
--    projection currentness, and deny disclosure after terminal withdrawal.
-- 4. Inject separately at event/generation, audit, outbox and protected-receipt
--    finalization in a disposable harness. Independently observe rollback of
--    the entire metadata bundle. At the original-key unknown-commit boundary,
--    distinguish real COMMIT acknowledgement loss with independent committed
--    readback from pre-COMMIT failure; require current reauthorization and
--    exactly one outcome. An offline mocked receipt failure is neither.
-- 5. Preserve pinned receipts/provenance for installed review; separate later
--    sign-time release and subject reader acceptance. No real data or rollout.

COMMIT;
