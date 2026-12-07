import assert from 'node:assert/strict';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import {
  buildOnlineWriterSql,
  buildWriterParticipationSql,
  extractRoutine,
} from './build-online-writer-sql.mjs';

test('each selected care writer checks retained admission before predecessor work', () => {
  const sql = buildOnlineWriterSql();
  const names = [
    'create_encounter_api_v1',
    'update_encounter_api_v1',
    'complete_encounter_api_v1',
    'create_referral_api_v1',
    'accept_referral_api_v1',
    'create_appointment_v1',
    'reschedule_appointment_v1',
    'cancel_appointment_v1',
    'check_in_appointment_v1',
    'call_queue_entry_v1',
    'complete_queue_entry_v1',
    'reorder_queue_entry_v1',
    'declare_doctor_absence_v1',
  ];
  assert.equal([...sql.matchAll(/^CREATE OR REPLACE FUNCTION clinical\./gm)].length, 18);
  for (const name of names) {
    const body = extractRoutine(sql, name);
    assert.match(body, /\nBEGIN\n  PERFORM platform\.f012_require_online_writer_admission_v1\(\);/);
    assert.doesNotMatch(body, /f012_f011_generation_v1/);
  }
});

test('F011 fresh writers lock and advance one declared generation in their local effect', () => {
  const sql = buildOnlineWriterSql();
  for (const [name, scope] of [
    ['create_allergy_api_v1', 'f011_allergy'],
    ['verify_allergy_api_v1', 'f011_allergy'],
    ['create_clinical_content_release_api_v1', 'f011_content_status'],
    ['sign_clinical_content_release_api_v1', 'f011_content_status'],
    ['publish_clinical_content_release_api_v1', 'f011_content_status'],
  ]) {
    const routine = extractRoutine(sql, name);
    const lock = routine.indexOf(
      "observed_generation := clinical.f012_f011_generation_v1('" + scope,
    );
    const advance = routine.indexOf("PERFORM clinical.f012_f011_generation_v1('" + scope);
    assert.ok(lock > routine.indexOf('F011_FRESH_PREPARATION_REQUIRED'), name);
    const firstDomainLock = routine.search(/FOR UPDATE|FOR SHARE|pg_advisory_xact_lock/);
    assert.ok(firstDomainLock > lock, name);
    assert.ok(advance > firstDomainLock, name);
    assert.ok(
      advance < routine.indexOf('result := clinical.f011_record_mutation_effect_v1('),
      name,
    );
    assert.equal([...routine.matchAll(/clinical\.f012_f011_generation_v1\(/g)].length, 2, name);
  }
  const verification = extractRoutine(sql, 'verify_allergy_api_v1');
  assert.match(verification, /SELECT candidate\.patient_id INTO generation_patient/);
  assert.match(verification, /head\.patient_id IS DISTINCT FROM generation_patient/);
  assert.match(sql, /f012_read_generation_v1\(deployment, epoch, p_producer, p_scope, '1', true\)/);
  assert.match(
    sql,
    /f012_advance_generation_v1\(deployment, epoch, p_producer, p_scope, '1', p_expected\)/,
  );
  assert.match(
    sql,
    /GRANT EXECUTE ON FUNCTION clinical\.f012_f011_generation_v1\(text, text, bigint\)\s+TO shifaa_f011_executor/,
  );
});

test('a changed pinned predecessor aborts before any candidate SQL is emitted', () => {
  const directory = mkdtempSync(join(tmpdir(), 'shifaa-t013-drift-'));
  const name = join(directory, '20260912000900_clinic_scheduling_appointments_queue.sql');
  try {
    writeFileSync(name, '-- intentionally modified synthetic predecessor\n');
    assert.throws(
      () => buildOnlineWriterSql(pathToFileURL(directory + sep)),
      /T013 predecessor drift/,
    );
  } finally {
    unlinkSync(name);
    rmdirSync(directory);
  }
});

test('migration adoption output composes the worker, authority and producer SQL in one transaction', () => {
  const sql = buildWriterParticipationSql();
  assert.equal([...sql.matchAll(/^BEGIN;$/gm)].length, 1);
  assert.equal([...sql.matchAll(/^COMMIT;$/gm)].length, 1);
  assert.match(sql, /CREATE FUNCTION platform\.f012_lock_recovery_expiry_v1/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION platform\.register_identity_onboarding/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION clinical\.publish_clinical_content_release_api_v1/);
  assert.ok(
    sql.indexOf('CREATE FUNCTION platform.f012_require_online_writer_admission_v1') <
      sql.indexOf('CREATE OR REPLACE FUNCTION clinical.create_encounter_api_v1'),
  );
});
