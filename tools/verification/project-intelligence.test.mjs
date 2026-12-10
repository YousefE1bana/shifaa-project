import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildProjectStatus,
  readTaskLedger,
  renderFeatureStatus,
  renderProjectStatus,
} from '../project-intelligence.mjs';

const revision = 'a'.repeat(40);
const integrated = 'b'.repeat(40);
const at = '2026-12-10T20:00:00Z';
const directory = 'specs/012-fixture';
const ledger = directory + '/tasks.md';
const receipt = directory + '/evidence/one.json';
const issue = {
  number: 532,
  state: 'OPEN',
  title: '[012-fixture] T001: authored',
  assignees: [{ login: 'fixture' }],
};
const prefix = 'docs/governance/';
const docs = {
  [prefix + 'repository-modernization-v1/feature-status-map.json']: JSON.stringify({
    observedCommit: integrated,
    features: [
      {
        feature: 'F012',
        featureDirectory: directory,
        acceptanceDimension: 'Independent assurance open',
      },
    ],
  }),
  [prefix + 'SHIFAA-Remaining-Specs-Roadmap.md']: Array.from({ length: 26 }, (_, i) => {
    const id = String(i + 1).padStart(3, '0');
    return (
      '| ' +
      id +
      ' | Fixture ' +
      id +
      ' | Phase | Requirement | ' +
      (i ? String(i).padStart(3, '0') : 'None') +
      ' | ' +
      (i === 25 ? 'None' : String(i + 2).padStart(3, '0')) +
      ' |'
    );
  }).join('\n'),
  [ledger]: [
    '- [x] T001 [FR-SAFE-001] Test the prerequisite — \x60tools/fixture.test.mjs\x60',
    '  - Depends on: none',
    '  - Acceptance evidence: [receipt](evidence/one.json)',
    '- [ ] T002 [FR-SAFE-002] Ready in the ledger',
    '  - Depends on: T001',
    '- [ ] T003 [FR-SAFE-003] Waiting',
    '  - Depends on: T002',
  ].join('\n'),
  [receipt]: JSON.stringify({ task: 'T001', issue: 532, status: 'UNEXECUTED', pullRequest: 700 }),
  'shifaa-prd.md': '| OPEN-UX-001 | fixture |\n',
  'tools/fixture.test.mjs': '',
};
const github = {
  revision,
  observedAt: '2026-12-10T19:55:00Z',
  complete: true,
  issues: [issue],
  pullRequests: [{ number: 700, state: 'MERGED', mergeCommit: { oid: integrated } }],
};
function build({ snapshot = github, documents = docs, ancestor = () => true } = {}) {
  return buildProjectStatus({
    revision,
    at,
    github: snapshot,
    paths: Object.keys(documents),
    read: (path) => documents[path],
    ancestor,
    verifiedMain: true,
  });
}

test('keeps feature, task, test execution, merge and acceptance evidence distinct', () => {
  const result = build();
  const feature = result.features[11];
  assert.equal(result.features.length, 26);
  assert.equal(result.features[12].authored, null);
  assert.equal(feature.checked, 1);
  const [first] = feature.tasks;
  assert.deepEqual(first.states, ['TASK_AUTHORED', 'UNEXECUTED', 'INTEGRATED']);
  assert.ok(first.conflicts.includes('OPEN_ISSUE_WITH_COMPLETION_SIGNAL'));
  assert.ok(first.edges.some(({ type }) => type === 'test'));
  assert.deepEqual(feature.nextDependencyEligible, [{ id: 'T002', issue: null }]);
  assert.match(renderProjectStatus(result), /F012\/T001 #532/);
  assert.match(renderFeatureStatus(result, 'F012'), /Dependency-eligible: T002/);
  assert.throws(() => renderFeatureStatus(result, 'F027'), /Unknown feature ID/);
  assert.deepEqual(build(), result);
});

test('does not infer live state from old or mismatched GitHub observations', () => {
  for (const stale of [{ revision: integrated }, { observedAt: '2026-12-08T20:00:00Z' }]) {
    const result = build({ snapshot: { ...github, ...stale } });
    assert.equal(result.github.quality, 'STALE_OR_WRONG_REVISION');
    assert.equal(result.features[11].tasks[0].issue, null);
    assert.ok(!result.features[11].tasks[0].states.includes('INTEGRATED'));
  }
  assert.equal(
    build({ snapshot: { ...github, pullRequests: undefined } }).github.quality,
    'PARTIAL',
  );
});

test('surfaces ambiguous namespaces, mismatched receipt and absent evidence', () => {
  const ambiguous = build({
    snapshot: { ...github, issues: [issue, { ...issue, number: 533 }] },
    documents: { ...docs, [ledger]: docs[ledger] + '\n- [x] T001 duplicate historical ID\n' },
  }).features[11];
  assert.equal(ambiguous.tasks[0].issue, null);
  assert.ok(ambiguous.tasks[0].conflicts.includes('AMBIGUOUS_ISSUE_MAPPING'));
  assert.ok(ambiguous.tasks[0].conflicts.includes('AMBIGUOUS_LEDGER_TASK_ID'));
  assert.ok(ambiguous.tasks[3].conflicts.includes('CHECKED_WITHOUT_RESOLVED_TASK_EVIDENCE'));
  assert.deepEqual(ambiguous.nextDependencyEligible, []);
  const incorrect = build({ documents: { ...docs, [receipt]: '{"task":"T001","issue":999}' } });
  assert.ok(incorrect.features[11].tasks[0].conflicts.includes('RECEIPT_ISSUE_MISMATCH'));
  assert.ok(
    build({ ancestor: () => false }).features[11].tasks[0].conflicts.includes(
      'MERGE_NOT_VERIFIED_AT_REVISION',
    ),
  );
  assert.equal(readTaskLedger('- [ ] T001 no dependency declaration')[0].dependencies, null);
});
