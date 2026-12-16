BEGIN;

-- The API's ordinary prescription and revision RLS still owns content reads.
-- This executor can resolve only the current care root and separately visible links.
CREATE ROLE shifaa_f012_care_read_executor NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA clinical, platform TO shifaa_f012_care_read_executor;
GRANT EXECUTE ON FUNCTION platform.context_person_id(), platform.context_case_id(),
  platform.context_role(), platform.context_aal(), platform.context_action(), platform.context_purposes(),
  platform.f012_require_retained_admission_v1(uuid, uuid, boolean),
  platform.f012_retain_native_authority_v1(uuid, uuid, uuid, uuid, uuid, uuid, integer, bigint, bigint, text, text, uuid, text, uuid),
  clinical.feature_010_current_encounter_clinician_v1(uuid, boolean)
  TO shifaa_f012_care_read_executor;
GRANT SELECT (id, encounter_id, patient_id, facility_id, supersedes_prescription_id)
  ON clinical.prescriptions TO shifaa_f012_care_read_executor;

CREATE POLICY f012_care_read_exact_scope ON clinical.prescriptions
  FOR SELECT TO shifaa_f012_care_read_executor USING (
    session_user = 'shifaa_api'
    AND platform.context_role() = 'CLN'
    AND platform.context_aal() = 2
    AND platform.context_action() = 'getPrescription'
    AND platform.context_purposes() = ARRAY['care']::text[]
    AND clinical.feature_010_current_encounter_clinician_v1(encounter_id, false)
    AND (
      id = platform.context_case_id()
      OR (
        facility_id::text = pg_catalog.current_setting('shifaa.facility_id', true)
        AND patient_id::text = pg_catalog.current_setting('shifaa.f012_care_link_patient', true)
        AND (
          id::text = pg_catalog.current_setting('shifaa.f012_care_predecessor', true)
          OR supersedes_prescription_id::text = pg_catalog.current_setting('shifaa.f012_care_successor_of', true)
        )
      )
    )
  );

CREATE FUNCTION clinical.f012_resolve_care_read_facility_v1(p_deployment uuid, p_epoch uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET shifaa.test_now = ''
  SET shifaa.f012_care_link_patient = '' SET shifaa.f012_care_predecessor = ''
  SET shifaa.f012_care_successor_of = ''
AS $fn$
DECLARE
  facility uuid;
BEGIN
  PERFORM platform.f012_require_retained_admission_v1(p_deployment, p_epoch, false);
  SELECT prescription.facility_id INTO facility FROM clinical.prescriptions prescription
    WHERE prescription.id = platform.context_case_id();
  RETURN facility;
END;
$fn$;

CREATE FUNCTION clinical.f012_read_care_links_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_subject uuid, p_session uuid,
  p_person uuid, p_jwt_exp bigint, p_totp bigint, p_facility uuid, p_root uuid
)
RETURNS TABLE ("predecessorRef" uuid, "successorRef" uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET shifaa.test_now = ''
  SET shifaa.f012_care_link_patient = '' SET shifaa.f012_care_predecessor = ''
  SET shifaa.f012_care_successor_of = ''
AS $fn$
DECLARE
  root record;
BEGIN
  PERFORM platform.f012_retain_native_authority_v1(p_deployment, p_epoch, p_instance, p_subject,
    p_session, p_person, 2, p_jwt_exp, p_totp, 'workforce_sensitive', 'getPrescription',
    p_facility, 'care', p_root);
  SELECT prescription.patient_id, prescription.supersedes_prescription_id INTO root
    FROM clinical.prescriptions prescription
    WHERE prescription.id = p_root AND prescription.facility_id = p_facility;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Current care authority required' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.set_config('shifaa.f012_care_link_patient', root.patient_id::text, true);
  PERFORM pg_catalog.set_config('shifaa.f012_care_predecessor',
    COALESCE(root.supersedes_prescription_id::text, ''), true);
  PERFORM pg_catalog.set_config('shifaa.f012_care_successor_of', p_root::text, true);
  RETURN QUERY SELECT (
    SELECT predecessor.id FROM clinical.prescriptions predecessor
    WHERE predecessor.id = root.supersedes_prescription_id AND predecessor.facility_id = p_facility
      AND predecessor.patient_id = root.patient_id
  ), (
    SELECT successor.id FROM clinical.prescriptions successor
    WHERE successor.supersedes_prescription_id = p_root AND successor.facility_id = p_facility
      AND successor.patient_id = root.patient_id
  );
END;
$fn$;

REVOKE ALL ON FUNCTION clinical.f012_resolve_care_read_facility_v1(uuid, uuid),
  clinical.f012_read_care_links_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, shifaa_worker, shifaa_api;
GRANT CREATE ON SCHEMA clinical TO shifaa_f012_care_read_executor;
ALTER FUNCTION clinical.f012_resolve_care_read_facility_v1(uuid, uuid)
  OWNER TO shifaa_f012_care_read_executor;
ALTER FUNCTION clinical.f012_read_care_links_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid)
  OWNER TO shifaa_f012_care_read_executor;
REVOKE CREATE ON SCHEMA clinical FROM shifaa_f012_care_read_executor;
GRANT EXECUTE ON FUNCTION clinical.f012_resolve_care_read_facility_v1(uuid, uuid),
  clinical.f012_read_care_links_v1(uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid)
  TO shifaa_api;

COMMIT;
