-- Inactive T013 candidate. This file is outside migration discovery.
-- This unit covers the existing worker-driven recovery expiry writer.
BEGIN;

DO $$
BEGIN
  IF pg_catalog.pg_get_userbyid((SELECT proowner FROM pg_catalog.pg_proc
      WHERE oid = 'platform.purge_expired_continuity_decoys(timestamptz)'::regprocedure))
        NOT IN ('supabase_admin', 'postgres') THEN
    RAISE EXCEPTION 'Unexpected recovery expiry definer';
  END IF;
END
$$;

-- The worker keeps the existing entry point. Its definer alone can call this
-- bridge, which selects the authority from the provisioned singleton.
CREATE FUNCTION platform.f012_lock_recovery_expiry_v1()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  deployment uuid;
  epoch uuid;
BEGIN
  IF session_user <> 'shifaa_worker'
      OR pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'F012 recovery expiry admission denied' USING ERRCODE = '42501';
  END IF;
  SELECT admission.deployment_id, admission.admission_epoch INTO deployment, epoch
  FROM platform.f012_source_admission AS admission;
  IF NOT FOUND OR platform.f012_holds_admission_v1(deployment, epoch, false) THEN
    RAISE EXCEPTION 'F012 recovery expiry admission denied' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM platform.f012_source_admission AS admission
  WHERE admission.deployment_id = deployment AND admission.admission_epoch = epoch
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'F012 recovery expiry admission denied' USING ERRCODE = '42501';
  END IF;
  PERFORM platform.f012_require_retained_admission_v1(deployment, epoch, true);
END
$$;

REVOKE ALL ON FUNCTION platform.f012_lock_recovery_expiry_v1()
  FROM PUBLIC, shifaa_api, shifaa_worker, anon, authenticated, service_role;
GRANT CREATE ON SCHEMA platform TO shifaa_f012_fence_executor;
ALTER FUNCTION platform.f012_lock_recovery_expiry_v1() OWNER TO shifaa_f012_fence_executor;
REVOKE CREATE ON SCHEMA platform FROM shifaa_f012_fence_executor;
GRANT EXECUTE ON FUNCTION platform.f012_lock_recovery_expiry_v1() TO supabase_admin;

CREATE OR REPLACE FUNCTION platform.purge_expired_continuity_decoys(p_now timestamptz)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,identity AS $$
DECLARE removed integer;
BEGIN
  PERFORM platform.f012_lock_recovery_expiry_v1();
  UPDATE identity.continuity_cases
  SET status='expired',
      restriction_scope=CASE WHEN status='restricted_enrollment' THEN restriction_scope ELSE NULL END,
      bound_native_session_id=CASE WHEN status='restricted_enrollment' THEN bound_native_session_id ELSE NULL END,
      recovery_proof_grant_digest=NULL,
      recovery_proof_grant_expires_at=NULL,
      recovery_proof_grant_consumed_at=NULL,
      updated_at=p_now
  WHERE case_type='account_recovery'
    AND status IN ('requested','proof_required','restricted_enrollment')
    AND expires_at<=p_now;
  DELETE FROM identity.continuity_cases
  WHERE case_type='account_recovery' AND subject_person_id IS NULL AND status='expired'
    AND expires_at<=p_now-interval '24 hours';
  GET DIAGNOSTICS removed=ROW_COUNT;
  RETURN removed;
END
$$;

COMMIT;
