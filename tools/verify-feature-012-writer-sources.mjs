import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { git } from './verification/sandbox.mjs';

const inventoryPath =
  'specs/012-prescription-safety-governed-overrides/evidence/implementation/writer-inventory.json';
const inventoryBlob = '4a011e1026204ccc811f8eb0c47efd229787086e';

const owners = new Map([
  ['F011 allergy insertion and head correction', 'F011 allergy / Core API'],
  ['F011 content candidacy, signature, publication and supersession', 'F011 content / Core API'],
  [
    'F011 governing authority, reviewer designation and admissibility',
    'F011 governed provisioning',
  ],
  ['F010 encounter, participant and appointment lifecycle', 'F010 encounters and F009 scheduling'],
  ['Person/account binding and applicable consent', 'Identity and consent / Core API'],
  ['Family care relationship and purpose permission', 'F004 family / Core API'],
  [
    'Facility, workforce, professional and facility licence, role and evidence eligibility',
    'F003 facility and workforce / Core API',
  ],
  ['F007 local continuity and recovery', 'F007 continuity / Core API and expiry worker'],
  ['Native Auth user/session/factor/recovery', 'Pinned native Auth / F007'],
  ['F012 reviewer roster and designation', 'F012 roster provisioning'],
  ['F012 projection release policy, grant and withdrawal', 'F012 projection / policy and Core API'],
  ['F012 P3 prescribed item statement', 'F012 signing / Core API'],
  ['Restore, fixture loaders and other owner maintenance', 'Approved deployment/restore operator'],
]);

export function compareWriterAnchor(anchor, historical, current, readBlob) {
  const historicalBlob = historical.get(anchor.path);
  assert.ok(historicalBlob, 'Missing historical writer source: ' + anchor.path);
  assert.equal(historicalBlob, anchor.gitBlob, 'Historical writer blob drift: ' + anchor.path);
  const lines = readBlob(historicalBlob).toString('utf8').split('\n');
  assert.ok(
    Number.isInteger(anchor.line) &&
      anchor.line > 0 &&
      typeof anchor.anchor === 'string' &&
      anchor.anchor.length > 0 &&
      lines[anchor.line - 1]?.includes(anchor.anchor),
    'Historical writer locator drift: ' + anchor.path,
  );
  const currentBlob = current.get(anchor.path);
  return {
    path: anchor.path,
    historicalLine: anchor.line,
    historicalBlob,
    currentBlob: currentBlob ?? null,
    sourceStatus:
      currentBlob === historicalBlob
        ? 'UNCHANGED'
        : currentBlob
          ? 'CHANGED_REVIEW_REQUIRED'
          : 'MISSING',
  };
}

function tree(root, revision) {
  return new Map(
    git(root, ['ls-tree', '-rz', revision])
      .toString()
      .split('\0')
      .filter(Boolean)
      .map((entry) => {
        const tab = entry.indexOf('\t');
        return [entry.slice(tab + 1), entry.slice(0, tab).split(' ').at(-1)];
      }),
  );
}

export function verifyWriterSources(root) {
  const revision = git(root, ['rev-parse', 'HEAD']).toString().trim();
  const current = tree(root, revision);
  assert.equal(current.get(inventoryPath), inventoryBlob, 'Unreviewed T012 inventory bytes');
  const sourceCache = new Map();
  const readBlob = (blob) => {
    if (!sourceCache.has(blob)) sourceCache.set(blob, git(root, ['cat-file', 'blob', blob]));
    return sourceCache.get(blob);
  };
  const inventoryBytes = readBlob(inventoryBlob);
  const inventory = JSON.parse(inventoryBytes);
  const historical = tree(root, inventory.revision);
  assert.deepEqual(
    new Set(inventory.writers.map((writer) => writer.scope)),
    new Set(owners.keys()),
  );
  assert.equal(inventory.writers.length, owners.size, 'Duplicate writer scope');

  const writers = inventory.writers.map((writer) => {
    assert.ok(writer.anchors.length > 0, 'Missing writer source anchors');
    return {
      scope: writer.scope,
      owner: owners.get(writer.scope),
      lifecycle: writer.channel,
      historicalAttribution: writer.state,
      responsibility: writer.requiredProof,
      anchors: writer.anchors.map((anchor) =>
        compareWriterAnchor(anchor, historical, current, readBlob),
      ),
      plannedPaths: (writer.absentAtRevision ?? []).map((path) => {
        assert.ok(
          !historical.has(path),
          'Planned path was present in the historical tree: ' + path,
        );
        return {
          path,
          currentBlob: current.get(path) ?? null,
          sourceStatus: current.has(path) ? 'PRESENT_REVIEW_REQUIRED' : 'MISSING',
        };
      }),
    };
  });
  return {
    profile: 'f012-writer-source-accounting',
    revision,
    historicalRevision: inventory.revision,
    inventoryBlob,
    inventorySha256: createHash('sha256').update(inventoryBytes).digest('hex'),
    status: 'PASS_HISTORICAL_SOURCE_BINDINGS',
    installedBehavior: 'UNEXECUTED',
    participation: 'UNVERIFIED',
    caseRequirements: inventory.caseRequirements,
    writers,
  };
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(verifyWriterSources(resolve(import.meta.dirname, '..')), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
