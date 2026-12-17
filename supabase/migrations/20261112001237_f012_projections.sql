-- T055 / C2, VP-2/0.2.0. Storage and obligations only. No provisioning,
-- online grants, client policy, delivery, disclosure or clinical write.
-- T057/T058 must install the narrowly scoped non-owner writer separately.
BEGIN;

-- Authority is offline-only. A successor revision never reactivates its
-- predecessor. Both an actual policy and an exact permission must exist.
CREATE TABLE clinical.f012_projection_policies (
  deployment_id uuid NOT NULL,
  admission_epoch uuid NOT NULL,
  policy_version text NOT NULL CHECK (policy_version = 'F012-VP-2/0.2.0'),
  policy_revision integer NOT NULL CHECK (policy_revision > 0),
  approval_id uuid NOT NULL UNIQUE,
  approval_digest bytea NOT NULL CHECK (pg_catalog.octet_length(approval_digest) = 32),
  valid_from timestamptz NOT NULL CHECK (pg_catalog.isfinite(valid_from)),
  valid_until timestamptz NOT NULL CHECK (pg_catalog.isfinite(valid_until) AND valid_from < valid_until),
  revoked_at timestamptz CHECK (pg_catalog.isfinite(revoked_at)),
  revocation_id uuid UNIQUE,
  revocation_digest bytea CHECK (pg_catalog.octet_length(revocation_digest) = 32),
  PRIMARY KEY (deployment_id, admission_epoch, policy_version, policy_revision),
  FOREIGN KEY (deployment_id, admission_epoch)
    REFERENCES platform.f012_source_admission(deployment_id, admission_epoch) ON DELETE RESTRICT,
  CHECK ((revoked_at IS NULL) = (revocation_id IS NULL)
    AND (revoked_at IS NULL) = (revocation_digest IS NULL))
);
CREATE UNIQUE INDEX f012_projection_policy_one_current
  ON clinical.f012_projection_policies (deployment_id, admission_epoch) WHERE revoked_at IS NULL;

-- The M permission is scoped to the exact source item, not an arbitrary
-- caller-supplied P3 UUID: T038 mints that UUID only during signing. The
-- released target itself is always the corresponding actual P3 statement.
CREATE TABLE clinical.f012_projection_grants (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  grant_revision integer NOT NULL CHECK (grant_revision > 0),
  deployment_id uuid NOT NULL,
  admission_epoch uuid NOT NULL,
  policy_version text NOT NULL,
  policy_revision integer NOT NULL,
  prescription_id uuid NOT NULL,
  source_revision_id uuid NOT NULL,
  patient_id uuid NOT NULL,
  facility_id uuid NOT NULL,
  prescriber_person_id uuid NOT NULL REFERENCES identity.people(id) ON DELETE RESTRICT,
  prescriber_user_id uuid NOT NULL,
  target_kind text NOT NULL CHECK (target_kind IN ('P', 'M')),
  source_item_id uuid,
  audience text NOT NULL CONSTRAINT f012_projection_grant_subject CHECK (audience = 'subject'),
  permission text NOT NULL CONSTRAINT f012_projection_grant_permission CHECK (permission IN (
    'prescription.patient_projection.release', 'prescription.patient_projection.withdraw'
  )),
  approval_id uuid NOT NULL UNIQUE,
  approval_digest bytea NOT NULL CHECK (pg_catalog.octet_length(approval_digest) = 32),
  valid_from timestamptz NOT NULL CHECK (pg_catalog.isfinite(valid_from)),
  valid_until timestamptz NOT NULL CHECK (pg_catalog.isfinite(valid_until) AND valid_from < valid_until),
  revoked_at timestamptz CHECK (pg_catalog.isfinite(revoked_at)),
  revocation_id uuid UNIQUE,
  revocation_digest bytea CHECK (pg_catalog.octet_length(revocation_digest) = 32),
  UNIQUE (id, grant_revision),
  FOREIGN KEY (deployment_id, admission_epoch, policy_version, policy_revision)
    REFERENCES clinical.f012_projection_policies ON DELETE RESTRICT,
  FOREIGN KEY (prescription_id, patient_id, facility_id)
    REFERENCES clinical.prescriptions(id, patient_id, facility_id) ON DELETE RESTRICT,
  FOREIGN KEY (prescription_id, source_revision_id)
    REFERENCES clinical.prescription_revisions(prescription_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (source_revision_id, source_item_id)
    REFERENCES clinical.prescription_items(prescription_revision_id, item_id) ON DELETE RESTRICT,
  CONSTRAINT f012_projection_grant_item CHECK ((target_kind = 'M') = (source_item_id IS NOT NULL)),
  CHECK ((revoked_at IS NULL) = (revocation_id IS NULL)
    AND (revoked_at IS NULL) = (revocation_digest IS NULL))
);
CREATE UNIQUE INDEX f012_projection_grant_one_current
  ON clinical.f012_projection_grants (
    deployment_id, admission_epoch, source_revision_id, permission, target_kind, source_item_id
  ) NULLS NOT DISTINCT WHERE revoked_at IS NULL;

-- One immutable header per CAS, not one CAS per item. Its selection is a
-- closed manifest. The deferred guard requires exactly the selected rows.
CREATE TABLE clinical.f012_projection_events (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  control_id uuid NOT NULL REFERENCES clinical.projection_controls(id) ON DELETE RESTRICT,
  deployment_id uuid NOT NULL,
  admission_epoch uuid NOT NULL,
  policy_version text NOT NULL,
  policy_revision integer NOT NULL,
  audience text NOT NULL CONSTRAINT f012_projection_event_subject CHECK (audience = 'subject'),
  prescription_id uuid NOT NULL,
  prescription_version integer NOT NULL CHECK (prescription_version > 0),
  signed_revision_id uuid NOT NULL,
  patient_id uuid NOT NULL,
  facility_id uuid NOT NULL,
  sign_commit_id uuid NOT NULL REFERENCES clinical.f012_signing_commits(signature_id) ON DELETE RESTRICT,
  actor_person_id uuid NOT NULL REFERENCES identity.people(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL,
  operation text NOT NULL CHECK (operation IN ('signPrescription', 'updatePrescription')),
  action text NOT NULL CHECK (action IN ('release_patient_projection', 'withdraw_patient_projection')),
  confirmed boolean NOT NULL CHECK (confirmed),
  prescription_selected boolean NOT NULL DEFAULT false,
  statement_refs uuid[] NOT NULL DEFAULT '{}',
  release_refs uuid[] NOT NULL DEFAULT '{}',
  reason_category text,
  prior_version integer NOT NULL CHECK (prior_version > 0),
  resulting_version integer NOT NULL,
  policy_generation bigint NOT NULL CHECK (policy_generation > 0),
  statement_generation bigint NOT NULL CHECK (statement_generation > 0),
  subject_generation bigint NOT NULL CHECK (subject_generation > 1),
  issued_at timestamptz NOT NULL CHECK (pg_catalog.isfinite(issued_at)),
  applied_xid xid8 NOT NULL DEFAULT pg_catalog.pg_current_xact_id(),
  request_digest text NOT NULL CHECK (request_digest ~ '^[a-f0-9]{64}$'),
  receipt_id uuid NOT NULL UNIQUE REFERENCES platform.idempotency_records(id) ON DELETE RESTRICT,
  audit_event_id uuid NOT NULL,
  audit_at timestamptz NOT NULL,
  outbox_id uuid NOT NULL UNIQUE REFERENCES platform.outbox_events(id) ON DELETE RESTRICT,
  UNIQUE (control_id, prior_version),
  UNIQUE (control_id, resulting_version),
  UNIQUE (deployment_id, admission_epoch, patient_id, subject_generation),
  UNIQUE (audit_at, audit_event_id),
  UNIQUE (id, control_id, prescription_id, signed_revision_id, patient_id),
  FOREIGN KEY (audit_at, audit_event_id) REFERENCES audit.events(occurred_at, id) ON DELETE RESTRICT,
  FOREIGN KEY (deployment_id, admission_epoch, policy_version, policy_revision)
    REFERENCES clinical.f012_projection_policies ON DELETE RESTRICT,
  FOREIGN KEY (deployment_id, prescription_id, signed_revision_id)
    REFERENCES clinical.projection_controls(deployment_id, prescription_id, signed_revision_id) ON DELETE RESTRICT,
  FOREIGN KEY (deployment_id, prescription_id, signed_revision_id, patient_id)
    REFERENCES clinical.f012_prescription_signatures
      (deployment_id, prescription_id, signed_revision_id, patient_id) ON DELETE RESTRICT,
  CONSTRAINT f012_projection_single_step CHECK (resulting_version::bigint = prior_version::bigint + 1),
  CONSTRAINT f012_projection_selection CHECK (
    COALESCE(pg_catalog.array_ndims(statement_refs), 1) = 1
    AND COALESCE(pg_catalog.array_ndims(release_refs), 1) = 1
    AND pg_catalog.array_position(statement_refs, NULL::uuid) IS NULL
    AND pg_catalog.array_position(release_refs, NULL::uuid) IS NULL
    AND (
      (action = 'release_patient_projection' AND reason_category IS NULL
        AND pg_catalog.cardinality(release_refs) = 0
        AND pg_catalog.cardinality(statement_refs) <= 100
        AND (prescription_selected OR pg_catalog.cardinality(statement_refs) > 0))
      OR (action = 'withdraw_patient_projection' AND operation = 'updatePrescription'
        AND NOT prescription_selected AND pg_catalog.cardinality(statement_refs) = 0
        AND pg_catalog.cardinality(release_refs) BETWEEN 1 AND 101
        AND reason_category IS NOT NULL
        AND reason_category IN ('patient_request','correction','privacy_restriction','synthetic_policy'))
    )
  )
);
CREATE INDEX f012_projection_event_source ON clinical.f012_projection_events(sign_commit_id);

CREATE TABLE clinical.f012_projection_releases (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  event_id uuid NOT NULL,
  control_id uuid NOT NULL,
  prescription_id uuid NOT NULL,
  signed_revision_id uuid NOT NULL,
  patient_id uuid NOT NULL,
  audience text NOT NULL CONSTRAINT f012_projection_release_subject CHECK (audience = 'subject'),
  target_kind text NOT NULL CONSTRAINT f012_projection_target_kind CHECK (target_kind IN ('P','M')),
  target_id uuid NOT NULL,
  grant_id uuid NOT NULL,
  grant_revision integer NOT NULL,
  statement_id uuid GENERATED ALWAYS AS (CASE WHEN target_kind = 'M' THEN target_id END) STORED
    REFERENCES clinical.medication_statements(id) ON DELETE RESTRICT,
  CONSTRAINT f012_projection_exact_p CHECK (target_kind <> 'P' OR target_id = prescription_id),
  CONSTRAINT f012_projection_release_once UNIQUE (target_kind, target_id, signed_revision_id, audience),
  UNIQUE (id, control_id),
  FOREIGN KEY (event_id, control_id, prescription_id, signed_revision_id, patient_id)
    REFERENCES clinical.f012_projection_events(id, control_id, prescription_id, signed_revision_id, patient_id)
    ON DELETE RESTRICT,
  FOREIGN KEY (grant_id, grant_revision) REFERENCES clinical.f012_projection_grants(id, grant_revision)
    ON DELETE RESTRICT
);
CREATE INDEX f012_projection_release_event ON clinical.f012_projection_releases(event_id);
CREATE INDEX f012_projection_release_subject_lookup
  ON clinical.f012_projection_releases(patient_id, target_kind, signed_revision_id, target_id);

CREATE TABLE clinical.f012_projection_withdrawals (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  event_id uuid NOT NULL,
  control_id uuid NOT NULL,
  prescription_id uuid NOT NULL,
  signed_revision_id uuid NOT NULL,
  patient_id uuid NOT NULL,
  release_id uuid NOT NULL CONSTRAINT f012_projection_terminal UNIQUE,
  grant_id uuid NOT NULL,
  grant_revision integer NOT NULL,
  FOREIGN KEY (release_id, control_id)
    REFERENCES clinical.f012_projection_releases(id, control_id) ON DELETE RESTRICT,
  FOREIGN KEY (event_id, control_id, prescription_id, signed_revision_id, patient_id)
    REFERENCES clinical.f012_projection_events(id, control_id, prescription_id, signed_revision_id, patient_id)
    ON DELETE RESTRICT,
  FOREIGN KEY (grant_id, grant_revision) REFERENCES clinical.f012_projection_grants(id, grant_revision)
    ON DELETE RESTRICT
);
CREATE INDEX f012_projection_withdrawal_event ON clinical.f012_projection_withdrawals(event_id);

ALTER TABLE clinical.f012_projection_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical.f012_projection_policies FORCE ROW LEVEL SECURITY;
ALTER TABLE clinical.f012_projection_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical.f012_projection_grants FORCE ROW LEVEL SECURITY;
ALTER TABLE clinical.f012_projection_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical.f012_projection_events FORCE ROW LEVEL SECURITY;
ALTER TABLE clinical.f012_projection_releases ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical.f012_projection_releases FORCE ROW LEVEL SECURITY;
ALTER TABLE clinical.f012_projection_withdrawals ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical.f012_projection_withdrawals FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE clinical.f012_projection_policies, clinical.f012_projection_grants,
  clinical.f012_projection_events, clinical.f012_projection_releases, clinical.f012_projection_withdrawals
  FROM PUBLIC, anon, authenticated, service_role, shifaa_api, shifaa_worker;

-- Follow T035's incremental outbox boundary, preserving the entire existing
-- allowlist. The new name cannot alias a clinical change or carry a payload.
-- Reserve the pair in BOTH directions. No prior writer gains an event type.
DO $outbox$
DECLARE
  old_check text;
BEGIN
  SELECT pg_catalog.pg_get_expr(conbin, conrelid) INTO STRICT old_check
  FROM pg_catalog.pg_constraint
  WHERE conrelid = 'platform.outbox_events'::regclass AND conname = 'outbox_events_event_type_check'
    AND contype = 'c' AND convalidated;
  ALTER TABLE platform.outbox_events DROP CONSTRAINT outbox_events_event_type_check;
  EXECUTE pg_catalog.format(
    'ALTER TABLE platform.outbox_events ADD CONSTRAINT outbox_events_event_type_check CHECK (
      ((%s) AND aggregate_type <> %L AND event_type <> %L)
      OR (event_type = %L AND aggregate_type = %L AND payload = %L::jsonb AND aggregate_version >= 2))',
    old_check, 'clinical.projection_control', 'clinical.projection_control.changed.v1',
    'clinical.projection_control.changed.v1', 'clinical.projection_control', '{}'
  );
END
$outbox$;
CREATE UNIQUE INDEX f012_projection_outbox_once ON platform.outbox_events(aggregate_id, aggregate_version)
  WHERE event_type = 'clinical.projection_control.changed.v1';
CREATE POLICY f012_projection_no_direct_outbox ON platform.outbox_events
  AS RESTRICTIVE FOR INSERT TO PUBLIC WITH CHECK (event_type <> 'clinical.projection_control.changed.v1');
CREATE POLICY f012_projection_no_outbox_conversion ON platform.outbox_events
  AS RESTRICTIVE FOR UPDATE TO PUBLIC
  USING (event_type <> 'clinical.projection_control.changed.v1')
  WITH CHECK (event_type <> 'clinical.projection_control.changed.v1');

-- The engineering owner must have drained exposure and already retained
-- exclusive admission. No authenticated API session can provision authority.
-- Coalesce policy-generation invalidation, including multi-row revocation.
CREATE FUNCTION clinical.f012_projection_authority_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $guard$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'F012 projection authority history is immutable' USING ERRCODE = '23514';
  END IF;
  IF session_user <> current_user OR NOT EXISTS (
    SELECT FROM pg_catalog.pg_class WHERE oid = TG_RELID AND relowner = current_user::regrole::oid
  ) THEN
    RAISE EXCEPTION 'F012 offline projection authority required' USING ERRCODE = '42501';
  END IF;
  PERFORM platform.f012_require_retained_admission_v1(NEW.deployment_id, NEW.admission_epoch, true);
  IF TG_OP = 'UPDATE' THEN
    IF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
      OR NEW.revoked_at > pg_catalog.clock_timestamp()
      OR (pg_catalog.to_jsonb(OLD) - ARRAY['revoked_at','revocation_id','revocation_digest'])
        IS DISTINCT FROM
         (pg_catalog.to_jsonb(NEW) - ARRAY['revoked_at','revocation_id','revocation_digest'])
    THEN
      RAISE EXCEPTION 'F012 projection revocation is terminal' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invalid F012 authority issuance' USING ERRCODE = '23514';
  ELSIF TG_TABLE_NAME = 'f012_projection_policies' THEN
    IF EXISTS (
      SELECT FROM clinical.f012_projection_policies p
      WHERE (p.deployment_id, p.admission_epoch) = (NEW.deployment_id, NEW.admission_epoch)
        AND p.policy_revision >= NEW.policy_revision
    ) THEN
      RAISE EXCEPTION 'F012 projection policy revision must advance' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NOT EXISTS (
      SELECT FROM clinical.prescriptions p
      JOIN clinical.f012_projection_policies policy
        ON (policy.deployment_id, policy.admission_epoch, policy.policy_version, policy.policy_revision)
         = (NEW.deployment_id, NEW.admission_epoch, NEW.policy_version, NEW.policy_revision)
      WHERE (p.id, p.patient_id, p.facility_id, p.prescriber_person_id, p.prescriber_user_id, p.current_revision_id)
          = (NEW.prescription_id, NEW.patient_id, NEW.facility_id, NEW.prescriber_person_id,
             NEW.prescriber_user_id, NEW.source_revision_id)
        AND policy.revoked_at IS NULL
        AND NEW.valid_from >= policy.valid_from AND NEW.valid_until <= policy.valid_until
    ) OR EXISTS (
      SELECT FROM clinical.f012_projection_grants g
      WHERE (g.deployment_id, g.admission_epoch, g.source_revision_id, g.permission, g.target_kind)
          = (NEW.deployment_id, NEW.admission_epoch, NEW.source_revision_id, NEW.permission, NEW.target_kind)
        AND g.source_item_id IS NOT DISTINCT FROM NEW.source_item_id
        AND g.grant_revision >= NEW.grant_revision
    ) THEN
      RAISE EXCEPTION 'Invalid F012 projection grant binding or revision' USING ERRCODE = '23514';
    END IF;
  END IF;

  UPDATE clinical.safety_source_generations
    SET generation = generation + 1, last_advance_xid = pg_catalog.pg_current_xact_id()
  WHERE (deployment_id, admission_epoch, producer_key, scope_key, contract_version)
      = (NEW.deployment_id, NEW.admission_epoch, 'f012_projection_policy', 'deployment', '1')
    AND last_advance_xid IS DISTINCT FROM pg_catalog.pg_current_xact_id();
  IF NOT FOUND AND NOT EXISTS (
    SELECT FROM clinical.safety_source_generations
    WHERE (deployment_id, admission_epoch, producer_key, scope_key, contract_version, last_advance_xid)
        = (NEW.deployment_id, NEW.admission_epoch, 'f012_projection_policy', 'deployment', '1',
           pg_catalog.pg_current_xact_id())
  ) THEN
    RAISE EXCEPTION 'F012 projection policy generation unavailable' USING ERRCODE = '40001';
  END IF;
  RETURN NEW;
END
$guard$;

CREATE TRIGGER f012_projection_guard_policy BEFORE INSERT OR UPDATE OR DELETE
  ON clinical.f012_projection_policies FOR EACH ROW EXECUTE FUNCTION clinical.f012_projection_authority_v1();
CREATE TRIGGER f012_projection_guard_grant BEFORE INSERT OR UPDATE OR DELETE
  ON clinical.f012_projection_grants FOR EACH ROW EXECUTE FUNCTION clinical.f012_projection_authority_v1();

-- A version-one INSERT remains T038's unconditional no-release root. T039
-- has already flushed its version-one check before any selected T058 effect.
-- No second head, no clinical UPDATE, no advancement without a matching event.
CREATE FUNCTION clinical.f012_projection_control_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $guard$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.version <> 1 OR NEW.created_at IS DISTINCT FROM NEW.updated_at THEN
      RAISE EXCEPTION 'F012 projection control must begin at one' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'F012 projection control cannot be deleted'
      USING ERRCODE = '23514', CONSTRAINT = 'f012_projection_control_no_delete';
  END IF;
  IF (pg_catalog.to_jsonb(NEW) - ARRAY['version','updated_at'])
      IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - ARRAY['version','updated_at'])
  THEN
    RAISE EXCEPTION 'F012 projection control identity is immutable'
      USING ERRCODE = '23514', CONSTRAINT = 'f012_projection_control_identity_immutable';
  END IF;
  IF NEW.version::bigint <> OLD.version::bigint + 1 OR NEW.updated_at < OLD.updated_at
    OR NOT EXISTS (
      SELECT FROM clinical.f012_projection_events e
      WHERE (e.control_id, e.deployment_id, e.prescription_id, e.signed_revision_id, e.patient_id,
             e.prior_version, e.resulting_version, e.issued_at, e.applied_xid)
          = (OLD.id, OLD.deployment_id, OLD.prescription_id, OLD.signed_revision_id, OLD.patient_id,
             OLD.version, NEW.version, NEW.updated_at, pg_catalog.pg_current_xact_id())
    )
  THEN
    RAISE EXCEPTION 'F012 projection control requires a matching CAS event'
      USING ERRCODE = '23514', CONSTRAINT = 'f012_projection_control_cas';
  END IF;
  RETURN NEW;
END
$guard$;
CREATE OR REPLACE TRIGGER f012_signing_control_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON clinical.projection_controls
  FOR EACH ROW EXECUTE FUNCTION clinical.f012_projection_control_v1();

-- This is a recheck, not initial lock acquisition. The named mutation must
-- already hold ranks 0-7 on the same connection, including the native rows.
-- Only the verified API's future non-owner executor may set transaction-local
-- NAC-1 inputs. They are not a credential and are never persisted here.
CREATE FUNCTION clinical.f012_projection_current_v1(e clinical.f012_projection_events)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' SET shifaa.test_now = ''
AS $guard$
DECLARE
  checked_at timestamptz;
BEGIN
  IF session_user <> 'shifaa_api' OR current_user = session_user
    OR NOT EXISTS (
      SELECT FROM pg_catalog.pg_roles role
      WHERE role.rolname = current_user AND NOT role.rolsuper AND NOT role.rolbypassrls
        AND NOT role.rolcanlogin AND NOT role.rolcreaterole
        AND pg_catalog.row_security_active('clinical.f012_projection_events'::regclass)
    )
    OR platform.context_action() IS DISTINCT FROM e.operation
    OR platform.context_role() IS DISTINCT FROM 'CLN'
    OR platform.context_aal() IS DISTINCT FROM 2
    OR platform.context_purposes() IS DISTINCT FROM ARRAY['care']::text[]
    OR platform.context_case_id() IS DISTINCT FROM e.prescription_id
    OR platform.context_person_id() IS DISTINCT FROM e.actor_person_id
    OR pg_catalog.current_setting('shifaa.principal', true) IS DISTINCT FROM e.actor_user_id::text
    OR pg_catalog.current_setting('shifaa.facility_id', true) IS DISTINCT FROM e.facility_id::text
    OR pg_catalog.current_setting('shifaa.f012_reservation_id', true) IS DISTINCT FROM e.receipt_id::text
    OR e.applied_xid IS DISTINCT FROM pg_catalog.pg_current_xact_id()
  THEN RETURN false; END IF;

  PERFORM platform.f012_require_retained_admission_v1(e.deployment_id, e.admission_epoch, true);
  PERFORM platform.f012_retain_native_authority_v1(
    e.deployment_id, e.admission_epoch,
    NULLIF(pg_catalog.current_setting('shifaa.f012_projection_instance', true), '')::uuid,
    e.actor_user_id, NULLIF(pg_catalog.current_setting('shifaa.session_id', true), '')::uuid,
    e.actor_person_id, 2,
    NULLIF(pg_catalog.current_setting('shifaa.f012_projection_jwt_exp', true), '')::bigint,
    NULLIF(pg_catalog.current_setting('shifaa.f012_projection_totp', true), '')::bigint,
    'workforce_sensitive', e.operation, e.facility_id, 'care', e.prescription_id
  );
  checked_at := pg_catalog.clock_timestamp();
  RETURN e.issued_at <= checked_at AND EXISTS (
    SELECT FROM clinical.prescriptions p
    JOIN clinical.f012_prescription_signatures s
      ON (s.deployment_id, s.prescription_id, s.signed_revision_id, s.patient_id, s.facility_id)
       = (e.deployment_id, p.id, p.signed_revision_id, p.patient_id, p.facility_id)
    JOIN clinical.f012_signing_commits sc
      ON (sc.signature_id, sc.prescription_id) = (s.id, p.id)
    JOIN clinical.f012_projection_policies policy
      ON (policy.deployment_id, policy.admission_epoch, policy.policy_version, policy.policy_revision)
       = (e.deployment_id, e.admission_epoch, e.policy_version, e.policy_revision)
    JOIN identity.patients patient ON patient.person_id = p.patient_id AND patient.record_status = 'active'
    JOIN identity.people actor ON (actor.id, actor.user_id) = (e.actor_person_id, e.actor_user_id)
    WHERE (p.id, p.patient_id, p.facility_id, p.prescriber_person_id, p.prescriber_user_id,
           p.version, p.signed_revision_id, p.current_revision_id)
        = (e.prescription_id, e.patient_id, e.facility_id, e.actor_person_id, e.actor_user_id,
           e.prescription_version, e.signed_revision_id, e.signed_revision_id)
      AND (s.id, s.signer_person_id, s.signer_user_id) = (e.sign_commit_id, e.actor_person_id, e.actor_user_id)
      AND s.signed_at <= e.issued_at AND actor.profile_status = 'active'
      AND clinical.feature_010_current_encounter_clinician_v1(p.encounter_id, false)
      AND NOT EXISTS (
        SELECT FROM identity.continuity_cases restriction
        WHERE restriction.subject_person_id = e.actor_person_id
          AND restriction.restriction_scope = 'mfa_enrollment_only'
          AND ((restriction.status = 'proof_required' AND restriction.bound_native_session_id IS NULL)
            OR (restriction.status IN ('restricted_enrollment','expired')
              AND restriction.bound_native_session_id::text = pg_catalog.current_setting('shifaa.session_id', true)))
      )
      AND policy.revoked_at IS NULL AND policy.valid_from <= e.issued_at AND checked_at < policy.valid_until
      AND (e.action = 'withdraw_patient_projection' OR (p.status = 'signed' AND checked_at < p.expires_at))
      AND CASE WHEN e.operation = 'signPrescription' THEN
          e.prior_version = 1 AND sc.applied_xid = e.applied_xid AND sc.receipt_id = e.receipt_id
          AND sc.signed_version = e.prescription_version AND s.statement_generation = e.statement_generation
          AND checked_at < sc.eligible_until
        ELSE sc.applied_xid <> e.applied_xid AND sc.receipt_id <> e.receipt_id END
  ) AND clinical.f012_read_generation_v1(e.deployment_id, e.admission_epoch,
      'f012_projection_policy', 'deployment', '1', false) = e.policy_generation
    AND clinical.f012_read_generation_v1(e.deployment_id, e.admission_epoch,
      'f012_prescribed_statements', e.patient_id::text, '1', false) = e.statement_generation;
END
$guard$;

-- No key material or plaintext response is copied into projection history.
-- The sign branch completes the same reservation at the signed version;
-- a post-sign metadata response is sealed at its control version.
CREATE FUNCTION clinical.f012_projection_receipt_v1(e clinical.f012_projection_events, ready boolean)
RETURNS boolean LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $receipt$
  SELECT EXISTS (
    SELECT FROM platform.idempotency_records r
    WHERE r.id = ($1).receipt_id AND r.request_hash = ($1).request_digest
      AND r.principal_type = 'sha256-v1'
      AND r.principal_hash = pg_catalog.current_setting('shifaa.principal_hash', true)
      AND r.principal_hash = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
        'shifaa:idempotency:principal:v1:36:' || ($1).actor_person_id::text, 'UTF8')), 'hex')
      AND r.resource_type = 'f012-canonical-receipt' AND r.expires_at = 'infinity'::timestamptz
      AND CASE WHEN ($1).operation = 'signPrescription'
        THEN r.method = 'POST' AND r.route_template = '/v1/prescriptions/{prescriptionId}/sign'
        ELSE r.method = 'PATCH' AND r.route_template = '/v1/prescriptions/{prescriptionId}' END
      AND CASE WHEN NOT ready THEN
        r.state = 'processing' AND r.resource_id IS NULL AND r.response_body IS NULL
      ELSE
        r.state = 'completed' AND r.resource_id = ($1).prescription_id AND r.response_status = 200
        AND r.xmin = ($1).applied_xid::xid
        AND pg_catalog.jsonb_typeof(r.response_body) = 'object'
        AND r.response_body->'version' = pg_catalog.to_jsonb(
          CASE WHEN ($1).operation = 'signPrescription' THEN ($1).prescription_version ELSE ($1).resulting_version END)
        AND r.response_body->>'contractId' = 'F012_PAYLOAD_AES_256_GCM_V1'
        AND r.response_body - ARRAY['version','contractId','keyRef','nonce','ciphertext','authTag'] = '{}'::jsonb
        AND NOT EXISTS (
          SELECT FROM pg_catalog.unnest(ARRAY['contractId','keyRef','nonce','ciphertext','authTag']) AS field(name)
          WHERE pg_catalog.jsonb_typeof(r.response_body->field.name) IS DISTINCT FROM 'string'
        )
        AND pg_catalog.btrim(r.response_body->>'keyRef') <> ''
        AND r.response_body->>'nonce' ~ '^[A-Za-z0-9_-]{16}$'
        AND r.response_body->>'ciphertext' ~ '^[A-Za-z0-9_-]+$'
        AND r.response_body->>'authTag' ~ '^[A-Za-z0-9_-]{22}$'
      END
  );
$receipt$;

CREATE FUNCTION clinical.f012_projection_apply_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $apply$
BEGIN
  IF TG_WHEN = 'BEFORE' THEN
    NEW.issued_at := pg_catalog.clock_timestamp();
    NEW.applied_xid := pg_catalog.pg_current_xact_id();
    RETURN NEW;
  END IF;
  IF clinical.f012_projection_current_v1(NEW) IS NOT TRUE
    OR clinical.f012_projection_receipt_v1(NEW, false) IS NOT TRUE
  THEN
    RAISE EXCEPTION 'Current F012 projection authority and reservation required' USING ERRCODE = '42501';
  END IF;
  UPDATE clinical.projection_controls c
    SET version = NEW.resulting_version, updated_at = NEW.issued_at
    WHERE (c.id, c.deployment_id, c.prescription_id, c.signed_revision_id, c.patient_id, c.version)
        = (NEW.control_id, NEW.deployment_id, NEW.prescription_id, NEW.signed_revision_id,
           NEW.patient_id, NEW.prior_version);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'F012 projection version conflict' USING ERRCODE = 'P0412';
  END IF;
  PERFORM clinical.f012_advance_generation_v1(NEW.deployment_id, NEW.admission_epoch,
    'f012_subject_projection', NEW.patient_id::text, '1', NEW.subject_generation - 1);
  RETURN NULL;
END
$apply$;
CREATE TRIGGER f012_projection_stamp BEFORE INSERT ON clinical.f012_projection_events
  FOR EACH ROW EXECUTE FUNCTION clinical.f012_projection_apply_v1();
CREATE TRIGGER f012_projection_apply AFTER INSERT ON clinical.f012_projection_events
  FOR EACH ROW EXECUTE FUNCTION clinical.f012_projection_apply_v1();

-- Exact target predicate used independently at RLS, append and completion.
-- A withdrawal references an earlier immutable release of this control.
-- Its own effective permission, not the issuing grant, governs withholding.
CREATE FUNCTION clinical.f012_projection_target_v1(
  p_event uuid, p_grant uuid, p_revision integer, p_kind text, p_target uuid, p_release uuid
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $target$
DECLARE
  e clinical.f012_projection_events;
  item uuid;
BEGIN
  SELECT event.* INTO e FROM clinical.f012_projection_events event
  JOIN clinical.projection_controls c ON c.id = event.control_id AND c.version = event.resulting_version
  WHERE event.id = p_event AND event.applied_xid = pg_catalog.pg_current_xact_id()
    AND event.prescription_id = platform.context_case_id() AND event.operation = platform.context_action()
    AND event.actor_person_id = platform.context_person_id()
    AND event.actor_user_id::text = pg_catalog.current_setting('shifaa.principal', true)
    AND event.receipt_id::text = pg_catalog.current_setting('shifaa.f012_reservation_id', true);
  IF NOT FOUND OR session_user <> 'shifaa_api' OR current_user = session_user THEN RETURN false; END IF;

  IF p_release IS NULL THEN
    IF e.action <> 'release_patient_projection' OR (
      (p_kind = 'P' AND e.prescription_selected AND p_target = e.prescription_id)
      OR (p_kind = 'M' AND p_target = ANY(e.statement_refs))
    ) IS NOT TRUE THEN RETURN false; END IF;
  ELSE
    IF e.action <> 'withdraw_patient_projection' OR NOT (p_release = ANY(e.release_refs))
    THEN RETURN false; END IF;
    SELECT r.target_kind, r.target_id INTO p_kind, p_target
    FROM clinical.f012_projection_releases r
    JOIN clinical.f012_projection_events issued ON issued.id = r.event_id
    WHERE (r.id, r.control_id, r.prescription_id, r.signed_revision_id, r.patient_id, r.audience)
        = (p_release, e.control_id, e.prescription_id, e.signed_revision_id, e.patient_id, e.audience)
      AND issued.resulting_version <= e.prior_version AND issued.action = 'release_patient_projection'
      AND r.grant_id <> p_grant;
    IF NOT FOUND THEN RETURN false; END IF;
  END IF;

  IF p_kind = 'M' THEN
    SELECT m.signed_item_id INTO item FROM clinical.medication_statements m
    WHERE (m.id, m.deployment_id, m.patient_id, m.prescription_id, m.signed_revision_id,
           m.source_id, m.medication_status)
        = (p_target, e.deployment_id, e.patient_id, e.prescription_id, e.signed_revision_id,
           'F012-sign', 'prescribed');
    IF NOT FOUND THEN RETURN false; END IF;
  ELSIF p_kind IS DISTINCT FROM 'P' OR p_target IS DISTINCT FROM e.prescription_id THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT FROM clinical.f012_projection_grants g
    WHERE (g.id, g.grant_revision, g.deployment_id, g.admission_epoch, g.policy_version, g.policy_revision,
           g.prescription_id, g.source_revision_id, g.patient_id, g.facility_id, g.audience,
           g.prescriber_person_id, g.prescriber_user_id, g.target_kind)
        = (p_grant, p_revision, e.deployment_id, e.admission_epoch, e.policy_version, e.policy_revision,
           e.prescription_id, e.signed_revision_id, e.patient_id, e.facility_id, e.audience,
           e.actor_person_id, e.actor_user_id, p_kind)
      AND g.source_item_id IS NOT DISTINCT FROM item
      AND g.permission = CASE WHEN p_release IS NULL THEN 'prescription.patient_projection.release'
        ELSE 'prescription.patient_projection.withdraw' END
      AND g.revoked_at IS NULL AND g.valid_from <= e.issued_at AND pg_catalog.clock_timestamp() < g.valid_until
  );
END
$target$;

CREATE FUNCTION clinical.f012_projection_append_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $append$
DECLARE
  permitted boolean;
BEGIN
  IF TG_TABLE_NAME = 'f012_projection_releases' THEN
    permitted := clinical.f012_projection_target_v1(NEW.event_id, NEW.grant_id, NEW.grant_revision,
      NEW.target_kind, NEW.target_id, NULL);
  ELSE
    permitted := clinical.f012_projection_target_v1(NEW.event_id, NEW.grant_id, NEW.grant_revision,
      NULL, NULL, NEW.release_id);
  END IF;
  IF permitted IS NOT TRUE THEN
    RAISE EXCEPTION 'F012 projection target denied' USING ERRCODE = '42501';
  END IF;
  RETURN NULL;
END
$append$;
CREATE TRIGGER f012_projection_release_target AFTER INSERT ON clinical.f012_projection_releases
  FOR EACH ROW EXECUTE FUNCTION clinical.f012_projection_append_v1();
CREATE TRIGGER f012_projection_withdraw_target AFTER INSERT ON clinical.f012_projection_withdrawals
  FOR EACH ROW EXECUTE FUNCTION clinical.f012_projection_append_v1();

-- Only restrictive policies: even valid context never grants access on its
-- own. No permissive reader/writer policy is installed by this migration.
CREATE POLICY f012_projection_bound_event ON clinical.f012_projection_events
  AS RESTRICTIVE FOR INSERT TO PUBLIC WITH CHECK (
    clinical.f012_projection_current_v1(f012_projection_events)
    AND clinical.f012_projection_receipt_v1(f012_projection_events, false)
  );
CREATE POLICY f012_projection_bound_release ON clinical.f012_projection_releases
  AS RESTRICTIVE FOR INSERT TO PUBLIC WITH CHECK (
    clinical.f012_projection_target_v1(event_id, grant_id, grant_revision, target_kind, target_id, NULL)
  );
CREATE POLICY f012_projection_bound_withdrawal ON clinical.f012_projection_withdrawals
  AS RESTRICTIVE FOR INSERT TO PUBLIC WITH CHECK (
    clinical.f012_projection_target_v1(event_id, grant_id, grant_revision, NULL, NULL, release_id)
  );
CREATE POLICY f012_projection_bound_control ON clinical.projection_controls
  AS RESTRICTIVE FOR UPDATE TO PUBLIC USING (
    session_user = 'shifaa_api' AND current_user <> session_user
    AND prescription_id = platform.context_case_id() AND platform.context_role() = 'CLN'
    AND platform.context_aal() = 2 AND platform.context_purposes() = ARRAY['care']::text[]
    AND platform.context_action() IN ('signPrescription','updatePrescription')
  ) WITH CHECK (
    EXISTS (SELECT FROM clinical.f012_projection_events e
      WHERE e.control_id = projection_controls.id AND e.resulting_version = projection_controls.version
        AND e.applied_xid = pg_catalog.pg_current_xact_id()
        AND e.receipt_id::text = pg_catalog.current_setting('shifaa.f012_reservation_id', true))
  );

-- The reciprocal outbox obligation also rejects an otherwise valid, orphaned
-- metadata notification. For the projection pair only, delivery state is not
-- part of the immutable envelope.
CREATE FUNCTION clinical.f012_projection_outbox_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $outbox$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.id, NEW.aggregate_type, NEW.aggregate_id, NEW.aggregate_version, NEW.event_type, NEW.payload)
      IS DISTINCT FROM
       (OLD.id, OLD.aggregate_type, OLD.aggregate_id, OLD.aggregate_version, OLD.event_type, OLD.payload)
    THEN
      RAISE EXCEPTION 'Immutable F012 projection outbox binding' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT FROM clinical.f012_projection_events e
    WHERE (e.outbox_id, e.control_id, e.resulting_version, e.applied_xid)
        = (NEW.id, NEW.aggregate_id, NEW.aggregate_version, pg_catalog.pg_current_xact_id())
  ) THEN
    RAISE EXCEPTION 'Missing F012 projection event' USING ERRCODE = '23514',
      CONSTRAINT = 'f012_projection_outbox_requires_event';
  END IF;
  RETURN NULL;
END
$outbox$;
CREATE TRIGGER f012_projection_outbox_immutable BEFORE UPDATE ON platform.outbox_events
  FOR EACH ROW WHEN (OLD.event_type = 'clinical.projection_control.changed.v1'
    OR NEW.event_type = 'clinical.projection_control.changed.v1')
  EXECUTE FUNCTION clinical.f012_projection_outbox_v1();
CREATE CONSTRAINT TRIGGER f012_projection_outbox_requires_event
  AFTER INSERT ON platform.outbox_events DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.event_type = 'clinical.projection_control.changed.v1')
  EXECUTE FUNCTION clinical.f012_projection_outbox_v1();

-- Run at finalization, after completing the encrypted reservation but before
-- leaving the non-owner executor. T057/T058 must force both named constraints
-- IMMEDIATE in that scope. Failure or missing scope rolls the whole action back.
CREATE FUNCTION clinical.f012_projection_commit_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $commit$
DECLARE
  n bigint;
  valid boolean;
BEGIN
  IF NOT EXISTS (
    SELECT FROM clinical.projection_controls c
    WHERE (c.id, c.version, c.updated_at) = (NEW.control_id, NEW.resulting_version, NEW.issued_at)
  ) OR NOT EXISTS (
    SELECT FROM audit.events a
    JOIN identity.patients patient ON patient.id = a.patient_id AND patient.person_id = NEW.patient_id
    WHERE (a.occurred_at, a.id, a.resource_type, a.resource_id, a.resource_version)
        = (NEW.audit_at, NEW.audit_event_id, 'clinical.projection_control', NEW.control_id, NEW.resulting_version)
      AND (a.actor_person_id, a.actor_user_id, a.facility_id, a.purpose_code, a.authentication_aal, a.outcome)
        = (NEW.actor_person_id, NEW.actor_user_id, NEW.facility_id, 'care', 2, 'success')
      AND a.action_code = CASE WHEN NEW.action = 'release_patient_projection'
        THEN 'prescription.patient_projection.release' ELSE 'prescription.patient_projection.withdraw' END
      AND a.xmin = NEW.applied_xid::xid
  ) OR NOT EXISTS (
    SELECT FROM platform.outbox_events o
    WHERE (o.id, o.aggregate_id, o.aggregate_version, o.aggregate_type, o.event_type, o.payload)
        = (NEW.outbox_id, NEW.control_id, NEW.resulting_version, 'clinical.projection_control',
           'clinical.projection_control.changed.v1', '{}'::jsonb)
      AND o.xmin = NEW.applied_xid::xid AND o.state = 'pending'
  ) OR clinical.f012_projection_receipt_v1(NEW, true) IS NOT TRUE
    OR clinical.f012_read_generation_v1(NEW.deployment_id, NEW.admission_epoch,
      'f012_subject_projection', NEW.patient_id::text, '1', false) IS DISTINCT FROM NEW.subject_generation
  THEN
    RAISE EXCEPTION 'Incomplete F012 projection commit' USING ERRCODE = '23514';
  END IF;

  -- Per-target membership plus uniqueness and the exact cardinalities prove
  -- set equality in both directions, including duplicate/missing selections.
  IF NEW.action = 'release_patient_projection' THEN
    SELECT count(*), pg_catalog.bool_and(clinical.f012_projection_target_v1(
      r.event_id, r.grant_id, r.grant_revision, r.target_kind, r.target_id, NULL))
      INTO n, valid FROM clinical.f012_projection_releases r WHERE r.event_id = NEW.id;
    IF valid IS NOT TRUE
      OR n <> pg_catalog.cardinality(NEW.statement_refs) + NEW.prescription_selected::integer
      OR (NEW.operation = 'signPrescription' AND pg_catalog.cardinality(NEW.statement_refs) > 0
        AND pg_catalog.cardinality(NEW.statement_refs) <> (
          SELECT count(*) FROM clinical.medication_statements m
          WHERE (m.deployment_id, m.patient_id, m.prescription_id, m.signed_revision_id)
              = (NEW.deployment_id, NEW.patient_id, NEW.prescription_id, NEW.signed_revision_id)
        ))
    THEN
      RAISE EXCEPTION 'Incomplete F012 projection release' USING ERRCODE = '23514';
    END IF;
  ELSE
    SELECT count(*), pg_catalog.bool_and(clinical.f012_projection_target_v1(
      w.event_id, w.grant_id, w.grant_revision, NULL, NULL, w.release_id))
      INTO n, valid FROM clinical.f012_projection_withdrawals w WHERE w.event_id = NEW.id;
    IF valid IS NOT TRUE OR n <> pg_catalog.cardinality(NEW.release_refs) THEN
      RAISE EXCEPTION 'Incomplete F012 projection withdrawal' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF clinical.f012_projection_current_v1(NEW) IS NOT TRUE THEN
    RAISE EXCEPTION 'Current F012 projection authority required' USING ERRCODE = '42501';
  END IF;
  RETURN NULL;
END
$commit$;
CREATE CONSTRAINT TRIGGER f012_projection_event_requires_commit
  AFTER INSERT ON clinical.f012_projection_events DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION clinical.f012_projection_commit_v1();

CREATE TRIGGER f012_projection_event_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
  ON clinical.f012_projection_events FOR EACH STATEMENT
  EXECUTE FUNCTION clinical.f012_signing_history_immutable_v1();
CREATE TRIGGER f012_projection_release_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
  ON clinical.f012_projection_releases FOR EACH STATEMENT
  EXECUTE FUNCTION clinical.f012_signing_history_immutable_v1();
CREATE TRIGGER f012_projection_withdrawal_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
  ON clinical.f012_projection_withdrawals FOR EACH STATEMENT
  EXECUTE FUNCTION clinical.f012_signing_history_immutable_v1();
CREATE TRIGGER f012_projection_policy_no_truncate BEFORE TRUNCATE ON clinical.f012_projection_policies
  EXECUTE FUNCTION clinical.f012_signing_history_immutable_v1();
CREATE TRIGGER f012_projection_grant_no_truncate BEFORE TRUNCATE ON clinical.f012_projection_grants
  EXECUTE FUNCTION clinical.f012_signing_history_immutable_v1();

REVOKE ALL ON FUNCTION
  clinical.f012_projection_authority_v1(),
  clinical.f012_projection_control_v1(),
  clinical.f012_projection_current_v1(clinical.f012_projection_events),
  clinical.f012_projection_receipt_v1(clinical.f012_projection_events, boolean),
  clinical.f012_projection_apply_v1(),
  clinical.f012_projection_target_v1(uuid, uuid, integer, text, uuid, uuid),
  clinical.f012_projection_append_v1(),
  clinical.f012_projection_outbox_v1(),
  clinical.f012_projection_commit_v1()
  FROM PUBLIC, anon, authenticated, service_role, shifaa_api, shifaa_worker;

COMMIT;
