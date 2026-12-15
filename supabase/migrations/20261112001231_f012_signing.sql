-- T038: additive signing storage after the integrated T036 migration tail.
BEGIN;

ALTER TABLE audit.signature_evidence DROP CONSTRAINT signature_evidence_signer_role_check;
ALTER TABLE audit.signature_evidence ADD CONSTRAINT signature_evidence_signer_role_check CHECK (
  signer_role IN ('super_admin','support_admin','medical_reviewer','facility_approver','finance_reviewer')
  OR (resource_type = 'clinical.override_review_decisions' AND signer_role = 'pharmacist')
  OR (resource_type = 'clinical.prescription_revision' AND signer_role = 'prescriber')
);

-- A replacement intent may remain unsigned. Once signed, it must resolve to
-- the same predecessor, and the existing unique successor index still applies.
ALTER TABLE clinical.prescriptions
  ADD CONSTRAINT f012_signed_replacement_intent_required CHECK (
    signed_revision_id IS NULL OR
      supersedes_prescription_id IS NOT DISTINCT FROM replacement_intent_predecessor_id
  );

CREATE TABLE clinical.f012_prescription_signatures (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  deployment_id uuid NOT NULL,
  admission_epoch uuid NOT NULL,
  prescription_id uuid NOT NULL,
  signed_revision_id uuid NOT NULL,
  patient_id uuid NOT NULL,
  facility_id uuid NOT NULL,
  signer_person_id uuid NOT NULL REFERENCES identity.people(id) ON DELETE RESTRICT,
  signer_user_id uuid NOT NULL,
  signature_evidence_id uuid NOT NULL UNIQUE REFERENCES audit.signature_evidence(id) ON DELETE RESTRICT,
  statement_generation bigint NOT NULL CHECK (statement_generation >= 2),
  signed_at timestamptz NOT NULL CHECK (pg_catalog.isfinite(signed_at)),
  UNIQUE (prescription_id),
  UNIQUE (signed_revision_id),
  UNIQUE (deployment_id, prescription_id, signed_revision_id, patient_id),
  FOREIGN KEY (deployment_id, admission_epoch)
    REFERENCES platform.f012_source_admission (deployment_id, admission_epoch) ON DELETE RESTRICT,
  FOREIGN KEY (prescription_id, patient_id, facility_id)
    REFERENCES clinical.prescriptions (id, patient_id, facility_id) ON DELETE RESTRICT,
  FOREIGN KEY (prescription_id, signed_revision_id)
    REFERENCES clinical.prescription_revisions (prescription_id, id) ON DELETE RESTRICT
);

CREATE TABLE clinical.medication_statements (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  deployment_id uuid NOT NULL,
  patient_id uuid NOT NULL,
  prescription_id uuid NOT NULL,
  signed_revision_id uuid NOT NULL,
  signed_item_id uuid NOT NULL,
  source_id text NOT NULL DEFAULT 'F012-sign' CHECK (source_id = 'F012-sign'),
  medication_status text NOT NULL DEFAULT 'prescribed' CHECK (medication_status = 'prescribed'),
  source_updated_at timestamptz NOT NULL CHECK (pg_catalog.isfinite(source_updated_at)),
  UNIQUE (source_id, prescription_id, signed_revision_id, signed_item_id),
  FOREIGN KEY (deployment_id, prescription_id, signed_revision_id, patient_id)
    REFERENCES clinical.f012_prescription_signatures
      (deployment_id, prescription_id, signed_revision_id, patient_id) ON DELETE RESTRICT,
  FOREIGN KEY (signed_revision_id, signed_item_id)
    REFERENCES clinical.prescription_items (prescription_revision_id, item_id) ON DELETE RESTRICT
);

-- The medication coding stays bound to the immutable protected signed item.
-- Later source projection can resolve it only under the owning read authority.
CREATE INDEX f012_prescribed_statement_subject_source
  ON clinical.medication_statements (deployment_id, patient_id, source_updated_at, id);

CREATE TABLE clinical.projection_controls (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  deployment_id uuid NOT NULL,
  prescription_id uuid NOT NULL,
  signed_revision_id uuid NOT NULL,
  patient_id uuid NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  UNIQUE (deployment_id, prescription_id, signed_revision_id),
  FOREIGN KEY (deployment_id, prescription_id, signed_revision_id, patient_id)
    REFERENCES clinical.f012_prescription_signatures
      (deployment_id, prescription_id, signed_revision_id, patient_id) ON DELETE RESTRICT
);

ALTER TABLE clinical.f012_prescription_signatures ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical.f012_prescription_signatures FORCE ROW LEVEL SECURITY;
ALTER TABLE clinical.medication_statements ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical.medication_statements FORCE ROW LEVEL SECURITY;
ALTER TABLE clinical.projection_controls ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical.projection_controls FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE clinical.f012_prescription_signatures, clinical.medication_statements,
  clinical.projection_controls FROM PUBLIC, anon, authenticated, service_role, shifaa_api, shifaa_worker;

-- Only these triggers run as this role. It receives no permission to create
-- signatures or update prescription roots. T039 owns the guarded ingress.
CREATE ROLE shifaa_f012_signing_derived_executor NOLOGIN NOSUPERUSER NOCREATEDB
  NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA clinical, audit, platform TO shifaa_f012_signing_derived_executor;
GRANT EXECUTE ON FUNCTION platform.f012_require_retained_admission_v1(uuid, uuid, boolean),
  clinical.f012_advance_generation_v1(uuid, uuid, text, text, text, bigint),
  platform.context_case_id(), platform.context_person_id(), platform.context_action(),
  platform.context_role(), platform.context_purposes(), platform.context_aal()
  TO shifaa_f012_signing_derived_executor;
GRANT SELECT (id, prescription_id, prescription_version, content_digest)
  ON clinical.prescription_revisions TO shifaa_f012_signing_derived_executor;
GRANT SELECT (prescription_revision_id, item_id)
  ON clinical.prescription_items TO shifaa_f012_signing_derived_executor;
GRANT SELECT (id, resource_type, resource_id, resource_version, signer_person_id, signer_role,
  decision, artifact_digest, signed_at) ON audit.signature_evidence TO shifaa_f012_signing_derived_executor;
GRANT SELECT (signed_revision_id) ON clinical.f012_prescription_signatures
  TO shifaa_f012_signing_derived_executor;
GRANT INSERT (deployment_id, patient_id, prescription_id, signed_revision_id, signed_item_id,
  source_updated_at) ON clinical.medication_statements TO shifaa_f012_signing_derived_executor;
GRANT INSERT (deployment_id, prescription_id, signed_revision_id, patient_id, created_at, updated_at)
  ON clinical.projection_controls TO shifaa_f012_signing_derived_executor;

CREATE POLICY f012_signing_derived_revision ON clinical.prescription_revisions
  FOR SELECT TO shifaa_f012_signing_derived_executor USING (
    id::text = pg_catalog.current_setting('shifaa.f012_signing_revision', true));
CREATE POLICY f012_signing_derived_item ON clinical.prescription_items
  FOR SELECT TO shifaa_f012_signing_derived_executor USING (
    prescription_revision_id::text = pg_catalog.current_setting('shifaa.f012_signing_revision', true));
CREATE POLICY f012_signing_derived_evidence ON audit.signature_evidence
  FOR SELECT TO shifaa_f012_signing_derived_executor USING (
    resource_type = 'clinical.prescription_revision'
    AND resource_id::text = pg_catalog.current_setting('shifaa.f012_signing_revision', true));
CREATE POLICY f012_signing_derived_signature ON clinical.f012_prescription_signatures
  FOR SELECT TO shifaa_f012_signing_derived_executor USING (
    signed_revision_id::text = pg_catalog.current_setting('shifaa.f012_frozen_item_revision', true));
CREATE POLICY f012_signing_derived_statement ON clinical.medication_statements
  FOR INSERT TO shifaa_f012_signing_derived_executor WITH CHECK (
    session_user = 'shifaa_api' AND prescription_id = platform.context_case_id()
    AND signed_revision_id::text = pg_catalog.current_setting('shifaa.f012_signing_revision', true));
CREATE POLICY f012_signing_derived_control ON clinical.projection_controls
  FOR INSERT TO shifaa_f012_signing_derived_executor WITH CHECK (
    session_user = 'shifaa_api' AND prescription_id = platform.context_case_id()
    AND signed_revision_id::text = pg_catalog.current_setting('shifaa.f012_signing_revision', true));

CREATE FUNCTION clinical.f012_emit_signed_derivatives_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET shifaa.f012_signing_revision = ''
AS $derive$
BEGIN
  IF session_user <> 'shifaa_api'
    OR platform.context_action() IS DISTINCT FROM 'signPrescription'
    OR platform.context_role() IS DISTINCT FROM 'CLN'
    OR platform.context_aal() IS DISTINCT FROM 2::smallint
    OR platform.context_purposes() IS DISTINCT FROM ARRAY['care']::text[]
    OR platform.context_case_id() IS DISTINCT FROM NEW.prescription_id
    OR platform.context_person_id() IS DISTINCT FROM NEW.signer_person_id
    OR pg_catalog.current_setting('shifaa.principal', true) IS DISTINCT FROM NEW.signer_user_id::text
    OR pg_catalog.current_setting('shifaa.facility_id', true) IS DISTINCT FROM NEW.facility_id::text
  THEN
    RAISE EXCEPTION 'F012 signing scope denied' USING ERRCODE = '42501';
  END IF;
  PERFORM platform.f012_require_retained_admission_v1(NEW.deployment_id, NEW.admission_epoch, true);
  PERFORM pg_catalog.set_config('shifaa.f012_signing_revision', NEW.signed_revision_id::text, true);
  IF NOT EXISTS (
    SELECT FROM audit.signature_evidence AS evidence
    JOIN clinical.prescription_revisions AS revision ON revision.id = evidence.resource_id
    WHERE evidence.id = NEW.signature_evidence_id
      AND (revision.prescription_id, revision.id) = (NEW.prescription_id, NEW.signed_revision_id)
      AND evidence.resource_version = revision.prescription_version
      AND evidence.signer_person_id = NEW.signer_person_id AND evidence.signer_role = 'prescriber'
      AND evidence.decision = 'approved' AND evidence.artifact_digest = revision.content_digest
      AND evidence.signed_at = NEW.signed_at
  ) THEN
    RAISE EXCEPTION 'F012 signing evidence does not match the revision' USING ERRCODE = '23514';
  END IF;

  INSERT INTO clinical.medication_statements (deployment_id, patient_id, prescription_id,
    signed_revision_id, signed_item_id, source_updated_at)
  SELECT NEW.deployment_id, NEW.patient_id, NEW.prescription_id, NEW.signed_revision_id,
    item.item_id, NEW.signed_at FROM clinical.prescription_items AS item
  WHERE item.prescription_revision_id = NEW.signed_revision_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'F012 signed revision must have items' USING ERRCODE = '23514';
  END IF;
  INSERT INTO clinical.projection_controls (deployment_id, prescription_id, signed_revision_id,
    patient_id, created_at, updated_at)
  VALUES (NEW.deployment_id, NEW.prescription_id, NEW.signed_revision_id, NEW.patient_id,
    NEW.signed_at, NEW.signed_at);

  -- T039 retains the expected generation at rank 3 before locking the case.
  PERFORM clinical.f012_advance_generation_v1(NEW.deployment_id, NEW.admission_epoch,
    'f012_prescribed_statements', NEW.patient_id::text, '1', NEW.statement_generation - 1);
  RETURN NULL;
END;
$derive$;

CREATE FUNCTION clinical.f012_freeze_signed_item_membership_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET shifaa.f012_frozen_item_revision = ''
AS $freeze$
BEGIN
  PERFORM pg_catalog.set_config('shifaa.f012_frozen_item_revision', NEW.prescription_revision_id::text, true);
  IF EXISTS (SELECT FROM clinical.f012_prescription_signatures AS signature
    WHERE signature.signed_revision_id = NEW.prescription_revision_id) THEN
    RAISE EXCEPTION 'F012 signed item membership is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$freeze$;

REVOKE ALL ON FUNCTION clinical.f012_emit_signed_derivatives_v1(),
  clinical.f012_freeze_signed_item_membership_v1() FROM PUBLIC, anon, authenticated,
  service_role, shifaa_api, shifaa_worker;
CREATE TRIGGER f012_signing_derive
  AFTER INSERT ON clinical.f012_prescription_signatures
  FOR EACH ROW EXECUTE FUNCTION clinical.f012_emit_signed_derivatives_v1();
CREATE TRIGGER f012_signing_freeze_item_membership
  BEFORE INSERT ON clinical.prescription_items
  FOR EACH ROW EXECUTE FUNCTION clinical.f012_freeze_signed_item_membership_v1();

GRANT CREATE ON SCHEMA clinical TO shifaa_f012_signing_derived_executor;
ALTER FUNCTION clinical.f012_emit_signed_derivatives_v1() OWNER TO shifaa_f012_signing_derived_executor;
ALTER FUNCTION clinical.f012_freeze_signed_item_membership_v1() OWNER TO shifaa_f012_signing_derived_executor;
REVOKE CREATE ON SCHEMA clinical FROM shifaa_f012_signing_derived_executor;

CREATE FUNCTION clinical.f012_signing_history_immutable_v1() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $guard$
BEGIN
  RAISE EXCEPTION 'F012 signing history is immutable' USING ERRCODE = '23514';
END
$guard$;

REVOKE ALL ON FUNCTION clinical.f012_signing_history_immutable_v1()
  FROM PUBLIC, anon, authenticated, service_role, shifaa_api, shifaa_worker;

CREATE TRIGGER f012_signing_signature_immutable
  BEFORE UPDATE OR DELETE ON clinical.f012_prescription_signatures
  FOR EACH ROW EXECUTE FUNCTION clinical.f012_signing_history_immutable_v1();
CREATE TRIGGER f012_signing_statement_immutable
  BEFORE UPDATE OR DELETE ON clinical.medication_statements
  FOR EACH ROW EXECUTE FUNCTION clinical.f012_signing_history_immutable_v1();
CREATE TRIGGER f012_signing_control_immutable
  BEFORE UPDATE OR DELETE ON clinical.projection_controls
  FOR EACH ROW EXECUTE FUNCTION clinical.f012_signing_history_immutable_v1();

-- The signed-item foreign key and unique provenance rule provide at most one
-- statement per item. At commit, require a statement for every signed item.
CREATE FUNCTION clinical.f012_require_signing_components_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $components$
BEGIN
  IF NOT EXISTS (
    SELECT FROM clinical.prescriptions AS prescription
    LEFT JOIN clinical.prescriptions AS predecessor
      ON predecessor.id = prescription.supersedes_prescription_id
    WHERE (prescription.id, prescription.signed_revision_id, prescription.patient_id,
           prescription.facility_id, prescription.prescriber_person_id)
        = (NEW.prescription_id, NEW.signed_revision_id, NEW.patient_id,
           NEW.facility_id, NEW.signer_person_id)
      AND prescription.status = 'signed'
      AND NEW.signed_at < prescription.expires_at
      AND (
        prescription.replacement_intent_predecessor_id IS NULL
        OR (
          predecessor.status = 'superseded'
          AND predecessor.signed_revision_id IS NOT NULL
          AND predecessor.prescriber_person_id = NEW.signer_person_id
          AND predecessor.version::bigint = prescription.replacement_intent_expected_version::bigint + 1
        )
      )
  ) OR NOT EXISTS (
    SELECT FROM clinical.prescription_items AS item
    WHERE item.prescription_revision_id = NEW.signed_revision_id
  ) OR EXISTS (
    SELECT FROM clinical.prescription_items AS item
    WHERE item.prescription_revision_id = NEW.signed_revision_id
      AND NOT EXISTS (
        SELECT FROM clinical.medication_statements AS statement
        WHERE (statement.deployment_id, statement.prescription_id, statement.signed_revision_id,
               statement.signed_item_id)
            = (NEW.deployment_id, NEW.prescription_id, NEW.signed_revision_id, item.item_id)
      )
  ) OR NOT EXISTS (
    SELECT FROM clinical.projection_controls AS control
    WHERE (control.deployment_id, control.prescription_id, control.signed_revision_id, control.version)
        = (NEW.deployment_id, NEW.prescription_id, NEW.signed_revision_id, 1)
  ) THEN
    RAISE EXCEPTION 'Incomplete F012 signing outcome' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$components$;

REVOKE ALL ON FUNCTION clinical.f012_require_signing_components_v1()
  FROM PUBLIC, anon, authenticated, service_role, shifaa_api, shifaa_worker;

CREATE CONSTRAINT TRIGGER f012_signing_components_required
  AFTER INSERT ON clinical.f012_prescription_signatures
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION clinical.f012_require_signing_components_v1();

-- The reciprocal check prevents a guarded root update from committing signing
-- or supersession without inserting the corresponding signature record.
CREATE FUNCTION clinical.f012_require_signature_on_transition_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $transition$
BEGIN
  IF OLD.signed_revision_id IS NOT NULL AND OLD.status <> 'signed' AND NEW.status = 'signed' THEN
    RAISE EXCEPTION 'F012 historical prescription cannot return to signed' USING ERRCODE = '23514';
  END IF;
  IF OLD.signed_revision_id IS NULL AND NEW.signed_revision_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT FROM clinical.f012_prescription_signatures AS signature
      WHERE (signature.prescription_id, signature.signed_revision_id, signature.patient_id,
             signature.facility_id, signature.signer_person_id)
          = (NEW.id, NEW.signed_revision_id, NEW.patient_id, NEW.facility_id, NEW.prescriber_person_id)
    ) OR OLD.status NOT IN ('draft', 'safety_review', 'signature_pending')
      OR NEW.status <> 'signed' OR NEW.version::bigint <> OLD.version::bigint + 1
      OR NEW.signed_revision_id <> OLD.current_revision_id
      OR NEW.expires_at <> OLD.expires_at OR NEW.substitution_allowed <> OLD.substitution_allowed
    THEN
      RAISE EXCEPTION 'Missing F012 signature for signed transition' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD.status <> 'superseded' AND NEW.status = 'superseded' THEN
    IF NOT EXISTS (
      SELECT FROM clinical.prescriptions AS successor
      JOIN clinical.f012_prescription_signatures AS signature
        ON (signature.prescription_id, signature.signed_revision_id)
         = (successor.id, successor.signed_revision_id)
      WHERE successor.supersedes_prescription_id = NEW.id
        AND successor.status = 'signed'
        AND successor.replacement_intent_expected_version = OLD.version
        AND NEW.version::bigint = OLD.version::bigint + 1
        AND signature.signer_person_id = NEW.prescriber_person_id
    ) OR OLD.status <> 'signed' OR OLD.signed_revision_id IS NULL THEN
      RAISE EXCEPTION 'Missing F012 signed successor for supersession' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NULL;
END;
$transition$;

REVOKE ALL ON FUNCTION clinical.f012_require_signature_on_transition_v1()
  FROM PUBLIC, anon, authenticated, service_role, shifaa_api, shifaa_worker;

CREATE CONSTRAINT TRIGGER f012_signing_root_signature_required
  AFTER UPDATE OF signed_revision_id, status ON clinical.prescriptions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN ((OLD.signed_revision_id IS NULL AND NEW.signed_revision_id IS NOT NULL)
    OR (OLD.status <> 'superseded' AND NEW.status = 'superseded')
    OR (OLD.signed_revision_id IS NOT NULL AND OLD.status <> 'signed' AND NEW.status = 'signed'))
  EXECUTE FUNCTION clinical.f012_require_signature_on_transition_v1();

-- Product signing updates an existing unsigned root. Offline historical
-- fixtures and controlled restore remain outside the online RLS principals.
CREATE POLICY f012_signing_online_prescriptions_start_unsigned ON clinical.prescriptions
  AS RESTRICTIVE FOR INSERT TO shifaa_api, shifaa_worker, anon, authenticated, service_role,
  shifaa_f012_prescribing_executor WITH CHECK (signed_revision_id IS NULL);

COMMIT;
