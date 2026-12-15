-- Catalog checks complement the installed connection and route assertions.
WITH boundaries(name, holds) AS (
  VALUES
    ('forced-cancellation-rls', (
      SELECT relrowsecurity AND relforcerowsecurity FROM pg_class
      WHERE oid = 'clinical.f012_prescription_cancellations'::regclass
    )),
    ('executor-role-isolation', (
      SELECT count(*) = 2 AND bool_and(NOT rolcanlogin AND NOT rolinherit AND NOT rolbypassrls AND NOT rolsuper)
      FROM pg_roles WHERE rolname IN ('shifaa_f012_cancel_executor', 'shifaa_f012_care_read_executor')
    )),
    ('protected-reason', NOT EXISTS (
      SELECT FROM unnest(ARRAY['anon', 'authenticated', 'service_role', 'shifaa_api',
        'shifaa_worker', 'shifaa_f012_cancel_executor', 'shifaa_f012_care_read_executor']) role_name
      WHERE has_column_privilege(role_name, 'clinical.f012_prescription_cancellations', 'reason_ciphertext', 'SELECT')
    )),
    ('care-link-reader-is-read-only',
      NOT has_any_column_privilege('shifaa_f012_care_read_executor', 'clinical.prescriptions', 'UPDATE')
      AND NOT has_any_column_privilege('shifaa_f012_care_read_executor', 'clinical.prescription_revisions', 'SELECT')
      AND NOT has_table_privilege('shifaa_f012_care_read_executor', 'clinical.prescriptions', 'INSERT, DELETE')
    ),
    ('restricted-endpoint-execution', NOT EXISTS (
      SELECT FROM pg_proc routine
      CROSS JOIN unnest(ARRAY['anon', 'authenticated', 'service_role', 'shifaa_worker']) role_name
      WHERE routine.pronamespace = 'clinical'::regnamespace
        AND routine.proname IN ('f012_apply_cancel_v1', 'f012_resolve_cancel_scope_v1',
          'f012_lock_cancel_target_v1', 'f012_authorize_cancel_replay_v1',
          'f012_resolve_care_read_facility_v1', 'f012_read_care_links_v1')
        AND has_function_privilege(role_name, routine.oid, 'EXECUTE')
    )),
    ('deferred-cancellation-receipt', EXISTS (
      SELECT FROM pg_trigger
      WHERE tgrelid = 'clinical.f012_prescription_cancellations'::regclass
        AND tgconstraint <> 0 AND tgdeferrable AND tginitdeferred
        AND tgfoid = 'clinical.f012_cancel_require_commit_v1()'::regprocedure
    ))
)
SELECT 'T040|' || name || '|' || CASE WHEN holds THEN 'pass' ELSE 'fail' END
FROM boundaries ORDER BY name;

SELECT 'T040_SCHEMA_COMPLETE';
