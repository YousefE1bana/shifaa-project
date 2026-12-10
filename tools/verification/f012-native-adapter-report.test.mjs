import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeHostedNativeAdapter } from '../verify-feature-012-native-adapter-report.mjs';

const revision = 'a'.repeat(40);
const pullRequestHead = 'b'.repeat(40);
const prContext = {
  revision,
  eventName: 'pull_request',
  eventRevision: revision,
  eventRef: 'refs/pull/42/merge',
  eventPayload: { number: 42, pull_request: { head: { sha: pullRequestHead } } },
  mergeHead: pullRequestHead,
};
const scenarios = ['subject', 'workforce', 'active recovery'];

function fixture(statuses, { success = true, suiteStatus = 'passed' } = {}) {
  return {
    success,
    testResults: [
      {
        name: '/fixture/services/api/test/feature-012-native-authority.integration.test.ts',
        status: suiteStatus,
        assertionResults: [
          ...Array.from({ length: 7 }, (_, index) => ({
            ancestorTitles: ['F012 ordinary adapter'],
            title: 'ordinary case ' + index,
            status: 'passed',
          })),
          ...statuses.map((status, index) => ({
            ancestorTitles: ['F012 installed transaction adapter'],
            title:
              'applies the installed ' +
              scenarios[index] +
              ' guard on the active repository transaction',
            status,
          })),
        ],
      },
    ],
  };
}

function summary(report, exitCode = 0) {
  return summarizeHostedNativeAdapter(report, { ...prContext, exitCode });
}

test('records exact checkout, PR head and passed hosted cases', () => {
  const result = summary(fixture(['passed', 'passed', 'passed']));
  assert.equal(result.profile, 'f012-hosted-native-adapter');
  assert.equal(result.revision, revision);
  assert.equal(result.pullRequestHead, pullRequestHead);
  assert.equal(result.status, 'PASS');
  assert.deepEqual(result.adapterCounts, {
    executed: 10,
    passed: 10,
    failed: 0,
    skipped: 0,
    incomplete: 0,
  });
  assert.deepEqual(result.hostedCounts, {
    executed: 3,
    passed: 3,
    failed: 0,
    skipped: 0,
    incomplete: 0,
  });
});

test('an ordinary green report with seven passes and three skips fails the requested hosted profile', () => {
  const result = summary(fixture(['skipped', 'skipped', 'skipped']));
  assert.equal(result.status, 'FAIL');
  assert.deepEqual(result.adapterCounts, {
    executed: 7,
    passed: 7,
    failed: 0,
    skipped: 3,
    incomplete: 0,
  });
  assert.deepEqual(result.hostedCounts, {
    executed: 0,
    passed: 0,
    failed: 0,
    skipped: 3,
    incomplete: 0,
  });
});

test('reports a mixed pass, failure and skip without losing the nonzero exit', () => {
  const result = summary(
    fixture(['passed', 'failed', 'skipped'], { success: false, suiteStatus: 'failed' }),
    1,
  );
  assert.equal(result.status, 'FAIL');
  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.hostedCounts, {
    executed: 2,
    passed: 1,
    failed: 1,
    skipped: 1,
    incomplete: 0,
  });
});

test('fails even if Vitest exits zero after one unexpected skip or incomplete case', () => {
  for (const unexecuted of ['skipped', 'todo', 'pending']) {
    const result = summary(fixture(['passed', 'passed', unexecuted]));
    assert.equal(result.status, 'FAIL');
    assert.equal(
      result.requiredCases[2].status,
      unexecuted === 'skipped' ? 'skipped' : 'incomplete',
    );
  }
});

test('rejects missing, duplicate or substituted mandatory case identities', () => {
  assert.equal(summary(fixture(['passed', 'passed'])).requiredCases[2].status, 'unreported');
  const report = fixture(['passed', 'passed', 'passed']);
  const rows = report.testResults[0].assertionResults;
  rows[9].title = 'substituted scenario';
  assert.equal(summary(report).status, 'FAIL');
  rows[9] = { ...rows[8] };
  const result = summary(report);
  assert.equal(result.status, 'FAIL');
  assert.equal(result.requiredCases[1].status, 'duplicate');
  assert.equal(result.requiredCases[2].status, 'unreported');
});

test('fails closed when the report is absent, belongs to another file or the runner fails', () => {
  assert.equal(summary(undefined, null).status, 'FAIL');
  assert.equal(summary({ success: true, testResults: null }).status, 'FAIL');
  const report = fixture(['passed', 'passed', 'passed']);
  assert.equal(summary(report, 2).status, 'FAIL');
  report.testResults[0].name = '/fixture/unrelated.test.ts';
  assert.equal(summary(report).status, 'FAIL');
});

test('keeps missing, unexecuted and skipped cases separate from execution', () => {
  const result = summary(fixture(['skipped', 'todo']));
  assert.deepEqual(result.requiredCaseCounts, {
    PASS: 0,
    FAIL: 0,
    SKIPPED: 1,
    UNEXECUTED: 1,
    MISSING: 1,
  });
  assert.equal(result.hostedCounts.executed, 0);
});

test('fails closed on malformed rows and duplicated ordinary execution records', () => {
  const malformed = fixture(['passed', 'passed', 'passed']);
  malformed.testResults[0].assertionResults[0] = { status: 'passed' };
  const duplicate = fixture(['passed', 'passed', 'passed']);
  const rows = duplicate.testResults[0].assertionResults;
  rows[1] = { ...rows[0] };
  for (const report of [malformed, duplicate]) {
    const result = summary(report);
    assert.equal(result.status, 'FAIL');
    assert.ok(result.reportDiagnostics.includes('INVALID_OR_DUPLICATE_CASE_IDENTITY'));
  }
});

test('a floating revision or nested suite with the same display name cannot attest the hosted run', () => {
  const report = fixture(['passed', 'passed', 'passed']);
  assert.equal(
    summarizeHostedNativeAdapter(report, { ...prContext, revision: 'main', exitCode: 0 }).status,
    'FAIL',
  );
  report.testResults[0].assertionResults[9].ancestorTitles.unshift('Other suite');
  assert.equal(summary(report).requiredCases[2].outcome, 'MISSING');
});

test('admits exact push and manually dispatched revisions without a PR identity', () => {
  for (const eventName of ['push', 'workflow_dispatch']) {
    const result = summarizeHostedNativeAdapter(fixture(['passed', 'passed', 'passed']), {
      revision,
      eventName,
      eventRevision: revision,
      eventRef: 'refs/heads/main',
      eventPayload: { ref: 'refs/heads/main', ...(eventName === 'push' && { after: revision }) },
      exitCode: 0,
    });
    assert.equal(result.status, 'PASS', eventName);
    assert.equal(result.pullRequestHead, null);
  }
});

const mainPush = {
  eventName: 'push',
  eventRef: 'refs/heads/main',
  eventPayload: { ref: 'refs/heads/main', after: revision },
  eventRevision: revision,
  revision,
};

test('a manual dispatch on a named ref preserves the exact checked out revision', () => {
  const result = summarizeHostedNativeAdapter(fixture(['passed', 'passed', 'passed']), {
    ...mainPush,
    eventName: 'workflow_dispatch',
    eventRef: 'refs/heads/codex/tooling',
    eventPayload: { ref: 'codex/tooling' },
    exitCode: 0,
  });
  assert.equal(result.status, 'PASS');
  assert.equal(result.eventRevision, revision);
  assert.equal(result.revision, revision);
});

const badBindings = [
  ['unknown event', { ...mainPush, eventName: 'schedule' }, 'UNSUPPORTED_NATIVE_EVENT'],
  ['missing event SHA', { ...mainPush, eventRevision: undefined }, 'INVALID_REVISION_BINDING'],
  ['different checkout', { ...mainPush, revision: pullRequestHead }, 'INVALID_REVISION_BINDING'],
  ['malformed payload', { ...mainPush, eventPayload: [] }, 'INVALID_NATIVE_EVENT_PAYLOAD'],
  ['missing PR head', { ...prContext, eventPayload: { number: 42 } }, 'INVALID_NATIVE_PR_BINDING'],
  ['different PR head', { ...prContext, mergeHead: revision }, 'INVALID_NATIVE_PR_BINDING'],
  [
    'different PR ref',
    { ...prContext, eventRef: 'refs/pull/43/merge' },
    'INVALID_NATIVE_PR_BINDING',
  ],
  [
    'unexpected PR identity on push',
    { ...mainPush, eventPayload: { ...mainPush.eventPayload, pull_request: null } },
    'UNEXPECTED_NATIVE_PR_IDENTITY',
  ],
  [
    'unexpected PR identity on dispatch',
    { ...mainPush, eventName: 'workflow_dispatch', mergeHead: pullRequestHead },
    'UNEXPECTED_NATIVE_PR_IDENTITY',
  ],
  [
    'different push revision',
    { ...mainPush, eventPayload: { ...mainPush.eventPayload, after: pullRequestHead } },
    'INVALID_NATIVE_PUSH_BINDING',
  ],
  [
    'dispatch ref mismatch',
    { ...mainPush, eventName: 'workflow_dispatch', eventPayload: { ref: 'other' } },
    'INVALID_NATIVE_DISPATCH_BINDING',
  ],
];
for (const [name, context, code] of badBindings) {
  test('rejects ' + name, () => {
    const result = summarizeHostedNativeAdapter(fixture(['passed', 'passed', 'passed']), {
      ...context,
      exitCode: 0,
    });
    assert.equal(result.status, 'FAIL');
    assert.deepEqual(result.reportDiagnostics, [code]);
  });
}
