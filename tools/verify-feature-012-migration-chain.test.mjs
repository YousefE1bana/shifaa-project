import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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
import { fileURLToPath } from 'node:url';
import {
  additivePaths,
  assertExactMigrationInventory,
  readApprovedFacilitySuccessor,
  readApprovedFacilityCompositionSuccessor,
  readApprovedNativeRepositorySuccessor,
  readApprovedT013NativeRepositorySuccessor,
  readApprovedWorkforceEligibilitySuccessor,
  readCandidateMigration,
  parseT046EmergencyObservations,
  parseT055ProjectionObservations,
  schemaMigrationPlan,
  t046EmergencyAssertion,
  t046EmergencyMigration,
  t046EmergencyMigrationPlan,
  t046EmergencyModes,
  t055ProjectionAssertion,
  t055ProjectionMigration,
  t055ProjectionMigrationPlan,
  t055ProjectionModes,
  validateT046EmergencyAdmission,
  validateT055ProjectionAdmission,
  verifyT046SyntheticFixture,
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

test('preserves all legacy schema upgrade phases and puts T046 after signing and lifecycle', () => {
  const signing = additivePaths.find((path) => path.endsWith('_f012_signing.sql'));
  assert.ok(signing);
  const cut = additivePaths.indexOf(signing);
  const signingAndLater = additivePaths.slice(cut);
  assert.ok(signingAndLater.indexOf(t046EmergencyMigration) >= 5);
  for (const review of [false, true]) {
    assert.deepEqual(schemaMigrationPlan(false, review), {
      beforeAssertions: additivePaths,
      afterAssertions: [],
    });
    const phased = schemaMigrationPlan(true, review);
    assert.deepEqual(
      [...phased.beforeAssertions, ...phased.afterAssertions].toSorted(),
      additivePaths,
    );
    if (review) {
      assert.deepEqual(phased.beforeAssertions.slice(-signingAndLater.length), signingAndLater);
      assert.deepEqual(phased.afterAssertions, []);
    } else {
      assert.deepEqual(phased.afterAssertions, signingAndLater);
      assert.ok(!phased.beforeAssertions.includes(t046EmergencyMigration));
    }
  }
  const t046 = t046EmergencyMigrationPlan();
  assert.deepEqual(
    t046.predecessors,
    additivePaths.slice(0, additivePaths.indexOf(t046.migration)),
  );
  assert.equal(
    t046.predecessors.at(-1),
    'supabase/migrations/20261112001235_f012_prescriber_safety_read.sql',
  );
  assert.equal(t046.migration, t046EmergencyMigration);
});

const t046Root = new URL('../', import.meta.url);
const t046Spec = 'specs/012-prescription-safety-governed-overrides';
const t046Candidate = `${t046Spec}/evidence/implementation/t003-candidate`;
const readT046File = (path) => readFileSync(new URL(path, t046Root));

test('the T046 fixture view resolves the exact active /3 provenance, not the original wire digest', () => {
  const fixture = verifyT046SyntheticFixture(fileURLToPath(t046Root));
  assert.deepEqual(fixture, {
    manifestSha256: '794d2e272d6455ff048441389730a111233134301aa44583b463e135c019e13f',
    fixtureSha256: 'cff3d02db260e5b4d187ba16cf9f52af0afe60ee8d3129b09a538297032be1ae',
    vectorSha256: '9df5225f65b67747e32d86b1ab2f6df186a7c21f0d80c063ddaa08244ae6671b',
    verifiedEntries: 10,
    caseId: 'SYNTHETIC_CASE_0001',
    virtualStartSeconds: 1_893_456_000,
  });
});

test('denies a changed T003-bound source before loading the synthetic E control', (t) => {
  const workspace = mkdtempSync(join(tmpdir(), 'shifaa-f012-t046-e-input-'));
  t.after(() => rmSync(workspace, { recursive: true }));
  const manifestPath = `${t046Candidate}/manifest.json`;
  const manifestBytes = readT046File(manifestPath);
  const manifest = JSON.parse(manifestBytes);
  for (const path of [
    `${t046Spec}/decisions/t003-reusable-nonclinical-acceptance-2026-11-22.md`,
    manifestPath,
    ...[...manifest.originalInputs, ...manifest.candidateFiles].map(({ path }) => path),
  ]) {
    const file = join(workspace, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, readT046File(path));
  }
  assert.doesNotThrow(() => verifyT046SyntheticFixture(workspace));
  const evaluator = 'packages/test-kit/src/feature-012.ts';
  const original = readT046File(evaluator);
  writeFileSync(
    join(workspace, evaluator),
    Buffer.concat([original.subarray(0, -1), Buffer.from(' ')]),
  );
  assert.throws(() => verifyT046SyntheticFixture(workspace), /T003 input changed/);
});

test('T046 admission requires both bounded modes and every exact artifact, not a blanket approval', () => {
  const artifacts = Object.fromEntries(
    [
      t046EmergencyMigration,
      t046EmergencyAssertion,
      'tools/verify-feature-012-harness.mjs',
      'tools/verify-feature-012-migration-chain.mjs',
      'tools/verification/sandbox.mjs',
      '.github/workflows/f012-migration-chain-candidate.yml',
      '.node-version',
      `${t046Spec}/decisions/t003-reusable-nonclinical-acceptance-2026-11-22.md`,
      `${t046Candidate}/manifest.json`,
      `${t046Candidate}/vectors.json`,
      `${t046Spec}/readiness/engineering-fixtures.candidate.json`,
    ].map((path) => [path, createHash('sha256').update(readT046File(path)).digest('hex')]),
  );
  // Pure structural example only; no record is written or target created.
  const approval = {
    schemaVersion: 1,
    record: 'F012-T046-ISOLATED-SCHEMA-ADMISSION/1',
    task: 'T046',
    issue: 557,
    disposition: 'ADMITTED_DISPOSABLE_SYNTHETIC_SCHEMA_ONLY',
    modes: t046EmergencyModes,
    admission: {
      actor: 'Synthetic structural test',
      kind: 'DELEGATED_TECHNICAL',
      authorityRef: 'non-executable-unit-test-authority',
      decisionRef: 'non-executable-unit-test-decision',
    },
    artifacts,
  };
  assert.doesNotThrow(() => validateT046EmergencyAdmission(approval, artifacts));
  for (const changed of [
    { ...approval, modes: ['--emergency-schema'] },
    { ...approval, modes: [...t046EmergencyModes, '--all'] },
    { ...approval, issue: 556 },
    { ...approval, disposition: 'APPROVED' },
    { ...approval, admission: { ...approval.admission, decisionRef: '' } },
    { ...approval, artifacts: { ...artifacts, [t046EmergencyAssertion]: '0'.repeat(64) } },
    { ...approval, artifacts: { ...artifacts, 'extra.sql': '0'.repeat(64) } },
    { ...approval, connectionString: 'not-an-admitted-field' },
  ]) {
    assert.throws(() => validateT046EmergencyAdmission(changed, artifacts));
  }
});

test('T046 exact evidence parser rejects a skipped, renamed, duplicated, failed or wrong-phase marker', () => {
  const source = readT046File(t046EmergencyAssertion).toString();
  const literal = [...source.matchAll(/SELECT pg_temp\.t046_check\('([a-z0-9_-]+)'/g)].map(
    ([, label]) => label,
  );
  const clock = [
    ...source.matchAll(/\('([a-z0-9-]+)', interval '[^']+', '(?:active|expired|invalid)'\)/g),
  ].map(([, edge]) => `virtual-${edge}`);
  assert.equal(clock.length, 5);
  const marker = (name) => `T046|${name}|pass`;
  const seed = 'a'.repeat(64);
  const fresh = [
    ...[...literal, ...clock]
      .filter((label) => label !== 'predecessor-normal-bytes-preserved' && label !== 'virtual-')
      .map(marker),
    'T046_COMPLETE|fresh',
  ];
  const upgrade = fresh.map((line) =>
    line === marker('normal-seed-migration-phase')
      ? marker('predecessor-normal-bytes-preserved')
      : line === 'T046_COMPLETE|fresh'
        ? 'T046_COMPLETE|upgrade'
        : line,
  );
  const seedOnly = [...fresh.slice(0, 3), `T046-PREDECESSOR|${seed}`];
  assert.deepEqual(parseT046EmergencyObservations(fresh.join('\r\n'), 'fresh'), {
    passed: 31,
    failed: 0,
    skipped: 0,
  });
  assert.deepEqual(parseT046EmergencyObservations(upgrade.join('\n'), 'upgrade'), {
    passed: 31,
    failed: 0,
    skipped: 0,
  });
  assert.deepEqual(parseT046EmergencyObservations(seedOnly.join('\n'), 'seed-upgrade'), {
    passed: 3,
    predecessorSha256: seed,
  });
  for (const altered of [
    fresh.slice(1),
    fresh.slice(0, -1),
    [fresh[1], ...fresh.slice(1)],
    [marker('wrong-but-unique'), ...fresh.slice(1)],
    [fresh[0].replace(/pass$/, 'fail'), ...fresh.slice(1)],
    [...fresh.slice(0, -1), 'T046_COMPLETE|upgrade'],
    [...fresh, fresh[0]],
  ]) {
    assert.throws(() => parseT046EmergencyObservations(altered.join('\n'), 'fresh'));
  }
  assert.throws(() =>
    parseT046EmergencyObservations(
      [...seedOnly.slice(0, 3), 'T046-PREDECESSOR|0'].join('\n'),
      'seed-upgrade',
    ),
  );
});

test('T046 and T055 keep exact boundaries while the general chain appends T057', () => {
  const t046 = t046EmergencyMigrationPlan();
  const t055 = t055ProjectionMigrationPlan();
  assert.equal(t046.migration, t046EmergencyMigration);
  assert.equal(t055.migration, t055ProjectionMigration);
  assert.deepEqual(t055.predecessors, [...t046.predecessors, t046.migration]);
  assert.ok(![...t046.predecessors, t046.migration].includes(t055.migration));
  const t057 = 'supabase/migrations/20261112001238_f012_post_sign_projection.sql';
  assert.ok(![...t055.predecessors, t055.migration].includes(t057));
  assert.equal(schemaMigrationPlan(false, false).beforeAssertions.at(-1), t057);
  assert.deepEqual(schemaMigrationPlan(true, false).afterAssertions.slice(-3), [
    t046.migration,
    t055.migration,
    t057,
  ]);
});

test('T055 admission binds exact named structural SQL and cannot borrow the original T046 approval', () => {
  const artifacts = Object.fromEntries(
    [
      t055ProjectionMigration,
      t055ProjectionAssertion,
      'infra/db/tests/feature-012-prescribing-schema.sql',
      'infra/db/tests/feature-012-signing-schema.sql',
      'infra/db/tests/feature-012-prescription-lifecycle-schema.sql',
      'tools/verify-feature-012-harness.mjs',
      'tools/verify-feature-012-migration-chain.mjs',
      'tools/verification/sandbox.mjs',
      '.github/workflows/f012-migration-chain-candidate.yml',
      '.node-version',
    ].map((path) => [path, createHash('sha256').update(readT046File(path)).digest('hex')]),
  );
  const approval = {
    schemaVersion: 1,
    record: 'F012-T055-ISOLATED-SCHEMA-ADMISSION/1',
    task: 'T055',
    issue: 566,
    disposition: 'ADMITTED_DISPOSABLE_SYNTHETIC_SCHEMA_ONLY',
    modes: t055ProjectionModes,
    admission: {
      actor: 'Synthetic structural test',
      kind: 'DELEGATED_TECHNICAL',
      authorityRef: 'non-executable-unit-test-authority',
      decisionRef: 'non-executable-unit-test-decision',
    },
    artifacts,
  };
  assert.doesNotThrow(() => validateT055ProjectionAdmission(approval, artifacts));
  const actualT046 = JSON.parse(
    readT046File(`${t046Spec}/decisions/t046-emergency-schema-admission.json`),
  );
  assert.throws(() => validateT055ProjectionAdmission(actualT046, artifacts));
  assert.throws(() => validateT046EmergencyAdmission(approval, actualT046.artifacts));
  for (const changed of [
    { ...approval, modes: [t055ProjectionModes[0]] },
    { ...approval, admission: { ...approval.admission, authorityRef: '' } },
    {
      ...approval,
      artifacts: { ...artifacts, 'infra/db/tests/feature-012-signing-schema.sql': '0'.repeat(64) },
    },
    {
      ...approval,
      artifacts: Object.fromEntries(
        Object.entries(artifacts).filter(([path]) => !path.endsWith('prescribing-schema.sql')),
      ),
    },
  ])
    assert.throws(() => validateT055ProjectionAdmission(changed, artifacts));
});

test('T055 requires every phase-specific marker and the same pre/post-upgrade digest', () => {
  const source = readT046File(t055ProjectionAssertion).toString();
  const labels = [...source.matchAll(/SELECT pg_temp\.t055_require\('([a-z0-9_-]+)'/g)].map(
    ([, label]) => label,
  );
  const baseline = labels.slice(0, 4).map((label) => `T055|${label}|pass`);
  const digest = 'b'.repeat(64);
  const digestMarker = `T055-PREDECESSOR|${digest}`;
  const seedLabel = 'pre-upgrade-no-projection-extension';
  const preservationLabel = 'upgrade-signed-chain-byte-preservation';
  const seed = [...baseline, digestMarker, `T055|${seedLabel}|pass`, 'T055_COMPLETE|seed-upgrade'];
  const extended = labels.slice(4).filter((label) => label !== seedLabel);
  const fresh = [
    ...baseline,
    digestMarker,
    ...extended.filter((label) => label !== preservationLabel).map((label) => `T055|${label}|pass`),
    'T055_COMPLETE|fresh',
  ];
  const upgrade = [
    ...baseline,
    digestMarker,
    ...extended.map((label) => `T055|${label}|pass`),
    'T055_COMPLETE|upgrade',
  ];
  const result = (passed) => ({ passed, failed: 0, skipped: 0, predecessorSha256: digest });
  assert.deepEqual(parseT055ProjectionObservations(fresh.join('\r\n'), 'fresh'), result(39));
  assert.deepEqual(parseT055ProjectionObservations(seed.join('\n'), 'seed-upgrade'), result(5));
  assert.deepEqual(
    parseT055ProjectionObservations(upgrade.join('\n'), 'upgrade', digest),
    result(40),
  );
  for (const altered of [
    fresh.slice(1),
    fresh.slice(0, -1),
    [fresh[1], ...fresh.slice(1)],
    [fresh[0].replace(/pass$/, 'fail'), ...fresh.slice(1)],
    [...fresh.slice(0, 4), ...fresh.slice(5)],
    [...fresh.slice(0, 5), digestMarker, ...fresh.slice(5)],
    [...fresh.slice(0, 4), 'T055-PREDECESSOR|invalid', ...fresh.slice(5)],
    [...fresh.slice(0, -1), 'T055_COMPLETE|upgrade'],
  ])
    assert.throws(() => parseT055ProjectionObservations(altered.join('\n'), 'fresh'));
  assert.throws(() => parseT055ProjectionObservations(fresh.join('\n'), 'fresh', digest));
  assert.throws(() => parseT055ProjectionObservations(upgrade.join('\n'), 'upgrade'));
  assert.throws(
    () => parseT055ProjectionObservations(upgrade.join('\n'), 'upgrade', 'c'.repeat(64)),
    /digest changed/,
  );
});
