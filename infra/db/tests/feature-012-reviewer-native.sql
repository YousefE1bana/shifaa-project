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

-- Stage alternate owner-provisioned roster rows under the real writer fence.
-- Roll back each scenario so revocation and material change each start from
-- the original held, unexpired, eligible assignment.
CREATE FUNCTION pg_temp.t034_roster_fixture(ancestor uuid, next_revision integer, version_offset integer)
RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE imported uuid;
BEGIN
  INSERT INTO clinical.f012_reviewer_roster_versions
    (deployment_id, admission_epoch, revision, manifest_digest, approved_by_ref)
  SELECT deployment_id, admission_epoch, next_revision, repeat('c', 64), approved_by_ref
  FROM clinical.f012_reviewer_roster_versions AS original WHERE original.id = ancestor
  RETURNING id INTO STRICT imported;

  INSERT INTO clinical.f012_reviewer_designations
    (roster_version_id, person_id, user_id, facility_id, lane, designation_version, valid_from, valid_until)
  SELECT imported, person_id, user_id, facility_id, lane,
         designation_version + version_offset, valid_from, valid_until
  FROM clinical.f012_reviewer_designations
  WHERE roster_version_id = ancestor AND version_offset IS NOT NULL;
END;
$fn$;

BEGIN;
SELECT platform.f012_roster_writer_v1(:'f_deployment', :'f_epoch') AS roster_generation \gset
SELECT pg_temp.t034_roster_fixture(:'f_roster', 3, 0);
SELECT platform.f012_roster_writer_v1(:'f_deployment', :'f_epoch', :'roster_generation');
SET LOCAL SESSION AUTHORIZATION shifaa_api;
SELECT pg_temp.t034_native_check('carried-designation-under-writer-fence-remains-current','unavailable');
ROLLBACK;

BEGIN;
SELECT platform.f012_roster_writer_v1(:'f_deployment', :'f_epoch') AS roster_generation \gset
SELECT pg_temp.t034_roster_fixture(:'f_roster', 3, 1);
SELECT platform.f012_roster_writer_v1(:'f_deployment', :'f_epoch', :'roster_generation');
SET LOCAL SESSION AUTHORIZATION shifaa_api;
SELECT pg_temp.t034_native_check('material-designation-change-under-unexpired-stored-lease-denied','invalid');
ROLLBACK;

BEGIN;
SELECT platform.f012_roster_writer_v1(:'f_deployment', :'f_epoch') AS roster_generation \gset
SELECT pg_temp.t034_roster_fixture(:'f_roster', 3, NULL);
SELECT platform.f012_roster_writer_v1(:'f_deployment', :'f_epoch', :'roster_generation');
SET LOCAL SESSION AUTHORIZATION shifaa_api;
SELECT pg_temp.t034_native_check('removed-designation-under-unexpired-stored-lease-denied','invalid');
ROLLBACK;

BEGIN;
SELECT platform.f012_roster_writer_v1(:'f_deployment', :'f_epoch') AS roster_generation \gset
SELECT pg_temp.t034_roster_fixture(:'f_roster', 3, NULL);
SELECT pg_temp.t034_roster_fixture(:'f_roster', 4, 0);
SELECT platform.f012_roster_writer_v1(:'f_deployment', :'f_epoch', :'roster_generation');
SET LOCAL SESSION AUTHORIZATION shifaa_api;
SELECT pg_temp.t034_native_check('reintroduced-designation-does-not-restore-held-assignment','invalid');
ROLLBACK;

-- Install a structural terminal decision in the isolated fixture. It proves
-- current readback authorization without admitting any source facts.
SELECT gen_random_uuid() AS decision, gen_random_uuid() AS signature \gset f_

CREATE FUNCTION pg_temp.t035_readback(label text, expected text, assignment uuid,
  decision uuid, roster_revision integer DEFAULT 2)
RETURNS text LANGUAGE sql AS $fn$
  SELECT 'T035_TERMINAL|' || label || '|' ||
         CASE WHEN count(*) = 1 AND bool_and(status = expected AND binding IS NULL)
              THEN 'pass' ELSE 'fail' END
  FROM clinical.f012_s4_validate_decision_readback_v1(
    current_setting('test.t034_deployment')::uuid, current_setting('test.t034_epoch')::uuid,
    current_setting('test.t034_instance')::uuid, current_setting('shifaa.principal')::uuid,
    current_setting('shifaa.session_id')::uuid, current_setting('shifaa.person_id')::uuid,
    current_setting('test.t034_expires_at')::bigint, current_setting('test.t034_totp_at')::bigint,
    current_setting('shifaa.action'), 'care', current_setting('shifaa.facility_id')::uuid,
    current_setting('shifaa.case_id')::uuid, 'pharmacist', assignment,
    5, 5, roster_revision, repeat('13',32), decision
  );
$fn$;

BEGIN;
SELECT platform.f012_roster_writer_v1(:'f_deployment', :'f_epoch');
INSERT INTO audit.signature_evidence(id,resource_type,resource_id,resource_version,signer_person_id,
  signer_role,decision,artifact_digest,audit_event_id,audit_event_occurred_at)
SELECT :'f_signature','clinical.override_review_decisions',:'f_decision',1,:'native0_person',
  'medical_reviewer','rejected',decode(repeat('18',32),'hex'),event_id,event_occurred_at
FROM audit.append_event_v1(gen_random_uuid(),'t035-structural-readback','review.synthetic_fixture',
  'clinical.override_review_decisions','success',NULL,:'native0_person',NULL,NULL,NULL,
  'audit_review',:'f_decision',1);
INSERT INTO clinical.override_review_decisions(id,request_id,lane_id,assignment_id,actor_user_id,
  actor_person_id,decision,evidence_digest,reliance_digest,request_version_at_decision,
  assignment_version_at_decision,designation_version,roster_revision,comment_contract_id,
  comment_key_ref,comment_nonce,comment_ciphertext,comment_auth_tag,signature_evidence_id)
VALUES (:'f_decision',:'f_request',:'f_lane',:'f_assignment',:'native0_subject',
  :'native0_person','reject',decode(repeat('13',32),'hex'),decode(repeat('18',32),'hex'),
  4,4,2,2,'F012_PAYLOAD_AES_256_GCM_V1','synthetic',decode(repeat('aa',12),'hex'),
  decode('ab','hex'),decode(repeat('ac',16),'hex'),:'f_signature');
UPDATE clinical.override_review_lanes SET decision_state='rejected', decision_id=:'f_decision',
  assignment_version=5 WHERE id=:'f_lane' AND assignment_version=4;
UPDATE clinical.override_requests SET state='rejected', version=5 WHERE id=:'f_request' AND version=4;
SET CONSTRAINTS ALL IMMEDIATE;

SET LOCAL SESSION AUTHORIZATION shifaa_api;
SELECT set_config('shifaa.action', 'decideOverride', true) AS action_context
\gset
SELECT 'T035_TERMINAL|capture-currentness-helper-is-private|' ||
  CASE WHEN NOT has_function_privilege(current_user,
    'clinical.f012_review_capture_currentness_v1(uuid,uuid,uuid,bytea,text,uuid,uuid)', 'EXECUTE')
    THEN 'pass' ELSE 'fail' END;
SELECT 'T035_TERMINAL|terminal-readback-excludes-untrusted-callers|' ||
  CASE WHEN
    NOT has_function_privilege('anon', routine.oid, 'EXECUTE')
    AND NOT has_function_privilege('authenticated', routine.oid, 'EXECUTE')
    AND NOT has_function_privilege('service_role', routine.oid, 'EXECUTE')
    AND NOT has_function_privilege('shifaa_worker', routine.oid, 'EXECUTE')
    AND has_function_privilege(current_user, routine.oid, 'EXECUTE')
    THEN 'pass' ELSE 'fail' END
FROM pg_proc routine
WHERE routine.pronamespace = 'clinical'::regnamespace
  AND routine.proname = 'f012_s4_validate_decision_readback_v1';
SELECT pg_temp.t035_readback('exact-terminal-readback-without-source-proof-unavailable',
  'unavailable', :'f_assignment', :'f_decision');
SELECT pg_temp.t035_readback('terminal-readback-cannot-substitute-decision',
  'invalid', :'f_assignment', gen_random_uuid());
SELECT pg_temp.t035_readback('terminal-readback-cannot-substitute-assignment',
  'invalid', :'f_prior_assignment', :'f_decision');
SELECT pg_temp.t035_readback('terminal-readback-with-stale-roster-denied',
  'invalid', :'f_assignment', :'f_decision', 1);
SELECT replace(pg_temp.t034_native_check('pending-decision-entry-cannot-be-used-for-terminal-readback',
  'invalid', 5, 5, assignment => :'f_assignment', roster_revision => 2), 'T034_NATIVE|', 'T035_TERMINAL|');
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
