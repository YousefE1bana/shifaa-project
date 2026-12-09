-- T025 F011 source-writer successor. Applies the scoped T013 writer composition

-- to the migration chain without rewriting the sealed F011 migrations.

-- The singleton provisioned admission enables generation participation.

BEGIN;

CREATE FUNCTION clinical.f012_f011_generation_v1(
  p_producer text, p_scope text, p_expected bigint
) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  deployment uuid;
  epoch uuid;
BEGIN
  IF session_user <> 'shifaa_api'
    OR p_producer IS NULL OR p_scope IS NULL
    OR NOT (
      (p_producer = 'f011_content_status' AND p_scope = 'deployment')
      OR (p_producer = 'f011_allergy' AND p_scope ~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$')
    ) THEN
    RAISE EXCEPTION 'F012 source generation denied' USING ERRCODE = '42501';
  END IF;
  SELECT admission.deployment_id, admission.admission_epoch INTO deployment, epoch
  FROM platform.f012_source_admission AS admission;
  -- An unprovisioned database keeps the predecessor F011 behavior.
  -- An admitted database fails closed on missing scope or lock.
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF p_expected IS NULL THEN
    RETURN clinical.f012_read_generation_v1(deployment, epoch, p_producer, p_scope, '1', true);
  END IF;
  RETURN clinical.f012_advance_generation_v1(deployment, epoch, p_producer, p_scope, '1', p_expected);
END
$$;

REVOKE ALL ON FUNCTION clinical.f012_f011_generation_v1(text, text, bigint)
  FROM PUBLIC, shifaa_api, shifaa_worker, anon, authenticated, service_role;
GRANT CREATE ON SCHEMA clinical TO shifaa_f012_fence_executor;
ALTER FUNCTION clinical.f012_f011_generation_v1(text, text, bigint)
  OWNER TO shifaa_f012_fence_executor;
REVOKE CREATE ON SCHEMA clinical FROM shifaa_f012_fence_executor;
GRANT EXECUTE ON FUNCTION clinical.f012_f011_generation_v1(text, text, bigint)
  TO shifaa_f011_executor;

CREATE OR REPLACE FUNCTION clinical.create_allergy_api_v1(p_patient_id uuid, p_input jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  prep jsonb := p_input->'preparation';
  facts record;
  reason record;
  actor uuid;
  context_row record;
  patient_person_value uuid;
  idem_id uuid;
  idem_new boolean;
  idem_response jsonb;
  result jsonb;
  recorded_at_value timestamptz := platform.context_now();
  corrects_id uuid;
  correction_status text;
  actual_version integer;
  observed_generation bigint;
BEGIN
  PERFORM clinical.f011_assert_exact_keys_v1(
    p_input, ARRAY['responseLanguage','responseRequestId','preparation']::text[]
  );

  -- A committed receipt needs current authorization, not new producer work.
  actor := clinical.f011_assert_response_context_v1(
    'createAllergy', p_input->>'responseLanguage',
    (p_input->>'responseRequestId')::uuid, 1
  );
  SELECT record_id,is_new,response_body INTO idem_id,idem_new,idem_response
  FROM clinical.begin_mutation_v1('POST','/v1/patients/{managedPatientId}/allergies');
  IF NOT idem_new THEN
    SELECT * INTO STRICT context_row
    FROM clinical.f011_allergy_current_authority_v1(
      p_patient_id,'createAllergy',
      NULLIF(pg_catalog.current_setting('shifaa.facility_id',true),'')::uuid,
      NULLIF(pg_catalog.current_setting('shifaa.encounter_id',true),'')::uuid
    );
    RETURN clinical.f011_receipt_replay_metadata_v1((idem_response->>'featureReceiptId')::uuid);
  END IF;
  -- The existing claim settles any prior transaction; absent producer input
  -- must roll back its new claim without a domain effect. Never infer absence
  -- from a generic validation, runtime, authorization, or connection failure.
  IF idem_new AND (prep IS NULL OR prep='null'::jsonb) THEN
    RAISE EXCEPTION 'F011_FRESH_PREPARATION_REQUIRED' USING ERRCODE='22023';
  END IF;
  observed_generation := clinical.f012_f011_generation_v1('f011_allergy', p_patient_id::text, NULL);

  PERFORM clinical.f011_assert_exact_keys_v1(
    prep, ARRAY['allergyId','revisionId','revisionVersion','previousRevisionId',
                'protectedFacts','protectedReason','correctsAllergyId']::text[]
  );
  IF p_input->>'responseLanguage' NOT IN ('ar-EG','en-EG')
     OR NULLIF(p_input->>'responseRequestId','') IS NULL
     OR (prep->>'revisionVersion')::integer IS DISTINCT FROM 1
     OR NULLIF(prep->>'allergyId','') IS NULL
     OR NULLIF(prep->>'revisionId','') IS NULL
     OR prep->'previousRevisionId' IS DISTINCT FROM 'null'::jsonb
     OR prep->'protectedReason' IS DISTINCT FROM 'null'::jsonb THEN
    RAISE EXCEPTION 'invalid initial allergy preparation' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO STRICT facts
  FROM clinical.f011_decode_envelope_v1(prep->'protectedFacts','SHIFAA-F011-ALLERGY-PROTECTED/1');
  IF prep->>'correctsAllergyId' IS NOT NULL AND prep->>'correctsAllergyId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'invalid allergy correction identity' USING ERRCODE = '22023';
  END IF;
  corrects_id := NULLIF(prep->>'correctsAllergyId','')::uuid;


  SELECT patient.person_id INTO STRICT patient_person_value
  FROM identity.patients patient WHERE patient.id = p_patient_id AND patient.record_status = 'active';
  -- Lock the correction target set before encounter, workforce, patient/person,
  -- and provenance rows.  A correction is only a new assertion after terminal error.
  IF corrects_id IS NOT NULL THEN
    SELECT head.current_version, allergy.verification_status
    INTO actual_version, correction_status
    FROM clinical.allergy_heads head
    JOIN clinical.allergies allergy
      ON allergy.id = head.current_revision_id
     AND allergy.allergy_id = head.id AND allergy.patient_id = head.patient_id
    WHERE head.id = corrects_id AND head.patient_id = p_patient_id
    FOR SHARE OF head, allergy;
    IF NOT FOUND OR correction_status <> 'entered_in_error' THEN
      RAISE EXCEPTION 'allergy correction target is not current terminal error' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NULLIF(pg_catalog.current_setting('shifaa.encounter_id',true),'') IS NOT NULL THEN
    PERFORM 1 FROM clinical.encounters encounter
    WHERE encounter.id = NULLIF(pg_catalog.current_setting('shifaa.encounter_id',true),'')::uuid
      AND encounter.patient_person_id = patient_person_value
      AND encounter.facility_id = NULLIF(pg_catalog.current_setting('shifaa.facility_id',true),'')::uuid
    FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'allergy encounter context changed' USING ERRCODE = '40001'; END IF;
  END IF;
  IF platform.context_role() = 'CLN' AND NOT clinical.f011_lock_clinician_scope_v1(
    NULLIF(pg_catalog.current_setting('shifaa.facility_id',true),'')::uuid,
    NULLIF(pg_catalog.current_setting('shifaa.encounter_id',true),'')::uuid,
    actor
  ) THEN
    RAISE EXCEPTION 'current clinician authority changed' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM identity.patients patient
  WHERE patient.id = p_patient_id AND patient.record_status = 'active'
  FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'patient is unavailable' USING ERRCODE = '42501'; END IF;
  PERFORM person.id FROM identity.people person
  WHERE person.id IN (actor,patient_person_value)
  ORDER BY person.id FOR SHARE;
  IF (SELECT pg_catalog.count(*) FROM identity.people person
      WHERE person.id IN (actor,patient_person_value)) < 1 THEN
    RAISE EXCEPTION 'patient identity is unavailable' USING ERRCODE = '42501';
  END IF;
  PERFORM consent_row.id FROM consent.records consent_row
  WHERE consent_row.person_id IN (actor,patient_person_value)
    AND consent_row.purpose_code=ANY(platform.context_purposes())
  ORDER BY consent_row.person_id,consent_row.purpose_code,consent_row.occurred_at,consent_row.id
  FOR SHARE;
  IF NULLIF(pg_catalog.current_setting('shifaa.encounter_id',true),'') IS NOT NULL THEN
    PERFORM 1 FROM clinical.encounter_participants participant
    WHERE participant.encounter_id = NULLIF(pg_catalog.current_setting('shifaa.encounter_id',true),'')::uuid
      AND participant.person_id = actor AND participant.ended_at IS NULL
      AND participant.started_at <= platform.context_now()
    FOR SHARE;
  END IF;
  SELECT * INTO STRICT context_row
  FROM clinical.f011_allergy_current_authority_v1(
    p_patient_id,'createAllergy',
    NULLIF(pg_catalog.current_setting('shifaa.facility_id',true),'')::uuid,
    NULLIF(pg_catalog.current_setting('shifaa.encounter_id',true),'')::uuid
  );

  INSERT INTO clinical.allergy_heads(
    id,patient_id,current_revision_id,current_version,corrects_allergy_id
  ) VALUES (
    (prep->>'allergyId')::uuid,p_patient_id,(prep->>'revisionId')::uuid,1,corrects_id
  );
  INSERT INTO clinical.allergies(
    id,allergy_id,patient_id,version,supersedes_id,verification_status,
    facts_contract_id,facts_key_ref,facts_nonce,facts_ciphertext,facts_auth_tag,
    original_recorder_person_id,original_recorded_at,action_actor_person_id,
    facility_id,encounter_id,corrects_allergy_id
  ) VALUES (
    (prep->>'revisionId')::uuid,(prep->>'allergyId')::uuid,p_patient_id,1,NULL,'self_reported',
    'SHIFAA-F011-ALLERGY-PROTECTED/1',facts.key_ref,facts.nonce_bytes,facts.ciphertext_bytes,facts.tag_bytes,
    actor,recorded_at_value,actor,
    context_row.facility_id,context_row.encounter_id,corrects_id
  );
  IF observed_generation IS NOT NULL THEN
    PERFORM clinical.f012_f011_generation_v1('f011_allergy', p_patient_id::text, observed_generation);
  END IF;
  result := clinical.f011_record_mutation_effect_v1(
    idem_id,actor,'createAllergy','clinical.allergy_revision',(prep->>'allergyId')::uuid,1,
    201::smallint,p_input->>'responseLanguage',(p_input->>'responseRequestId')::uuid,
  context_row.facility_id,context_row.patient_person_id
  );
  RETURN result;
END
$function$;

CREATE OR REPLACE FUNCTION clinical.verify_allergy_api_v1(
  p_allergy_id uuid, p_expected_version integer, p_input jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  prep jsonb := p_input->'preparation';
  protected_revision jsonb := prep->'protectedRevision';
  verified jsonb := prep->'verifiedEvidence';
  facts record;
  reason record;
  head clinical.allergy_heads%ROWTYPE;
  prior clinical.allergies%ROWTYPE;
  context_row record;
  patient_person_value uuid;
  actor uuid;
  idem_id uuid;
  idem_new boolean;
  idem_response jsonb;
  support_row clinical.allergy_verification_support%ROWTYPE;
  result jsonb;
  recorded_at_value timestamptz := platform.context_now();
  allowed_edge boolean;
  observed_generation bigint;
  generation_patient uuid;
BEGIN
  PERFORM clinical.f011_assert_exact_keys_v1(
    p_input, ARRAY['responseLanguage','responseRequestId','preparation']::text[]
  );

  -- A committed receipt needs current authorization, not new producer work.
  actor := clinical.f011_assert_response_context_v1(
    'verifyAllergy',p_input->>'responseLanguage',
    (p_input->>'responseRequestId')::uuid,2
  );
  SELECT record_id,is_new,response_body INTO idem_id,idem_new,idem_response
  FROM clinical.begin_mutation_v1('POST','/v1/allergies/{allergyId}/verification');
  -- The existing claim settles any prior transaction; absent producer input
  -- must roll back its new claim without a domain effect. Never infer absence
  -- from a generic validation, runtime, authorization, or connection failure.
  IF idem_new AND (prep IS NULL OR prep='null'::jsonb) THEN
    RAISE EXCEPTION 'F011_FRESH_PREPARATION_REQUIRED' USING ERRCODE='22023';
  END IF;

  IF idem_new THEN
  PERFORM clinical.f011_assert_exact_keys_v1(
    prep, ARRAY['protectedRevision','verifiedEvidence']::text[]
  );
  PERFORM clinical.f011_assert_exact_keys_v1(
    protected_revision,
    ARRAY['allergyId','revisionId','revisionVersion','previousRevisionId',
          'protectedFacts','protectedReason']::text[]
  );
  IF p_allergy_id IS NULL OR p_expected_version < 1
     OR p_input->>'responseLanguage' NOT IN ('ar-EG','en-EG')
     OR protected_revision->>'allergyId' IS DISTINCT FROM p_allergy_id::text
     OR (protected_revision->>'revisionVersion')::integer IS DISTINCT FROM p_expected_version + 1
     OR protected_revision->>'previousRevisionId' IS NULL
     OR (protected_revision->>'revisionId') IS NULL THEN
    RAISE EXCEPTION 'invalid allergy verification preparation' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO STRICT facts
  FROM clinical.f011_decode_envelope_v1(protected_revision->'protectedFacts','SHIFAA-F011-ALLERGY-PROTECTED/1');
  SELECT * INTO STRICT reason
  FROM clinical.f011_decode_envelope_v1(protected_revision->'protectedReason','SHIFAA-F011-ALLERGY-PROTECTED/1');

  END IF;


  IF idem_new THEN
    -- Scope comes from the predecessor head, never from request material.
    SELECT candidate.patient_id INTO generation_patient
    FROM clinical.allergy_heads candidate
    JOIN identity.patients patient ON patient.id = candidate.patient_id
    JOIN clinical.encounters encounter ON encounter.patient_person_id = patient.person_id
    WHERE candidate.id = p_allergy_id
      AND encounter.id = NULLIF(pg_catalog.current_setting('shifaa.encounter_id',true),'')::uuid;
    IF generation_patient IS NULL OR NOT clinical.feature_010_current_encounter_clinician_v1(
      NULLIF(pg_catalog.current_setting('shifaa.encounter_id',true),'')::uuid, false
    ) THEN
      RAISE EXCEPTION 'Feature 011 allergy authority denied' USING ERRCODE = '42501';
    END IF;
  observed_generation := clinical.f012_f011_generation_v1('f011_allergy', generation_patient::text, NULL);
    SELECT * INTO STRICT head
    FROM clinical.allergy_heads candidate
    WHERE candidate.id = p_allergy_id
    FOR UPDATE;
    IF head.patient_id IS DISTINCT FROM generation_patient THEN
      RAISE EXCEPTION 'Feature 011 allergy authority changed' USING ERRCODE = '40001';
    END IF;
  ELSE
    SELECT * INTO STRICT head
    FROM clinical.allergy_heads candidate
    WHERE candidate.id = p_allergy_id
    FOR SHARE;
  END IF;
  -- Fail unauthorized roles before encounter/CAS context checks. PAT is a
  -- read-only principal for allergies and has no clinician encounter context.
  -- The exact current predicate is repeated after ordered locks below.
  PERFORM 1 FROM clinical.f011_allergy_current_authority_v1(
    head.patient_id,'verifyAllergy',
    NULLIF(pg_catalog.current_setting('shifaa.facility_id',true),'')::uuid,
    NULLIF(pg_catalog.current_setting('shifaa.encounter_id',true),'')::uuid
  );
  SELECT * INTO STRICT prior
  FROM clinical.allergies revision
  WHERE revision.id = head.current_revision_id
    AND revision.allergy_id = head.id AND revision.patient_id = head.patient_id
    AND revision.version = head.current_version
  FOR SHARE;

  IF idem_new AND (head.current_version <> p_expected_version
     OR head.current_revision_id <> (protected_revision->>'previousRevisionId')::uuid) THEN
    RAISE EXCEPTION 'allergy version changed' USING ERRCODE = '40001';
  END IF;

  SELECT patient.person_id INTO STRICT patient_person_value
  FROM identity.patients patient
  WHERE patient.id = head.patient_id AND patient.record_status = 'active';
  PERFORM 1 FROM clinical.encounters encounter
  WHERE encounter.id = NULLIF(pg_catalog.current_setting('shifaa.encounter_id',true),'')::uuid
    AND encounter.patient_person_id = patient_person_value
    AND encounter.facility_id = NULLIF(pg_catalog.current_setting('shifaa.facility_id',true),'')::uuid
  FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'allergy encounter context changed' USING ERRCODE = '40001'; END IF;
  IF NOT clinical.f011_lock_clinician_scope_v1(
    NULLIF(pg_catalog.current_setting('shifaa.facility_id',true),'')::uuid,
    NULLIF(pg_catalog.current_setting('shifaa.encounter_id',true),'')::uuid,
    actor
  ) THEN
    RAISE EXCEPTION 'current clinician authority changed' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM identity.patients patient
  WHERE patient.id = head.patient_id AND patient.record_status = 'active'
  FOR SHARE;
  PERFORM person.id FROM identity.people person
  WHERE person.id IN (actor,patient_person_value)
  ORDER BY person.id FOR SHARE;
  PERFORM consent_row.id FROM consent.records consent_row
  WHERE consent_row.person_id IN (actor,patient_person_value)
    AND consent_row.purpose_code=ANY(platform.context_purposes())
  ORDER BY consent_row.person_id,consent_row.purpose_code,consent_row.occurred_at,consent_row.id
  FOR SHARE;
  PERFORM 1 FROM clinical.encounter_participants participant
  WHERE participant.encounter_id = NULLIF(pg_catalog.current_setting('shifaa.encounter_id',true),'')::uuid
    AND participant.person_id = actor
    AND participant.ended_at IS NULL AND participant.started_at <= platform.context_now()
  FOR SHARE;
  SELECT * INTO STRICT context_row
  FROM clinical.f011_allergy_current_authority_v1(
    head.patient_id,'verifyAllergy',
    NULLIF(pg_catalog.current_setting('shifaa.facility_id',true),'')::uuid,
    NULLIF(pg_catalog.current_setting('shifaa.encounter_id',true),'')::uuid
  );
  IF NOT idem_new THEN
    RETURN clinical.f011_receipt_replay_metadata_v1((idem_response->>'featureReceiptId')::uuid);
  END IF;

  PERFORM clinical.f011_assert_exact_keys_v1(
    verified,
    ARRAY['contractId','profile','bindingId','producerId','verifiedAt','evidenceRef',
      'patientId','allergyId','previousRevisionId','previousVersion','revisionId',
      'revisionVersion','targetStatus','attestorPersonId','sourceIdentity',
      'sourceEvidenceIdentity','synthetic']::text[]
  );
  IF verified->>'contractId' IS DISTINCT FROM 'SHIFAA-F011-VERIFIED-EVIDENCE-BINDING/1'
     OR verified->>'profile' IS DISTINCT FROM 'allergy_verification'
     OR verified->>'producerId' IS DISTINCT FROM 'f011.allergy_evidence_boundary'
     OR (verified->>'verifiedAt')::timestamptz > platform.context_now()
     OR verified->>'patientId' IS DISTINCT FROM head.patient_id::text
     OR verified->>'allergyId' IS DISTINCT FROM head.id::text
     OR verified->>'previousRevisionId' IS DISTINCT FROM head.current_revision_id::text
     OR (verified->>'previousVersion')::integer IS DISTINCT FROM head.current_version
     OR verified->>'revisionId' IS DISTINCT FROM protected_revision->>'revisionId'
     OR (verified->>'revisionVersion')::integer IS DISTINCT FROM head.current_version + 1
     OR verified->>'attestorPersonId' IS DISTINCT FROM actor::text
     OR verified->>'sourceEvidenceIdentity' IS DISTINCT FROM verified->>'evidenceRef' THEN
    RAISE EXCEPTION 'allergy verification evidence does not bind the locked head' USING ERRCODE = '23514';
  END IF;
  IF verified->>'sourceIdentity' NOT IN (
       'governed.internal_clinician_provenance','synthetic.internal_clinician_provenance'
     )
     OR (verified->>'synthetic')::boolean IS DISTINCT FROM
       (verified->>'sourceIdentity' = 'synthetic.internal_clinician_provenance') THEN
    RAISE EXCEPTION 'invalid allergy verification provenance' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT support_row
  FROM clinical.allergy_verification_support support
  WHERE support.id = (verified->>'evidenceRef')::uuid
    AND support.patient_id = head.patient_id
    AND support.allergy_id = head.id
    AND support.previous_revision_id = head.current_revision_id
    AND support.previous_version = head.current_version
    AND support.target_status = verified->>'targetStatus'
    AND support.attestor_person_id = actor
    AND support.source_identity = verified->>'sourceIdentity'
    AND support.source_evidence_identity = (verified->>'sourceEvidenceIdentity')::uuid
    AND support.producer_id = verified->>'producerId'
    AND support.synthetic = (verified->>'synthetic')::boolean
  FOR SHARE;
  IF (verified->>'bindingId') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR (verified->>'revisionId') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR (verified->>'revisionVersion')::integer <> p_expected_version + 1
     OR prior.verification_status = 'entered_in_error' THEN
    RAISE EXCEPTION 'allergy verification transition is terminal or malformed' USING ERRCODE = '23514';
  END IF;
  allowed_edge :=
    (prior.verification_status = 'self_reported' AND verified->>'targetStatus' IN ('clinician_confirmed','refuted','entered_in_error'))
    OR (prior.verification_status = 'clinician_confirmed' AND verified->>'targetStatus' IN ('refuted','entered_in_error'))
    OR (prior.verification_status = 'refuted' AND verified->>'targetStatus' IN ('clinician_confirmed','entered_in_error'));
  IF NOT allowed_edge THEN
    RAISE EXCEPTION 'allergy verification transition is not allowed' USING ERRCODE = '23514';
  END IF;

  INSERT INTO clinical.allergies(
    id,allergy_id,patient_id,version,supersedes_id,verification_status,
    facts_contract_id,facts_key_ref,facts_nonce,facts_ciphertext,facts_auth_tag,
    original_recorder_person_id,original_recorded_at,action_actor_person_id,
    facility_id,encounter_id,reason_contract_id,reason_key_ref,reason_nonce,
    reason_ciphertext,reason_auth_tag,verification_evidence_ref,corrects_allergy_id
  ) VALUES (
    (protected_revision->>'revisionId')::uuid,head.id,head.patient_id,head.current_version + 1,
    head.current_revision_id,verified->>'targetStatus',
    'SHIFAA-F011-ALLERGY-PROTECTED/1',facts.key_ref,facts.nonce_bytes,facts.ciphertext_bytes,facts.tag_bytes,
    prior.original_recorder_person_id,prior.original_recorded_at,actor,
    context_row.facility_id,context_row.encounter_id,
    'SHIFAA-F011-ALLERGY-PROTECTED/1',reason.key_ref,reason.nonce_bytes,reason.ciphertext_bytes,reason.tag_bytes,
    support_row.id,head.corrects_allergy_id
  );
  INSERT INTO clinical.allergy_verification_bindings(
    revision_id,binding_id,binding_contract_id,evidence_ref,producer_id,verified_at
  ) VALUES (
    (protected_revision->>'revisionId')::uuid,(verified->>'bindingId')::uuid,
    'SHIFAA-F011-VERIFIED-EVIDENCE-BINDING/1',support_row.id,
    'f011.allergy_evidence_boundary',(verified->>'verifiedAt')::timestamptz
  );
  UPDATE clinical.allergy_heads
  SET current_revision_id = (protected_revision->>'revisionId')::uuid,
      current_version = head.current_version + 1,
      updated_at = platform.context_now()
  WHERE id = head.id AND current_version = p_expected_version
    AND current_revision_id = head.current_revision_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'allergy head compare-and-swap failed' USING ERRCODE = '40001'; END IF;

  IF observed_generation IS NOT NULL THEN
    PERFORM clinical.f012_f011_generation_v1('f011_allergy', generation_patient::text, observed_generation);
  END IF;
  result := clinical.f011_record_mutation_effect_v1(
    idem_id,actor,'verifyAllergy','clinical.allergy_revision',head.id,head.current_version + 1,
    200::smallint,p_input->>'responseLanguage',(p_input->>'responseRequestId')::uuid,
    context_row.facility_id,context_row.patient_person_id
  );
  RETURN result;
END
$function$;

CREATE OR REPLACE FUNCTION clinical.create_clinical_content_release_api_v1(p_content_type text, p_input jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  handoff jsonb := p_input->'handoff';
  facts jsonb;
  bindings jsonb := p_input->'materialBindings';
  body record;
  actor uuid;
  idem_id uuid;
  idem_new boolean;
  idem_response jsonb;
  target_series_id uuid;
  predecessor_id uuid;
  predecessor_row clinical.content_releases%ROWTYPE;
  release_id uuid;
  allocated_artifact_version integer;
  artifact_bytes bytea;
  artifact_digest bytea;
  digest_hex text;
  source_ref text;
  source_display text;
  effective_instant timestamptz;
  initial_value boolean;
  binding jsonb;
  kind_value text;
  evidence_fact jsonb;
  evidence_trust jsonb;
  profile_name text;
  binding_key text;
  synthetic_value boolean;
  profile record;
  result jsonb;
  observed_generation bigint;
BEGIN
  PERFORM clinical.f011_assert_exact_keys_v1(
    p_input, ARRAY['responseLanguage','responseRequestId','handoff','materialBindings']::text[]
  );

  -- A committed receipt needs current authorization, not new producer work.
  actor := clinical.f011_assert_response_context_v1(
    'createClinicalContentRelease', p_input->>'responseLanguage',
    (p_input->>'responseRequestId')::uuid, 2
  );
  SELECT record_id,is_new,response_body INTO idem_id,idem_new,idem_response
  FROM clinical.begin_mutation_v1('POST','/v1/admin/clinical-content/{contentType}/releases');
  IF NOT idem_new THEN
    PERFORM clinical.f011_lock_medical_reviewer_v1(actor);
    RETURN clinical.f011_receipt_replay_metadata_v1((idem_response->>'featureReceiptId')::uuid);
  END IF;
  -- The existing claim settles any prior transaction; absent producer input
  -- must roll back its new claim without a domain effect. Never infer absence
  -- from a generic validation, runtime, authorization, or connection failure.
  IF idem_new AND (handoff IS NULL OR handoff='null'::jsonb OR bindings IS NULL OR bindings='null'::jsonb) THEN
    RAISE EXCEPTION 'F011_FRESH_PREPARATION_REQUIRED' USING ERRCODE='22023';
  END IF;
  observed_generation := clinical.f012_f011_generation_v1('f011_content_status', 'deployment', NULL);

  PERFORM clinical.f011_assert_exact_keys_v1(
    handoff, ARRAY['contractId','artifactFacts','trustedEvidence','allocation','protectedBody','declaredDigest']::text[]
  );
  PERFORM clinical.f011_assert_exact_keys_v1(
    bindings, ARRAY['content','code','testVectors']::text[]
  );
  PERFORM clinical.f011_assert_exact_keys_v1(
    handoff->'allocation', ARRAY['releaseId','artifactVersion']::text[]
  );
  PERFORM clinical.f011_assert_exact_keys_v1(
    handoff->'trustedEvidence', ARRAY['content','code','testVectors']::text[]
  );


  IF handoff->>'contractId' IS DISTINCT FROM 'SHIFAA-F011-CREATE-RELEASE-HANDOFF/1'
     OR p_content_type IS DISTINCT FROM handoff->'artifactFacts'->'series'->>'contentType'
     OR pg_catalog.jsonb_typeof(handoff->'declaredDigest') NOT IN ('string','null')
     OR (handoff->'declaredDigest' <> 'null'::jsonb
         AND handoff->>'declaredDigest' !~ '^[0-9a-f]{64}$') THEN
    RAISE EXCEPTION 'invalid release handoff' USING ERRCODE = '22023';
  END IF;
  facts := handoff->'artifactFacts';
  artifact_bytes := clinical.f011_artifact_canonical_bytes_v1(facts);
  artifact_digest := pg_catalog.sha256(artifact_bytes);
  digest_hex := pg_catalog.encode(artifact_digest,'hex');
  IF handoff->'declaredDigest' <> 'null'::jsonb
     AND handoff->>'declaredDigest' IS DISTINCT FROM digest_hex THEN
    RAISE EXCEPTION 'declared artifact digest differs from canonical digest' USING ERRCODE = '23514';
  END IF;
  release_id := (handoff->'allocation'->>'releaseId')::uuid;
  allocated_artifact_version := (handoff->'allocation'->>'artifactVersion')::integer;
  IF release_id IS NULL OR allocated_artifact_version < 1
     OR handoff->'allocation'->>'releaseId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'invalid release allocation' USING ERRCODE = '22023';
  END IF;
  effective_instant := (facts->>'effectiveAt')::timestamptz;
  source_display := facts->'source'->>'display';
  source_ref := CASE WHEN facts->'source'->'reference' = 'null'::jsonb
    THEN NULL ELSE facts->'source'->>'reference' END;
  initial_value := (facts->'predecessor'->>'initial')::boolean;
  synthetic_value := p_content_type = 'synthetic'
    AND platform.context_environment() IN ('local','ci');
  IF p_content_type = 'synthetic' AND NOT synthetic_value THEN
    RAISE EXCEPTION 'synthetic release is limited to isolated local or CI context' USING ERRCODE = '42501';
  END IF;
  predecessor_id := NULLIF(facts->'predecessor'->>'supersedesReleaseId','')::uuid;
  SELECT * INTO STRICT body
  FROM clinical.f011_decode_envelope_v1(handoff->'protectedBody','SHIFAA-F011-PROTECTED-BODY/1');

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      (facts->'series'->>'contentType') || pg_catalog.chr(31)
        || (facts->'series'->>'governedContentKey') || pg_catalog.chr(31)
        || (facts->'series'->>'effectiveScopeKey'),
      0
    )
  );
  INSERT INTO clinical.content_series(content_type,governed_content_key,effective_scope_key)
  VALUES (facts->'series'->>'contentType',facts->'series'->>'governedContentKey',
    facts->'series'->>'effectiveScopeKey')
  ON CONFLICT (content_type,governed_content_key,effective_scope_key) DO NOTHING;
  SELECT series.id INTO STRICT target_series_id FROM clinical.content_series series
  WHERE series.content_type = facts->'series'->>'contentType'
    AND series.governed_content_key = facts->'series'->>'governedContentKey'
    AND series.effective_scope_key = facts->'series'->>'effectiveScopeKey'
  FOR UPDATE;
  IF initial_value THEN
    IF allocated_artifact_version <> 1 OR EXISTS (
      SELECT 1 FROM clinical.content_releases release
      WHERE release.series_id = target_series_id AND release.status = 'published' AND release.is_initial
    ) THEN
      RAISE EXCEPTION 'initial artifact allocation or lineage is stale' USING ERRCODE = '40001';
    END IF;
  ELSE
    SELECT * INTO STRICT predecessor_row FROM clinical.content_releases release
    WHERE release.id = predecessor_id AND release.series_id = target_series_id
      AND release.status = 'published'
    FOR UPDATE;
    IF allocated_artifact_version <> predecessor_row.artifact_version + 1 THEN
      RAISE EXCEPTION 'successor artifact allocation is stale' USING ERRCODE = '40001';
    END IF;
  END IF;
  FOREACH kind_value IN ARRAY ARRAY['content','code','test_vectors']::text[] LOOP
    binding_key := CASE kind_value WHEN 'test_vectors' THEN 'testVectors' ELSE kind_value END;
    binding := bindings->binding_key;
    profile_name := CASE kind_value WHEN 'content' THEN 'content_material'
      WHEN 'code' THEN 'code_material' ELSE 'test_vector_material' END;
    evidence_fact := facts->'evidence'->(CASE kind_value
      WHEN 'test_vectors' THEN 'testVectors' ELSE kind_value END);
    evidence_trust := handoff->'trustedEvidence'->(CASE kind_value
      WHEN 'test_vectors' THEN 'testVectors' ELSE kind_value END);
    PERFORM clinical.f011_assert_exact_keys_v1(binding, ARRAY[
      'contractId','profile','bindingId','producerId','verifiedAt','releaseId',
      'artifactVersion','evidenceRef','verifiedSha256'
    ]::text[]);
    PERFORM clinical.f011_assert_exact_keys_v1(evidence_trust,
      ARRAY['reference','verifiedSha256']::text[]);
    IF binding->>'contractId' IS DISTINCT FROM 'SHIFAA-F011-VERIFIED-EVIDENCE-BINDING/1'
       OR binding->>'profile' IS DISTINCT FROM profile_name
       OR binding->>'producerId' IS DISTINCT FROM 'f011.evidence_port'
       OR binding->>'releaseId' IS DISTINCT FROM release_id::text
       OR (binding->>'artifactVersion')::integer IS DISTINCT FROM allocated_artifact_version
       OR binding->>'evidenceRef' IS DISTINCT FROM evidence_fact->>'ref'
       OR binding->>'verifiedSha256' IS DISTINCT FROM evidence_fact->>'sha256'
       OR binding->>'evidenceRef' IS DISTINCT FROM evidence_trust->>'reference'
       OR binding->>'verifiedSha256' IS DISTINCT FROM evidence_trust->>'verifiedSha256'
       OR binding->>'verifiedAt' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z$'
       OR (binding->>'verifiedAt')::timestamptz > platform.context_now()
       OR binding->>'bindingId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'material binding does not match the exact trusted handoff' USING ERRCODE = '23514';
    END IF;
  END LOOP;

  INSERT INTO clinical.content_releases(
    id,series_id,artifact_version,workflow_version,source_display,source_reference,effective_at,
    artifact_digest,body_contract_id,body_key_ref,body_nonce,body_ciphertext,body_auth_tag,
    content_evidence_ref,code_evidence_ref,test_vector_evidence_ref,
    content_sha256,code_sha256,test_vector_sha256,is_initial,supersedes_release_id,
    status,created_by_person_id,synthetic
  ) VALUES (
    release_id,target_series_id,allocated_artifact_version,1,source_display,source_ref,effective_instant,
    artifact_digest,'SHIFAA-F011-PROTECTED-BODY/1',body.key_ref,body.nonce_bytes,body.ciphertext_bytes,body.tag_bytes,
    (facts->'evidence'->'content'->>'ref')::uuid,
    (facts->'evidence'->'code'->>'ref')::uuid,
    (facts->'evidence'->'testVectors'->>'ref')::uuid,
    pg_catalog.decode(facts->'evidence'->'content'->>'sha256','hex'),
    pg_catalog.decode(facts->'evidence'->'code'->>'sha256','hex'),
    pg_catalog.decode(facts->'evidence'->'testVectors'->>'sha256','hex'),
    initial_value,predecessor_id,'draft',actor,synthetic_value
  );
  FOREACH kind_value IN ARRAY ARRAY['content','code','test_vectors']::text[] LOOP
    binding_key := CASE kind_value WHEN 'test_vectors' THEN 'testVectors' ELSE kind_value END;
    binding := bindings->binding_key;
    INSERT INTO clinical.content_material_bindings(
      binding_id,release_id,artifact_version,material_kind,evidence_ref,verified_sha256,
      producer_id,verified_at,binding_contract_id
    ) VALUES (
      (binding->>'bindingId')::uuid,release_id,allocated_artifact_version,kind_value,
      (binding->>'evidenceRef')::uuid,pg_catalog.decode(binding->>'verifiedSha256','hex'),
      'f011.evidence_port',(binding->>'verifiedAt')::timestamptz,
      'SHIFAA-F011-VERIFIED-EVIDENCE-BINDING/1'
    );
  END LOOP;
  PERFORM clinical.f011_lock_medical_reviewer_v1(actor);
  IF observed_generation IS NOT NULL THEN
    PERFORM clinical.f012_f011_generation_v1('f011_content_status', 'deployment', observed_generation);
  END IF;
  result := clinical.f011_record_mutation_effect_v1(
    idem_id,actor,'createClinicalContentRelease','clinical.content_release',release_id,1,
    201::smallint,p_input->>'responseLanguage',(p_input->>'responseRequestId')::uuid
  );
  RETURN pg_catalog.jsonb_set(result,'{artifactDigest}',pg_catalog.to_jsonb(digest_hex),true);
END
$function$;

CREATE OR REPLACE FUNCTION clinical.sign_clinical_content_release_api_v1(
  p_release_id uuid, p_expected_workflow_version integer, p_input jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  signing jsonb := p_input->'signing';
  credential_basis jsonb := signing->'credentialBasis';
  designation_basis jsonb := signing->'designationBasis';
  authority_basis jsonb := signing->'authorityBasis';
  actor uuid;
  idem_id uuid;
  idem_new boolean;
  idem_response jsonb;
  release_row clinical.content_releases%ROWTYPE;
  series_row clinical.content_series%ROWTYPE;
  credential_row identity.professional_licenses%ROWTYPE;
  designation_row clinical.content_reviewer_designations%ROWTYPE;
  authority_row clinical.content_governance_authorities%ROWTYPE;
  scoped_facility_id uuid;
  native_facility_id uuid := NULLIF(pg_catalog.current_setting('shifaa.facility_id',true),'')::uuid;
  facility_license_id uuid;
  facility_license_evidence uuid;
  membership_id uuid;
  professional_evidence uuid;
  target_series_id uuid;
  binding_id uuid;
  signature_id uuid := pg_catalog.gen_random_uuid();
  signer_id uuid;
  decision_value text;
  capacity_value text;
  profession_value text;
  event_id uuid;
  event_time timestamptz;
  result jsonb;
  creator_id uuid;
  source_hash bytea;
  designation_hash bytea;
  authority_hash bytea;
  signing_time timestamptz;
  observed_generation bigint;
BEGIN
  PERFORM clinical.f011_assert_exact_keys_v1(
    p_input, ARRAY['responseLanguage','responseRequestId','signing']::text[]
  );

  -- A committed receipt needs current authorization, not new producer work.
  actor := clinical.f011_assert_response_context_v1(
    'signClinicalContentRelease',p_input->>'responseLanguage',
    (p_input->>'responseRequestId')::uuid,2
  );
  SELECT record_id,is_new,response_body INTO idem_id,idem_new,idem_response
  FROM clinical.begin_mutation_v1('POST','/v1/admin/clinical-content/releases/{releaseId}/signatures');
  IF NOT idem_new THEN
    RETURN clinical.f011_receipt_replay_metadata_v1((idem_response->>'featureReceiptId')::uuid);
  END IF;
  -- The existing claim settles any prior transaction; absent producer input
  -- must roll back its new claim without a domain effect. Never infer absence
  -- from a generic validation, runtime, authorization, or connection failure.
  IF idem_new AND (signing IS NULL OR signing='null'::jsonb) THEN
    RAISE EXCEPTION 'F011_FRESH_PREPARATION_REQUIRED' USING ERRCODE='22023';
  END IF;
  observed_generation := clinical.f012_f011_generation_v1('f011_content_status', 'deployment', NULL);

  PERFORM clinical.f011_assert_exact_keys_v1(signing, ARRAY[
    'contractId','profile','bindingId','producerId','verifiedAt','releaseId','artifactVersion',
    'artifactDigest','signerPersonId','capacity','decision','evidenceRef','sourceIdentity',
    'sourceEvidenceIdentity','sourceEvidenceVersion','sourceEvidenceSha256',
    'credentialBasis','designationBasis','authorityBasis'
  ]::text[]);
  PERFORM clinical.f011_assert_exact_keys_v1(credential_basis, ARRAY[
    'id','version','personId','profession','status','expiresOn','issuer','evidenceObjectId',
    'reviewedByPersonId','reviewedAt'
  ]::text[]);
  PERFORM clinical.f011_assert_exact_keys_v1(designation_basis, ARRAY[
    'id','version','personId','professionalLicenseId','capacity','evidenceRef','designatedBy',
    'status','validFrom','validUntil','sourceIdentity','sourceEvidenceIdentity',
    'sourceEvidenceVersion','sourceEvidenceSha256','evidenceProducerId','evidenceVerifiedAt'
  ]::text[]);
  PERFORM clinical.f011_assert_exact_keys_v1(authority_basis, ARRAY[
    'id','version','personId','action','capacity','contentType','governedContentKey',
    'effectiveScopeKey','facilityId','issuedBy','evidenceRef','status','validFrom','validUntil',
    'sourceIdentity','sourceEvidenceIdentity','sourceEvidenceVersion','sourceEvidenceSha256',
    'evidenceProducerId','evidenceVerifiedAt'
  ]::text[]);


  SELECT release.series_id INTO STRICT target_series_id
  FROM clinical.content_releases release WHERE release.id = p_release_id;
  SELECT * INTO STRICT series_row FROM clinical.content_series series WHERE series.id = target_series_id;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(series_row.content_type || pg_catalog.chr(31)
      || series_row.governed_content_key || pg_catalog.chr(31) || series_row.effective_scope_key,0)
  );
  PERFORM 1 FROM clinical.content_series series WHERE series.id = target_series_id FOR UPDATE;
  -- Rank 3: lock the series' candidate releases in stable order before using
  -- the requested workflow snapshot.
  PERFORM release.id FROM clinical.content_releases release
  WHERE release.series_id = target_series_id ORDER BY release.id FOR UPDATE;
  SELECT * INTO STRICT release_row FROM clinical.content_releases release
  WHERE release.id = p_release_id AND release.series_id = target_series_id;
  IF release_row.status <> 'draft' OR release_row.workflow_version <> p_expected_workflow_version THEN
    RAISE EXCEPTION 'release workflow version is stale or terminal' USING ERRCODE = '40001';
  END IF;
  signer_id := (signing->>'signerPersonId')::uuid;
  capacity_value := signing->>'capacity';
  decision_value := signing->>'decision';
  profession_value := CASE capacity_value WHEN 'physician' THEN 'doctor'
    WHEN 'pharmacist' THEN 'pharmacist' ELSE NULL END;
  IF signing->>'contractId' IS DISTINCT FROM 'SHIFAA-F011-VERIFIED-EVIDENCE-BINDING/1'
     OR signing->>'profile' IS DISTINCT FROM 'signing'
     OR signing->>'producerId' IS DISTINCT FROM 'f011.signing_port'
     OR signing->>'releaseId' IS DISTINCT FROM p_release_id::text
     OR (signing->>'artifactVersion')::integer IS DISTINCT FROM release_row.artifact_version
     OR signing->>'artifactDigest' IS DISTINCT FROM pg_catalog.encode(release_row.artifact_digest,'hex')
     OR signer_id IS DISTINCT FROM actor
     OR capacity_value NOT IN ('physician','pharmacist')
     OR decision_value NOT IN ('approved','rejected')
     OR signing->>'verifiedAt' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z$'
     OR (signing->>'verifiedAt')::timestamptz > platform.context_now()
     OR signing->>'bindingId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR signing->>'evidenceRef' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR NULLIF(signing->>'sourceIdentity','') IS NULL
     OR NULLIF(signing->>'sourceEvidenceIdentity','') IS NULL
     OR ((signing->'sourceEvidenceSha256' <> 'null'::jsonb)
         AND signing->>'sourceEvidenceSha256' !~ '^[0-9a-f]{64}$')
     OR ((signing->'sourceEvidenceSha256' <> 'null'::jsonb)
         AND signing->'sourceEvidenceVersion' = 'null'::jsonb)
     OR platform.context_role() IS DISTINCT FROM (CASE capacity_value
          WHEN 'physician' THEN 'CLN' ELSE 'PHA' END)
     OR actor = release_row.created_by_person_id
     OR EXISTS (
       SELECT 1 FROM audit.signature_evidence prior
       WHERE prior.resource_type = 'clinical.content_release'
         AND prior.resource_id = p_release_id
         AND (prior.signer_person_id = actor
           OR prior.signer_role = capacity_value)
     ) THEN
    RAISE EXCEPTION 'signing request does not bind an independent current artifact decision' USING ERRCODE = '42501';
  END IF;
  binding_id := (signing->>'bindingId')::uuid;
  creator_id := release_row.created_by_person_id;

  -- Use the locked artifact's series key to discover scoped rank-5 rows, then
  -- lock facilities, credentials, facility licenses, memberships, and evidence
  -- in the approved order. Global NULL-facility signing authority is valid.
  SELECT authority.facility_id INTO scoped_facility_id FROM clinical.content_governance_authorities authority
  WHERE authority.id = (authority_basis->>'id')::uuid;
  IF scoped_facility_id IS NOT NULL THEN
    PERFORM 1 FROM identity.facilities facility WHERE facility.id=scoped_facility_id FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'scoped authority facility is unavailable' USING ERRCODE = '42501'; END IF;
  END IF;
  SELECT * INTO STRICT credential_row FROM identity.professional_licenses credential
  WHERE credential.id = (credential_basis->>'id')::uuid FOR SHARE;
  IF credential_row.status <> 'verified' OR credential_row.profession <> profession_value
     OR credential_row.person_id <> actor
     OR credential_row.expires_on < (platform.context_now() AT TIME ZONE 'UTC')::date THEN
    RAISE EXCEPTION 'current verified professional credential required' USING ERRCODE = '42501';
  END IF;
  IF scoped_facility_id IS NOT NULL THEN
    PERFORM facility_license.id FROM identity.facility_licenses facility_license
    WHERE facility_license.facility_id=scoped_facility_id
    ORDER BY facility_license.id FOR SHARE;
    PERFORM membership.id FROM identity.facility_memberships membership
    WHERE membership.facility_id=scoped_facility_id AND membership.person_id=actor
      AND membership.employment_license_id=credential_row.id
      AND membership.role_code=credential_row.profession
    ORDER BY membership.id FOR SHARE;
  END IF;
  professional_evidence := credential_row.evidence_object_id;
  -- Finish rank-5 private parents before moving to rank-6 people.
  PERFORM evidence.id FROM identity.private_evidence_objects evidence
  WHERE evidence.id=professional_evidence
     OR (scoped_facility_id IS NOT NULL AND evidence.id IN (
       SELECT facility_license.evidence_object_id
       FROM identity.facility_licenses facility_license
       WHERE facility_license.facility_id=scoped_facility_id
         AND facility_license.evidence_object_id IS NOT NULL
     ))
  ORDER BY evidence.id FOR SHARE;
  IF credential_row.evidence_object_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM identity.private_evidence_objects evidence
    WHERE evidence.id=credential_row.evidence_object_id
      AND evidence.owner_person_id=actor AND evidence.bucket_code='professional-license-evidence'
      AND evidence.scan_status='released'
  ) THEN RAISE EXCEPTION 'credential evidence is unavailable' USING ERRCODE = '42501'; END IF;
  -- Rank 6 issuer/reviewer/actor identities precede rank 8 authority rows.
  PERFORM person.id FROM identity.people person
  WHERE person.id IN (
    actor, creator_id, credential_row.reviewed_by_person_id,
    (designation_basis->>'designatedBy')::uuid,
    (authority_basis->>'issuedBy')::uuid
  )
  ORDER BY person.id FOR SHARE;
  IF NOT EXISTS (SELECT 1 FROM identity.people person
    WHERE person.id = actor AND person.profile_status = 'active') THEN
    RAISE EXCEPTION 'active signer identity required' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO STRICT authority_row FROM clinical.content_governance_authorities authority
  WHERE authority.id = (authority_basis->>'id')::uuid FOR SHARE;
  SELECT * INTO STRICT designation_row FROM clinical.content_reviewer_designations designation
  WHERE designation.id = (designation_basis->>'id')::uuid FOR SHARE;
  signing_time := pg_catalog.clock_timestamp();
  IF scoped_facility_id IS NOT NULL THEN
    SELECT facility_license.id,facility_license.evidence_object_id
    INTO facility_license_id,facility_license_evidence
    FROM identity.facility_licenses facility_license
    WHERE facility_license.facility_id=scoped_facility_id AND facility_license.status='verified'
      AND facility_license.expires_on >= (signing_time AT TIME ZONE 'UTC')::date
    ORDER BY facility_license.id LIMIT 1;
    IF NOT FOUND THEN RAISE EXCEPTION 'current facility license required' USING ERRCODE = '42501'; END IF;
    SELECT membership.id INTO membership_id FROM identity.facility_memberships membership
    WHERE membership.facility_id=scoped_facility_id AND membership.person_id=actor
      AND membership.employment_license_id=credential_row.id
      AND membership.role_code=credential_row.profession AND membership.membership_status='active'
      AND membership.valid_from<=signing_time
      AND (membership.valid_until IS NULL OR membership.valid_until>signing_time)
    ORDER BY membership.id LIMIT 1;
    IF NOT FOUND THEN RAISE EXCEPTION 'current facility membership required' USING ERRCODE = '42501'; END IF;
  END IF;
  IF credential_basis->>'id' IS DISTINCT FROM credential_row.id::text
     OR (credential_basis->>'version')::integer IS DISTINCT FROM credential_row.version
     OR credential_basis->>'personId' IS DISTINCT FROM credential_row.person_id::text
     OR credential_basis->>'profession' IS DISTINCT FROM credential_row.profession
     OR credential_basis->>'status' IS DISTINCT FROM credential_row.status
     OR credential_basis->>'expiresOn' IS DISTINCT FROM credential_row.expires_on::text
     OR credential_basis->>'issuer' IS DISTINCT FROM credential_row.issuer
     OR (credential_basis->>'evidenceObjectId') IS DISTINCT FROM credential_row.evidence_object_id::text
     OR (credential_basis->>'reviewedByPersonId') IS DISTINCT FROM credential_row.reviewed_by_person_id::text
     OR (credential_basis->>'reviewedAt') IS DISTINCT FROM (CASE WHEN credential_row.reviewed_at IS NULL THEN NULL
       ELSE pg_catalog.to_char(credential_row.reviewed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END)
     OR designation_basis->>'id' IS DISTINCT FROM designation_row.id::text
     OR (designation_basis->>'version')::integer IS DISTINCT FROM designation_row.version
     OR designation_basis->>'personId' IS DISTINCT FROM designation_row.person_id::text
     OR designation_basis->>'professionalLicenseId' IS DISTINCT FROM designation_row.professional_license_id::text
     OR designation_basis->>'capacity' IS DISTINCT FROM designation_row.reviewer_capacity
     OR designation_basis->>'evidenceRef' IS DISTINCT FROM designation_row.evidence_ref::text
     OR designation_basis->>'designatedBy' IS DISTINCT FROM designation_row.designated_by::text
     OR designation_basis->>'status' IS DISTINCT FROM designation_row.status
     OR designation_basis->>'validFrom' IS DISTINCT FROM pg_catalog.to_char(designation_row.valid_from AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
     OR designation_basis->>'validUntil' IS DISTINCT FROM (CASE WHEN designation_row.valid_until IS NULL THEN NULL
       ELSE pg_catalog.to_char(designation_row.valid_until AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END)
     OR designation_basis->>'sourceIdentity' IS DISTINCT FROM designation_row.source_identity
     OR designation_basis->>'sourceEvidenceIdentity' IS DISTINCT FROM designation_row.source_evidence_identity
     OR (designation_basis->>'sourceEvidenceVersion') IS DISTINCT FROM designation_row.source_evidence_version
     OR (designation_basis->>'sourceEvidenceSha256') IS DISTINCT FROM (CASE WHEN designation_row.source_evidence_sha256 IS NULL THEN NULL
       ELSE pg_catalog.encode(designation_row.source_evidence_sha256,'hex') END)
     OR designation_basis->>'evidenceProducerId' IS DISTINCT FROM designation_row.evidence_producer_id
     OR designation_basis->>'evidenceVerifiedAt' IS DISTINCT FROM pg_catalog.to_char(designation_row.evidence_verified_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
     OR authority_basis->>'id' IS DISTINCT FROM authority_row.id::text
     OR (authority_basis->>'version')::integer IS DISTINCT FROM authority_row.version
     OR authority_basis->>'personId' IS DISTINCT FROM authority_row.person_id::text
     OR authority_basis->>'action' IS DISTINCT FROM authority_row.action
     OR authority_basis->>'capacity' IS DISTINCT FROM authority_row.capacity
     OR authority_basis->>'contentType' IS DISTINCT FROM authority_row.content_type
     OR authority_basis->>'governedContentKey' IS DISTINCT FROM authority_row.governed_content_key
     OR authority_basis->>'effectiveScopeKey' IS DISTINCT FROM authority_row.effective_scope_key
     OR (authority_basis->>'facilityId') IS DISTINCT FROM authority_row.facility_id::text
     OR authority_basis->>'issuedBy' IS DISTINCT FROM authority_row.issued_by::text
     OR authority_basis->>'evidenceRef' IS DISTINCT FROM authority_row.evidence_ref::text
     OR authority_basis->>'status' IS DISTINCT FROM authority_row.status
     OR authority_basis->>'validFrom' IS DISTINCT FROM pg_catalog.to_char(authority_row.valid_from AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
     OR authority_basis->>'validUntil' IS DISTINCT FROM (CASE WHEN authority_row.valid_until IS NULL THEN NULL
       ELSE pg_catalog.to_char(authority_row.valid_until AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END)
     OR authority_basis->>'sourceIdentity' IS DISTINCT FROM authority_row.source_identity
     OR authority_basis->>'sourceEvidenceIdentity' IS DISTINCT FROM authority_row.source_evidence_identity
     OR (authority_basis->>'sourceEvidenceVersion') IS DISTINCT FROM authority_row.source_evidence_version
     OR (authority_basis->>'sourceEvidenceSha256') IS DISTINCT FROM (CASE WHEN authority_row.source_evidence_sha256 IS NULL THEN NULL
       ELSE pg_catalog.encode(authority_row.source_evidence_sha256,'hex') END)
     OR authority_basis->>'evidenceProducerId' IS DISTINCT FROM authority_row.evidence_producer_id
     OR authority_basis->>'evidenceVerifiedAt' IS DISTINCT FROM pg_catalog.to_char(authority_row.evidence_verified_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
     OR designation_row.person_id <> actor OR designation_row.professional_license_id <> credential_row.id
     OR designation_row.reviewer_capacity <> capacity_value OR designation_row.status <> 'active'
     OR designation_row.valid_from > signing_time
     OR (designation_row.valid_until IS NOT NULL AND designation_row.valid_until <= signing_time)
     OR designation_row.evidence_producer_id <> 'f011.governance_provisioner'
     OR designation_row.evidence_verified_at > signing_time
     OR authority_row.person_id <> actor OR authority_row.action <> 'signClinicalContentRelease'
     OR authority_row.capacity <> capacity_value
     OR authority_row.content_type <> series_row.content_type
     OR authority_row.governed_content_key <> series_row.governed_content_key
     OR authority_row.effective_scope_key <> series_row.effective_scope_key
     OR authority_row.status <> 'active' OR authority_row.valid_from > signing_time
     OR (authority_row.valid_until IS NOT NULL AND authority_row.valid_until <= signing_time)
     OR authority_row.evidence_producer_id <> 'f011.governance_provisioner'
     OR authority_row.evidence_verified_at > signing_time
     OR credential_row.status <> 'verified'
     OR credential_row.person_id <> actor
     OR credential_row.profession <> profession_value
     OR credential_row.expires_on < (signing_time AT TIME ZONE 'UTC')::date
     OR (scoped_facility_id IS NOT NULL AND (
       scoped_facility_id IS DISTINCT FROM native_facility_id
       OR NOT EXISTS (SELECT 1 FROM identity.facilities facility
         WHERE facility.id=scoped_facility_id AND facility.facility_status='active')
       OR NOT EXISTS (SELECT 1 FROM identity.facility_licenses license
         WHERE license.id=facility_license_id AND license.facility_id=scoped_facility_id
           AND license.status='verified'
           AND license.expires_on >= (signing_time AT TIME ZONE 'UTC')::date)
       OR NOT EXISTS (SELECT 1 FROM identity.facility_memberships membership
         WHERE membership.id=membership_id AND membership.facility_id=scoped_facility_id
           AND membership.person_id=actor AND membership.employment_license_id=credential_row.id
           AND membership.role_code=credential_row.profession AND membership.membership_status='active'
           AND membership.valid_from<=signing_time
           AND (membership.valid_until IS NULL OR membership.valid_until>signing_time))
     ))
     OR actor IN (credential_row.reviewed_by_person_id,designation_row.designated_by,authority_row.issued_by)
     OR (scoped_facility_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM identity.private_evidence_objects evidence
       WHERE evidence.id=facility_license_evidence AND evidence.scan_status='released'
         AND evidence.bucket_code='facility-license-evidence'
         AND evidence.facility_id=scoped_facility_id
     )) THEN
    RAISE EXCEPTION 'signer basis differs from exact current credential/designation/authority' USING ERRCODE = '42501';
  END IF;

  source_hash := NULL;
  IF signing->'sourceEvidenceSha256' <> 'null'::jsonb THEN
    source_hash := pg_catalog.decode(signing->>'sourceEvidenceSha256','hex');
  END IF;
  designation_hash := designation_row.source_evidence_sha256;
  authority_hash := authority_row.source_evidence_sha256;
  IF observed_generation IS NOT NULL THEN
    PERFORM clinical.f012_f011_generation_v1('f011_content_status', 'deployment', observed_generation);
  END IF;
  result := clinical.f011_record_mutation_effect_v1(
    idem_id,actor,'signClinicalContentRelease','clinical.content_release',p_release_id,
    release_row.workflow_version + 1,200::smallint,p_input->>'responseLanguage',
    (p_input->>'responseRequestId')::uuid
  );
  event_id := (result->>'auditEventId')::uuid;
  event_time := (result->>'auditEventOccurredAt')::timestamptz;
  UPDATE clinical.content_releases
  SET workflow_version = workflow_version + 1
  WHERE id = p_release_id AND workflow_version = release_row.workflow_version
    AND status = 'draft';
  IF NOT FOUND THEN RAISE EXCEPTION 'release workflow compare-and-swap failed' USING ERRCODE = '40001'; END IF;
  INSERT INTO audit.signature_evidence(
    resource_type,resource_id,resource_version,signer_person_id,signer_role,decision,
    artifact_digest,signed_at,audit_event_id,audit_event_occurred_at
  ) VALUES (
    'clinical.content_release',p_release_id,release_row.artifact_version,actor,capacity_value,
    decision_value,release_row.artifact_digest,signing_time,event_id,event_time
  ) RETURNING id INTO signature_id;
  INSERT INTO clinical.content_signature_bindings(
    signature_evidence_id,binding_id,binding_contract_id,evidence_ref,producer_id,verified_at,
    source_identity,source_evidence_identity,source_evidence_version,source_evidence_sha256,
    credential_id,credential_version,credential_profession,credential_status,credential_expires_on,
    credential_issuer,credential_evidence_object_id,credential_reviewed_by,credential_reviewed_at,
    designation_id,designation_version,designation_evidence_ref,designation_by,designation_status,
    designation_valid_from,designation_valid_until,designation_source_identity,
    designation_source_evidence_identity,designation_source_evidence_version,
    designation_source_evidence_sha256,designation_evidence_producer_id,designation_evidence_verified_at,
    signing_authority_id,signing_authority_version,authority_action,authority_content_type,
    authority_governed_content_key,authority_effective_scope_key,authority_facility_id,authority_issued_by,
    authority_evidence_ref,authority_status,authority_valid_from,authority_valid_until,
    authority_source_identity,authority_source_evidence_identity,authority_source_evidence_version,
    authority_source_evidence_sha256,authority_evidence_producer_id,authority_evidence_verified_at
  ) VALUES (
    signature_id,binding_id,'SHIFAA-F011-VERIFIED-EVIDENCE-BINDING/1',(signing->>'evidenceRef')::uuid,
    'f011.signing_port',(signing->>'verifiedAt')::timestamptz,
    signing->>'sourceIdentity',signing->>'sourceEvidenceIdentity',
    NULLIF(signing->>'sourceEvidenceVersion',''),source_hash,
    credential_row.id,credential_row.version,credential_row.profession,credential_row.status,
    credential_row.expires_on,credential_row.issuer,credential_row.evidence_object_id,
    credential_row.reviewed_by_person_id,credential_row.reviewed_at,
    designation_row.id,designation_row.version,designation_row.evidence_ref,designation_row.designated_by,
    designation_row.status,designation_row.valid_from,designation_row.valid_until,
    designation_row.source_identity,designation_row.source_evidence_identity,
    designation_row.source_evidence_version,designation_hash,designation_row.evidence_producer_id,
    designation_row.evidence_verified_at,
    authority_row.id,authority_row.version,authority_row.action,authority_row.content_type,
    authority_row.governed_content_key,authority_row.effective_scope_key,authority_row.facility_id,
    authority_row.issued_by,authority_row.evidence_ref,authority_row.status,
    authority_row.valid_from,authority_row.valid_until,authority_row.source_identity,
    authority_row.source_evidence_identity,authority_row.source_evidence_version,
    authority_hash,authority_row.evidence_producer_id,authority_row.evidence_verified_at
  );
  -- Private producer metadata uses the persisted signature identity and the
  -- same locked basis. The application serializes the existing generated DTO.
  RETURN result || pg_catalog.jsonb_build_object('response',pg_catalog.jsonb_build_object(
    'releaseId',p_release_id,'workflowVersion',release_row.workflow_version + 1,
    'signature',pg_catalog.jsonb_build_object(
      'signatureId',signature_id,'capacity',capacity_value,'decision',decision_value,
      'artifactVersion',release_row.artifact_version,
      'artifactDigest',pg_catalog.encode(release_row.artifact_digest,'hex'),
      'signerPersonId',actor,'signedAt',signing_time,'evidenceRef',signing->>'evidenceRef'
    )));
END
$function$;

CREATE OR REPLACE FUNCTION clinical.publish_clinical_content_release_api_v1(
  p_release_id uuid,p_expected_workflow_version integer,p_input jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  actor uuid;
  idem_id uuid;
  idem_new boolean;
  idem_response jsonb;
  release_row clinical.content_releases%ROWTYPE;
  predecessor_row clinical.content_releases%ROWTYPE;
  series_row clinical.content_series%ROWTYPE;
  target_series_id uuid;
  publication_time timestamptz;
  result jsonb;
  observed_generation bigint;
BEGIN
  PERFORM clinical.f011_assert_exact_keys_v1(
    p_input,ARRAY['responseLanguage','responseRequestId','artifactVersion','artifactDigest','confirmPublication']::text[]
  );
  actor := clinical.f011_assert_response_context_v1(
    'publishClinicalContentRelease',p_input->>'responseLanguage',
    (p_input->>'responseRequestId')::uuid,2
  );
  SELECT record_id,is_new,response_body INTO idem_id,idem_new,idem_response
  FROM clinical.begin_mutation_v1('POST','/v1/admin/clinical-content/releases/{releaseId}/publish');
  IF NOT idem_new THEN
    PERFORM clinical.f011_lock_medical_reviewer_v1(actor);
    RETURN clinical.f011_receipt_replay_metadata_v1((idem_response->>'featureReceiptId')::uuid);
  END IF;
  -- The existing claim settles any prior transaction; absent producer input
  -- must roll back its new claim without a domain effect. Never infer absence
  -- from a generic validation, runtime, authorization, or connection failure.
  IF idem_new AND (p_input->>'artifactVersion' IS NULL OR p_input->>'artifactDigest' IS NULL OR p_input->>'confirmPublication' IS NULL) THEN
    RAISE EXCEPTION 'F011_FRESH_PREPARATION_REQUIRED' USING ERRCODE='22023';
  END IF;
  observed_generation := clinical.f012_f011_generation_v1('f011_content_status', 'deployment', NULL);

  SELECT series.* INTO STRICT series_row
  FROM clinical.content_releases release
  JOIN clinical.content_series series ON series.id=release.series_id
  WHERE release.id=p_release_id;
  target_series_id := series_row.id;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(series_row.content_type || pg_catalog.chr(31)
      || series_row.governed_content_key || pg_catalog.chr(31) || series_row.effective_scope_key,0)
  );
  SELECT * INTO STRICT series_row FROM clinical.content_series series
  WHERE series.id=target_series_id FOR UPDATE;
  PERFORM release.id FROM clinical.content_releases release
  WHERE release.series_id = target_series_id
  ORDER BY release.id FOR UPDATE;
  SELECT * INTO STRICT release_row FROM clinical.content_releases release
  WHERE release.id = p_release_id AND release.series_id = target_series_id;
  IF p_input->>'confirmPublication' IS DISTINCT FROM 'true'
     OR (p_input->>'artifactVersion')::integer IS DISTINCT FROM release_row.artifact_version
     OR p_input->>'artifactDigest' IS DISTINCT FROM pg_catalog.encode(release_row.artifact_digest,'hex')
     OR release_row.workflow_version <> p_expected_workflow_version
     OR release_row.status <> 'draft'
     OR actor = release_row.created_by_person_id THEN
    RAISE EXCEPTION 'release is stale, ineligible, or not independently publishable' USING ERRCODE = '42501';
  END IF;
  IF NOT clinical.f011_lock_publication_current_basis_v1(
       p_release_id,target_series_id,release_row.artifact_version,release_row.artifact_digest,
       actor,release_row.created_by_person_id
     ) OR NOT clinical.f011_release_current_eligibility_v1(p_release_id) THEN
    RAISE EXCEPTION 'release is stale, ineligible, or not independently publishable' USING ERRCODE = '42501';
  END IF;

  publication_time := pg_catalog.clock_timestamp();
  IF release_row.is_initial THEN
    IF release_row.supersedes_release_id IS NOT NULL OR EXISTS (
      SELECT 1 FROM clinical.content_releases previous
      WHERE previous.series_id = target_series_id AND previous.id <> p_release_id
        AND previous.status = 'published'
    ) THEN
      RAISE EXCEPTION 'initial release is not the first published lineage' USING ERRCODE = '23514';
    END IF;
  ELSE
    SELECT * INTO STRICT predecessor_row FROM clinical.content_releases previous
    WHERE previous.id = release_row.supersedes_release_id
      AND previous.series_id = target_series_id AND previous.status = 'published'
    FOR SHARE;
    IF predecessor_row.effective_at > publication_time
       OR predecessor_row.id IS DISTINCT FROM (
         SELECT current_release.id
         FROM clinical.content_releases current_release
         WHERE current_release.series_id = target_series_id
           AND current_release.status = 'published'
           AND current_release.effective_at <= publication_time
           AND NOT EXISTS (
             SELECT 1 FROM clinical.content_releases successor
             WHERE successor.supersedes_release_id = current_release.id
               AND successor.status = 'published'
               AND successor.effective_at <= publication_time
           )
         ORDER BY current_release.effective_at DESC,current_release.artifact_version DESC,current_release.id DESC
         LIMIT 1
       ) THEN
      RAISE EXCEPTION 'successor does not replace the currently applicable release' USING ERRCODE = '23514';
    END IF;
  END IF;
  UPDATE clinical.content_releases
  SET workflow_version = workflow_version + 1,
      status = 'published',
      published_by_person_id = actor,
      published_at = publication_time
  WHERE id = p_release_id AND workflow_version = p_expected_workflow_version AND status = 'draft';
  IF NOT FOUND THEN RAISE EXCEPTION 'release publication compare-and-swap failed' USING ERRCODE = '40001'; END IF;
  IF observed_generation IS NOT NULL THEN
    PERFORM clinical.f012_f011_generation_v1('f011_content_status', 'deployment', observed_generation);
  END IF;
  result := clinical.f011_record_mutation_effect_v1(
    idem_id,actor,'publishClinicalContentRelease','clinical.content_release',p_release_id,
    release_row.workflow_version + 1,200::smallint,p_input->>'responseLanguage',
    (p_input->>'responseRequestId')::uuid
  );
  RETURN result;
END
$function$;

-- The existing restricted F011 offline provider must retain the same rank-zero
-- lock before its original case, credential, series or release locks.
CREATE FUNCTION platform.f012_retain_f011_offline_writer_v1(
  p_deployment uuid, p_epoch uuid
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $fn$
BEGIN
  IF session_user NOT IN ('shifaa_owner', 'supabase_admin')
    OR pg_catalog.current_setting('transaction_isolation') <> 'read committed'
    OR platform.f012_holds_admission_v1(p_deployment, p_epoch, false)
  THEN
    RAISE EXCEPTION 'F012 offline source admission denied' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM platform.f012_source_admission
    WHERE deployment_id = p_deployment AND admission_epoch = p_epoch FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'F012 offline source admission denied' USING ERRCODE = '42501';
  END IF;
  PERFORM platform.f012_require_retained_admission_v1(p_deployment, p_epoch, true);
  PERFORM 1 FROM clinical.safety_source_generations
    WHERE deployment_id = p_deployment AND admission_epoch = p_epoch
      AND producer_key = 'f011_content_status' AND scope_key = 'deployment'
      AND contract_version = '1'
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'F012 offline source generation unavailable' USING ERRCODE = '42501';
  END IF;
END
$fn$;

-- Only an actual governance mutation advances the generation. Existing
-- permissions and F011 guards still apply to each mutation.
CREATE FUNCTION clinical.f012_f011_governance_changed_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $fn$
DECLARE
  deployment uuid;
  epoch uuid;
  advance_xid xid8;
BEGIN
  SELECT deployment_id, admission_epoch INTO deployment, epoch
    FROM platform.f012_source_admission;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF session_user NOT IN ('shifaa_owner', 'supabase_admin') THEN
    RAISE EXCEPTION 'F012 offline source admission denied' USING ERRCODE = '42501';
  END IF;
  PERFORM platform.f012_require_retained_admission_v1(deployment, epoch, true);
  advance_xid := pg_catalog.pg_current_xact_id();
  UPDATE clinical.safety_source_generations
    SET generation = generation + 1, last_advance_xid = advance_xid
    WHERE deployment_id = deployment AND admission_epoch = epoch
      AND producer_key = 'f011_content_status' AND scope_key = 'deployment'
      AND contract_version = '1' AND last_advance_xid IS DISTINCT FROM advance_xid;
  IF NOT FOUND AND NOT EXISTS (
    SELECT FROM clinical.safety_source_generations
    WHERE deployment_id = deployment AND admission_epoch = epoch
      AND producer_key = 'f011_content_status' AND scope_key = 'deployment'
      AND contract_version = '1' AND last_advance_xid = advance_xid
  ) THEN
    RAISE EXCEPTION 'F012 offline source generation unavailable' USING ERRCODE = '42501';
  END IF;
  RETURN NULL;
END
$fn$;

REVOKE ALL ON FUNCTION platform.f012_retain_f011_offline_writer_v1(uuid, uuid),
  clinical.f012_f011_governance_changed_v1() FROM PUBLIC;
GRANT CREATE ON SCHEMA platform, clinical TO shifaa_f012_fence_executor;
ALTER FUNCTION platform.f012_retain_f011_offline_writer_v1(uuid, uuid)
  OWNER TO shifaa_f012_fence_executor;
ALTER FUNCTION clinical.f012_f011_governance_changed_v1()
  OWNER TO shifaa_f012_fence_executor;
REVOKE CREATE ON SCHEMA platform, clinical FROM shifaa_f012_fence_executor;

DO $offline$
DECLARE
  executor name;
  relation name;
BEGIN
  FOR executor IN SELECT rolname FROM pg_catalog.pg_roles
    WHERE rolname IN ('shifaa_owner', 'supabase_admin')
  LOOP
    EXECUTE pg_catalog.format(
      'GRANT EXECUTE ON FUNCTION platform.f012_retain_f011_offline_writer_v1(uuid, uuid) TO %I',
      executor
    );
  END LOOP;
  FOREACH relation IN ARRAY ARRAY[
    'content_reviewer_designations', 'content_governance_authorities',
    'content_admissibility_evidence', 'content_artifact_admissibility_bindings'
  ]::name[]
  LOOP
    EXECUTE pg_catalog.format(
      'CREATE TRIGGER f012_f011_governance_changed
         AFTER INSERT OR UPDATE OR DELETE ON clinical.%I
         FOR EACH ROW EXECUTE FUNCTION clinical.f012_f011_governance_changed_v1()',
      relation
    );
  END LOOP;
END
$offline$;

COMMIT;
