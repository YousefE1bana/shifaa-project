-- F012/T023: additive synthetic prescribing storage. Writes remain closed
-- until the named guarded use cases are installed under T026.
BEGIN;

ALTER TABLE clinical.encounters ADD CONSTRAINT f012_encounter_subject_uq
  UNIQUE (id, patient_person_id, facility_id);

CREATE TABLE clinical.prescriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id uuid NOT NULL,
  encounter_id uuid NOT NULL,
  facility_id uuid NOT NULL,
  prescriber_user_id uuid NOT NULL,
  prescriber_person_id uuid NOT NULL REFERENCES identity.people(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN (
    'draft', 'safety_review', 'signature_pending', 'signed', 'cancelled', 'expired', 'superseded'
  )),
  substitution_allowed boolean NOT NULL,
  expires_at timestamptz NOT NULL,
  current_revision_id uuid NOT NULL,
  signed_revision_id uuid,
  supersedes_prescription_id uuid,
  replacement_intent_predecessor_id uuid,
  replacement_intent_expected_version integer,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  retention_class text NOT NULL DEFAULT 'PRESCRIPTION_DISPENSE'
    CHECK (retention_class = 'PRESCRIPTION_DISPENSE'),
  UNIQUE (id, patient_id, facility_id),
  FOREIGN KEY (encounter_id, patient_id, facility_id)
    REFERENCES clinical.encounters (id, patient_person_id, facility_id) ON DELETE RESTRICT,
  FOREIGN KEY (replacement_intent_predecessor_id, patient_id, facility_id)
    REFERENCES clinical.prescriptions (id, patient_id, facility_id) ON DELETE RESTRICT,
  FOREIGN KEY (supersedes_prescription_id, patient_id, facility_id)
    REFERENCES clinical.prescriptions (id, patient_id, facility_id) ON DELETE RESTRICT,
  CHECK ((replacement_intent_predecessor_id IS NULL) = (replacement_intent_expected_version IS NULL)),
  CHECK (replacement_intent_expected_version > 0),
  CHECK (replacement_intent_predecessor_id <> id),
  CHECK (supersedes_prescription_id IS NULL OR (
    signed_revision_id IS NOT NULL AND replacement_intent_predecessor_id IS NOT NULL
    AND supersedes_prescription_id = replacement_intent_predecessor_id
  )),
  CHECK (status NOT IN ('signed', 'superseded') OR signed_revision_id IS NOT NULL),
  CHECK (signed_revision_id IS NULL OR (
    current_revision_id = signed_revision_id AND status IN ('signed', 'cancelled', 'expired', 'superseded')
  ))
);

CREATE INDEX f012_prescriptions_patient_status_updated
  ON clinical.prescriptions (patient_id, status, updated_at DESC, id);
CREATE INDEX f012_prescriptions_encounter ON clinical.prescriptions (encounter_id);
CREATE INDEX f012_prescriptions_intent ON clinical.prescriptions (replacement_intent_predecessor_id)
  WHERE replacement_intent_predecessor_id IS NOT NULL;
CREATE UNIQUE INDEX f012_prescriptions_successor
  ON clinical.prescriptions (supersedes_prescription_id) WHERE supersedes_prescription_id IS NOT NULL;

CREATE TABLE clinical.prescription_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  prescription_id uuid NOT NULL REFERENCES clinical.prescriptions(id) ON DELETE RESTRICT,
  prescription_version integer NOT NULL CHECK (prescription_version > 0),
  predecessor_revision_id uuid,
  predecessor_version integer GENERATED ALWAYS AS (prescription_version - 1) STORED,
  actor_user_id uuid NOT NULL,
  actor_person_id uuid NOT NULL REFERENCES identity.people(id) ON DELETE RESTRICT,
  content_digest bytea NOT NULL CHECK (octet_length(content_digest) = 32),
  payload_contract_id text NOT NULL CHECK (payload_contract_id = 'F012_PAYLOAD_AES_256_GCM_V1'),
  payload_key_ref text NOT NULL CHECK (btrim(payload_key_ref) <> ''),
  payload_nonce bytea NOT NULL CHECK (octet_length(payload_nonce) = 12),
  payload_ciphertext bytea NOT NULL CHECK (octet_length(payload_ciphertext) > 0),
  payload_auth_tag bytea NOT NULL CHECK (octet_length(payload_auth_tag) = 16),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  retention_class text NOT NULL DEFAULT 'PRESCRIPTION_DISPENSE'
    CHECK (retention_class = 'PRESCRIPTION_DISPENSE'),
  UNIQUE (prescription_id, prescription_version),
  UNIQUE (prescription_id, id),
  UNIQUE (prescription_id, id, prescription_version),
  FOREIGN KEY (prescription_id, predecessor_revision_id, predecessor_version)
    REFERENCES clinical.prescription_revisions (prescription_id, id, prescription_version) ON DELETE RESTRICT,
  CHECK ((prescription_version = 1) = (predecessor_revision_id IS NULL))
);

ALTER TABLE clinical.prescriptions
  ADD CONSTRAINT f012_prescription_current_revision_fk
    FOREIGN KEY (id, current_revision_id) REFERENCES clinical.prescription_revisions (prescription_id, id)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  ADD CONSTRAINT f012_prescription_signed_revision_fk
    FOREIGN KEY (id, signed_revision_id) REFERENCES clinical.prescription_revisions (prescription_id, id)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE clinical.prescription_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  prescription_revision_id uuid NOT NULL REFERENCES clinical.prescription_revisions(id) ON DELETE RESTRICT,
  item_id uuid NOT NULL,
  fixture_case_id text NOT NULL CHECK (fixture_case_id IN (
    'SYNTHETIC_CASE_0001', 'SYNTHETIC_CASE_0002', 'SYNTHETIC_CASE_0003'
  )),
  immutable_input_digest bytea NOT NULL CHECK (octet_length(immutable_input_digest) = 32),
  item_status text NOT NULL CHECK (item_status = 'SYNTHETIC_ITEM_STATUS'),
  payload_contract_id text NOT NULL CHECK (payload_contract_id = 'F012_PAYLOAD_AES_256_GCM_V1'),
  payload_key_ref text NOT NULL CHECK (btrim(payload_key_ref) <> ''),
  payload_nonce bytea NOT NULL CHECK (octet_length(payload_nonce) = 12),
  payload_ciphertext bytea NOT NULL CHECK (octet_length(payload_ciphertext) > 0),
  payload_auth_tag bytea NOT NULL CHECK (octet_length(payload_auth_tag) = 16),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  retention_class text NOT NULL DEFAULT 'PRESCRIPTION_DISPENSE'
    CHECK (retention_class = 'PRESCRIPTION_DISPENSE'),
  UNIQUE (prescription_revision_id, item_id)
);

CREATE TABLE clinical.f012_evidence_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id uuid NOT NULL REFERENCES identity.people(id) ON DELETE RESTRICT,
  prescription_revision_id uuid NOT NULL REFERENCES clinical.prescription_revisions(id) ON DELETE RESTRICT,
  source_set_digest bytea NOT NULL CHECK (octet_length(source_set_digest) = 32),
  mechanism_context text CHECK (mechanism_context IN ('W-M', 'W-NA', 'N', 'E')),
  mechanism_approval_ref text CHECK (char_length(btrim(mechanism_approval_ref)) BETWEEN 1 AND 200),
  mechanism_manifest_digest bytea CHECK (octet_length(mechanism_manifest_digest) = 32),
  captured_at timestamptz NOT NULL,
  source_set_revision text CHECK (char_length(btrim(source_set_revision)) BETWEEN 1 AND 200),
  technical_level text NOT NULL CHECK (technical_level IN ('T1', 'T2')),
  overall_assessment text NOT NULL DEFAULT 'not_fully_checked' CHECK (overall_assessment = 'not_fully_checked'),
  payload_contract_id text NOT NULL CHECK (payload_contract_id = 'F012_PAYLOAD_AES_256_GCM_V1'),
  payload_key_ref text NOT NULL CHECK (btrim(payload_key_ref) <> ''),
  payload_nonce bytea NOT NULL CHECK (octet_length(payload_nonce) = 12),
  payload_ciphertext bytea NOT NULL CHECK (octet_length(payload_ciphertext) > 0),
  payload_auth_tag bytea NOT NULL CHECK (octet_length(payload_auth_tag) = 16),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  retention_class text NOT NULL DEFAULT 'CLINICAL_RECORD' CHECK (retention_class = 'CLINICAL_RECORD'),
  UNIQUE (prescription_revision_id, id),
  CHECK (num_nonnulls(mechanism_context, mechanism_approval_ref, mechanism_manifest_digest) IN (0, 3)),
  CHECK (technical_level <> 'T2' OR (mechanism_context IS NOT NULL AND source_set_revision IS NOT NULL))
);

CREATE TABLE clinical.f012_evidence_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  snapshot_id uuid NOT NULL REFERENCES clinical.f012_evidence_snapshots(id) ON DELETE RESTRICT,
  source_kind text NOT NULL CHECK (source_kind IN ('allergy', 'medication', 'mechanism')),
  source_id text CHECK (char_length(btrim(source_id)) BETWEEN 1 AND 200),
  projection_scope text NOT NULL CHECK (char_length(btrim(projection_scope)) BETWEEN 1 AND 300),
  source_revision_id uuid,
  source_version text CHECK (char_length(btrim(source_version)) BETWEEN 1 AND 200),
  source_state text NOT NULL CHECK (source_state IN (
    'verified_empty', 'present', 'missing', 'stale', 'partial', 'unavailable'
  )),
  page_set_digest bytea CHECK (octet_length(page_set_digest) = 32),
  captured_at timestamptz NOT NULL,
  source_updated_at timestamptz,
  completeness text NOT NULL CHECK (completeness IN ('complete_within_declared_scope', 'partial', 'unknown')),
  freshness text NOT NULL CHECK (freshness IN ('current', 'stale', 'unknown')),
  required boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  retention_class text NOT NULL DEFAULT 'CLINICAL_RECORD' CHECK (retention_class = 'CLINICAL_RECORD'),
  UNIQUE NULLS NOT DISTINCT (snapshot_id, source_kind, source_id, projection_scope)
);

CREATE TABLE clinical.prescription_safety_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  prescription_id uuid NOT NULL,
  prescription_revision_id uuid NOT NULL,
  evidence_snapshot_id uuid NOT NULL,
  check_digest bytea NOT NULL CHECK (octet_length(check_digest) = 32),
  mechanism_context text CHECK (mechanism_context IN ('W-M', 'W-NA', 'N', 'E')),
  mechanism_approval_ref text CHECK (char_length(btrim(mechanism_approval_ref)) BETWEEN 1 AND 200),
  check_outcome text NOT NULL CHECK (check_outcome IN ('mechanism_complete', 'not_fully_checked')),
  created_by_person_id uuid NOT NULL REFERENCES identity.people(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  retention_class text NOT NULL DEFAULT 'CLINICAL_RECORD' CHECK (retention_class = 'CLINICAL_RECORD'),
  UNIQUE (prescription_id, prescription_revision_id, id),
  FOREIGN KEY (prescription_id, prescription_revision_id)
    REFERENCES clinical.prescription_revisions (prescription_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (prescription_revision_id, evidence_snapshot_id)
    REFERENCES clinical.f012_evidence_snapshots (prescription_revision_id, id) ON DELETE RESTRICT,
  CHECK ((mechanism_context IS NULL) = (mechanism_approval_ref IS NULL)),
  CHECK (check_outcome <> 'mechanism_complete' OR mechanism_context IS NOT NULL)
);

CREATE INDEX f012_safety_check_snapshot
  ON clinical.prescription_safety_checks (prescription_revision_id, evidence_snapshot_id);

CREATE TABLE clinical.detected_issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  prescription_id uuid NOT NULL,
  prescription_revision_id uuid NOT NULL,
  item_id uuid NOT NULL,
  safety_check_id uuid NOT NULL,
  category text NOT NULL CHECK (category IN ('informational', 'warning', 'contraindicated')),
  issue_status text NOT NULL CHECK (issue_status IN ('open', 'acknowledged', 'invalidated', 'resolved_as_history')),
  source_version text NOT NULL CHECK (char_length(btrim(source_version)) BETWEEN 1 AND 200),
  evidence_digest bytea NOT NULL CHECK (octet_length(evidence_digest) = 32),
  mechanism_context text NOT NULL CHECK (mechanism_context IN ('W-M', 'W-NA', 'N', 'E')),
  mechanism_approval_ref text NOT NULL CHECK (char_length(btrim(mechanism_approval_ref)) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  retention_class text NOT NULL DEFAULT 'CLINICAL_RECORD' CHECK (retention_class = 'CLINICAL_RECORD'),
  FOREIGN KEY (prescription_revision_id, item_id)
    REFERENCES clinical.prescription_items (prescription_revision_id, item_id) ON DELETE RESTRICT,
  FOREIGN KEY (prescription_id, prescription_revision_id, safety_check_id)
    REFERENCES clinical.prescription_safety_checks (prescription_id, prescription_revision_id, id) ON DELETE RESTRICT
);

CREATE INDEX f012_issue_check ON clinical.detected_issues (prescription_id, prescription_revision_id, safety_check_id);
CREATE INDEX f012_issue_item ON clinical.detected_issues (prescription_revision_id, item_id);

-- Assert attribution at capture time without making historical attribution depend
-- on continued account activation or a later reassignment of the account.
CREATE FUNCTION clinical.f012_verify_capture_actor_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  actor uuid;
  principal uuid;
BEGIN
  IF TG_TABLE_NAME = 'prescriptions' THEN
    actor := NEW.prescriber_person_id;
    principal := NEW.prescriber_user_id;
  ELSE
    actor := NEW.actor_person_id;
    principal := NEW.actor_user_id;
  END IF;
  IF NOT EXISTS (SELECT FROM identity.people WHERE id = actor AND user_id = principal) THEN
    RAISE EXCEPTION 'F012 invalid actor binding' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$fn$;

CREATE FUNCTION clinical.f012_check_snapshot_subject_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  IF NOT EXISTS (
    SELECT FROM clinical.prescription_revisions revision
    JOIN clinical.prescriptions prescription ON prescription.id = revision.prescription_id
    WHERE revision.id = NEW.prescription_revision_id AND prescription.patient_id = NEW.patient_id
  ) THEN
    RAISE EXCEPTION 'F012 snapshot subject does not match revision' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$fn$;

CREATE FUNCTION clinical.f012_check_mechanism_binding_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  IF TG_TABLE_NAME = 'prescription_safety_checks' THEN
    IF NOT EXISTS (
      SELECT FROM clinical.f012_evidence_snapshots snapshot
      WHERE snapshot.id = NEW.evidence_snapshot_id
        AND snapshot.mechanism_context IS NOT DISTINCT FROM NEW.mechanism_context
        AND snapshot.mechanism_approval_ref IS NOT DISTINCT FROM NEW.mechanism_approval_ref
        AND (NEW.check_outcome <> 'mechanism_complete' OR snapshot.technical_level = 'T2')
    ) THEN
      RAISE EXCEPTION 'F012 check does not match its evidence' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NOT EXISTS (
      SELECT FROM clinical.prescription_safety_checks safety
      WHERE safety.id = NEW.safety_check_id AND safety.check_outcome = 'mechanism_complete'
        AND safety.mechanism_context = NEW.mechanism_context
        AND safety.mechanism_approval_ref = NEW.mechanism_approval_ref
    ) THEN
      RAISE EXCEPTION 'F012 issue has no matching mechanism result' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$fn$;

CREATE FUNCTION clinical.f012_prescription_history_guard_v1() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $fn$
BEGIN
  IF TG_TABLE_NAME = 'prescriptions' AND TG_OP = 'UPDATE' THEN
    IF ROW(NEW.id, NEW.patient_id, NEW.encounter_id, NEW.facility_id, NEW.prescriber_user_id,
           NEW.prescriber_person_id, NEW.replacement_intent_predecessor_id,
           NEW.replacement_intent_expected_version, NEW.created_at, NEW.retention_class)
       IS NOT DISTINCT FROM
       ROW(OLD.id, OLD.patient_id, OLD.encounter_id, OLD.facility_id, OLD.prescriber_user_id,
           OLD.prescriber_person_id, OLD.replacement_intent_predecessor_id,
           OLD.replacement_intent_expected_version, OLD.created_at, OLD.retention_class)
       AND (OLD.signed_revision_id IS NULL OR
            ROW(NEW.signed_revision_id, NEW.current_revision_id, NEW.substitution_allowed,
                NEW.expires_at, NEW.supersedes_prescription_id)
            IS NOT DISTINCT FROM
            ROW(OLD.signed_revision_id, OLD.current_revision_id, OLD.substitution_allowed,
                OLD.expires_at, OLD.supersedes_prescription_id)) THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'F012 protected history is immutable' USING ERRCODE = '23514';
END;
$fn$;

CREATE TRIGGER f012_prescriber_binding BEFORE INSERT ON clinical.prescriptions
  FOR EACH ROW EXECUTE FUNCTION clinical.f012_verify_capture_actor_v1();
CREATE TRIGGER f012_revision_actor_binding BEFORE INSERT ON clinical.prescription_revisions
  FOR EACH ROW EXECUTE FUNCTION clinical.f012_verify_capture_actor_v1();
CREATE TRIGGER f012_snapshot_subject BEFORE INSERT ON clinical.f012_evidence_snapshots
  FOR EACH ROW EXECUTE FUNCTION clinical.f012_check_snapshot_subject_v1();
CREATE TRIGGER f012_safety_mechanism BEFORE INSERT ON clinical.prescription_safety_checks
  FOR EACH ROW EXECUTE FUNCTION clinical.f012_check_mechanism_binding_v1();
CREATE TRIGGER f012_issue_mechanism BEFORE INSERT ON clinical.detected_issues
  FOR EACH ROW EXECUTE FUNCTION clinical.f012_check_mechanism_binding_v1();

-- The caller is the existing trusted Core API connection. Admission and native
-- retention are acquired by the coordinator. No untrusted database role can
-- turn its own request settings into authority or execute this predicate.
CREATE FUNCTION clinical.f012_prescription_visible_v1(
  p_prescription uuid, p_encounter uuid, p_facility uuid, p_prescriber uuid
) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT session_user = 'shifaa_api'
    AND platform.context_role() = 'CLN'
    AND platform.context_aal() >= 2
    AND platform.context_session_id() IS NOT NULL
    AND 'care' = ANY(platform.context_purposes())
    AND p_facility = NULLIF(pg_catalog.current_setting('shifaa.facility_id', true), '')::uuid
    AND CASE platform.context_action()
      WHEN 'createPrescription' THEN platform.context_case_id() = p_encounter
        AND platform.context_person_id() = p_prescriber
      WHEN 'updatePrescription' THEN platform.context_case_id() = p_prescription
        AND platform.context_person_id() = p_prescriber
      WHEN 'runPrescriptionSafety' THEN platform.context_case_id() = p_prescription
        AND platform.context_person_id() = p_prescriber
      WHEN 'getPrescription' THEN platform.context_case_id() = p_prescription
      ELSE false
    END
    AND EXISTS (
      SELECT FROM identity.people AS actor
      WHERE actor.id = platform.context_person_id()
        AND actor.user_id = NULLIF(pg_catalog.current_setting('shifaa.principal', true), '')::uuid
    )
    AND clinical.feature_010_current_encounter_clinician_v1(p_encounter, false)
    AND EXISTS (
      SELECT FROM platform.f012_source_admission AS admission
      WHERE platform.f012_holds_admission_v1(admission.deployment_id, admission.admission_epoch, false)
    );
$fn$;

REVOKE ALL ON FUNCTION clinical.f012_verify_capture_actor_v1(),
  clinical.f012_check_snapshot_subject_v1(), clinical.f012_check_mechanism_binding_v1(),
  clinical.f012_prescription_history_guard_v1(),
  clinical.f012_prescription_visible_v1(uuid, uuid, uuid, uuid)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION clinical.f012_prescription_visible_v1(uuid, uuid, uuid, uuid) TO shifaa_api;

DO $f012_relations$
DECLARE
  relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY[
    'prescriptions', 'prescription_revisions', 'prescription_items',
    'prescription_safety_checks', 'f012_evidence_snapshots', 'f012_evidence_members', 'detected_issues'
  ] LOOP
    EXECUTE format('ALTER TABLE clinical.%I ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('ALTER TABLE clinical.%I FORCE ROW LEVEL SECURITY', relation);
    EXECUTE format('REVOKE ALL ON clinical.%I FROM PUBLIC, anon, authenticated, service_role, shifaa_api', relation);
    EXECUTE format('GRANT SELECT ON clinical.%I TO shifaa_api', relation);
    EXECUTE format(
      'CREATE TRIGGER f012_history_guard BEFORE UPDATE OR DELETE ON clinical.%I
       FOR EACH ROW EXECUTE FUNCTION clinical.f012_prescription_history_guard_v1()', relation
    );
  END LOOP;
END;
$f012_relations$;

CREATE POLICY f012_prescribing_read ON clinical.prescriptions FOR SELECT TO shifaa_api
  USING (clinical.f012_prescription_visible_v1(id, encounter_id, facility_id, prescriber_person_id));
CREATE POLICY f012_revision_read ON clinical.prescription_revisions FOR SELECT TO shifaa_api
  USING (EXISTS (SELECT FROM clinical.prescriptions root WHERE root.id = prescription_id));
CREATE POLICY f012_item_read ON clinical.prescription_items FOR SELECT TO shifaa_api
  USING (EXISTS (SELECT FROM clinical.prescription_revisions revision WHERE revision.id = prescription_revision_id));
CREATE POLICY f012_snapshot_read ON clinical.f012_evidence_snapshots FOR SELECT TO shifaa_api
  USING (EXISTS (SELECT FROM clinical.prescription_revisions revision WHERE revision.id = prescription_revision_id));
CREATE POLICY f012_evidence_member_read ON clinical.f012_evidence_members FOR SELECT TO shifaa_api
  USING (EXISTS (SELECT FROM clinical.f012_evidence_snapshots snapshot WHERE snapshot.id = snapshot_id));
CREATE POLICY f012_safety_check_read ON clinical.prescription_safety_checks FOR SELECT TO shifaa_api
  USING (EXISTS (SELECT FROM clinical.prescriptions root WHERE root.id = prescription_id));
CREATE POLICY f012_issue_read ON clinical.detected_issues FOR SELECT TO shifaa_api
  USING (EXISTS (SELECT FROM clinical.prescriptions root WHERE root.id = prescription_id));

COMMIT;
