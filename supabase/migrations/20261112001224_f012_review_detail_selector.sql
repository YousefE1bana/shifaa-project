-- T035 distinguishes an authorized holder's stale R1 detail selector from
-- guessed or unauthorized cases without disclosing current case metadata.
BEGIN;

CREATE FUNCTION clinical.f012_validate_review_detail_selector_v1(
  p_deployment uuid, p_epoch uuid, p_instance uuid, p_subject uuid, p_session uuid, p_person uuid,
  p_jwt_exp bigint, p_totp bigint, p_facility uuid, p_case uuid,
  p_request_version integer, p_assignment_version integer, p_evidence_revision text
) RETURNS TABLE (status text, binding text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  SET shifaa.f012_s4_case = ''
AS $fn$
DECLARE
  held record;
  proof record;
BEGIN
  IF session_user <> 'shifaa_api'
    OR platform.context_action() IS DISTINCT FROM 'getOverrideReviewCases'
    OR platform.context_case_id() IS DISTINCT FROM p_case
    OR p_case IS NULL OR p_facility IS NULL
    OR p_request_version IS NULL OR p_request_version < 1
    OR p_assignment_version IS NULL OR p_assignment_version < 1
    OR p_evidence_revision IS NULL OR p_evidence_revision !~ '^[a-f0-9]{64}$'
  THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::text;
    RETURN;
  END IF;

  BEGIN
    PERFORM platform.f012_retain_native_authority_v1(
      p_deployment, p_epoch, p_instance, p_subject, p_session, p_person, 2, p_jwt_exp, p_totp,
      'workforce_sensitive', 'getOverrideReviewCases', p_facility, 'care', p_case
    );
  EXCEPTION
    WHEN insufficient_privilege THEN
      RETURN QUERY SELECT 'invalid'::text, NULL::text;
      RETURN;
    WHEN object_not_in_prerequisite_state THEN
      RETURN QUERY SELECT 'unavailable'::text, NULL::text;
      RETURN;
  END;

  PERFORM pg_catalog.set_config('shifaa.f012_s4_case', p_case::text, true);
  SELECT request.version AS request_version, lane.assignment_version,
    pg_catalog.encode(request.evidence_digest, 'hex') AS evidence_revision, assignment.id AS assignment_id
    INTO held
    FROM clinical.override_requests request
    JOIN clinical.override_review_lanes lane ON lane.request_id = request.id AND lane.lane = 'pharmacist'
    JOIN clinical.override_review_assignments assignment ON assignment.lane_id = lane.id
      AND assignment.id = lane.current_assignment_id
    WHERE request.id = p_case AND request.facility_id = p_facility AND request.pathway = 'normal'
      AND (assignment.assignee_person_id, assignment.assignee_user_id) = (p_person, p_subject);
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::text;
    RETURN;
  END IF;

  SELECT * INTO STRICT proof FROM clinical.f012_s4_validate_case_v1(
    p_deployment, p_epoch, p_instance, p_subject, p_session, p_person, p_jwt_exp, p_totp,
    'getOverrideReviewCases', 'care', p_facility, p_case, 'pharmacist', held.assignment_id,
    held.request_version, held.assignment_version, NULL::integer, held.evidence_revision
  );
  IF proof.status <> 'valid' THEN
    RETURN QUERY SELECT proof.status, NULL::text;
  ELSIF (held.request_version, held.assignment_version, held.evidence_revision)
    IS DISTINCT FROM (p_request_version, p_assignment_version, p_evidence_revision) THEN
    RETURN QUERY SELECT 'conflict'::text, NULL::text;
  ELSE
    RETURN QUERY SELECT 'valid'::text, p_evidence_revision;
  END IF;
END;
$fn$;

REVOKE ALL ON FUNCTION clinical.f012_validate_review_detail_selector_v1(
  uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, integer, integer, text
) FROM PUBLIC, anon, authenticated, service_role, shifaa_worker;
GRANT CREATE ON SCHEMA clinical TO shifaa_f012_review_executor;
ALTER FUNCTION clinical.f012_validate_review_detail_selector_v1(
  uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, integer, integer, text
) OWNER TO shifaa_f012_review_executor;
REVOKE CREATE ON SCHEMA clinical FROM shifaa_f012_review_executor;
GRANT EXECUTE ON FUNCTION clinical.f012_validate_review_detail_selector_v1(
  uuid, uuid, uuid, uuid, uuid, uuid, bigint, bigint, uuid, uuid, integer, integer, text
) TO shifaa_api;

COMMIT;
