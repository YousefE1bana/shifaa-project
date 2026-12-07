-- F003 #642 design v1.1.0: private operation-scoped Boolean checks.
-- Keep predecessor policies, triggers and licence confidentiality unchanged.
BEGIN;

-- These new principals must not adopt pre-existing authority. A name collision
-- fails the entire migration instead of normalizing an unknown installed role.
CREATE ROLE shifaa_workforce_invite_executor_v1
  NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE shifaa_workforce_accept_executor_v1
  NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;

DO $preflight$
BEGIN
  IF EXISTS (
    SELECT FROM pg_catalog.pg_auth_members AS m
    JOIN pg_catalog.pg_roles AS r ON r.oid = m.roleid OR r.oid = m.member
    WHERE r.rolname IN (
      'shifaa_workforce_invite_executor_v1', 'shifaa_workforce_accept_executor_v1'
    )
  ) THEN
    RAISE EXCEPTION 'Workforce executors require installation without role memberships';
  END IF;
  IF (
    SELECT pg_catalog.count(*) FROM pg_catalog.pg_class AS c
    WHERE c.oid IN (
      'identity.facilities'::pg_catalog.regclass,
      'identity.professional_licenses'::pg_catalog.regclass,
      'identity.facility_memberships'::pg_catalog.regclass
    ) AND c.relrowsecurity AND c.relforcerowsecurity
  ) <> 3 THEN
    RAISE EXCEPTION 'Workforce predicates require existing forced RLS';
  END IF;
END
$preflight$;

GRANT USAGE ON SCHEMA identity, platform
  TO shifaa_workforce_invite_executor_v1, shifaa_workforce_accept_executor_v1;
GRANT EXECUTE ON FUNCTION platform.context_person_id()
  TO shifaa_workforce_invite_executor_v1, shifaa_workforce_accept_executor_v1;

GRANT SELECT (id, created_by_person_id, facility_status) ON identity.facilities
  TO shifaa_workforce_invite_executor_v1;
GRANT SELECT (id, person_id, profession, status, expires_on)
  ON identity.professional_licenses TO shifaa_workforce_invite_executor_v1;
GRANT SELECT (id, facility_status) ON identity.facilities
  TO shifaa_workforce_accept_executor_v1;
GRANT SELECT (id, person_id, facility_id, membership_status, invite_token_hash, invite_expires_at)
  ON identity.facility_memberships TO shifaa_workforce_accept_executor_v1;

-- UPDATE privilege is required for FOR UPDATE. False write checks permit
-- locks but reject all persistent updates; neither executor has INSERT/DELETE.
GRANT UPDATE (id) ON identity.facilities
  TO shifaa_workforce_invite_executor_v1, shifaa_workforce_accept_executor_v1;
GRANT UPDATE (id) ON identity.professional_licenses
  TO shifaa_workforce_invite_executor_v1;

CREATE POLICY f003_invite_executor_facility_read ON identity.facilities
  FOR SELECT TO shifaa_workforce_invite_executor_v1
  USING (created_by_person_id = platform.context_person_id());
CREATE POLICY f003_invite_executor_facility_lock ON identity.facilities
  FOR UPDATE TO shifaa_workforce_invite_executor_v1
  USING (created_by_person_id = platform.context_person_id()) WITH CHECK (false);

-- No login or application membership reaches these columns. The sole callable
-- function first locks the exact owned active facility, then binds the licence
-- ID, holder and profession; the RLS predicate also requires owned active scope.
CREATE POLICY f003_invite_executor_licence_read ON identity.professional_licenses
  FOR SELECT TO shifaa_workforce_invite_executor_v1
  USING (EXISTS (
    SELECT FROM identity.facilities AS f
    WHERE f.created_by_person_id = platform.context_person_id()
      AND f.facility_status = 'active'
  ));
CREATE POLICY f003_invite_executor_licence_lock ON identity.professional_licenses
  FOR UPDATE TO shifaa_workforce_invite_executor_v1
  USING (EXISTS (
    SELECT FROM identity.facilities AS f
    WHERE f.created_by_person_id = platform.context_person_id()
      AND f.facility_status = 'active'
  )) WITH CHECK (false);

CREATE POLICY f003_accept_executor_membership_read ON identity.facility_memberships
  FOR SELECT TO shifaa_workforce_accept_executor_v1
  USING (person_id = platform.context_person_id());
CREATE POLICY f003_accept_executor_facility_read ON identity.facilities
  FOR SELECT TO shifaa_workforce_accept_executor_v1
  USING (EXISTS (
    SELECT FROM identity.facility_memberships AS m
    WHERE m.facility_id = facilities.id
      AND m.person_id = platform.context_person_id()
      AND m.membership_status = 'invited'
      AND m.invite_expires_at > pg_catalog.clock_timestamp()
  ));
CREATE POLICY f003_accept_executor_facility_lock ON identity.facilities
  FOR UPDATE TO shifaa_workforce_accept_executor_v1
  USING (EXISTS (
    SELECT FROM identity.facility_memberships AS m
    WHERE m.facility_id = facilities.id
      AND m.person_id = platform.context_person_id()
      AND m.membership_status = 'invited'
      AND m.invite_expires_at > pg_catalog.clock_timestamp()
  )) WITH CHECK (false);

CREATE FUNCTION identity.workforce_invite_eligible_v1(
  facility_id uuid, person_id uuid, role_code text, licence_id uuid
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  actor_id uuid := platform.context_person_id();
  current_facility_status text;
  current_licence_status text;
  current_licence_expiry date;
BEGIN
  IF actor_id IS NULL OR $1 IS NULL OR $2 IS NULL OR $4 IS NULL
    OR $3 IS NULL OR $3 NOT IN ('doctor', 'pharmacist', 'nurse', 'lab_professional') THEN
    RETURN false;
  END IF;

  SELECT f.facility_status INTO current_facility_status
  FROM identity.facilities AS f
  WHERE f.id = $1 AND f.created_by_person_id = actor_id
  FOR UPDATE;
  IF NOT FOUND OR current_facility_status <> 'active' THEN
    RETURN false;
  END IF;

  SELECT l.status, l.expires_on INTO current_licence_status, current_licence_expiry
  FROM identity.professional_licenses AS l
  WHERE l.id = $4 AND l.person_id = $2 AND l.profession = $3
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  -- Sample UTC only after the exact facility and licence locks are acquired.
  RETURN current_licence_status = 'verified'
    AND current_licence_expiry >= (pg_catalog.clock_timestamp() AT TIME ZONE 'UTC')::date;
END
$function$;

CREATE FUNCTION identity.workforce_accept_facility_eligible_v1(
  membership_id uuid, token_digest bytea
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  actor_id uuid := platform.context_person_id();
  bound_facility_id uuid;
  current_facility_status text;
BEGIN
  IF actor_id IS NULL OR $1 IS NULL OR $2 IS NULL
    OR pg_catalog.octet_length($2) <> 32 THEN
    RETURN false;
  END IF;

  -- An unlocked subject-bound probe preserves facility -> licence -> membership
  -- order. The API must lock/revalidate licence and membership before its CAS.
  SELECT m.facility_id INTO bound_facility_id
  FROM identity.facility_memberships AS m
  WHERE m.id = $1 AND m.person_id = actor_id
    AND m.membership_status = 'invited' AND m.invite_token_hash = $2
    AND m.invite_expires_at > pg_catalog.clock_timestamp();
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  SELECT f.facility_status INTO current_facility_status
  FROM identity.facilities AS f
  WHERE f.id = bound_facility_id
  FOR UPDATE;
  IF NOT FOUND OR current_facility_status <> 'active' THEN
    RETURN false;
  END IF;

  -- A lock wait must not authorize a stale probe. This is still not the API's
  -- final membership lock and complete post-lock binding/interval revalidation.
  RETURN EXISTS (
    SELECT FROM identity.facility_memberships AS m
    WHERE m.id = $1 AND m.person_id = actor_id AND m.facility_id = bound_facility_id
      AND m.membership_status = 'invited' AND m.invite_token_hash = $2
      AND m.invite_expires_at > pg_catalog.clock_timestamp()
  );
END
$function$;

REVOKE ALL ON FUNCTION identity.workforce_invite_eligible_v1(uuid, uuid, text, uuid)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.workforce_accept_facility_eligible_v1(uuid, bytea)
  FROM PUBLIC;

-- Ownership transfer requires temporary schema CREATE; runtime executors
-- retain no schema creation authority and cannot own domain tables.
GRANT CREATE ON SCHEMA identity
  TO shifaa_workforce_invite_executor_v1, shifaa_workforce_accept_executor_v1;
ALTER FUNCTION identity.workforce_invite_eligible_v1(uuid, uuid, text, uuid)
  OWNER TO shifaa_workforce_invite_executor_v1;
ALTER FUNCTION identity.workforce_accept_facility_eligible_v1(uuid, bytea)
  OWNER TO shifaa_workforce_accept_executor_v1;
REVOKE CREATE ON SCHEMA identity
  FROM shifaa_workforce_invite_executor_v1, shifaa_workforce_accept_executor_v1;

-- Revoke any installer default function grants as well as PostgreSQL's PUBLIC
-- default. Only the owner and the existing Core API application may execute.
DO $execute_acl$
DECLARE
  function_grant record;
BEGIN
  FOR function_grant IN
    SELECT p.oid::pg_catalog.regprocedure AS signature, a.grantee
    FROM pg_catalog.pg_proc AS p
    CROSS JOIN LATERAL pg_catalog.aclexplode(
      COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))
    ) AS a
    WHERE p.oid IN (
      'identity.workforce_invite_eligible_v1(uuid,uuid,text,uuid)'::pg_catalog.regprocedure,
      'identity.workforce_accept_facility_eligible_v1(uuid,bytea)'::pg_catalog.regprocedure
    ) AND a.grantee <> p.proowner AND a.grantee <> 0
  LOOP
    EXECUTE pg_catalog.format(
      'REVOKE ALL ON FUNCTION %s FROM %I',
      function_grant.signature, pg_catalog.pg_get_userbyid(function_grant.grantee)
    );
  END LOOP;
END
$execute_acl$;

GRANT EXECUTE ON FUNCTION identity.workforce_invite_eligible_v1(uuid, uuid, text, uuid)
  TO shifaa_api;
GRANT EXECUTE ON FUNCTION identity.workforce_accept_facility_eligible_v1(uuid, bytea)
  TO shifaa_api;

COMMIT;
