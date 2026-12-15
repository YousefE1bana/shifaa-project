-- Route the normal review API to one current synthetic originating facility.
-- The selected facility is a routing hint; every operation reauthorizes it.
BEGIN;

CREATE FUNCTION clinical.f012_resolve_review_route_facility_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_session uuid,
  p_jwt_exp bigint, p_totp bigint
) RETURNS TABLE (status text, facility_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  SET shifaa.facility_id = ''
AS $fn$
DECLARE
  actor uuid := NULLIF(pg_catalog.current_setting('shifaa.person_id', true), '')::uuid;
  subject uuid := NULLIF(pg_catalog.current_setting('shifaa.principal', true), '')::uuid;
  roster_id uuid;
  candidate uuid;
  selected uuid;
  checked_at timestamptz;
BEGIN
  IF session_user <> 'shifaa_api' OR platform.context_role() IS DISTINCT FROM 'PHA'
    OR platform.context_aal() IS DISTINCT FROM 2
    OR platform.context_purposes() IS DISTINCT FROM ARRAY['care']::text[]
    OR (platform.context_action() IN ('getOverrideReviewCases',
          'transitionOverrideReviewAssignment', 'decideOverride')) IS NOT TRUE
    OR (platform.context_action() <> 'getOverrideReviewCases' AND platform.context_case_id() IS NULL)
    OR NOT EXISTS (SELECT FROM identity.people person
      WHERE (person.id, person.user_id, person.profile_status) = (actor, subject, 'active'))
  THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid;
    RETURN;
  END IF;

  PERFORM platform.f012_require_retained_admission_v1(p_deployment, p_epoch, false);
  SELECT roster.id INTO roster_id
  FROM clinical.f012_reviewer_roster_versions roster
  WHERE (roster.deployment_id, roster.admission_epoch) = (p_deployment, p_epoch)
  ORDER BY roster.revision DESC LIMIT 1;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'unavailable'::text, NULL::uuid;
    RETURN;
  END IF;

  checked_at := pg_catalog.clock_timestamp();
  FOR candidate IN
    SELECT designation.facility_id FROM clinical.f012_reviewer_designations designation
    WHERE (designation.roster_version_id, designation.person_id, designation.user_id, designation.lane)
      = (roster_id, actor, subject, 'pharmacist')
  LOOP
    PERFORM pg_catalog.set_config('shifaa.facility_id', candidate::text, true);
    IF EXISTS (SELECT FROM clinical.f012_current_roster_for_actor_v1(
      p_deployment, p_epoch, actor, subject, candidate, 'pharmacist', checked_at
    ) proof WHERE proof.status = 'valid') THEN
      IF selected IS NOT NULL THEN
        RETURN QUERY SELECT 'invalid'::text, NULL::uuid;
        RETURN;
      END IF;
      selected := candidate;
    END IF;
  END LOOP;

  IF selected IS NULL THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid;
    RETURN;
  END IF;
  PERFORM pg_catalog.set_config('shifaa.facility_id', selected::text, true);
  PERFORM platform.f012_retain_native_authority_v1(
    p_deployment, p_epoch, p_instance, subject, p_session, actor, 2, p_jwt_exp, p_totp,
    'workforce_sensitive', platform.context_action(), selected, 'care', platform.context_case_id()
  );
  RETURN QUERY SELECT 'valid'::text, selected;
EXCEPTION WHEN insufficient_privilege THEN
  RETURN QUERY SELECT 'invalid'::text, NULL::uuid;
END;
$fn$;

REVOKE ALL ON FUNCTION clinical.f012_resolve_review_route_facility_v1(uuid,uuid,uuid,uuid,bigint,bigint)
  FROM PUBLIC, anon, authenticated, service_role, shifaa_worker, shifaa_api;
GRANT EXECUTE ON FUNCTION
  platform.f012_retain_native_authority_v1(uuid,uuid,uuid,uuid,uuid,uuid,integer,bigint,bigint,text,text,uuid,text,uuid)
  TO shifaa_f012_fence_executor;
GRANT CREATE ON SCHEMA clinical TO shifaa_f012_fence_executor;
ALTER FUNCTION clinical.f012_resolve_review_route_facility_v1(uuid,uuid,uuid,uuid,bigint,bigint)
  OWNER TO shifaa_f012_fence_executor;
REVOKE CREATE ON SCHEMA clinical FROM shifaa_f012_fence_executor;
GRANT EXECUTE ON FUNCTION clinical.f012_resolve_review_route_facility_v1(uuid,uuid,uuid,uuid,bigint,bigint)
  TO shifaa_api;

COMMIT;
