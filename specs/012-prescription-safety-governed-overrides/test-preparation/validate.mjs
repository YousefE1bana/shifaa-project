import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const feature = new URL('../', import.meta.url);
const read = (reference) => readFileSync(new URL(reference, feature), 'utf8');
const json = (name) => JSON.parse(read('test-preparation/' + name));
const us1 = json('us1.json');
const later = json('later-journeys.json');

function sectionId(heading) {
  return heading
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}_ -]/gu, '')
    .replace(/ /g, '-');
}

function verifyReference(reference) {
  const [path, section] = reference.split('#');
  const source = read(path);
  if (section) {
    const headings = [...source.matchAll(/^#{1,6} +(.+)$/gm)];
    assert(
      headings.some(([, heading]) => sectionId(heading.trim()) === section),
      reference,
    );
  }
  return source;
}

const expectedStates = ['verified-empty', 'missing', 'stale', 'partial', 'unavailable'];
const sourceFamilies = { A: 'allergy', M: 'medication', C: 'content' };
const expectedRows = Object.keys(sourceFamilies).flatMap((family) =>
  expectedStates.map((_, index) => family + index),
);
assert.deepEqual(
  us1.sourceRows.map(({ id }) => id),
  expectedRows,
);
const matrix = verifyReference(us1.sourceMatrix);
for (const row of us1.sourceRows) {
  const [family, index] = row.id;
  const acceptedRow = matrix.split('\n').find((line) => line.startsWith('| ' + row.id + ' '));
  assert(
    acceptedRow?.toLowerCase().includes(row.source + ' / ' + row.state.replaceAll('-', ' ')),
    row.id,
  );
  assert.equal(row.source, sourceFamilies[family], row.id);
  assert.equal(row.state, expectedStates[Number(index)], row.id);
  assert.equal(row.currentReadTier, index === '0' ? 'T1' : 'T0', row.id);
  assert.equal(row.assessment, 'not_fully_checked', row.id);
  assert(row.observation?.trim() && row.recovery?.trim(), row.id);
}

const approval = verifyReference(us1.syntheticBinding.approval);
const bindingEntries = Object.entries(us1.syntheticBinding.sha256);
assert.deepEqual(
  bindingEntries.map(([path]) => path),
  [
    'evidence/implementation/t003-candidate/manifest.json',
    'evidence/implementation/t003-candidate/vectors.json',
    '../../packages/test-kit/src/feature-012.ts',
  ],
);
for (const [reference, expected] of bindingEntries) {
  const actual = createHash('sha256')
    .update(readFileSync(new URL(reference, feature)))
    .digest('hex');
  assert.equal(actual, expected, reference);
  assert(approval.includes(expected), reference);
}

const contract = read('contracts/openapi.yaml');
assert.deepEqual(us1.operations, [
  'createPrescription',
  'getPrescription',
  'updatePrescription',
  'runPrescriptionSafety',
]);
for (const operation of us1.operations) {
  assert(contract.match(new RegExp('^\\s+operationId: ' + operation + '\\s*$', 'm')), operation);
}

assert.deepEqual(us1.clinic.locales, ['ar-EG', 'en-EG']);
assert.deepEqual(
  us1.clinic.viewports.map(({ width, height }) => width + 'x' + height),
  ['360x800', '412x915', '768x1024', '1440x900'],
);
const baseline = JSON.parse(verifyReference(us1.clinic.baseline));
const baselineDigest = createHash('sha256')
  .update(readFileSync(new URL(us1.clinic.baseline, feature)))
  .digest('hex');
assert.equal(baselineDigest, us1.clinic.baselineSha256);
assert(verifyReference(us1.clinic.approval).includes(baselineDigest), us1.clinic.approval);
const authoring = baseline.families[us1.clinic.family];
assert.equal(authoring.app, 'Clinic');
assert.equal(authoring.route, '/prescriptions/:id');
for (const state of us1.clinic.states) {
  assert(authoring.states.includes(state), state);
}
verifyReference(us1.clinic.uiContract);

const ids = new Set();
for (const [catalog, tasks] of [
  [us1, ['T022', 'T029']],
  [later, ['T031', 'T043', 'T045', 'T052', 'T062', 'T066']],
]) {
  assert.equal(catalog.status, 'UNEXECUTED');
  assert.deepEqual([...new Set(catalog.cases.map(({ task }) => task))], tasks);
  for (const { id, source, steps, expect } of catalog.cases) {
    assert(/^[a-z][a-z0-9-]+$/.test(id) && !ids.has(id), id);
    ids.add(id);
    verifyReference(source);
    for (const items of [steps, expect]) {
      assert(Array.isArray(items) && items.length > 0, id);
      assert(
        items.every((item) => typeof item === 'string' && item.trim()),
        id,
      );
    }
  }
}

const { source, window, request, pharmacist, secondPhysician, signing, cardinality } =
  later.emergencyAxes;
verifyReference(source);
const dimensions = [window, request, pharmacist, secondPhysician, signing];
assert.deepEqual(
  dimensions.map((axis) => [...new Set(axis)].length),
  [2, 2, 3, 3, 2],
);
assert.equal(
  dimensions.reduce((count, axis) => count * axis.length, 1),
  cardinality,
);
assert.equal(cardinality, 72);

console.log(
  'Preparation catalog verified. ' +
    expectedRows.length +
    ' source rows, ' +
    ids.size +
    ' case designs, and ' +
    cardinality +
    ' emergency combinations remain UNEXECUTED.',
);
