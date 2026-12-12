\set ON_ERROR_STOP on

-- Actual MFA sessions from the admitted Auth container. Review rows are
-- disposable structural fixtures and are not accepted producer captures.
SELECT request.id AS request, request.facility_id AS facility, request.requester_person_id AS prescriber,
       lane.id AS lane, lane.current_assignment_id AS prior_assignment
FROM clinical.override_requests request
JOIN clinical.override_review_lanes lane ON lane.request_id = request.id
WHERE request.evidence_digest = decode(repeat('13',32),'hex') AND request.version = 2
\gset f_
SELECT deployment_id AS deployment, admission_epoch AS epoch FROM platform.f012_source_admission
\gset f_
SELECT gen_random_uuid() AS roster, gen_random_uuid() AS designation, gen_random_uuid() AS assignment
\gset f_

BEGIN;
SELECT platform.f012_roster_writer_v1(:'f_deployment', :'f_epoch');
INSERT INTO identity.people(id, user_id, display_name, profile_status) VALUES
  (:'native0_person', :'native0_subject', 'T034 synthetic reviewer', 'active'),
  (:'native1_person', :'native1_subject', 'T034 synthetic unassigned person', 'active');
INSERT INTO clinical.f012_reviewer_roster_versions(id, deployment_id, admission_epoch, revision,
  manifest_digest, approved_by_ref)
VALUES (:'f_roster', :'f_deployment', :'f_epoch', 2, repeat('a',64), :'f_prescriber');
INSERT INTO clinical.f012_reviewer_designations(id, roster_version_id, person_id, user_id, facility_id,
  lane, designation_version, valid_from, valid_until)
VALUES (:'f_designation', :'f_roster', :'native0_person', :'native0_subject', :'f_facility',
  'pharmacist', 2, clock_timestamp() - interval '1 day', clock_timestamp() + interval '1 day');
SELECT platform.f012_roster_writer_v1(:'f_deployment', :'f_epoch', 2);
UPDATE clinical.override_requests SET version = 3 WHERE id = :'f_request' AND version = 2;
UPDATE clinical.override_review_assignments SET released_at = clock_timestamp()
WHERE id = :'f_prior_assignment';
UPDATE clinical.override_review_lanes SET current_assignment_id = NULL, assignment_version = 3
WHERE id = :'f_lane' AND assignment_version = 2;
COMMIT;

BEGIN;
UPDATE clinical.override_requests SET version = 4 WHERE id = :'f_request' AND version = 3;
INSERT INTO clinical.override_review_assignments(id, lane_id, assignee_person_id, assignee_user_id,
  designation_id, designation_version, roster_revision, claimed_at, expires_at)
VALUES (:'f_assignment', :'f_lane', :'native0_person', :'native0_subject', :'f_designation',
  2, 2, statement_timestamp(), statement_timestamp() + interval '5 minutes');
UPDATE clinical.override_review_lanes SET current_assignment_id = :'f_assignment', assignment_version = 4
WHERE id = :'f_lane' AND assignment_version = 3;
COMMIT;

CREATE FUNCTION pg_temp.t034_native_check(label text, expected text,
  request_version integer DEFAULT 4, assignment_version integer DEFAULT 4,
  evidence_revision text DEFAULT repeat('13',32), assignment uuid DEFAULT NULL,
  roster_revision integer DEFAULT NULL)
RETURNS text LANGUAGE sql AS $fn$
  SELECT 'T034_NATIVE|' || label || '|' ||
         CASE WHEN count(*) = 1 AND bool_and(status = expected AND binding IS NULL)
              THEN 'pass' ELSE 'fail' END
  FROM clinical.f012_s4_validate_case_v1(
    current_setting('test.t034_deployment')::uuid, current_setting('test.t034_epoch')::uuid,
    current_setting('test.t034_instance')::uuid, current_setting('shifaa.principal')::uuid,
    current_setting('shifaa.session_id')::uuid, current_setting('shifaa.person_id')::uuid,
    current_setting('test.t034_expires_at')::bigint, current_setting('test.t034_totp_at')::bigint,
    current_setting('shifaa.action'), 'care', current_setting('shifaa.facility_id')::uuid,
    current_setting('shifaa.case_id')::uuid, 'pharmacist', assignment,
    request_version, assignment_version, roster_revision, evidence_revision
  );
$fn$;

SELECT set_config('test.t034_deployment', :'f_deployment', false) AS deployment_context,
       set_config('test.t034_epoch', :'f_epoch', false) AS epoch_context,
       set_config('test.t034_instance', :'native0_instance', false) AS instance_context,
       set_config('test.t034_expires_at', :'native0_jwtExpiresAt', false) AS expires_context,
       set_config('test.t034_totp_at', :'native0_totpAt', false) AS totp_context,
       set_config('shifaa.person_id', :'native0_person', false) AS person_context,
       set_config('shifaa.principal', :'native0_subject', false) AS principal_context,
       set_config('shifaa.session_id', :'native0_session', false) AS session_context,
       set_config('shifaa.actor_role', 'PHA', false) AS role_context,
       set_config('shifaa.aal', '2', false) AS aal_context,
       set_config('shifaa.purposes', 'care', false) AS purposes_context,
       set_config('shifaa.facility_id', :'f_facility', false) AS facility_context,
       set_config('shifaa.case_id', :'f_request', false) AS case_context,
       set_config('shifaa.action', 'getOverrideReviewCases', false) AS action_context
\gset

BEGIN;
SET LOCAL SESSION AUTHORIZATION shifaa_api;
SELECT platform.f012_lock_admission_v1(:'f_deployment', :'f_epoch', false);
SELECT pg_temp.t034_native_check('current-holder-with-unproven-capture-is-unavailable','unavailable');
SELECT pg_temp.t034_native_check('request-version-mismatch','invalid',request_version => 3);
SELECT pg_temp.t034_native_check('assignment-version-mismatch','invalid',assignment_version => 3);
SELECT pg_temp.t034_native_check('evidence-revision-mismatch','invalid',evidence_revision => repeat('14',32));
SELECT pg_temp.t034_native_check('released-prior-assignment-cannot-be-used','invalid',
  assignment => :'f_prior_assignment');
SELECT set_config('shifaa.action', 'decideOverride', true) AS action_context
\gset
SELECT pg_temp.t034_native_check('current-decider-with-unproven-capture-is-unavailable',
  'unavailable', assignment => :'f_assignment', roster_revision => 2);
SELECT pg_temp.t034_native_check('current-decider-with-stale-roster-is-denied',
  'invalid', assignment => :'f_assignment', roster_revision => 1);
ROLLBACK;

BEGIN;
SET LOCAL SESSION AUTHORIZATION shifaa_api;
SELECT platform.f012_lock_admission_v1(:'f_deployment', :'f_epoch', false);
SELECT set_config('test.t034_instance', :'native1_instance', true) AS instance_context,
       set_config('test.t034_expires_at', :'native1_jwtExpiresAt', true) AS expires_context,
       set_config('test.t034_totp_at', :'native1_totpAt', true) AS totp_context,
       set_config('shifaa.person_id', :'native1_person', true) AS person_context,
       set_config('shifaa.principal', :'native1_subject', true) AS principal_context,
       set_config('shifaa.session_id', :'native1_session', true) AS session_context
\gset
SELECT pg_temp.t034_native_check('care-without-current-assignment-is-denied','invalid');
SELECT set_config('shifaa.person_id', :'native0_person', true) AS person_context
\gset
SELECT pg_temp.t034_native_check('same-person-reference-from-other-account-is-denied','invalid');
SELECT set_config('shifaa.person_id', :'f_prescriber', true) AS person_context
\gset
SELECT pg_temp.t034_native_check('prescriber-person-reference-does-not-confer-authority','invalid');
ROLLBACK;

BEGIN;
SELECT platform.f012_roster_writer_v1(:'f_deployment', :'f_epoch');
UPDATE clinical.f012_reviewer_designations
SET revoked_at = clock_timestamp(), revocation_ref = :'f_prescriber', revocation_manifest_digest = repeat('b',64)
WHERE id = :'f_designation';
SELECT platform.f012_roster_writer_v1(:'f_deployment', :'f_epoch', 3);
COMMIT;

BEGIN;
SET LOCAL SESSION AUTHORIZATION shifaa_api;
SELECT platform.f012_lock_admission_v1(:'f_deployment', :'f_epoch', false);
SELECT pg_temp.t034_native_check('revoked-designation-under-unexpired-stored-lease-denied','invalid');
ROLLBACK;
\echo T034_NATIVE_COMPLETE
