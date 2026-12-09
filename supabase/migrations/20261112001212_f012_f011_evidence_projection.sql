-- T025 producer-owned F011 status/head metadata for the admitted synthetic
-- profile. No protected body or public pagination is used.
BEGIN;

GRANT EXECUTE ON FUNCTION platform.f012_require_retained_admission_v1(uuid, uuid, boolean)
  TO shifaa_f011_executor;

CREATE FUNCTION clinical.f012_f011_evidence_batch_v1(
  p_deployment uuid, p_epoch uuid, p_encounter uuid, p_patient uuid, p_managed_patient uuid,
  p_producer text, p_after uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  facility uuid := NULLIF(pg_catalog.current_setting('shifaa.facility_id', true), '')::uuid;
  case_id uuid := NULLIF(pg_catalog.current_setting('shifaa.case_id', true), '')::uuid;
  native_session uuid := NULLIF(pg_catalog.current_setting('shifaa.session_id', true), '')::uuid;
  actor uuid := platform.context_person_id();
  action text := platform.context_action();
  instant timestamptz;
  members jsonb;
  prior_encounter text;
BEGIN
  IF session_user <> 'shifaa_api' OR actor IS NULL OR facility IS NULL
    OR platform.context_role() IS DISTINCT FROM 'CLN'
    OR COALESCE(platform.context_aal(), 0) < 2
    OR native_session IS NULL
    OR NOT COALESCE('care' = ANY(platform.context_purposes()), false)
    OR action IS NULL OR action NOT IN ('createPrescription', 'updatePrescription', 'runPrescriptionSafety')
    OR case_id IS NULL
    OR (action = 'createPrescription' AND case_id IS DISTINCT FROM p_encounter)
    OR p_producer IS NULL OR p_producer NOT IN ('f011_allergy', 'f011_content_status')
  THEN
    RAISE EXCEPTION 'Current prescribing evidence authority required' USING ERRCODE = '42501';
  END IF;
  PERFORM platform.f012_require_retained_admission_v1(p_deployment, p_epoch, false);
  IF NOT EXISTS (
    SELECT 1 FROM clinical.encounters AS encounter
    JOIN identity.patients AS patient
      ON patient.person_id = encounter.patient_person_id AND patient.id = p_managed_patient
    JOIN identity.people AS current_actor ON current_actor.id = actor
    WHERE encounter.id = p_encounter AND encounter.patient_person_id = p_patient
      AND encounter.facility_id = facility AND patient.record_status = 'active'
      AND current_actor.profile_status = 'active'
      AND current_actor.user_id = NULLIF(pg_catalog.current_setting('shifaa.principal', true), '')::uuid
  ) OR NOT clinical.feature_010_current_encounter_clinician_v1(p_encounter, false) THEN
    RAISE EXCEPTION 'Current prescribing evidence authority required' USING ERRCODE = '42501';
  END IF;

  IF p_producer = 'f011_allergy' THEN
    -- Use the original producer disclosure predicate for the same actor,
    -- facility and encounter. Restore the enclosing prescribing context.
    prior_encounter := pg_catalog.current_setting('shifaa.encounter_id', true);
    PERFORM pg_catalog.set_config('shifaa.action', 'listAllergies', true);
    PERFORM pg_catalog.set_config('shifaa.encounter_id', p_encounter::text, true);
    PERFORM 1 FROM clinical.f011_allergy_current_authority_v1(
      p_managed_patient, 'listAllergies', facility, p_encounter
    );
    PERFORM pg_catalog.set_config('shifaa.action', action, true);
    PERFORM pg_catalog.set_config('shifaa.encounter_id', COALESCE(prior_encounter, ''), true);

    WITH page AS MATERIALIZED (
      SELECT head.id, revision.id AS revision_id, revision.version, revision.verification_status,
        head.updated_at
      FROM clinical.allergy_heads AS head
      JOIN clinical.allergies AS revision
        ON revision.id = head.current_revision_id AND revision.allergy_id = head.id
          AND revision.patient_id = head.patient_id AND revision.version = head.current_version
      WHERE head.patient_id = p_managed_patient AND (p_after IS NULL OR head.id > p_after)
      ORDER BY head.id
      LIMIT 200
    )
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'id', page.id, 'revisionId', page.revision_id, 'version', page.version::text,
      'state', page.verification_status,
      'updatedAt', pg_catalog.to_char(page.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    ) ORDER BY page.id), '[]'::jsonb) INTO members FROM page;
  ELSE
    IF NOT clinical.f011_lock_clinic_content_scope_v1(facility, actor) THEN
      RAISE EXCEPTION 'Current prescribing evidence authority required' USING ERRCODE = '42501';
    END IF;
    instant := pg_catalog.clock_timestamp();
    IF NOT EXISTS (
      SELECT 1 FROM clinical.content_governance_authorities AS authority
      WHERE authority.person_id = actor AND authority.action = 'listClinicalContent'
        AND authority.capacity IS NULL AND authority.content_type = 'synthetic'
        AND authority.facility_id = facility AND authority.status = 'active'
        AND authority.valid_from <= instant
        AND (authority.valid_until IS NULL OR authority.valid_until > instant)
    ) THEN
      RETURN pg_catalog.jsonb_build_object('state', 'unavailable');
    END IF;

    -- Select the current head before applying eligibility or a cursor, so a
    -- revoked current release cannot cause an ancestor to reappear.
    WITH candidates AS (
      SELECT release.id, release.artifact_version, release.artifact_digest, release.published_at,
        pg_catalog.row_number() OVER (
          PARTITION BY release.series_id
          ORDER BY release.effective_at DESC, release.artifact_version DESC, release.id DESC
        ) AS series_rank
      FROM clinical.content_releases AS release
      JOIN clinical.content_series AS series ON series.id = release.series_id
      WHERE release.synthetic AND series.content_type = 'synthetic'
        AND release.status = 'published' AND release.effective_at <= instant
        AND EXISTS (
          SELECT 1 FROM clinical.content_governance_authorities AS authority
          WHERE authority.person_id = actor AND authority.action = 'listClinicalContent'
            AND authority.capacity IS NULL AND authority.content_type = series.content_type
            AND authority.governed_content_key = series.governed_content_key
            AND authority.effective_scope_key = series.effective_scope_key
            AND authority.facility_id = facility AND authority.status = 'active'
            AND authority.valid_from <= instant
            AND (authority.valid_until IS NULL OR authority.valid_until > instant)
        )
        AND NOT EXISTS (
          SELECT 1 FROM clinical.content_releases AS successor
          WHERE successor.supersedes_release_id = release.id
            AND successor.status = 'published' AND successor.effective_at <= instant
        )
    ), page AS MATERIALIZED (
      SELECT candidate.id, candidate.artifact_version, candidate.artifact_digest, candidate.published_at
      FROM candidates AS candidate
      WHERE candidate.series_rank = 1 AND (p_after IS NULL OR candidate.id > p_after)
        AND clinical.f011_release_current_eligibility_v1(candidate.id)
      ORDER BY candidate.id
      LIMIT 200
    )
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'id', page.id, 'revisionId', page.id, 'version', page.artifact_version::text, 'state', 'effective',
      'digest', pg_catalog.encode(page.artifact_digest, 'hex'),
      'updatedAt', pg_catalog.to_char(page.published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    ) ORDER BY page.id), '[]'::jsonb) INTO members FROM page;
  END IF;

  RETURN pg_catalog.jsonb_build_object('state', 'scanned', 'members', members);
END
$fn$;

REVOKE ALL ON FUNCTION clinical.f012_f011_evidence_batch_v1(uuid, uuid, uuid, uuid, uuid, text, uuid)
  FROM PUBLIC, authenticated, anon, service_role, shifaa_worker;
GRANT CREATE ON SCHEMA clinical TO shifaa_f011_executor;
ALTER FUNCTION clinical.f012_f011_evidence_batch_v1(uuid, uuid, uuid, uuid, uuid, text, uuid)
  OWNER TO shifaa_f011_executor;
REVOKE CREATE ON SCHEMA clinical FROM shifaa_f011_executor;
GRANT EXECUTE ON FUNCTION clinical.f012_f011_evidence_batch_v1(uuid, uuid, uuid, uuid, uuid, text, uuid)
  TO shifaa_api;

COMMIT;
