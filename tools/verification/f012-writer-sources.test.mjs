import assert from 'node:assert/strict';
import test from 'node:test';
import { compareWriterAnchor, verifyWriterSources } from '../verify-feature-012-writer-sources.mjs';

const path = 'fixtures/writer.sql';
const anchor = { path, line: 2, gitBlob: 'original', anchor: 'write_fixture' };
const historical = new Map([[path, 'original']]);
const readBlob = () => Buffer.from('-- synthetic writer\nCREATE FUNCTION write_fixture();\n');

test('a changed or removed writer source needs current review even when historical attribution passes', () => {
  for (const [blob, expected] of [
    ['original', 'UNCHANGED'],
    ['changed', 'CHANGED_REVIEW_REQUIRED'],
    [undefined, 'MISSING'],
  ]) {
    const current = blob ? new Map([[path, blob]]) : new Map();
    assert.equal(compareWriterAnchor(anchor, historical, current, readBlob).sourceStatus, expected);
  }
});

test('the current tree cannot substitute for a mismatched historical writer blob or locator', () => {
  assert.throws(
    () => compareWriterAnchor(anchor, new Map([[path, 'changed']]), historical, readBlob),
    /Historical writer blob drift/,
  );
  assert.throws(
    () => compareWriterAnchor({ ...anchor, line: 1 }, historical, historical, readBlob),
    /Historical writer locator drift/,
  );
});

test('the integrated writer inventory retains historical source bindings without claiming participation', () => {
  const result = verifyWriterSources(new URL('../..', import.meta.url));
  assert.equal(result.status, 'PASS_HISTORICAL_SOURCE_BINDINGS');
  assert.equal(result.installedBehavior, 'UNEXECUTED');
  assert.equal(result.participation, 'UNVERIFIED');
  assert.equal(result.writers.length, 13);
  assert.equal(result.writers.flatMap((writer) => writer.anchors).length, 48);
});
