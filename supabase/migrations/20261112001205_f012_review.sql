-- T032 structural review storage. T034 owns case-bound policies and grants.
BEGIN;

CREATE TABLE clinical.warning_acknowledgements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issue_id uuid NOT NULL REFERENCES clinical.detected_issues(id) ON DELETE RESTRICT,
  evidence_digest bytea NOT NULL CHECK (octet_length(evidence_digest) = 32),
  actor_user_id uuid NOT NULL,
  actor_person_id uuid NOT NULL REFERENCES identity.people(id) ON DELETE RESTRICT,
  structured_reason text NOT NULL CHECK (btrim(structured_reason) <> ''),
  justification_contract_id text NOT NULL CHECK (justification_contract_id = 'F012_PAYLOAD_AES_256_GCM_V1'),
  justification_key_ref text NOT NULL CHECK (btrim(justification_key_ref) <> ''),
  justification_nonce bytea NOT NULL CHECK (octet_length(justification_nonce) = 12),
  justification_ciphertext bytea NOT NULL CHECK (octet_length(justification_ciphertext) > 0),
  justification_auth_tag bytea NOT NULL CHECK (octet_length(justification_auth_tag) = 16),
  monitoring_contract_id text CHECK (monitoring_contract_id = 'F012_PAYLOAD_AES_256_GCM_V1'),
  monitoring_key_ref text CHECK (btrim(monitoring_key_ref) <> ''),
  monitoring_nonce bytea CHECK (octet_length(monitoring_nonce) = 12),
  monitoring_ciphertext bytea CHECK (octet_length(monitoring_ciphertext) > 0),
  monitoring_auth_tag bytea CHECK (octet_length(monitoring_auth_tag) = 16),
  mechanism_context text NOT NULL CHECK (mechanism_context IN ('W-M', 'W-NA')),
  acknowledgement_digest bytea NOT NULL CHECK (octet_length(acknowledgement_digest) = 32),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  retention_class text NOT NULL DEFAULT 'PRESCRIPTION_DISPENSE' CHECK (retention_class = 'PRESCRIPTION_DISPENSE'),
  CHECK (num_nonnulls(monitoring_contract_id, monitoring_key_ref, monitoring_nonce,
                      monitoring_ciphertext, monitoring_auth_tag) IN (0, 5)),
  CHECK (mechanism_context <> 'W-M' OR monitoring_contract_id IS NOT NULL)
);
CREATE INDEX f012_acknowledgement_issue ON clinical.warning_acknowledgements(issue_id, evidence_digest);

CREATE TABLE clinical.override_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issue_id uuid NOT NULL REFERENCES clinical.detected_issues(id) ON DELETE RESTRICT,
  patient_id uuid NOT NULL,
  prescription_id uuid NOT NULL,
  facility_id uuid NOT NULL,
  requester_person_id uuid NOT NULL REFERENCES identity.people(id) ON DELETE RESTRICT,
  pathway text NOT NULL CHECK (pathway IN ('normal', 'emergency')),
  state text NOT NULL DEFAULT 'live' CHECK (state IN ('live', 'rejected', 'expired', 'cancelled', 'invalidated')),
  evidence_digest bytea NOT NULL CHECK (octet_length(evidence_digest) = 32),
  expires_at timestamptz NOT NULL,
  predecessor_request_id uuid REFERENCES clinical.override_requests(id) ON DELETE RESTRICT,
  rationale_contract_id text NOT NULL CHECK (rationale_contract_id = 'F012_PAYLOAD_AES_256_GCM_V1'),
  rationale_key_ref text NOT NULL CHECK (btrim(rationale_key_ref) <> ''),
  rationale_nonce bytea NOT NULL CHECK (octet_length(rationale_nonce) = 12),
  rationale_ciphertext bytea NOT NULL CHECK (octet_length(rationale_ciphertext) > 0),
  rationale_auth_tag bytea NOT NULL CHECK (octet_length(rationale_auth_tag) = 16),
  alternatives_contract_id text NOT NULL CHECK (alternatives_contract_id = 'F012_PAYLOAD_AES_256_GCM_V1'),
  alternatives_key_ref text NOT NULL CHECK (btrim(alternatives_key_ref) <> ''),
  alternatives_nonce bytea NOT NULL CHECK (octet_length(alternatives_nonce) = 12),
  alternatives_ciphertext bytea NOT NULL CHECK (octet_length(alternatives_ciphertext) > 0),
  alternatives_auth_tag bytea NOT NULL CHECK (octet_length(alternatives_auth_tag) = 16),
  monitoring_contract_id text NOT NULL CHECK (monitoring_contract_id = 'F012_PAYLOAD_AES_256_GCM_V1'),
  monitoring_key_ref text NOT NULL CHECK (btrim(monitoring_key_ref) <> ''),
  monitoring_nonce bytea NOT NULL CHECK (octet_length(monitoring_nonce) = 12),
  monitoring_ciphertext bytea NOT NULL CHECK (octet_length(monitoring_ciphertext) > 0),
  monitoring_auth_tag bytea NOT NULL CHECK (octet_length(monitoring_auth_tag) = 16),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  retention_class text NOT NULL DEFAULT 'PRESCRIPTION_DISPENSE' CHECK (retention_class = 'PRESCRIPTION_DISPENSE'),
  FOREIGN KEY (prescription_id, patient_id, facility_id)
    REFERENCES clinical.prescriptions(id, patient_id, facility_id) ON DELETE RESTRICT,
  CHECK (predecessor_request_id <> id),
  CHECK (isfinite(created_at) AND isfinite(expires_at) AND expires_at > created_at
         AND expires_at <= created_at + interval '30 minutes')
);
CREATE UNIQUE INDEX f012_one_live_override_request
  ON clinical.override_requests(issue_id, evidence_digest, pathway) WHERE state = 'live';
CREATE INDEX f012_request_discovery
  ON clinical.override_requests(facility_id, pathway, state, created_at, id);
CREATE INDEX f012_request_expiry ON clinical.override_requests(expires_at) WHERE state = 'live';
CREATE INDEX f012_request_predecessor ON clinical.override_requests(predecessor_request_id);

CREATE TABLE clinical.override_review_lanes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES clinical.override_requests(id) ON DELETE RESTRICT,
  lane text NOT NULL CHECK (lane IN ('pharmacist', 'second_physician')),
  decision_state text NOT NULL DEFAULT 'pending' CHECK (decision_state IN ('pending', 'approved', 'rejected')),
  assignment_version integer NOT NULL DEFAULT 1 CHECK (assignment_version > 0),
  current_assignment_id uuid,
  decision_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  retention_class text NOT NULL DEFAULT 'PRESCRIPTION_DISPENSE' CHECK (retention_class = 'PRESCRIPTION_DISPENSE'),
  UNIQUE (request_id, lane),
  UNIQUE (request_id, id),
  CHECK ((decision_state = 'pending') = (decision_id IS NULL))
);

CREATE TABLE clinical.override_review_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lane_id uuid NOT NULL REFERENCES clinical.override_review_lanes(id) ON DELETE RESTRICT,
  assignee_person_id uuid NOT NULL REFERENCES identity.people(id) ON DELETE RESTRICT,
  assignee_user_id uuid NOT NULL,
  designation_id uuid NOT NULL REFERENCES clinical.f012_reviewer_designations(id) ON DELETE RESTRICT,
  designation_version integer NOT NULL CHECK (designation_version > 0),
  roster_revision integer NOT NULL CHECK (roster_revision > 0),
  claimed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL,
  released_at timestamptz,
  invalidated_at timestamptz,
  invalidity_reason text CHECK (btrim(invalidity_reason) <> ''),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  retention_class text NOT NULL DEFAULT 'PRESCRIPTION_DISPENSE' CHECK (retention_class = 'PRESCRIPTION_DISPENSE'),
  UNIQUE (lane_id, id),
  CHECK (isfinite(claimed_at) AND isfinite(expires_at) AND expires_at > claimed_at
         AND expires_at <= claimed_at + interval '5 minutes'),
  CHECK (released_at IS NULL OR (isfinite(released_at) AND released_at >= claimed_at)),
  CHECK (invalidated_at IS NULL OR (isfinite(invalidated_at) AND invalidated_at >= claimed_at)),
  CHECK (released_at IS NULL OR invalidated_at IS NULL),
  CHECK ((invalidated_at IS NULL) = (invalidity_reason IS NULL))
);
CREATE UNIQUE INDEX f012_one_open_review_assignment
  ON clinical.override_review_assignments(lane_id) WHERE released_at IS NULL AND invalidated_at IS NULL;

CREATE TABLE clinical.override_review_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL,
  lane_id uuid NOT NULL UNIQUE,
  assignment_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  actor_person_id uuid NOT NULL REFERENCES identity.people(id) ON DELETE RESTRICT,
  decision text NOT NULL CHECK (decision IN ('approve', 'reject')),
  evidence_digest bytea NOT NULL CHECK (octet_length(evidence_digest) = 32),
  reliance_digest bytea NOT NULL CHECK (octet_length(reliance_digest) = 32),
  request_version_at_decision integer NOT NULL CHECK (request_version_at_decision > 0),
  assignment_version_at_decision integer NOT NULL CHECK (assignment_version_at_decision > 0),
  designation_version integer NOT NULL CHECK (designation_version > 0),
  roster_revision integer NOT NULL CHECK (roster_revision > 0),
  comment_contract_id text NOT NULL CHECK (comment_contract_id = 'F012_PAYLOAD_AES_256_GCM_V1'),
  comment_key_ref text NOT NULL CHECK (btrim(comment_key_ref) <> ''),
  comment_nonce bytea NOT NULL CHECK (octet_length(comment_nonce) = 12),
  comment_ciphertext bytea NOT NULL CHECK (octet_length(comment_ciphertext) > 0),
  comment_auth_tag bytea NOT NULL CHECK (octet_length(comment_auth_tag) = 16),
  signature_evidence_id uuid NOT NULL UNIQUE REFERENCES audit.signature_evidence(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  retention_class text NOT NULL DEFAULT 'PRESCRIPTION_DISPENSE' CHECK (retention_class = 'PRESCRIPTION_DISPENSE'),
  UNIQUE (lane_id, id),
  FOREIGN KEY (request_id, lane_id) REFERENCES clinical.override_review_lanes(request_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (lane_id, assignment_id) REFERENCES clinical.override_review_assignments(lane_id, id) ON DELETE RESTRICT
);

ALTER TABLE clinical.override_review_lanes
  ADD FOREIGN KEY (id, current_assignment_id) REFERENCES clinical.override_review_assignments(lane_id, id)
    ON DELETE RESTRICT,
  ADD FOREIGN KEY (id, decision_id) REFERENCES clinical.override_review_decisions(lane_id, id)
    ON DELETE RESTRICT;

-- The existing coordinator owns admission, locking in rank order, and G.
-- These invoker-only triggers enforce row and transaction structure without
-- conferring access to sources, cases, credentials, or signature material.
CREATE FUNCTION clinical.f012_review_insert_guard_v1() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $fn$
DECLARE
  request clinical.override_requests%ROWTYPE;
  review_lane clinical.override_review_lanes%ROWTYPE;
  assignment clinical.override_review_assignments%ROWTYPE;
  checked_at timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF TG_TABLE_NAME = 'warning_acknowledgements' THEN
    IF EXISTS (
      SELECT FROM clinical.detected_issues issue
      JOIN clinical.prescriptions prescription ON prescription.id = issue.prescription_id
      JOIN identity.people actor ON actor.id = NEW.actor_person_id AND actor.user_id = NEW.actor_user_id
      WHERE issue.id = NEW.issue_id AND issue.evidence_digest = NEW.evidence_digest
        AND issue.mechanism_context = NEW.mechanism_context AND issue.category = 'warning'
        AND issue.prescription_revision_id = prescription.current_revision_id
    ) THEN RETURN NEW; END IF;
  ELSIF TG_TABLE_NAME = 'override_requests' THEN
    IF NEW.version = 1 AND NEW.state = 'live'
      AND NEW.created_at = pg_catalog.statement_timestamp() AND NEW.expires_at > checked_at
      AND EXISTS (
        SELECT FROM clinical.detected_issues issue
        JOIN clinical.prescriptions prescription ON prescription.id = issue.prescription_id
        WHERE issue.id = NEW.issue_id AND issue.prescription_id = NEW.prescription_id
          AND issue.prescription_revision_id = prescription.current_revision_id
          AND issue.evidence_digest = NEW.evidence_digest AND issue.category = 'contraindicated'
          AND issue.mechanism_context = CASE NEW.pathway WHEN 'normal' THEN 'N' ELSE 'E' END
          AND NEW.expires_at <= prescription.expires_at
      ) AND (
        (NEW.predecessor_request_id IS NULL AND NOT EXISTS (
          SELECT FROM clinical.override_requests previous
          JOIN clinical.detected_issues previous_issue ON previous_issue.id = previous.issue_id
          JOIN clinical.detected_issues next_issue ON next_issue.id = NEW.issue_id
          WHERE previous.prescription_id = NEW.prescription_id AND previous.pathway = NEW.pathway
            AND previous_issue.item_id = next_issue.item_id
            AND (previous.state <> 'live' OR previous.expires_at <= checked_at)
        )) OR EXISTS (
        SELECT FROM clinical.override_requests predecessor
        JOIN clinical.prescriptions old_origin ON old_origin.id = predecessor.prescription_id
        JOIN clinical.prescriptions new_origin ON new_origin.id = NEW.prescription_id
        JOIN clinical.detected_issues old_issue ON old_issue.id = predecessor.issue_id
        JOIN clinical.detected_issues new_issue ON new_issue.id = NEW.issue_id
        WHERE predecessor.id = NEW.predecessor_request_id AND predecessor.state <> 'live'
          AND predecessor.patient_id = NEW.patient_id AND predecessor.facility_id = NEW.facility_id
          AND old_origin.encounter_id = new_origin.encounter_id
          AND old_issue.item_id = new_issue.item_id
          AND predecessor.pathway = NEW.pathway AND predecessor.evidence_digest <> NEW.evidence_digest
      )) THEN RETURN NEW; END IF;
  ELSIF TG_TABLE_NAME = 'override_review_lanes' THEN
    IF NEW.assignment_version = 1 AND NEW.current_assignment_id IS NULL
      AND NEW.decision_state = 'pending' AND EXISTS (
        SELECT FROM clinical.override_requests origin WHERE origin.id = NEW.request_id AND origin.state = 'live'
      ) THEN RETURN NEW; END IF;
  ELSE
    SELECT * INTO review_lane FROM clinical.override_review_lanes WHERE id = NEW.lane_id;
    SELECT * INTO request FROM clinical.override_requests WHERE id = review_lane.request_id;
    IF request.state = 'live' AND request.expires_at > checked_at AND review_lane.decision_state = 'pending' THEN
      IF TG_TABLE_NAME = 'override_review_assignments' THEN
        IF NEW.released_at IS NULL AND NEW.invalidated_at IS NULL
          AND NEW.claimed_at = pg_catalog.statement_timestamp() AND NEW.expires_at > checked_at
          AND NEW.assignee_person_id <> request.requester_person_id
          AND EXISTS (
            SELECT FROM clinical.prescriptions origin
            JOIN clinical.encounters encounter ON encounter.id = origin.encounter_id
            WHERE origin.id = request.prescription_id
              AND origin.prescriber_person_id <> NEW.assignee_person_id
              AND encounter.responsible_clinician_id <> NEW.assignee_person_id
          ) AND NOT EXISTS (
            SELECT FROM clinical.override_review_lanes other_lane
            JOIN clinical.override_review_assignments other_assignment ON other_assignment.id = other_lane.current_assignment_id
            WHERE other_lane.request_id = request.id AND other_lane.id <> review_lane.id
              AND other_assignment.assignee_person_id = NEW.assignee_person_id
          ) AND EXISTS (
            SELECT FROM clinical.f012_reviewer_designations designation
            JOIN clinical.f012_reviewer_roster_versions roster ON roster.id = designation.roster_version_id
            JOIN identity.people actor ON actor.id = designation.person_id AND actor.user_id = designation.user_id
            WHERE designation.id = NEW.designation_id AND designation.designation_version = NEW.designation_version
              AND roster.revision = NEW.roster_revision AND designation.person_id = NEW.assignee_person_id
              AND designation.user_id = NEW.assignee_user_id AND designation.facility_id = request.facility_id
              AND designation.lane = review_lane.lane AND designation.valid_from <= NEW.claimed_at
              AND designation.revoked_at IS NULL
              -- Clock-driven authority loss is rechecked independently of this stored lease.
              AND NEW.expires_at = LEAST(NEW.claimed_at + interval '5 minutes',
                                         request.expires_at, designation.valid_until)
          ) THEN RETURN NEW; END IF;
      ELSE
        SELECT * INTO assignment FROM clinical.override_review_assignments
          WHERE id = review_lane.current_assignment_id;
        IF NEW.request_id = request.id AND NEW.assignment_id = assignment.id
          AND NEW.evidence_digest = request.evidence_digest
          AND NEW.request_version_at_decision = request.version
          AND NEW.assignment_version_at_decision = review_lane.assignment_version
          AND NEW.actor_person_id = assignment.assignee_person_id AND NEW.actor_user_id = assignment.assignee_user_id
          AND NEW.designation_version = assignment.designation_version
          AND assignment.released_at IS NULL AND assignment.invalidated_at IS NULL AND checked_at < assignment.expires_at
          AND EXISTS (
            SELECT FROM audit.signature_evidence signature
            WHERE signature.id = NEW.signature_evidence_id AND signature.resource_type = 'clinical.override_review_decisions'
              AND signature.resource_id = NEW.id AND signature.resource_version = 1
              AND signature.signer_person_id = NEW.actor_person_id AND signature.artifact_digest = NEW.reliance_digest
              AND signature.decision = CASE NEW.decision WHEN 'approve' THEN 'approved' ELSE 'rejected' END
          ) THEN RETURN NEW; END IF;
      END IF;
    END IF;
  END IF;
  RAISE EXCEPTION 'F012 invalid review insertion binding' USING ERRCODE = '23514';
END;
$fn$;

CREATE FUNCTION clinical.f012_review_history_guard_v1() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'F012 review history cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF TG_TABLE_NAME = 'override_requests' THEN
    IF (OLD.state = 'live' OR NEW.state = OLD.state)
      AND OLD.xmin <> pg_catalog.pg_current_xact_id()::xid
      AND NEW.version = OLD.version + 1 AND NEW.updated_at >= OLD.updated_at
      AND (NEW.state <> 'expired' OR pg_catalog.clock_timestamp() >= OLD.expires_at)
      AND (to_jsonb(NEW) - ARRAY['state','version','updated_at']) =
          (to_jsonb(OLD) - ARRAY['state','version','updated_at']) THEN RETURN NEW; END IF;
  ELSIF TG_TABLE_NAME = 'override_review_lanes' THEN
    IF OLD.xmin <> pg_catalog.pg_current_xact_id()::xid
      AND NEW.assignment_version = OLD.assignment_version + 1
      AND (NEW.current_assignment_id IS DISTINCT FROM OLD.current_assignment_id
        OR NEW.decision_id IS DISTINCT FROM OLD.decision_id)
      AND (OLD.decision_id IS NULL OR (
        NEW.decision_id = OLD.decision_id AND NEW.decision_state = OLD.decision_state
        AND NEW.current_assignment_id IS NULL
      ))
      AND (to_jsonb(NEW) - ARRAY['assignment_version','current_assignment_id','decision_id','decision_state']) =
          (to_jsonb(OLD) - ARRAY['assignment_version','current_assignment_id','decision_id','decision_state'])
    THEN RETURN NEW; END IF;
  ELSIF TG_TABLE_NAME = 'override_review_assignments' THEN
    IF OLD.released_at IS NULL AND OLD.invalidated_at IS NULL
      AND num_nonnulls(NEW.released_at, NEW.invalidated_at) = 1
      AND coalesce(NEW.released_at, NEW.invalidated_at) <= pg_catalog.clock_timestamp()
      AND (to_jsonb(NEW) - ARRAY['released_at','invalidated_at','invalidity_reason']) =
          (to_jsonb(OLD) - ARRAY['released_at','invalidated_at','invalidity_reason'])
    THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'F012 invalid review history transition' USING ERRCODE = '23514';
END;
$fn$;

-- Append records and their aggregate pointers must agree at commit. An open
-- physical assignment remains historical after clock expiry until R2 records
-- its end. No predicate here turns an open row into live authorization.
CREATE FUNCTION clinical.f012_review_commit_guard_v1() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $fn$
DECLARE
  origin_id uuid;
  review_lane_id uuid;
  request clinical.override_requests%ROWTYPE;
  review_lane clinical.override_review_lanes%ROWTYPE;
BEGIN
  IF TG_TABLE_NAME = 'override_requests' AND TG_OP = 'UPDATE' THEN
    IF OLD.state <> 'live' AND NOT EXISTS (
      SELECT FROM clinical.override_review_lanes lane
      JOIN clinical.override_review_assignments assignment ON assignment.lane_id = lane.id
      WHERE lane.request_id = NEW.id AND lane.current_assignment_id IS NULL
        AND assignment.released_at IS NOT NULL AND assignment.xmin = pg_catalog.pg_current_xact_id()::xid
    ) THEN
      RAISE EXCEPTION 'F012 terminal request only records own release' USING ERRCODE = '23514';
    END IF;
  END IF;
  CASE TG_TABLE_NAME
    WHEN 'override_requests' THEN origin_id := NEW.id;
    WHEN 'override_review_lanes' THEN review_lane_id := NEW.id;
    ELSE review_lane_id := NEW.lane_id;
  END CASE;
  IF review_lane_id IS NOT NULL THEN
    SELECT * INTO STRICT review_lane FROM clinical.override_review_lanes WHERE id = review_lane_id;
    origin_id := review_lane.request_id;
    IF review_lane.current_assignment_id IS DISTINCT FROM (
      SELECT id FROM clinical.override_review_assignments
      WHERE lane_id = review_lane_id AND released_at IS NULL AND invalidated_at IS NULL
    ) OR review_lane.decision_id IS DISTINCT FROM (
      SELECT id FROM clinical.override_review_decisions WHERE lane_id = review_lane_id
        AND CASE decision WHEN 'approve' THEN 'approved' ELSE 'rejected' END = review_lane.decision_state
    ) OR (review_lane.decision_id IS NULL AND EXISTS (
      SELECT FROM clinical.override_review_decisions WHERE lane_id = review_lane_id
    )) THEN
      RAISE EXCEPTION 'F012 incomplete review lane binding' USING ERRCODE = '23514';
    END IF;
    IF TG_TABLE_NAME = 'override_review_decisions' THEN
      IF review_lane.assignment_version <> NEW.assignment_version_at_decision + 1
        OR NOT EXISTS (SELECT FROM clinical.override_requests
          WHERE id = origin_id AND version = NEW.request_version_at_decision + 1) THEN
        RAISE EXCEPTION 'F012 missing decision compare-and-swap' USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;
  SELECT * INTO STRICT request FROM clinical.override_requests WHERE id = origin_id;
  IF TG_TABLE_NAME = 'override_review_lanes' AND TG_OP = 'UPDATE' THEN
    -- Each separate review action advances one existing lane and its existing request.
    IF request.version = 1 OR NOT EXISTS (
      SELECT FROM clinical.override_requests
      WHERE id = origin_id AND xmin = pg_catalog.pg_current_xact_id()::xid
    ) OR EXISTS (
      SELECT FROM clinical.override_review_lanes
      WHERE request_id = origin_id AND id <> review_lane_id AND assignment_version > 1
        AND xmin = pg_catalog.pg_current_xact_id()::xid
    ) THEN
      RAISE EXCEPTION 'F012 lane advance requires a distinct guarded request advance' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NOT EXISTS (
    SELECT FROM clinical.override_review_lanes WHERE request_id = origin_id AND lane = 'pharmacist'
  ) OR (request.pathway = 'emergency') <> EXISTS (
    SELECT FROM clinical.override_review_lanes WHERE request_id = origin_id AND lane = 'second_physician'
  ) OR (request.state = 'rejected') <> EXISTS (
    SELECT FROM clinical.override_review_lanes WHERE request_id = origin_id AND decision_state = 'rejected'
  ) THEN
    RAISE EXCEPTION 'F012 incomplete review request binding' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$fn$;

REVOKE ALL ON FUNCTION clinical.f012_review_insert_guard_v1(), clinical.f012_review_history_guard_v1(),
  clinical.f012_review_commit_guard_v1() FROM PUBLIC, anon, authenticated, service_role, shifaa_api;

DO $migration$
DECLARE
  relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['warning_acknowledgements','override_requests','override_review_lanes',
                                  'override_review_assignments','override_review_decisions']
  LOOP
    EXECUTE format('ALTER TABLE clinical.%I ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('ALTER TABLE clinical.%I FORCE ROW LEVEL SECURITY', relation);
    EXECUTE format('REVOKE ALL ON clinical.%I FROM PUBLIC, anon, authenticated, service_role, shifaa_api', relation);
    EXECUTE format('CREATE TRIGGER f012_review_insert BEFORE INSERT ON clinical.%I FOR EACH ROW
                    EXECUTE FUNCTION clinical.f012_review_insert_guard_v1()', relation);
    EXECUTE format('CREATE TRIGGER f012_review_history BEFORE UPDATE OR DELETE ON clinical.%I FOR EACH ROW
                    EXECUTE FUNCTION clinical.f012_review_history_guard_v1()', relation);
    IF relation <> 'warning_acknowledgements' THEN
      EXECUTE format('CREATE CONSTRAINT TRIGGER f012_review_commit AFTER INSERT OR UPDATE ON clinical.%I
                      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
                      EXECUTE FUNCTION clinical.f012_review_commit_guard_v1()', relation);
    END IF;
  END LOOP;
END;
$migration$;

COMMIT;
