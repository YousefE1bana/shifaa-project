-- T027 resolves internal routing identifiers for authenticated synthetic
-- prescribing. The guarded mutation revalidates the tuple under its own locks.
BEGIN;

CREATE POLICY f012_prescribing_route_encounter ON clinical.encounters
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    session_user = 'shifaa_api'
    AND pg_catalog.current_setting('shifaa.f012_route_lookup', true) = 'true'
    AND clinical.feature_010_current_encounter_clinician_v1(id, false)
    AND (
      (platform.context_action() = 'createPrescription' AND id = platform.context_case_id())
      OR (platform.context_action() IN ('updatePrescription', 'runPrescriptionSafety')
        AND id = NULLIF(pg_catalog.current_setting('shifaa.f012_prescribing_encounter', true), '')::uuid)
    )
  );
CREATE POLICY f012_prescribing_route_patient ON identity.patients
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    session_user = 'shifaa_api'
    AND pg_catalog.current_setting('shifaa.f012_route_lookup', true) = 'true'
    AND record_status = 'active'
    AND EXISTS (SELECT FROM clinical.encounters encounter
      WHERE encounter.patient_person_id = person_id
        AND (encounter.id = platform.context_case_id() OR
          encounter.id = NULLIF(pg_catalog.current_setting('shifaa.f012_prescribing_encounter', true), '')::uuid))
  );
CREATE POLICY f012_prescribing_route_root ON clinical.prescriptions
  FOR SELECT TO shifaa_f012_prescribing_executor USING (
    session_user = 'shifaa_api'
    AND pg_catalog.current_setting('shifaa.f012_route_lookup', true) = 'true'
    AND platform.context_action() IN ('updatePrescription', 'runPrescriptionSafety')
    AND id = platform.context_case_id() AND prescriber_person_id = platform.context_person_id()
    AND clinical.feature_010_current_encounter_clinician_v1(encounter_id, false)
  );

CREATE FUNCTION clinical.f012_resolve_prescribing_scope_v1(p_deployment uuid, p_epoch uuid)
RETURNS TABLE("encounterId" uuid, "patientId" uuid, "managedPatientId" uuid, "facilityId" uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  actor uuid := platform.context_person_id();
  action text := platform.context_action();
  target uuid := platform.context_case_id();
  origin uuid;
BEGIN
  IF session_user <> 'shifaa_api' OR actor IS NULL OR target IS NULL
    OR platform.context_role() IS DISTINCT FROM 'CLN'
    OR platform.context_aal() IS DISTINCT FROM 2
    OR NOT COALESCE('care' = ANY(platform.context_purposes()), false)
    OR action IS NULL OR action NOT IN ('createPrescription', 'updatePrescription', 'runPrescriptionSafety')
    OR NOT EXISTS (SELECT FROM identity.people WHERE id = actor AND profile_status = 'active')
  THEN
    RETURN;
  END IF;
  PERFORM platform.f012_require_retained_admission_v1(p_deployment, p_epoch, false);
  PERFORM pg_catalog.set_config('shifaa.f012_route_lookup', 'true', true);
  IF action = 'createPrescription' THEN
    origin := target;
  ELSE
    SELECT root.encounter_id INTO origin FROM clinical.prescriptions root WHERE root.id = target;
  END IF;
  IF origin IS NOT NULL THEN
    PERFORM pg_catalog.set_config('shifaa.f012_prescribing_encounter', origin::text, true);
    RETURN QUERY SELECT encounter.id, encounter.patient_person_id, patient.id, encounter.facility_id
      FROM clinical.encounters encounter
      JOIN identity.patients patient ON patient.person_id = encounter.patient_person_id
      WHERE encounter.id = origin AND patient.record_status = 'active';
  END IF;
  PERFORM pg_catalog.set_config('shifaa.f012_prescribing_encounter', '', true);
  PERFORM pg_catalog.set_config('shifaa.f012_route_lookup', '', true);
END;
$function$;

REVOKE ALL ON FUNCTION clinical.f012_resolve_prescribing_scope_v1(uuid, uuid)
  FROM PUBLIC, authenticated, anon, service_role, shifaa_worker;
GRANT CREATE ON SCHEMA clinical TO shifaa_f012_prescribing_executor;
ALTER FUNCTION clinical.f012_resolve_prescribing_scope_v1(uuid, uuid) OWNER TO shifaa_f012_prescribing_executor;
REVOKE CREATE ON SCHEMA clinical FROM shifaa_f012_prescribing_executor;
GRANT EXECUTE ON FUNCTION clinical.f012_resolve_prescribing_scope_v1(uuid, uuid) TO shifaa_api;

COMMIT;
