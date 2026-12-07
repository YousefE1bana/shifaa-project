import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import {
  additivePaths,
  assertExactMigrationInventory,
  readApprovedFacilitySuccessor,
  readApprovedFacilityCompositionSuccessor,
  readApprovedNativeRepositorySuccessor,
  readApprovedT013NativeRepositorySuccessor,
  readApprovedWorkforceEligibilitySuccessor,
  readCandidateMigration,
} from './verify-feature-012-migration-chain.mjs';

const sealed = Array.from(
  { length: 38 },
  (_, i) => `supabase/migrations/2026100100${String(i).padStart(4, '0')}_sealed.sql`,
);
const expected = [...sealed, ...additivePaths];

test('permits the exact ordered predecessor chain and additive migrations', () => {
  assert.doesNotThrow(() => assertExactMigrationInventory(expected, sealed));
});

test('denies a missing, replaced or reordered predecessor migration', () => {
  for (const changes of [
    expected.slice(1),
    ['supabase/migrations/other.sql', ...expected.slice(1)],
    [expected[1], expected[0], ...expected.slice(2)],
  ]) {
    assert.throws(() => assertExactMigrationInventory(changes, sealed), /unexpected changes/);
  }
});

test('denies an unexpected addition beyond the candidate', () => {
  assert.throws(
    () => assertExactMigrationInventory([...expected, 'extra.sql'], sealed),
    /unexpected changes/,
  );
});

test('denies missing or reordered additive migrations', () => {
  for (const changes of [expected.slice(0, -1), [...sealed, ...additivePaths.toReversed()]]) {
    assert.throws(() => assertExactMigrationInventory(changes, sealed), /unexpected changes/);
  }
});

test('denies an invalid sealed filename or a repeated or unordered version', () => {
  for (const badSeals of [
    ['supabase/migrations/20261001000000_INVALID.sql', ...sealed.slice(1)],
    [sealed[0], sealed[0].replace('_sealed.sql', '_duplicate.sql'), ...sealed.slice(2)],
    [sealed[1], sealed[0], ...sealed.slice(2)],
  ]) {
    assert.throws(
      () => assertExactMigrationInventory([...badSeals, ...additivePaths], badSeals),
      /Invalid migration path|unique and increasing/,
    );
  }
});

test('denies a missing or altered candidate SQL file even with the canonical filename', (t) => {
  const workspace = mkdtempSync(join(tmpdir(), 'shifaa-f012-chain-test-'));
  const files = additivePaths.map((path) => join(workspace, path));
  mkdirSync(dirname(files[0]), { recursive: true });
  t.after(() => {
    for (const file of files) unlinkSync(file);
    rmdirSync(dirname(files[0]));
    rmdirSync(join(workspace, 'supabase'));
    rmdirSync(workspace);
  });
  for (const [index, path] of additivePaths.entries()) {
    assert.throws(() => readCandidateMigration(workspace, path), { code: 'ENOENT' });
    writeFileSync(files[index], 'SELECT 1;\n', { flag: 'wx' });
    assert.throws(() => readCandidateMigration(workspace, path), /F012 migration bytes differ/);
  }
});

test('requires both exact F003 successor records', (t) => {
  const workspace = mkdtempSync(join(tmpdir(), 'shifaa-f012-approval-test-'));
  t.after(() => rmSync(workspace, { recursive: true }));
  const directory = 'specs/012-prescription-safety-governed-overrides/decisions';
  mkdirSync(join(workspace, directory), { recursive: true });
  const records = [
    ['f003-workforce-persistence-approval-v1.json', /exact Product Owner approval record/],
    ['f003-workforce-persistence-successor-v1.json', /exact approved successor binding/],
  ].map(([name, error]) => {
    const path = join(workspace, directory, name);
    const original = readFileSync(new URL(`../${directory}/${name}`, import.meta.url));
    return { path, original, error };
  });
  for (const { path, original } of records) writeFileSync(path, original);
  const approval = readApprovedFacilitySuccessor(workspace);
  assert.equal(approval.owningIssues.join(','), '643,644');
  for (const { path, original, error } of records) {
    writeFileSync(path, Buffer.concat([original, Buffer.from(' ')]));
    assert.throws(() => readApprovedFacilitySuccessor(workspace), error);
    writeFileSync(path, original);
  }
});

test('requires both exact T011 native-repository successor records', (t) => {
  const workspace = mkdtempSync(join(tmpdir(), 'shifaa-f012-t011-approval-test-'));
  t.after(() => rmSync(workspace, { recursive: true }));
  const directory = 'specs/012-prescription-safety-governed-overrides/decisions';
  mkdirSync(join(workspace, directory), { recursive: true });
  const records = [
    ['f012-t011-native-repository-approval-v1.json', /exact Product Owner approval record/],
    ['f012-t011-native-repository-successor-v1.json', /exact approved successor binding/],
  ].map(([name, error]) => {
    const path = join(workspace, directory, name);
    const original = readFileSync(new URL(`../${directory}/${name}`, import.meta.url));
    return { path, original, error };
  });
  for (const { path, original } of records) writeFileSync(path, original);
  const approval = readApprovedNativeRepositorySuccessor(workspace);
  assert.equal(approval.owningIssues.join(','), '522');
  assert.equal(approval.input.path, 'services/api/src/adapters/postgres/identity-repository.ts');
  for (const { path, original, error } of records) {
    writeFileSync(path, Buffer.concat([original, Buffer.from(' ')]));
    assert.throws(() => readApprovedNativeRepositorySuccessor(workspace), error);
    writeFileSync(path, original);
  }
});

test('requires both exact F003 workforce-eligibility successor records', (t) => {
  const workspace = mkdtempSync(join(tmpdir(), 'shifaa-f012-f003-eligibility-test-'));
  t.after(() => rmSync(workspace, { recursive: true }));
  const directory = 'specs/012-prescription-safety-governed-overrides/decisions';
  mkdirSync(join(workspace, directory), { recursive: true });
  const records = [
    ['f003-workforce-eligibility-approval-v1.json', /exact Product Owner approval record/],
    ['f003-workforce-eligibility-successor-v1.json', /exact approved successor binding/],
  ].map(([name, error]) => {
    const path = join(workspace, directory, name);
    const original = readFileSync(new URL(`../${directory}/${name}`, import.meta.url));
    return { path, original, error };
  });
  for (const { path, original } of records) writeFileSync(path, original);
  const approval = readApprovedWorkforceEligibilitySuccessor(workspace);
  assert.equal(approval.owningIssues.join(','), '642');
  assert.equal(approval.input.path, 'services/api/src/adapters/postgres/facility-service.ts');
  assert.equal(approval.input.active.blob, '15997a1af6b4e645a85593abe2afc6828fcc0418');
  for (const { path, original, error } of records) {
    writeFileSync(path, Buffer.concat([original, Buffer.from(' ')]));
    assert.throws(() => readApprovedWorkforceEligibilitySuccessor(workspace), error);
    writeFileSync(path, original);
  }
});

test('requires both exact T013 successor record pairs', (t) => {
  const directory = 'specs/012-prescription-safety-governed-overrides/decisions';
  const pairs = [
    {
      read: readApprovedFacilityCompositionSuccessor,
      approval: 'f012-t013-facility-composition-approval-v1.json',
      binding: 'f012-t013-facility-composition-successor-v1.json',
      path: 'services/api/src/adapters/postgres/facility-service.ts',
      activeBlob: '4b14b5bea6b4978d67d6199101d49ea21decf93f',
    },
    {
      read: readApprovedT013NativeRepositorySuccessor,
      approval: 'f012-t013-native-repository-approval-v1.json',
      binding: 'f012-t013-native-repository-successor-v1.json',
      path: 'services/api/src/adapters/postgres/identity-repository.ts',
      activeBlob: '8ce98ee88b1ad41ab562f48d8244434bd6306887',
    },
  ];
  for (const pair of pairs) {
    const workspace = mkdtempSync(join(tmpdir(), 'shifaa-f012-t013-approval-test-'));
    t.after(() => rmSync(workspace, { recursive: true }));
    mkdirSync(join(workspace, directory), { recursive: true });
    const records = [
      [pair.approval, /exact Product Owner approval record/],
      [pair.binding, /exact approved successor binding/],
    ].map(([name, error]) => {
      const path = join(workspace, directory, name);
      const original = readFileSync(new URL(`../${directory}/${name}`, import.meta.url));
      return { path, original, error };
    });
    for (const { path, original } of records) writeFileSync(path, original);
    const approval = pair.read(workspace);
    assert.equal(approval.owningIssues.join(','), '524');
    assert.equal(approval.input.path, pair.path);
    assert.equal(approval.input.active.blob, pair.activeBlob);
    for (const { path, original, error } of records) {
      writeFileSync(path, Buffer.concat([original, Buffer.from(' ')]));
      assert.throws(() => pair.read(workspace), error);
      writeFileSync(path, original);
    }
  }
});
