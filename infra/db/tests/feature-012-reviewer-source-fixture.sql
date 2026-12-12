-- Applied only by the admitted disposable T034 harness. Source inputs are
-- independent of S4, which still owns every authorization and reliance check.
CREATE SCHEMA f012_s4_fixture;
REVOKE ALL ON SCHEMA f012_s4_fixture FROM PUBLIC;
GRANT USAGE ON SCHEMA f012_s4_fixture TO shifaa_api, shifaa_f012_review_executor;

CREATE TABLE f012_s4_fixture.heads (
  deployment uuid NOT NULL,
  epoch uuid NOT NULL,
  producer text NOT NULL,
  scope text NOT NULL,
  contract text NOT NULL,
  head text NOT NULL,
  eligibility text NOT NULL,
  updated_at timestamptz NOT NULL,
  eligible_from timestamptz NOT NULL,
  eligible_until timestamptz NOT NULL,
  member uuid,
  encounter uuid NOT NULL,
  prescriber uuid NOT NULL,
  PRIMARY KEY (deployment, epoch, producer, scope, contract)
);
CREATE TABLE f012_s4_fixture.captured (
  snapshot uuid NOT NULL,
  deployment uuid NOT NULL,
  epoch uuid NOT NULL,
  source_set_digest bytea NOT NULL,
  source_set_revision text NOT NULL,
  producer text NOT NULL,
  scope text NOT NULL,
  contract text NOT NULL,
  generation bigint NOT NULL,
  head text NOT NULL,
  eligibility text NOT NULL,
  PRIMARY KEY (snapshot, producer)
);
ALTER TABLE f012_s4_fixture.heads ENABLE ROW LEVEL SECURITY;
ALTER TABLE f012_s4_fixture.heads FORCE ROW LEVEL SECURITY;
ALTER TABLE f012_s4_fixture.captured ENABLE ROW LEVEL SECURITY;
ALTER TABLE f012_s4_fixture.captured FORCE ROW LEVEL SECURITY;
GRANT SELECT ON f012_s4_fixture.captured TO shifaa_f012_review_executor;
GRANT SELECT (deployment, epoch, producer, scope, contract, head, eligibility, eligible_from, eligible_until)
  ON f012_s4_fixture.heads TO shifaa_f012_review_executor;
GRANT SELECT ON f012_s4_fixture.heads TO shifaa_api;

CREATE POLICY fixture_prescriber_source ON f012_s4_fixture.heads FOR SELECT TO shifaa_api USING (
  platform.context_role() = 'CLN'
  AND platform.context_purposes() = ARRAY['care']::text[]
  AND platform.context_person_id() = prescriber
  AND (
    (platform.context_action() = 'createPrescription' AND platform.context_case_id() = encounter)
    OR (platform.context_action() IN ('updatePrescription', 'runPrescriptionSafety')
      AND pg_catalog.current_setting('shifaa.f012_prescribing_encounter', true) = encounter::text
      AND EXISTS (SELECT FROM clinical.prescriptions root
        WHERE root.id = platform.context_case_id() AND root.encounter_id = heads.encounter
          AND root.prescriber_person_id = heads.prescriber))
  )
);

CREATE FUNCTION f012_s4_fixture.fail_decision_receipt() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  IF NOT EXISTS (
    SELECT FROM clinical.f012_review_commit_obligations effect
    JOIN clinical.override_review_decisions decision ON decision.id = effect.target_id
    JOIN audit.signature_evidence signature ON signature.id = decision.signature_evidence_id
    JOIN platform.outbox_events outbox ON outbox.id = effect.outbox_event_id
    WHERE effect.receipt_record_id = NEW.id AND effect.action = 'decideOverride'
      AND decision.decision = 'approve' AND signature.audit_event_id = effect.audit_event_id
  ) THEN
    RAISE EXCEPTION 'Decision effects missing before synthetic fault';
  END IF;
  RAISE EXCEPTION 'Synthetic decision receipt fault';
END;
$fn$;
REVOKE ALL ON FUNCTION f012_s4_fixture.fail_decision_receipt() FROM PUBLIC;
CREATE POLICY fixture_exact_capture ON f012_s4_fixture.captured FOR SELECT TO shifaa_f012_review_executor USING (
  snapshot::text = pg_catalog.current_setting('shifaa.f012_s4_snapshot', true)
);
CREATE POLICY fixture_exact_current_heads ON f012_s4_fixture.heads FOR SELECT TO shifaa_f012_review_executor USING (
  EXISTS (SELECT FROM f012_s4_fixture.captured c
    WHERE (c.deployment, c.epoch, c.producer, c.scope, c.contract) =
      (heads.deployment, heads.epoch, heads.producer, heads.scope, heads.contract))
);

CREATE OR REPLACE FUNCTION clinical.f012_s4_source_facts_v1(
  p_snapshot uuid, p_deployment uuid, p_epoch uuid,
  p_source_set_digest bytea, p_source_set_revision text,
  p_producer text, p_scope text, p_contract text
) RETURNS TABLE (
  captured_generation bigint, captured_head text, captured_eligibility text,
  current_head text, current_eligibility text,
  eligible_from timestamptz, eligible_until timestamptz
)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
BEGIN ATOMIC
  SELECT c.generation, c.head, c.eligibility, h.head, h.eligibility, h.eligible_from, h.eligible_until
  FROM f012_s4_fixture.captured c
  LEFT JOIN f012_s4_fixture.heads h USING (deployment, epoch, producer, scope, contract)
  WHERE (c.snapshot, c.deployment, c.epoch, c.source_set_digest, c.source_set_revision, c.producer, c.scope, c.contract) =
    (p_snapshot, p_deployment, p_epoch, p_source_set_digest, p_source_set_revision, p_producer, p_scope, p_contract);
END;
