-- T015: isolated synthetic roster storage. No deployment or roster is seeded.
BEGIN;

CREATE TABLE clinical.f012_reviewer_roster_versions (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  deployment_id uuid NOT NULL REFERENCES platform.f012_source_admission(deployment_id),
  admission_epoch uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  manifest_digest text NOT NULL CHECK (manifest_digest ~ '^[0-9a-f]{64}$'),
  approved_by_ref uuid NOT NULL REFERENCES identity.people(id),
  provisioned_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  UNIQUE (deployment_id, admission_epoch, revision),
  FOREIGN KEY (deployment_id, admission_epoch)
    REFERENCES platform.f012_source_admission(deployment_id, admission_epoch)
);

CREATE TABLE clinical.f012_reviewer_designations (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  roster_version_id uuid NOT NULL REFERENCES clinical.f012_reviewer_roster_versions(id),
  person_id uuid NOT NULL REFERENCES identity.people(id),
  user_id uuid NOT NULL,
  facility_id uuid NOT NULL REFERENCES identity.facilities(id),
  lane text NOT NULL CHECK (lane IN ('pharmacist', 'second_physician')),
  designation_version integer NOT NULL CHECK (designation_version > 0),
  valid_from timestamptz NOT NULL CHECK (pg_catalog.isfinite(valid_from)),
  valid_until timestamptz NOT NULL CHECK (pg_catalog.isfinite(valid_until) AND valid_until > valid_from),
  revoked_at timestamptz,
  revocation_ref uuid REFERENCES identity.people(id),
  revocation_manifest_digest text CHECK (revocation_manifest_digest ~ '^[0-9a-f]{64}$'),
  UNIQUE (roster_version_id, person_id, user_id, facility_id, lane),
  CHECK ((revoked_at IS NULL) = (revocation_ref IS NULL)
    AND (revoked_at IS NULL) = (revocation_manifest_digest IS NULL))
);

CREATE INDEX f012_roster_designation_lineage ON clinical.f012_reviewer_designations
  (person_id, user_id, facility_id, lane, designation_version, roster_version_id);

ALTER TABLE clinical.f012_reviewer_roster_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical.f012_reviewer_roster_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE clinical.f012_reviewer_designations ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical.f012_reviewer_designations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON clinical.f012_reviewer_roster_versions, clinical.f012_reviewer_designations
  FROM PUBLIC, shifaa_api, shifaa_worker, anon, authenticated, service_role;

GRANT SELECT ON clinical.f012_reviewer_roster_versions, clinical.f012_reviewer_designations
  TO shifaa_f012_fence_executor;
CREATE POLICY f012_roster_executor_read ON clinical.f012_reviewer_roster_versions
  FOR SELECT TO shifaa_f012_fence_executor USING (true);
CREATE POLICY f012_designation_executor_read ON clinical.f012_reviewer_designations
  FOR SELECT TO shifaa_f012_fence_executor USING (true);

-- The offline deployment owner remains the trust root for provisioning, as for
-- prior governance imports. No application login can use its database session.
DO $roster$
DECLARE provisioner name;
BEGIN
  FOREACH provisioner IN ARRAY ARRAY['shifaa_owner', 'supabase_admin']::name[]
  LOOP
    IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = provisioner) THEN
      CONTINUE;
    END IF;
    EXECUTE pg_catalog.format(
      'GRANT SELECT, INSERT ON clinical.f012_reviewer_roster_versions, '
      'clinical.f012_reviewer_designations TO %I', provisioner);
    EXECUTE pg_catalog.format(
      'GRANT UPDATE (revoked_at, revocation_ref, revocation_manifest_digest) ON clinical.f012_reviewer_designations TO %I',
      provisioner);
    EXECUTE pg_catalog.format(
      'CREATE POLICY %I ON clinical.f012_reviewer_roster_versions TO %I USING (true) WITH CHECK (true)',
      'f012_roster_offline_' || provisioner, provisioner);
    EXECUTE pg_catalog.format(
      'CREATE POLICY %I ON clinical.f012_reviewer_designations TO %I USING (true) WITH CHECK (true)',
      'f012_designation_offline_' || provisioner, provisioner);
  END LOOP;
END
$roster$;

-- Reuse the actual retained tuple proof and the existing generation row/XID.
-- The sealed shifaa_api fence functions keep their original session boundary.
CREATE FUNCTION platform.f012_roster_writer_v1(
  p_deployment uuid, p_epoch uuid, p_expected bigint DEFAULT NULL
) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $writer$
DECLARE observed bigint;
BEGIN
  IF session_user NOT IN ('shifaa_owner', 'supabase_admin')
    OR pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'F012 roster writer denied' USING ERRCODE = '42501';
  END IF;
  IF p_expected IS NULL THEN
    IF platform.f012_holds_admission_v1(p_deployment, p_epoch, false) THEN
      RAISE EXCEPTION 'F012 roster writer requires first admission' USING ERRCODE = '42501';
    END IF;
    PERFORM 1 FROM platform.f012_source_admission
      WHERE deployment_id = p_deployment AND admission_epoch = p_epoch FOR UPDATE;
    PERFORM platform.f012_require_retained_admission_v1(p_deployment, p_epoch, true);
    SELECT generation INTO observed FROM clinical.safety_source_generations
      WHERE deployment_id = p_deployment AND admission_epoch = p_epoch
        AND producer_key = 'f012_reviewer_roster' AND scope_key = 'deployment'
        AND contract_version = '1' FOR UPDATE;
  ELSE
    PERFORM platform.f012_require_retained_admission_v1(p_deployment, p_epoch, true);
    UPDATE clinical.safety_source_generations
      SET generation = generation + 1, last_advance_xid = pg_catalog.pg_current_xact_id()
      WHERE deployment_id = p_deployment AND admission_epoch = p_epoch
        AND producer_key = 'f012_reviewer_roster' AND scope_key = 'deployment'
        AND contract_version = '1' AND generation = p_expected
        AND last_advance_xid IS DISTINCT FROM pg_catalog.pg_current_xact_id()
      RETURNING generation INTO observed;
  END IF;
  IF observed IS NULL THEN
    RAISE EXCEPTION 'F012 roster generation unavailable or stale' USING ERRCODE = '40001';
  END IF;
  RETURN observed;
END
$writer$;

CREATE FUNCTION clinical.f012_roster_eligible_v1(
  p_deployment uuid, p_epoch uuid, p_person uuid, p_user uuid,
  p_facility uuid, p_lane text, p_attending uuid, p_other_reviewer uuid,
  p_action_at timestamptz
) RETURNS TABLE (roster_revision integer, manifest_digest text, designation_version integer,
                 valid_until timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $eligibility$
BEGIN
  IF session_user <> 'shifaa_api'
    OR p_person::text IS DISTINCT FROM NULLIF(pg_catalog.current_setting('shifaa.person_id', true), '')
    OR p_user::text IS DISTINCT FROM NULLIF(pg_catalog.current_setting('shifaa.principal', true), '')
    OR p_facility::text IS DISTINCT FROM NULLIF(pg_catalog.current_setting('shifaa.facility_id', true), '')
    OR p_attending IS NULL OR p_attending = p_person OR p_other_reviewer = p_person
    OR p_action_at IS NULL OR NOT pg_catalog.isfinite(p_action_at)
    OR NOT EXISTS (
      SELECT FROM identity.people person
      WHERE person.id = p_person AND person.user_id = p_user AND person.profile_status = 'active'
    ) THEN
    RETURN;
  END IF;
  PERFORM platform.f012_require_retained_admission_v1(p_deployment, p_epoch, false);
  RETURN QUERY
    SELECT version.revision, version.manifest_digest, selected.designation_version, selected.valid_until
      FROM (
        SELECT r.id, r.revision, r.manifest_digest
        FROM clinical.f012_reviewer_roster_versions r
        WHERE r.deployment_id = p_deployment AND r.admission_epoch = p_epoch
        ORDER BY r.revision DESC LIMIT 1
      ) version
      JOIN clinical.f012_reviewer_designations selected ON selected.roster_version_id = version.id
      WHERE (selected.person_id, selected.user_id, selected.facility_id, selected.lane)
          = (p_person, p_user, p_facility, p_lane)
        AND selected.valid_from <= p_action_at AND p_action_at < selected.valid_until
        AND NOT EXISTS (
          SELECT FROM clinical.f012_reviewer_designations revoked
          JOIN clinical.f012_reviewer_roster_versions prior ON prior.id = revoked.roster_version_id
          WHERE prior.deployment_id = p_deployment AND prior.admission_epoch = p_epoch
            AND (revoked.person_id, revoked.user_id, revoked.facility_id, revoked.lane, revoked.designation_version)
                = (p_person, p_user, p_facility, p_lane, selected.designation_version)
            AND revoked.revoked_at IS NOT NULL
        );
END
$eligibility$;

-- Every version is appended once. A designation can only be attached in the
-- creation transaction, or changed once to record revocation. Check the
-- retained admission for both owner operations, including direct SQL.
CREATE FUNCTION clinical.f012_roster_guard_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $immutability$
DECLARE
  deployment uuid;
  epoch uuid;
  created_in_transaction boolean;
BEGIN
  IF session_user NOT IN ('shifaa_owner', 'supabase_admin')
    OR TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'F012 roster history is immutable' USING ERRCODE = '42501';
  END IF;
  IF TG_TABLE_NAME = 'f012_reviewer_roster_versions' THEN
    IF TG_OP <> 'INSERT' THEN
      RAISE EXCEPTION 'F012 roster history is immutable' USING ERRCODE = '42501';
    END IF;
    PERFORM platform.f012_require_retained_admission_v1(NEW.deployment_id, NEW.admission_epoch, true);
    IF EXISTS (
      SELECT FROM clinical.f012_reviewer_roster_versions prior
      WHERE prior.deployment_id = NEW.deployment_id AND prior.admission_epoch = NEW.admission_epoch
        AND prior.revision >= NEW.revision
    ) THEN
      RAISE EXCEPTION 'F012 roster revision must increase' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  SELECT r.deployment_id, r.admission_epoch, r.xmin = pg_catalog.pg_current_xact_id()::xid
    INTO STRICT deployment, epoch, created_in_transaction
    FROM clinical.f012_reviewer_roster_versions r WHERE r.id = NEW.roster_version_id;
  PERFORM platform.f012_require_retained_admission_v1(deployment, epoch, true);
  IF TG_OP = 'INSERT' THEN
    IF NOT created_in_transaction OR NEW.revoked_at IS NOT NULL THEN
      RAISE EXCEPTION 'F012 roster version is already sealed' USING ERRCODE = '42501';
    END IF;
  ELSIF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
    OR (NEW.id, NEW.roster_version_id, NEW.person_id, NEW.user_id, NEW.facility_id,
        NEW.lane, NEW.designation_version, NEW.valid_from, NEW.valid_until)
       IS DISTINCT FROM
       (OLD.id, OLD.roster_version_id, OLD.person_id, OLD.user_id, OLD.facility_id,
        OLD.lane, OLD.designation_version, OLD.valid_from, OLD.valid_until) THEN
    RAISE EXCEPTION 'F012 designation history is immutable' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$immutability$;

CREATE FUNCTION clinical.f012_roster_require_generation_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $atomicity$
DECLARE
  deployment uuid;
  epoch uuid;
BEGIN
  IF TG_TABLE_NAME = 'f012_reviewer_roster_versions' THEN
    deployment := NEW.deployment_id;
    epoch := NEW.admission_epoch;
  ELSE
    SELECT r.deployment_id, r.admission_epoch INTO STRICT deployment, epoch
      FROM clinical.f012_reviewer_roster_versions r WHERE r.id = NEW.roster_version_id;
  END IF;
  IF NOT EXISTS (
    SELECT FROM clinical.safety_source_generations
    WHERE deployment_id = deployment AND admission_epoch = epoch
      AND producer_key = 'f012_reviewer_roster' AND scope_key = 'deployment'
      AND contract_version = '1' AND last_advance_xid = pg_catalog.pg_current_xact_id()
  ) THEN
    RAISE EXCEPTION 'F012 roster change requires an atomic generation update' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$atomicity$;

CREATE TRIGGER f012_roster_version_immutable BEFORE INSERT OR UPDATE OR DELETE
  ON clinical.f012_reviewer_roster_versions FOR EACH ROW EXECUTE FUNCTION clinical.f012_roster_guard_v1();
CREATE TRIGGER f012_roster_designation_immutable BEFORE INSERT OR UPDATE OR DELETE
  ON clinical.f012_reviewer_designations FOR EACH ROW EXECUTE FUNCTION clinical.f012_roster_guard_v1();
CREATE CONSTRAINT TRIGGER f012_roster_version_generation AFTER INSERT
  ON clinical.f012_reviewer_roster_versions DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION clinical.f012_roster_require_generation_v1();
CREATE CONSTRAINT TRIGGER f012_roster_revocation_generation AFTER UPDATE
  ON clinical.f012_reviewer_designations DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION clinical.f012_roster_require_generation_v1();

REVOKE ALL ON FUNCTION clinical.f012_roster_guard_v1(), clinical.f012_roster_require_generation_v1() FROM PUBLIC, shifaa_api, shifaa_worker, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION platform.f012_roster_writer_v1(uuid, uuid, bigint),
  clinical.f012_roster_eligible_v1(uuid, uuid, uuid, uuid, uuid, text, uuid, uuid, timestamptz)
  FROM PUBLIC, shifaa_api, shifaa_worker, anon, authenticated, service_role;
GRANT CREATE ON SCHEMA platform, clinical TO shifaa_f012_fence_executor;
ALTER FUNCTION platform.f012_roster_writer_v1(uuid, uuid, bigint)
  OWNER TO shifaa_f012_fence_executor;
ALTER FUNCTION clinical.f012_roster_eligible_v1(uuid, uuid, uuid, uuid, uuid, text, uuid, uuid, timestamptz)
  OWNER TO shifaa_f012_fence_executor;
ALTER FUNCTION clinical.f012_roster_guard_v1() OWNER TO shifaa_f012_fence_executor;
ALTER FUNCTION clinical.f012_roster_require_generation_v1() OWNER TO shifaa_f012_fence_executor;
REVOKE CREATE ON SCHEMA platform, clinical FROM shifaa_f012_fence_executor;
GRANT USAGE ON SCHEMA identity TO shifaa_f012_fence_executor;
GRANT SELECT (id, user_id, profile_status) ON identity.people
  TO shifaa_f012_fence_executor;
CREATE POLICY f012_roster_current_person ON identity.people
  FOR SELECT TO shifaa_f012_fence_executor USING (
    id::text = NULLIF(pg_catalog.current_setting('shifaa.person_id', true), '')
    AND user_id::text = NULLIF(pg_catalog.current_setting('shifaa.principal', true), '')
  );
GRANT EXECUTE ON FUNCTION clinical.f012_roster_eligible_v1(uuid, uuid, uuid, uuid, uuid, text, uuid, uuid, timestamptz)
  TO shifaa_api;
DO $grants$
DECLARE provisioner name;
BEGIN
  FOREACH provisioner IN ARRAY ARRAY['shifaa_owner', 'supabase_admin']::name[]
  LOOP
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = provisioner) THEN
      EXECUTE pg_catalog.format(
        'GRANT EXECUTE ON FUNCTION platform.f012_roster_writer_v1(uuid, uuid, bigint) TO %I',
        provisioner);
    END IF;
  END LOOP;
END
$grants$;

COMMIT;
