import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  additivePaths,
  readCandidateMigration,
  verifyExtendedChain,
} from './verify-feature-012-migration-chain.mjs';
import {
  bindHostedNativeRevision,
  summarizeHostedNativeAdapter,
} from './verify-feature-012-native-adapter-report.mjs';
import { safeSource } from './verification/sandbox.mjs';
import { nativeCiReceipt } from './verification/native-ci-receipt.mjs';

assert.equal(process.platform, 'linux');
assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
assert.equal(process.env.RUNNER_OS, 'Linux');
for (const variable of ['DOCKER_HOST', 'DOCKER_CONTEXT', 'SUPABASE_CLI_BINARY_OVERRIDE']) {
  assert.ok(!process.env[variable], `Unsupported native runtime override: ${variable}`);
}

const root = resolve(import.meta.dirname, '..');
assert.equal(root, realpathSync(process.env.GITHUB_WORKSPACE));
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const eventName = process.env.GITHUB_EVENT_NAME;
let eventPayload;
try {
  eventPayload = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
} catch {
  // Reject unreadable or malformed event data without printing the payload.
}
const context = {
  eventName,
  eventPayload,
  eventRevision: process.env.GITHUB_SHA,
  eventRef: process.env.GITHUB_REF,
  revision: git('rev-parse', 'HEAD'),
  mergeHead: eventName === 'pull_request' ? git('rev-parse', '--verify', 'HEAD^2') : undefined,
};
const { error: bindingError, ...binding } = bindHostedNativeRevision(context);
assert.equal(bindingError, undefined, 'Hosted adapter revision binding rejected: ' + bindingError);
const receipt = nativeCiReceipt(binding, { emit: (row) => console.log(JSON.stringify(row)) });

try {
  const historical = realpathSync(join(process.env.RUNNER_TEMP, 'shifaa-f011'));
  const chain = await receipt.observe('environment_preparation', () =>
    verifyExtendedChain(historical, root),
  );
  const versionOf = (path) => path.split('/').at(-1).split('_')[0];
  const versions = chain.extended.migrations.map(({ path }) => versionOf(path));

  const load = (path) => import(pathToFileURL(safeSource(historical, path)).href);
  const { runProjectPnpm } = await load('tools/reset-feature-011-native-supabase.mjs');
  const {
    assertNativeBootstrapScope,
    assertNativeSupabaseOwnership,
    resetFeature011NativeSupabase,
  } = await load('tools/feature-011-native-supabase-bootstrap.mjs');

  const docker = (args, input) =>
    execFileSync('docker', args, { input, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  await receipt.observe(
    'resource_preservation',
    () => {
      assert.equal(docker(['context', 'show']).trim(), 'default');
      assert.equal(
        docker(['context', 'inspect', 'default', '--format', '{{.Endpoints.docker.Host}}']).trim(),
        'unix:///var/run/docker.sock',
      );
      assertNativeSupabaseOwnership(runProjectPnpm);
    },
    { preservation: 'ADMITTED_DAEMON_AND_TARGET_OWNERSHIP_VERIFIED' },
  );

  let nativeStatus;

  async function migrateAndProvision(runPnpm) {
    await resetFeature011NativeSupabase(runPnpm);
    const [database] = JSON.parse(docker(['inspect', 'supabase_db_shifaa-local-supabase']));
    assert.match(database.Id, /^[0-9a-f]{64}$/);
    assert.equal(database.State.Health.Status, 'healthy');
    assertNativeBootstrapScope(
      database.Config.Labels,
      runPnpm(['exec', 'supabase', '--version'], true).trim(),
      historical,
    );

    const sql = (input) =>
      docker(
        [
          'exec',
          '-i',
          database.Id,
          'psql',
          '-XAt',
          '--set=ON_ERROR_STOP=1',
          '-U',
          'supabase_admin',
          '-d',
          'postgres',
        ],
        input,
      );
    const applied = () =>
      sql('SELECT version FROM supabase_migrations.schema_migrations ORDER BY version;')
        .trim()
        .split('\n');
    assert.deepEqual(
      applied(),
      versions.slice(0, -additivePaths.length),
      'Unexpected native predecessor chain',
    );
    for (const path of additivePaths) {
      console.log(sql(readCandidateMigration(root, path)).trim());
    }
    runPnpm([
      'exec',
      'supabase',
      '--workdir',
      root,
      'migration',
      'repair',
      '--local',
      '--status',
      'applied',
      ...additivePaths.map(versionOf),
    ]);
    assert.deepEqual(applied(), versions, 'Unexpected native extended chain');
    nativeStatus = await receipt.observe('native_service_startup', () =>
      JSON.parse(runPnpm(['supabase', 'status', '-o', 'json'], true)),
    );
    await receipt.observe('port_availability', () => {
      // This observes the admitted stack's assigned ports, not system-wide availability.
      assert.equal(nativeStatus.API_URL, 'http://127.0.0.1:54321');
      const databaseUrl = new URL(nativeStatus.DB_URL);
      assert.equal(databaseUrl.hostname, '127.0.0.1');
      assert.equal(databaseUrl.port, '54322');
      assert.equal(databaseUrl.pathname, '/postgres');
    });

    const fixture = readFileSync(safeSource(root, 'infra/db/tests/feature-012-source-fence.sql'));
    console.log(sql(fixture).trim());
    // Provision through the disposable migration-owner path after the
    // source-fence fixture rolls back.
    const deploymentId = randomUUID();
    const admissionEpoch = randomUUID();
    sql(`INSERT INTO platform.f012_source_admission (deployment_id, admission_epoch)
       VALUES ('${deploymentId}', '${admissionEpoch}');`);
    nativeStatus = { ...nativeStatus, deploymentId, admissionEpoch };
    console.log(
      JSON.stringify(
        { result: 'PASS_NATIVE_EXTENDED_CHAIN', database: database.Id, chain },
        null,
        2,
      ),
    );
  }

  // Run the original F011 suite against the same native Auth/Storage/DB stack
  // after its sealed reset and all bound F012 additions have executed.
  await receipt.observe('database_migration', () => migrateAndProvision(runProjectPnpm));
  await receipt.observe('case_execution', () =>
    runProjectPnpm(['--filter', '@shifaa/api', 'test:supabase']),
  );

  // Use the same disposable native stack to exercise the candidate TypeScript
  // adapter after its protected predecessor suite has completed.
  assert.ok(nativeStatus, 'The native adapter requires the admitted fixture');
  await receipt.observe('dependency_installation', () =>
    execFileSync('pnpm', ['install', '--frozen-lockfile'], { cwd: root, stdio: 'inherit' }),
  );

  const reportDirectory = mkdtempSync(join(process.env.RUNNER_TEMP, 'f012-native-adapter-'));
  const outputFile = join(reportDirectory, 'vitest.json');
  try {
    const run = await receipt.observe(
      'case_execution',
      () =>
        spawnSync(
          'pnpm',
          [
            '--filter',
            '@shifaa/api',
            'exec',
            'vitest',
            'run',
            'test/feature-012-native-authority.integration.test.ts',
            '--testTimeout=30000',
            '--reporter=default',
            '--reporter=github-actions',
            '--reporter=json',
            '--outputFile=' + outputFile,
          ],
          {
            cwd: root,
            stdio: 'inherit',
            env: { ...process.env, SHIFAA_F012_NATIVE_PROOF: JSON.stringify(nativeStatus) },
          },
        ),
      { exitCode: ({ status }) => status },
    );
    let report;
    try {
      report = JSON.parse(readFileSync(outputFile, 'utf8'));
    } catch {
      // Missing or malformed reporter output cannot prove execution.
    }
    const result = summarizeHostedNativeAdapter(report, {
      ...context,
      exitCode: run.status,
    });
    console.log(JSON.stringify(result));
    await receipt.observe('evidence_validation', () => result, {
      counts: ({ adapterCounts }) => adapterCounts,
      exitCode: ({ status }) => (status === 'PASS' ? 0 : 1),
    });
    assert.equal(result.status, 'PASS', 'Hosted native adapter did not pass every required case');
  } finally {
    // Raw Vitest diagnostics can include fixture details. Retain only the summary above.
    await receipt.observe('teardown', () =>
      rmSync(reportDirectory, { recursive: true, force: true }),
    );
  }
} finally {
  receipt.finish();
}
