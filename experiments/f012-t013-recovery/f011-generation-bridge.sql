-- Inactive bridge for F011 definer routines. The T009 functions retain
-- exclusive admission, enforce generation CAS and prevent double advances.
CREATE FUNCTION clinical.f012_f011_generation_v1(
  p_producer text, p_scope text, p_expected bigint
) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  deployment uuid;
  epoch uuid;
BEGIN
  IF session_user <> 'shifaa_api'
    OR p_producer IS NULL OR p_scope IS NULL
    OR NOT (
      (p_producer = 'f011_content_status' AND p_scope = 'deployment')
      OR (p_producer = 'f011_allergy' AND p_scope ~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$')
    ) THEN
    RAISE EXCEPTION 'F012 source generation denied' USING ERRCODE = '42501';
  END IF;
  SELECT admission.deployment_id, admission.admission_epoch INTO deployment, epoch
  FROM platform.f012_source_admission AS admission;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'F012 source generation denied' USING ERRCODE = '42501';
  END IF;
  IF p_expected IS NULL THEN
    RETURN clinical.f012_read_generation_v1(deployment, epoch, p_producer, p_scope, '1', true);
  END IF;
  RETURN clinical.f012_advance_generation_v1(deployment, epoch, p_producer, p_scope, '1', p_expected);
END
$$;

REVOKE ALL ON FUNCTION clinical.f012_f011_generation_v1(text, text, bigint)
  FROM PUBLIC, shifaa_api, shifaa_worker, anon, authenticated, service_role;
GRANT CREATE ON SCHEMA clinical TO shifaa_f012_fence_executor;
ALTER FUNCTION clinical.f012_f011_generation_v1(text, text, bigint)
  OWNER TO shifaa_f012_fence_executor;
REVOKE CREATE ON SCHEMA clinical FROM shifaa_f012_fence_executor;
GRANT EXECUTE ON FUNCTION clinical.f012_f011_generation_v1(text, text, bigint)
  TO shifaa_f011_executor;
