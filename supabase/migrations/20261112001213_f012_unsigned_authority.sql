-- T026. The unsigned writer runs under a non-owner executor. No client role
-- can assume it or execute its internal policy helpers.
BEGIN;

DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_catalog.pg_roles WHERE rolname = 'shifaa_f012_prescribing_executor'
  ) THEN
    CREATE ROLE shifaa_f012_prescribing_executor NOLOGIN NOSUPERUSER NOCREATEDB
      NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  END IF;
  IF EXISTS (
    SELECT FROM pg_catalog.pg_roles WHERE rolname = 'shifaa_f012_prescribing_executor'
      AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolinherit OR rolreplication OR rolbypassrls)
  ) OR EXISTS (
    SELECT FROM pg_catalog.pg_auth_members membership
    JOIN pg_catalog.pg_roles role ON role.oid IN (membership.roleid, membership.member)
    WHERE role.rolname = 'shifaa_f012_prescribing_executor'
  ) THEN
    RAISE EXCEPTION 'Ineligible F012 unsigned prescribing executor';
  END IF;
END
$migration$;

GRANT USAGE ON SCHEMA clinical, identity, platform TO shifaa_f012_prescribing_executor;
GRANT EXECUTE ON FUNCTION platform.f012_require_retained_admission_v1(uuid, uuid, boolean),
  platform.context_person_id(), platform.context_case_id(), platform.context_role(),
  platform.context_aal(), platform.context_purposes(), platform.context_action(),
  clinical.feature_010_current_encounter_clinician_v1(uuid, boolean)
  TO shifaa_f012_prescribing_executor;

-- Keep the correction permission distinct from draft creation. The pair
-- binds both authorization targets and grants no general prescription access.
CREATE TABLE clinical.f012_correction_permissions (
  deployment_id uuid NOT NULL,
  admission_epoch uuid NOT NULL,
  incoming_encounter_id uuid NOT NULL,
  predecessor_prescription_id uuid NOT NULL,
  patient_id uuid NOT NULL,
  facility_id uuid NOT NULL,
  prescribing_person_id uuid NOT NULL REFERENCES identity.people(id) ON DELETE RESTRICT,
  valid_from timestamptz NOT NULL,
  valid_until timestamptz NOT NULL,
  revoked_at timestamptz,
  authority_ref text NOT NULL CHECK (char_length(btrim(authority_ref)) BETWEEN 1 AND 200),
  PRIMARY KEY (deployment_id, admission_epoch, incoming_encounter_id, predecessor_prescription_id, prescribing_person_id),
  FOREIGN KEY (incoming_encounter_id, patient_id, facility_id)
    REFERENCES clinical.encounters(id, patient_person_id, facility_id) ON DELETE RESTRICT,
  FOREIGN KEY (predecessor_prescription_id, patient_id, facility_id)
    REFERENCES clinical.prescriptions(id, patient_id, facility_id) ON DELETE RESTRICT,
  CHECK (valid_from < valid_until)
);

ALTER TABLE clinical.f012_correction_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical.f012_correction_permissions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON clinical.f012_correction_permissions FROM PUBLIC, authenticated, anon, service_role, shifaa_api;
GRANT SELECT ON clinical.f012_correction_permissions TO shifaa_f012_prescribing_executor;
CREATE POLICY f012_current_correction_target ON clinical.f012_correction_permissions
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    session_user = 'shifaa_api'
    AND platform.context_role() = 'CLN' AND platform.context_aal() = 2
    AND 'care' = ANY(platform.context_purposes())
    AND platform.context_action() = 'createPrescription'
    AND platform.context_case_id() = incoming_encounter_id
    AND platform.context_person_id() = prescribing_person_id
    AND facility_id = NULLIF(pg_catalog.current_setting('shifaa.facility_id', true), '')::uuid
    AND deployment_id = NULLIF(pg_catalog.current_setting('shifaa.f012_prescribing_deployment', true), '')::uuid
    AND admission_epoch = NULLIF(pg_catalog.current_setting('shifaa.f012_prescribing_epoch', true), '')::uuid
  );

CREATE FUNCTION clinical.f012_keep_correction_permission_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Prescribing permission history is immutable' USING ERRCODE = '23514';
  END IF;
  PERFORM platform.f012_require_retained_admission_v1(NEW.deployment_id, NEW.admission_epoch, true);
  IF TG_OP = 'UPDATE' AND (
    OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
    OR (to_jsonb(NEW) - 'revoked_at') IS DISTINCT FROM (to_jsonb(OLD) - 'revoked_at')
  ) THEN
    RAISE EXCEPTION 'Prescribing permission history is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION clinical.f012_keep_correction_permission_v1() FROM PUBLIC;
CREATE TRIGGER f012_correction_admitted_write
  BEFORE INSERT OR UPDATE OR DELETE ON clinical.f012_correction_permissions
  FOR EACH ROW EXECUTE FUNCTION clinical.f012_keep_correction_permission_v1();

CREATE FUNCTION clinical.f012_require_unsigned_context_v1(p_deployment uuid, p_epoch uuid)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $function$
BEGIN
  IF session_user <> 'shifaa_api'
    OR platform.context_role() IS DISTINCT FROM 'CLN'
    OR platform.context_aal() IS DISTINCT FROM 2
    OR NOT COALESCE('care' = ANY(platform.context_purposes()), false)
    OR platform.context_person_id() IS NULL OR platform.context_case_id() IS NULL
    OR NULLIF(pg_catalog.current_setting('shifaa.session_id', true), '') IS NULL
    OR NULLIF(pg_catalog.current_setting('shifaa.principal', true), '') IS NULL
    OR NULLIF(pg_catalog.current_setting('shifaa.facility_id', true), '') IS NULL
    OR platform.context_action() IS NULL
    OR platform.context_action() NOT IN ('createPrescription', 'updatePrescription', 'runPrescriptionSafety')
  THEN
    RAISE EXCEPTION 'Current prescribing authority required' USING ERRCODE = '42501';
  END IF;
  PERFORM platform.f012_require_retained_admission_v1(p_deployment, p_epoch, true);
  PERFORM pg_catalog.set_config('shifaa.f012_prescribing_deployment', p_deployment::text, true);
  PERFORM pg_catalog.set_config('shifaa.f012_prescribing_epoch', p_epoch::text, true);
END;
$function$;
REVOKE ALL ON FUNCTION clinical.f012_require_unsigned_context_v1(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION clinical.f012_require_unsigned_context_v1(uuid, uuid)
  TO shifaa_f012_prescribing_executor;

GRANT SELECT (id, patient_person_id, facility_id, status), UPDATE (id)
  ON clinical.encounters TO shifaa_f012_prescribing_executor;
GRANT SELECT (id, person_id, record_status) ON identity.patients TO shifaa_f012_prescribing_executor;
GRANT SELECT (id, user_id, profile_status) ON identity.people TO shifaa_f012_prescribing_executor;

CREATE POLICY f012_prescribing_own_encounter ON clinical.encounters
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    session_user = 'shifaa_api'
    AND id = NULLIF(pg_catalog.current_setting('shifaa.f012_prescribing_encounter', true), '')::uuid
    AND facility_id = NULLIF(pg_catalog.current_setting('shifaa.facility_id', true), '')::uuid
    AND clinical.feature_010_current_encounter_clinician_v1(id, false)
  );
CREATE POLICY f012_prescribing_lock_encounter ON clinical.encounters
  FOR UPDATE TO shifaa_f012_prescribing_executor USING (
    session_user = 'shifaa_api'
    AND id = NULLIF(pg_catalog.current_setting('shifaa.f012_prescribing_encounter', true), '')::uuid
    AND facility_id = NULLIF(pg_catalog.current_setting('shifaa.facility_id', true), '')::uuid
  ) WITH CHECK (false);
CREATE POLICY f012_prescribing_own_actor ON identity.people
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    session_user = 'shifaa_api'
    AND id = platform.context_person_id()
    AND user_id = NULLIF(pg_catalog.current_setting('shifaa.principal', true), '')::uuid
  );
CREATE POLICY f012_prescribing_exact_patient ON identity.patients
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    session_user = 'shifaa_api'
    AND id = NULLIF(pg_catalog.current_setting('shifaa.f012_prescribing_managed_patient', true), '')::uuid
    AND EXISTS (SELECT FROM clinical.encounters encounter WHERE encounter.patient_person_id = person_id)
  );

GRANT SELECT (id, encounter_id, patient_id, facility_id, prescriber_person_id, status,
  current_revision_id, version, expires_at, signed_revision_id, supersedes_prescription_id,
  replacement_intent_predecessor_id, replacement_intent_expected_version), UPDATE (id)
  ON clinical.prescriptions TO shifaa_f012_prescribing_executor;
CREATE POLICY f012_prescribing_exact_aggregate ON clinical.prescriptions
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    session_user = 'shifaa_api' AND platform.context_person_id() = prescriber_person_id
    AND facility_id = NULLIF(pg_catalog.current_setting('shifaa.facility_id', true), '')::uuid
    AND clinical.feature_010_current_encounter_clinician_v1(encounter_id, false)
    AND (
      (
        platform.context_action() IN ('updatePrescription', 'runPrescriptionSafety')
        AND id = platform.context_case_id()
      ) OR (
        platform.context_action() = 'createPrescription'
        AND (
          (encounter_id = platform.context_case_id()
           AND id = NULLIF(pg_catalog.current_setting('shifaa.f012_prescribing_root', true), '')::uuid)
          OR EXISTS (
            SELECT FROM clinical.f012_correction_permissions permission
            WHERE permission.predecessor_prescription_id = id
              AND permission.incoming_encounter_id = platform.context_case_id()
              AND permission.prescribing_person_id = prescriber_person_id
              AND permission.valid_from <= pg_catalog.clock_timestamp()
              AND permission.valid_until > pg_catalog.clock_timestamp()
              AND permission.revoked_at IS NULL
          )
        )
      )
    )
  );
CREATE POLICY f012_prescribing_lock_aggregate ON clinical.prescriptions
  FOR UPDATE TO shifaa_f012_prescribing_executor USING (
    session_user = 'shifaa_api' AND platform.context_person_id() = prescriber_person_id
    AND facility_id = NULLIF(pg_catalog.current_setting('shifaa.facility_id', true), '')::uuid
    AND id IN (
      NULLIF(pg_catalog.current_setting('shifaa.f012_prescribing_root', true), '')::uuid,
      NULLIF(pg_catalog.current_setting('shifaa.f012_prescribing_predecessor', true), '')::uuid
    )
  ) WITH CHECK (false);

GRANT SELECT (id, prescription_id, prescription_version, content_digest, payload_contract_id,
  payload_key_ref, payload_nonce, payload_ciphertext, payload_auth_tag)
  ON clinical.prescription_revisions TO shifaa_f012_prescribing_executor;
CREATE POLICY f012_prescribing_exact_protected_revision ON clinical.prescription_revisions
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    prescription_id = NULLIF(pg_catalog.current_setting('shifaa.f012_prescribing_root', true), '')::uuid
    AND EXISTS (SELECT FROM clinical.prescriptions root
      WHERE root.id = prescription_id AND root.current_revision_id = clinical.prescription_revisions.id)
  );

CREATE FUNCTION clinical.f012_lock_unsigned_target_v1(
  p_deployment uuid, p_epoch uuid, p_encounter uuid, p_root uuid, p_predecessor uuid, p_replay boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  candidate uuid := p_predecessor;
  retained uuid[];
  action text := platform.context_action();
  result jsonb;
BEGIN
  PERFORM clinical.f012_require_unsigned_context_v1(p_deployment, p_epoch);
  IF p_replay IS NULL OR p_encounter IS NULL OR (
    action = 'createPrescription' AND
    (platform.context_case_id() IS DISTINCT FROM p_encounter OR p_replay <> (p_root IS NOT NULL))
  ) OR (
    action <> 'createPrescription'
    AND (p_root IS DISTINCT FROM platform.context_case_id() OR p_predecessor IS NOT NULL)
  ) OR (p_replay AND p_predecessor IS NOT NULL)
  THEN
    RAISE EXCEPTION 'Current prescribing authority required' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('shifaa.f012_prescribing_root', COALESCE(p_root::text, ''), true);
  IF p_replay AND action = 'createPrescription' THEN
    SELECT root.replacement_intent_predecessor_id INTO candidate
    FROM clinical.prescriptions root
    WHERE root.id = p_root AND root.encounter_id = p_encounter;
  END IF;
  PERFORM pg_catalog.set_config('shifaa.f012_prescribing_predecessor', COALESCE(candidate::text, ''), true);
  SELECT array_agg(acquired.id) INTO retained FROM (
    SELECT root.id FROM clinical.prescriptions root
    WHERE root.id IN (p_root, candidate)
    ORDER BY root.id FOR UPDATE
  ) acquired;
  IF (p_root IS NOT NULL AND NOT COALESCE(p_root = ANY(retained), false))
    OR (candidate IS NOT NULL AND NOT COALESCE(candidate = ANY(retained), false))
  THEN
    RAISE EXCEPTION 'Current prescribing authority required' USING ERRCODE = '42501';
  END IF;
  IF p_root IS NULL THEN RETURN NULL; END IF;
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'id', root.id, 'revisionId', revision.id, 'version', root.version, 'status', root.status,
    'contentHash', encode(revision.content_digest, 'hex'),
    'content', jsonb_build_object(
      'contractId', revision.payload_contract_id, 'keyRef', revision.payload_key_ref,
      'nonce', encode(revision.payload_nonce, 'base64'),
      'ciphertext', encode(revision.payload_ciphertext, 'base64'),
      'authTag', encode(revision.payload_auth_tag, 'base64')
    ),
    'replacementIntent', CASE WHEN root.replacement_intent_predecessor_id IS NOT NULL THEN
      jsonb_build_object('predecessorPrescriptionRef', root.replacement_intent_predecessor_id,
        'expectedPredecessorVersion', root.replacement_intent_expected_version) END
  )) INTO result
  FROM clinical.prescriptions root
  JOIN clinical.prescription_revisions revision ON revision.id = root.current_revision_id
    AND revision.prescription_id = root.id AND revision.prescription_version = root.version
  WHERE root.id = p_root AND root.encounter_id = p_encounter;
  RETURN result;
END;
$function$;

CREATE FUNCTION clinical.f012_check_prescribing_authority_v1(
  p_deployment uuid, p_epoch uuid, p_encounter uuid, p_patient uuid, p_managed_patient uuid,
  p_root uuid, p_version integer, p_revision uuid, p_predecessor uuid, p_predecessor_version integer,
  p_phase text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  actor uuid := platform.context_person_id();
  facility uuid := NULLIF(pg_catalog.current_setting('shifaa.facility_id', true), '')::uuid;
  action text := platform.context_action();
  origin record;
  predecessor record;
BEGIN
  PERFORM clinical.f012_require_unsigned_context_v1(p_deployment, p_epoch);
  IF p_phase IS NULL OR p_phase NOT IN ('retain', 'effect', 'receipt', 'replay')
    OR p_encounter IS NULL OR p_patient IS NULL OR p_managed_patient IS NULL
    OR (p_predecessor IS NULL) <> (p_predecessor_version IS NULL)
    OR (p_predecessor IS NOT NULL AND action <> 'createPrescription')
    OR (action = 'createPrescription' AND p_encounter IS DISTINCT FROM platform.context_case_id())
    OR (action <> 'createPrescription' AND p_phase <> 'retain' AND p_root IS DISTINCT FROM platform.context_case_id())
    OR NOT EXISTS (SELECT FROM identity.people WHERE id = actor AND profile_status = 'active')
  THEN
    RAISE EXCEPTION 'Current prescribing authority required' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('shifaa.f012_prescribing_encounter', p_encounter::text, true);
  PERFORM pg_catalog.set_config('shifaa.f012_prescribing_managed_patient', p_managed_patient::text, true);
  IF p_phase = 'retain' THEN
    PERFORM encounter.id FROM clinical.encounters encounter WHERE encounter.id = p_encounter FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Current prescribing authority required' USING ERRCODE = '42501';
    END IF;
  END IF;
  SELECT encounter.patient_person_id, encounter.facility_id, encounter.status INTO origin
  FROM clinical.encounters encounter WHERE encounter.id = p_encounter;
  IF NOT FOUND OR origin.patient_person_id IS DISTINCT FROM p_patient
    OR origin.facility_id IS DISTINCT FROM facility
    OR (p_phase <> 'replay' AND origin.status IS DISTINCT FROM 'open')
    OR NOT EXISTS (
      SELECT FROM identity.patients patient
      WHERE patient.id = p_managed_patient AND patient.person_id = p_patient AND patient.record_status = 'active'
    )
  THEN
    RAISE EXCEPTION 'Current prescribing authority required' USING ERRCODE = '42501';
  END IF;
  IF p_root IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT FROM clinical.prescriptions root
      WHERE root.id = p_root AND root.patient_id = p_patient AND root.encounter_id = p_encounter
        AND root.facility_id = facility AND root.prescriber_person_id = actor
        AND root.version = p_version AND root.current_revision_id = p_revision
    ) THEN
      RAISE EXCEPTION 'Current prescribing authority required' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF p_predecessor IS NOT NULL THEN
    SELECT root.version, root.status, root.signed_revision_id INTO predecessor
    FROM clinical.prescriptions root
    JOIN clinical.f012_correction_permissions permission ON permission.predecessor_prescription_id = root.id
      AND permission.patient_id = p_patient AND permission.facility_id = facility
      AND permission.incoming_encounter_id = p_encounter AND permission.prescribing_person_id = actor
    WHERE root.id = p_predecessor AND root.patient_id = p_patient AND root.facility_id = facility
      AND root.prescriber_person_id = actor AND permission.revoked_at IS NULL
      AND permission.valid_from <= pg_catalog.clock_timestamp()
      AND permission.valid_until > pg_catalog.clock_timestamp();
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Current prescribing authority required' USING ERRCODE = '42501';
    END IF;
    IF p_phase <> 'replay' AND (
      predecessor.version <> p_predecessor_version OR predecessor.status <> 'signed'
      OR predecessor.signed_revision_id IS NULL
    ) THEN
      RAISE EXCEPTION 'Current prescribing version required' USING ERRCODE = 'P0412';
    END IF;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION clinical.f012_lock_unsigned_target_v1(uuid, uuid, uuid, uuid, uuid, boolean),
  clinical.f012_check_prescribing_authority_v1(uuid, uuid, uuid, uuid, uuid, uuid, integer, uuid, uuid, integer, text)
  FROM PUBLIC, authenticated, anon, service_role, shifaa_worker;
GRANT CREATE ON SCHEMA clinical TO shifaa_f012_prescribing_executor;
ALTER FUNCTION clinical.f012_lock_unsigned_target_v1(uuid, uuid, uuid, uuid, uuid, boolean)
  OWNER TO shifaa_f012_prescribing_executor;
ALTER FUNCTION clinical.f012_check_prescribing_authority_v1(uuid, uuid, uuid, uuid, uuid, uuid, integer, uuid, uuid, integer, text)
  OWNER TO shifaa_f012_prescribing_executor;
REVOKE CREATE ON SCHEMA clinical FROM shifaa_f012_prescribing_executor;
GRANT EXECUTE ON FUNCTION clinical.f012_lock_unsigned_target_v1(uuid, uuid, uuid, uuid, uuid, boolean),
  clinical.f012_check_prescribing_authority_v1(uuid, uuid, uuid, uuid, uuid, uuid, integer, uuid, uuid, integer, text)
  TO shifaa_api;

COMMIT;
