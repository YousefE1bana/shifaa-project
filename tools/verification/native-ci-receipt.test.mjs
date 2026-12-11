import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeCiReceipt } from './native-ci-receipt.mjs';

test('records exact execution identity and omits raw diagnostics', async () => {
  const rows = [];
  let tick = 0;
  const receipt = nativeCiReceipt(
    { eventName: 'push', revision: 'a'.repeat(40) },
    {
      emit: (row) => rows.push(row),
      now: () => (tick += 7),
    },
  );
  const failed = Object.assign(new Error('private diagnostic'), { status: 3 });
  await assert.rejects(
    receipt.observe('dependency_installation', () => {
      throw failed;
    }),
    failed,
  );
  await receipt.observe('case_execution', () => ({ status: 2 }), {
    exitCode: ({ status }) => status,
  });
  await receipt.observe('evidence_validation', () => 3, {
    counts: (passed) => ({ passed, executed: passed, failed: 0, skipped: 0 }),
  });
  receipt.finish();
  assert.deepEqual(
    rows.slice(0, 3).map(({ outcome, exitCode, durationMs }) => [outcome, exitCode, durationMs]),
    [
      ['FAIL', 3, 7],
      ['FAIL', 2, 7],
      ['PASS', 0, 7],
    ],
  );
  assert.equal(rows[0].revision, 'a'.repeat(40));
  assert.equal(rows[0].reasonCode, 'NATIVE_DEPENDENCY_INSTALL_FAILED');
  assert.equal(rows[2].counts.passed, 3);
  assert.equal(rows.find(({ stage }) => stage === 'teardown').outcome, 'UNOBSERVED');
  assert.equal(rows.find(({ stage }) => stage === 'port_availability').exitCode, null);
  assert.doesNotMatch(JSON.stringify(rows), /private diagnostic/);
});
