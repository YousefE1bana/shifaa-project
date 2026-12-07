-- Inactive T013 onboarding unit, outside migration discovery.
BEGIN;

DO $$
BEGIN
  IF pg_catalog.pg_get_userbyid((SELECT proowner FROM pg_catalog.pg_proc
      WHERE oid = 'platform.register_identity_onboarding(uuid,text,text)'::regprocedure))
        NOT IN ('supabase_admin', 'postgres') THEN
    RAISE EXCEPTION 'Unexpected identity registration definer';
  END IF;
END
$$;

-- The existing registration definer checks the fence without acquiring it.
-- The Core API prepared commit must acquire it before locking its receipt.
CREATE FUNCTION platform.f012_require_online_writer_admission_v1()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  deployment uuid;
  epoch uuid;
BEGIN
  IF session_user <> 'shifaa_api'
      OR pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'F012 online writer admission denied' USING ERRCODE = '42501';
  END IF;
  SELECT admission.deployment_id, admission.admission_epoch INTO deployment, epoch
  FROM platform.f012_source_admission AS admission;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'F012 online writer admission denied' USING ERRCODE = '42501';
  END IF;
  PERFORM platform.f012_require_retained_admission_v1(deployment, epoch, true);
END
$$;

REVOKE ALL ON FUNCTION platform.f012_require_online_writer_admission_v1()
  FROM PUBLIC, shifaa_api, shifaa_worker, anon, authenticated, service_role;
GRANT CREATE ON SCHEMA platform TO shifaa_f012_fence_executor;
ALTER FUNCTION platform.f012_require_online_writer_admission_v1() OWNER TO shifaa_f012_fence_executor;
REVOKE CREATE ON SCHEMA platform FROM shifaa_f012_fence_executor;
GRANT EXECUTE ON FUNCTION platform.f012_require_online_writer_admission_v1() TO supabase_admin;

CREATE OR REPLACE FUNCTION platform.register_identity_onboarding(
  p_user_id uuid,
  p_handle text,
  p_locale text
) RETURNS TABLE(person_id uuid, patient_id uuid, relationship_id uuid, version integer)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog AS $$
DECLARE v_person_id uuid; v_patient_id uuid; v_relationship_id uuid; v_version integer;
BEGIN
  PERFORM platform.f012_require_online_writer_admission_v1();
  INSERT INTO identity.people(user_id, email_normalized, preferred_locale)
  VALUES (p_user_id, lower(p_handle), p_locale)
  ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id
  RETURNING id, identity.people.version INTO v_person_id, v_version;

  INSERT INTO identity.patients(person_id, medical_record_number)
  VALUES (v_person_id, 'SYN-' || upper(substr(replace(v_person_id::text, '-', ''), 1, 16)))
  ON CONFLICT ON CONSTRAINT patients_person_id_key DO UPDATE SET person_id = EXCLUDED.person_id
  RETURNING id INTO v_patient_id;

  INSERT INTO clinical.safety_source_generations
    (deployment_id, admission_epoch, producer_key, scope_key, contract_version, generation)
  SELECT d.deployment_id, d.admission_epoch, 'f011_allergy', v_patient_id::text, '1', 1
  FROM platform.f012_source_admission AS d
  ON CONFLICT (deployment_id, admission_epoch, producer_key, scope_key, contract_version)
  DO NOTHING;

  INSERT INTO identity.care_relationships(subject_patient_id, actor_person_id, relationship_type)
  VALUES (v_patient_id, v_person_id, 'self')
  ON CONFLICT (subject_patient_id) WHERE relationship_type = 'self' AND status = 'active'
  DO UPDATE SET actor_person_id = EXCLUDED.actor_person_id
  RETURNING id INTO v_relationship_id;

  RETURN QUERY SELECT v_person_id, v_patient_id, v_relationship_id, v_version;
END
$$;

COMMIT;
