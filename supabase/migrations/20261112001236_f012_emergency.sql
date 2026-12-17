-- T046 stores only the admitted synthetic emergency mechanism. It adds no
-- application/worker ingress, current-authority policy, or production clock.
BEGIN;

-- No approved predecessor writer emitted the full durable E history. Check
-- under a writer lock; a role that cannot inspect all rows must fail closed.
LOCK TABLE clinical.override_requests IN SHARE ROW EXCLUSIVE MODE;
SET LOCAL row_security = off;
DO $migration$
BEGIN
  IF EXISTS (SELECT FROM clinical.override_requests WHERE pathway = 'emergency') THEN
    RAISE EXCEPTION 'T046 requires disposition of existing emergency history; no backfill'
      USING ERRCODE = '23514';
  END IF;
END;
$migration$;
SET LOCAL row_security = on;

-- T032 requires attributed signature evidence for every decision. Preserve
-- the predecessor check verbatim as the first branch; extend only the stored
-- reviewer lane label for this exact resource. This is not an identity role.
DO $migration$
DECLARE
  predecessor_check text;
BEGIN
  SELECT pg_catalog.pg_get_expr(conbin, conrelid) INTO STRICT predecessor_check
  FROM pg_catalog.pg_constraint
  WHERE conrelid = 'audit.signature_evidence'::regclass
    AND conname = 'signature_evidence_signer_role_check' AND convalidated;
  ALTER TABLE audit.signature_evidence DROP CONSTRAINT signature_evidence_signer_role_check;
  EXECUTE pg_catalog.format(
    'ALTER TABLE audit.signature_evidence ADD CONSTRAINT signature_evidence_signer_role_check
       CHECK ((%s) OR (resource_type = %L AND signer_role = %L))',
    predecessor_check, 'clinical.override_review_decisions', 'second_physician'
  );
END;
$migration$;

CREATE FUNCTION clinical.f012_emergency_virtual_window_v1(
  p_start timestamptz, p_end timestamptz, p_version integer, p_virtual_now timestamptz
) RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $fn$
  SELECT CASE
    WHEN pg_catalog.num_nonnulls(p_start, p_end, p_version) = 0 THEN 'unstarted'
    WHEN pg_catalog.num_nonnulls(p_start, p_end, p_version, p_virtual_now) <> 4
      OR p_version <> 1 OR NOT pg_catalog.isfinite(p_start) OR NOT pg_catalog.isfinite(p_end)
      OR NOT pg_catalog.isfinite(p_virtual_now) THEN 'invalid'
    WHEN EXTRACT(EPOCH FROM p_end) - EXTRACT(EPOCH FROM p_start) <> 60
      OR p_virtual_now < p_start THEN 'invalid'
    WHEN p_virtual_now < p_end THEN 'active'
    ELSE 'expired'
  END;
$fn$;

CREATE TABLE clinical.emergency_pharmacist_obligations (
  request_id uuid PRIMARY KEY REFERENCES clinical.override_requests(id) ON DELETE RESTRICT,
  pharmacist_lane_id uuid NOT NULL,
  -- Creation provenance is the request audit event, not a delivery receipt.
  created_event_id uuid NOT NULL UNIQUE,
  created_event_at timestamptz NOT NULL CHECK (pg_catalog.isfinite(created_event_at)),
  outcome text NOT NULL DEFAULT 'pending',
  reviewed_decision_id uuid UNIQUE,
  terminal_reason text,
  virtual_window_started_at timestamptz,
  virtual_window_ends_at timestamptz,
  clock_version integer,
  retention_class text NOT NULL DEFAULT 'PRESCRIPTION_DISPENSE' CHECK (retention_class = 'PRESCRIPTION_DISPENSE'),
  FOREIGN KEY (request_id, pharmacist_lane_id)
    REFERENCES clinical.override_review_lanes(request_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (pharmacist_lane_id, reviewed_decision_id)
    REFERENCES clinical.override_review_decisions(lane_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (created_event_at, created_event_id)
    REFERENCES audit.events(occurred_at, id) ON DELETE RESTRICT,
  CONSTRAINT f012_emergency_outcome_binding CHECK (
    (outcome = 'pending' AND reviewed_decision_id IS NULL AND terminal_reason IS NULL)
    OR (outcome = 'reviewed' AND reviewed_decision_id IS NOT NULL AND terminal_reason IS NULL)
    OR (outcome = 'blocked_unreviewed' AND reviewed_decision_id IS NULL
      AND terminal_reason IS NOT NULL AND terminal_reason IN ('rejected', 'expired', 'cancelled', 'invalidated'))
  ),
  CONSTRAINT f012_emergency_window_binding CHECK (
    -- Use elapsed virtual time, independent of the database action clock and
    -- request or assignment expiry. Avoid the SQL CHECK/NULL loophole.
    CASE WHEN pg_catalog.num_nonnulls(virtual_window_started_at, virtual_window_ends_at, clock_version) = 0
      THEN true
      WHEN pg_catalog.num_nonnulls(virtual_window_started_at, virtual_window_ends_at, clock_version) <> 3
        OR clock_version <> 1 OR NOT pg_catalog.isfinite(virtual_window_started_at)
        OR NOT pg_catalog.isfinite(virtual_window_ends_at) THEN false
      ELSE EXTRACT(EPOCH FROM virtual_window_ends_at) - EXTRACT(EPOCH FROM virtual_window_started_at) = 60
    END
  )
);
ALTER TABLE clinical.emergency_pharmacist_obligations ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical.emergency_pharmacist_obligations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE clinical.emergency_pharmacist_obligations FROM
  PUBLIC, anon, authenticated, service_role, shifaa_api, shifaa_worker;

-- Called only from table triggers with the caller's existing privileges.
-- T048 owns narrowly authorized writes and supplied server/harness time.
CREATE FUNCTION clinical.f012_emergency_obligation_write_v1() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $fn$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'F012 emergency obligation history cannot be removed' USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.outcome <> 'pending' OR NEW.clock_version IS NOT NULL OR NOT EXISTS (
      SELECT FROM clinical.override_requests AS origin
      JOIN clinical.override_review_lanes AS lane
        ON (lane.request_id, lane.id) = (origin.id, NEW.pharmacist_lane_id) AND lane.lane = 'pharmacist'
      JOIN audit.events AS creation ON (creation.occurred_at, creation.id)
        = (NEW.created_event_at, NEW.created_event_id)
      WHERE origin.id = NEW.request_id AND origin.pathway = 'emergency'
        AND origin.state = 'live' AND origin.version = 1 AND origin.expires_at > pg_catalog.clock_timestamp()
        AND lane.xmin = origin.xmin AND creation.xmin = origin.xmin
        AND creation.action_code = 'prescription.override.requested'
        AND creation.resource_type = 'clinical.override_requests' AND creation.resource_id = origin.id
        AND creation.resource_version = origin.version AND creation.outcome = 'success'
        AND creation.actor_person_id = origin.requester_person_id AND creation.facility_id = origin.facility_id
    ) THEN
      RAISE EXCEPTION 'F012 emergency obligation requires its originating request and audit'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF (OLD.request_id, OLD.pharmacist_lane_id, OLD.created_event_id, OLD.created_event_at, OLD.retention_class)
      IS DISTINCT FROM
     (NEW.request_id, NEW.pharmacist_lane_id, NEW.created_event_id, NEW.created_event_at, NEW.retention_class)
    OR OLD.outcome <> 'pending' AND
      (OLD.outcome, OLD.reviewed_decision_id, OLD.terminal_reason)
        IS DISTINCT FROM (NEW.outcome, NEW.reviewed_decision_id, NEW.terminal_reason)
    OR OLD.clock_version IS NOT NULL AND
      (OLD.clock_version, OLD.virtual_window_started_at, OLD.virtual_window_ends_at)
        IS DISTINCT FROM (NEW.clock_version, NEW.virtual_window_started_at, NEW.virtual_window_ends_at)
  THEN
    RAISE EXCEPTION 'F012 emergency obligation history is immutable' USING ERRCODE = '23514';
  END IF;

  IF OLD.outcome IS DISTINCT FROM NEW.outcome THEN
    -- Domain transitions share the existing aggregate advance and cannot
    -- also be a first clock start (only one review lane may advance).
    IF OLD.clock_version IS DISTINCT FROM NEW.clock_version OR NOT EXISTS (
      SELECT FROM clinical.override_requests AS origin
      WHERE origin.id = NEW.request_id AND origin.version > 1
        AND origin.xmin = pg_catalog.pg_current_xact_id()::xid
    ) THEN
      RAISE EXCEPTION 'F012 emergency outcome requires its request advance' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD.clock_version IS NULL AND NEW.clock_version IS NOT NULL THEN
    IF OLD.outcome = 'blocked_unreviewed' OR NOT EXISTS (
      SELECT FROM clinical.override_requests AS origin
      JOIN clinical.override_review_lanes AS physician
        ON physician.request_id = origin.id AND physician.lane = 'second_physician'
      JOIN clinical.override_review_decisions AS approval
        ON approval.id = physician.decision_id AND approval.lane_id = physician.id
      WHERE origin.id = NEW.request_id AND origin.pathway = 'emergency'
        AND origin.state = 'live' AND origin.expires_at > pg_catalog.clock_timestamp()
        AND origin.version = approval.request_version_at_decision + 1
        AND approval.xmin = origin.xmin AND physician.xmin = origin.xmin
        AND physician.decision_state = 'approved' AND approval.decision = 'approve'
        AND approval.actor_person_id <> origin.requester_person_id
    ) THEN
      RAISE EXCEPTION 'F012 emergency window requires its first second-physician approval'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    RAISE EXCEPTION 'F012 no standalone emergency obligation update' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$fn$;

CREATE FUNCTION clinical.f012_emergency_complete_v1() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $fn$
DECLARE
  origin_id uuid;
  origin clinical.override_requests%ROWTYPE;
  obligation clinical.emergency_pharmacist_obligations%ROWTYPE;
  bound record;
BEGIN
  IF TG_TABLE_NAME = 'override_requests' THEN
    origin_id := NEW.id;
  ELSE
    origin_id := NEW.request_id;
  END IF;
  SELECT * INTO STRICT origin FROM clinical.override_requests WHERE id = origin_id;
  SELECT * INTO obligation FROM clinical.emergency_pharmacist_obligations WHERE request_id = origin_id;
  IF origin.pathway <> 'emergency' OR NOT FOUND THEN
    RAISE EXCEPTION 'F012 emergency request requires one durable obligation' USING ERRCODE = '23514';
  END IF;

  -- T032 enforces exact-two completeness, decision pointers, one lane CAS
  -- per transaction, and current assignment binding. Include historical
  -- actor identity even after release; an unclaimed lane has no bound actor.
  WITH lanes AS (
    SELECT lane.id, lane.lane, lane.decision_state, lane.decision_id,
      COALESCE(decision.actor_person_id, assignment.assignee_person_id) AS person_id,
      evidence.signer_role
    FROM clinical.override_review_lanes AS lane
    LEFT JOIN clinical.override_review_assignments AS assignment ON assignment.id = lane.current_assignment_id
    LEFT JOIN clinical.override_review_decisions AS decision ON decision.id = lane.decision_id
    LEFT JOIN audit.signature_evidence AS evidence ON evidence.id = decision.signature_evidence_id
    WHERE lane.request_id = origin_id
  )
  SELECT pharmacist.id AS pharmacist_id, pharmacist.decision_id AS pharmacist_decision,
    pharmacist.person_id AS pharmacist_person, pharmacist.signer_role AS pharmacist_role,
    physician.decision_id AS physician_decision, physician.decision_state AS physician_state,
    physician.person_id AS physician_person, physician.signer_role AS physician_role
  INTO bound
  FROM lanes AS pharmacist CROSS JOIN lanes AS physician
  WHERE pharmacist.lane = 'pharmacist' AND physician.lane = 'second_physician';

  IF NOT FOUND OR obligation.pharmacist_lane_id IS DISTINCT FROM bound.pharmacist_id THEN
    RAISE EXCEPTION 'F012 emergency obligation requires its own pharmacist lane and second lane'
      USING ERRCODE = '23514';
  END IF;
  IF bound.pharmacist_person = origin.requester_person_id OR bound.physician_person = origin.requester_person_id
    OR (bound.pharmacist_person IS NOT NULL AND bound.pharmacist_person = bound.physician_person)
    OR (bound.pharmacist_decision IS NOT NULL AND bound.pharmacist_role IS DISTINCT FROM 'pharmacist')
    OR (bound.physician_decision IS NOT NULL AND bound.physician_role IS DISTINCT FROM 'second_physician')
  THEN
    RAISE EXCEPTION 'F012 emergency lane identity or signature attribution mismatch' USING ERRCODE = '23514';
  END IF;
  IF (bound.physician_state = 'approved') IS DISTINCT FROM (obligation.clock_version IS NOT NULL) THEN
    RAISE EXCEPTION 'F012 emergency second-physician approval and window must commit together'
      USING ERRCODE = '23514';
  END IF;
  IF TG_TABLE_NAME = 'emergency_pharmacist_obligations' AND TG_OP = 'UPDATE' THEN
    IF OLD.clock_version IS NULL AND NEW.clock_version IS NOT NULL AND NOT EXISTS (
      SELECT FROM clinical.emergency_pharmacist_obligations AS written
      JOIN clinical.override_review_decisions AS approval ON approval.id = bound.physician_decision
      WHERE written.request_id = origin_id AND written.xmin = approval.xmin
    ) THEN
      RAISE EXCEPTION 'F012 emergency clock and first approval must be written together' USING ERRCODE = '23514';
    END IF;
  END IF;

  -- Database clock expiry denies new action before the terminal status is
  -- materialized. Once materialized, retain the exact blocked history or the
  -- prior immutable pharmacist decision; never infer review from transport.
  IF bound.pharmacist_decision IS NOT NULL THEN
    IF obligation.outcome <> 'reviewed'
      OR obligation.reviewed_decision_id IS DISTINCT FROM bound.pharmacist_decision
    THEN
      RAISE EXCEPTION 'F012 emergency review requires its own pharmacist decision' USING ERRCODE = '23514';
    END IF;
  ELSIF origin.state <> 'live' THEN
    IF obligation.outcome <> 'blocked_unreviewed' OR obligation.terminal_reason IS DISTINCT FROM origin.state THEN
      RAISE EXCEPTION 'F012 terminal emergency request must retain its blocked obligation'
        USING ERRCODE = '23514';
    END IF;
  ELSIF obligation.outcome <> 'pending' THEN
    RAISE EXCEPTION 'F012 live unreviewed emergency obligation must stay pending' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$fn$;

REVOKE ALL ON FUNCTION clinical.f012_emergency_virtual_window_v1(timestamptz, timestamptz, integer, timestamptz),
  clinical.f012_emergency_obligation_write_v1(), clinical.f012_emergency_complete_v1()
  FROM PUBLIC, anon, authenticated, service_role, shifaa_api, shifaa_worker;

CREATE TRIGGER f012_emergency_obligation_write
  BEFORE INSERT OR UPDATE OR DELETE ON clinical.emergency_pharmacist_obligations
  FOR EACH ROW EXECUTE FUNCTION clinical.f012_emergency_obligation_write_v1();
CREATE TRIGGER f012_emergency_obligation_no_truncate
  BEFORE TRUNCATE ON clinical.emergency_pharmacist_obligations
  FOR EACH STATEMENT EXECUTE FUNCTION clinical.f012_emergency_obligation_write_v1();

-- Existing normal flows never enter this guard. T032 already requires their
-- own completeness and requires an aggregate advance for every lane mutation.
CREATE CONSTRAINT TRIGGER f012_emergency_request_complete
  AFTER INSERT OR UPDATE ON clinical.override_requests
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.pathway = 'emergency')
  EXECUTE FUNCTION clinical.f012_emergency_complete_v1();
CREATE CONSTRAINT TRIGGER f012_emergency_obligation_complete
  AFTER INSERT OR UPDATE ON clinical.emergency_pharmacist_obligations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION clinical.f012_emergency_complete_v1();

COMMIT;
