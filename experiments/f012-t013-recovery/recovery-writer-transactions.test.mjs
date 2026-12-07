import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { retainSourceWriter } from '../../services/api/src/adapters/postgres/feature-012-source-fence.ts';
import { AuthorityWriterTransactions } from './authority-writer-transactions.ts';

const admission = Object.freeze({
  deploymentId: '00000000-0000-4000-8000-000000000013',
  admissionEpoch: '00000000-0000-4000-8000-000000000009',
});

function fixture({ lockError } = {}) {
  const trace = [];
  const committed = [];
  const beginFresh = async (work) => {
    const pending = [];
    const sql = async (parts, ...values) => {
      assert.match(parts.join(' '), /platform\.f012_lock_admission_v1/);
      assert.deepEqual(values, [admission.deploymentId, admission.admissionEpoch, true]);
      trace.push('exclusive admission');
      if (lockError) throw lockError;
    };
    sql.effect = (name) => {
      trace.push(name);
      pending.push(name);
    };
    trace.push('begin');
    try {
      const value = await work(sql);
      committed.push(...pending);
      trace.push('commit');
      return value;
    } catch (error) {
      trace.push('rollback');
      throw error;
    }
  };
  const writes = new AuthorityWriterTransactions(beginFresh, (sql) =>
    retainSourceWriter(sql, admission),
  );
  return { writes, trace, committed };
}

test('staging completes before the existing native preparation can begin', async () => {
  const { writes, trace, committed } = fixture();
  await writes.run(async (sql) => {
    writes.requireRetained(sql);
    sql.effect('stage restriction');
  });
  trace.push('native preparation');
  assert.deepEqual(trace, [
    'begin',
    'exclusive admission',
    'stage restriction',
    'commit',
    'native preparation',
  ]);
  assert.deepEqual(committed, ['stage restriction']);
});

test('prepared completion acquires rank zero before idempotency and commits once', async () => {
  const { writes, trace, committed } = fixture();
  trace.push('native preparation checkpoint');
  const result = await writes.run(async (sql) => {
    sql.effect('original receipt lock');
    writes.requireRetained(sql);
    sql.effect('finalize case');
    sql.effect('audit and outbox');
    sql.effect('complete original receipt');
    return 'original response';
  });
  assert.equal(result, 'original response');
  assert.deepEqual(trace, [
    'native preparation checkpoint',
    'begin',
    'exclusive admission',
    'original receipt lock',
    'finalize case',
    'audit and outbox',
    'complete original receipt',
    'commit',
  ]);
  assert.deepEqual(committed, trace.slice(3, -1));
});

test('failure before admission invokes no recovery writer', async () => {
  const denied = new Error('admission denied');
  const { writes, trace, committed } = fixture({ lockError: denied });
  await assert.rejects(
    writes.run(async () => assert.fail('writer was invoked')),
    (error) => error === denied,
  );
  assert.deepEqual(trace, ['begin', 'exclusive admission', 'rollback']);
  assert.deepEqual(committed, []);
});

test('receipt completion failure aborts the whole local effect and preserves its error', async () => {
  const failure = new Error('receipt failure');
  const { writes, committed, trace } = fixture();
  await assert.rejects(
    writes.run(async (sql) => {
      sql.effect('lock receipt');
      sql.effect('finalize case');
      sql.effect('audit and outbox');
      throw failure;
    }),
    (error) => error === failure,
  );
  assert.deepEqual(trace, [
    'begin',
    'exclusive admission',
    'lock receipt',
    'finalize case',
    'audit and outbox',
    'rollback',
  ]);
  assert.deepEqual(committed, []);
});

test('bound enrollment SQL requires precisely the live retained handle', async () => {
  const { writes, committed } = fixture();
  let released;
  await writes.run(async (sql) => {
    assert.throws(() => writes.requireRetained({}), /retained outer transaction/);
    writes.requireRetained(sql);
    sql.effect('bound enrollment completion');
    released = sql;
  });
  assert.throws(() => writes.requireRetained(released), /retained outer transaction/);
  assert.deepEqual(committed, ['bound enrollment completion']);
});

test('a failed effect also expires the application transaction capability', async () => {
  const { writes } = fixture();
  let released;
  await assert.rejects(
    writes.run(async (sql) => {
      released = sql;
      throw new Error('mock write failure');
    }),
    /mock write failure/,
  );
  assert.throws(() => writes.requireRetained(released), /retained outer transaction/);
});

test('expiry preserves the exact predecessor body after its first guarded statement', () => {
  const predecessor = readFileSync(
    new URL(
      '../../supabase/migrations/20260825000700_identity_continuity_sessions_mfa_recovery.sql',
      import.meta.url,
    ),
    'utf8',
  );
  const candidate = readFileSync(
    new URL('./20261112001202_f012_writer_participation.sql', import.meta.url),
    'utf8',
  );
  const signature =
    'CREATE OR REPLACE FUNCTION platform.purge_expired_continuity_decoys(p_now timestamptz)';
  const block = (text) =>
    text.slice(text.indexOf(signature)).split('\n$$;')[0].replaceAll('\r', '');
  const fence = '  PERFORM platform.f012_lock_recovery_expiry_v1();\n';
  assert.match(
    block(candidate),
    /BEGIN\n  PERFORM platform\.f012_lock_recovery_expiry_v1\(\);\n  UPDATE/,
  );
  assert.equal(block(candidate).replace(fence, ''), block(predecessor));
});

test('worker SQL keeps the existing operation and does not advance producer generations', () => {
  const candidate = readFileSync(
    new URL('./20261112001202_f012_writer_participation.sql', import.meta.url),
    'utf8',
  );
  assert.match(candidate, /session_user <> 'shifaa_worker'/);
  assert.match(candidate, /admission\.admission_epoch = epoch\s*FOR UPDATE/);
  assert.match(candidate, /f012_require_retained_admission_v1\(deployment, epoch, true\)/);
  assert.match(
    candidate,
    /FROM PUBLIC, shifaa_api, shifaa_worker, anon, authenticated, service_role/,
  );
  assert.match(
    candidate,
    /GRANT EXECUTE ON FUNCTION platform\.f012_lock_recovery_expiry_v1\(\) TO supabase_admin;/,
  );
  assert.doesNotMatch(
    candidate,
    /f012_(?:read|advance)_generation_v1|GRANT\s+(?:UPDATE|SELECT|INSERT|DELETE)/i,
  );
});

test('the proposed composition applies to the preserved adapter sources without changing them', () => {
  const directory = fileURLToPath(new URL('../../', import.meta.url));
  execFileSync(
    'git',
    [
      '-c',
      'core.longpaths=true',
      'apply',
      '--check',
      'experiments/f012-t013-recovery/core-api-writer-composition.patch',
    ],
    { cwd: directory },
  );
});

test('registration requires an existing exclusive fence before the unchanged identity writes', () => {
  const previous = readFileSync(
    new URL(
      '../../supabase/migrations/20260811000100_identity_onboarding_baseline.sql',
      import.meta.url,
    ),
    'utf8',
  );
  const candidate = readFileSync(
    new URL('./onboarding-participation.sql', import.meta.url),
    'utf8',
  );
  const start = 'CREATE OR REPLACE FUNCTION platform.register_identity_onboarding(';
  const block = (text) => text.slice(text.indexOf(start)).split('\n$$;')[0].replaceAll('\r', '');
  const guard = '  PERFORM platform.f012_require_online_writer_admission_v1();\n';
  assert.match(
    block(candidate),
    /BEGIN\n  PERFORM platform\.f012_require_online_writer_admission_v1\(\);\n  INSERT INTO identity\.people/,
  );
  const generationProvision = `
  INSERT INTO clinical.safety_source_generations
    (deployment_id, admission_epoch, producer_key, scope_key, contract_version, generation)
  SELECT d.deployment_id, d.admission_epoch, 'f011_allergy', v_patient_id::text, '1', 1
  FROM platform.f012_source_admission AS d
  ON CONFLICT (deployment_id, admission_epoch, producer_key, scope_key, contract_version)
  DO NOTHING;
`;
  assert.equal(block(candidate).replace(guard, '').replace(generationProvision, ''), block(previous));
  assert.match(candidate, /session_user <> 'shifaa_api'/);
  assert.match(candidate, /f012_require_retained_admission_v1\(deployment, epoch, true\)/);
  assert.doesNotMatch(candidate, /FOR UPDATE|f012_(?:read|advance)_generation_v1/);
});

test('prepared writer composition covers the three enrolled Core API routes', () => {
  const patch = readFileSync(
    new URL('./core-api-writer-composition.patch', import.meta.url),
    'utf8',
  );
  const routes = patch.match(/^\+\s+'(\/v1\/[^']+)',?$/gm);
  assert.deepEqual(routes, [
    "+  '/v1/auth/recovery/:caseId/complete',",
    "+  '/v1/auth/register',",
    "+  '/v1/auth/mfa/enroll/verify',",
  ]);
  assert.match(patch, /scope\.method === 'POST' && GUARDED_PREPARED_ROUTES\.has\(scope\.routeTemplate\)/);
  assert.match(patch, /withAuthorityWriterTransaction\(commit\)/);
  assert.match(patch, /this\.scope\.getStore\(\).*must start at rank zero/);
});
