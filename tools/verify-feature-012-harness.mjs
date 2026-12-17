import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, createHmac, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { publicationScenario } from './feature-012-publication-scenario.mjs';
import {
  additivePaths,
  parseT046EmergencyObservations,
  parseT055ProjectionObservations,
  readCandidateMigration,
  readT046EmergencyAdmission,
  readT055ProjectionAdmission,
  schemaMigrationPlan,
  t046EmergencyModes,
  t055ProjectionModes,
} from './verify-feature-012-migration-chain.mjs';
import {
  dependencyInputs,
  excluded,
  git,
  hostExecutable,
  localDocker,
  safeSource,
} from './verification/sandbox.mjs';

const root = resolve(import.meta.dirname, '..');
const dbImage =
  'public.ecr.aws/supabase/postgres@sha256:99b1729aeb0bac314445024fc149fbd39306170b61dd50800ccf180327ab3459';
const authImage =
  'public.ecr.aws/supabase/gotrue@sha256:362659ca70eaa75ba05bbaf963caa84c1c5afe5e8fbf0777e17b830dd5f0f60a';
const kongImage =
  'public.ecr.aws/supabase/kong@sha256:1b53405d8680a09d6f44494b7990bf7da2ea43f84a258c59717d4539abf09f6d';
const recoveryGateway = 'http://kong:8000';
const mailpitImage =
  'public.ecr.aws/supabase/mailpit@sha256:37a38e48e9338cd7e89dfeb487f37b02ebfcd9cb23111bed2d345e79d37d6dd6';

function startRecoveryMail() {
  const mail = create('mailpit', receipt.images.mailpit, {
    tmpfs: { '/tmp': 'rw,nosuid,nodev,size=32m,mode=1777' },
    flags: ['--network-alias', 'mailpit', '--read-only', '--cap-drop=ALL', '--user=1000:1000'],
  });
  const host = checkContainer(mail).HostConfig;
  assert.equal(host.ReadonlyRootfs, true);
  assert.deepEqual(host.CapDrop, ['ALL']);
  return mail;
}
const label = 'shifaa.f012.admission';
const dataDir = '/var/lib/postgresql/data';
const fullId = /^[a-f0-9]{64}$/;
const run = randomUUID();
const networkName = 'shifaa-f012-' + run;
const password = () => randomBytes(32).toString('hex');
const dbPassword = password();
const authPassword = password();
const apiPassword = password();
const coreApiPassword = password();
const workerPassword = password();
const jwtSecret = password();
const receipt = { run, containers: [], commands: [], negatives: [] };

let settings;
let networkId;
let before;
let t046Inputs;
let t055Inputs;
let isolatedSchemaPrivateReceipt;
const phaseFor = ([fresh, upgrade]) =>
  process.argv.length !== 3
    ? undefined
    : process.argv[2] === fresh
      ? 'fresh'
      : process.argv[2] === upgrade
        ? 'upgrade'
        : undefined;
const emergencyPhase = phaseFor(t046EmergencyModes);
const projectionPhase = phaseFor(t055ProjectionModes);
const isolatedSchemaTask = emergencyPhase ? 'T046' : projectionPhase ? 'T055' : undefined;
let stage = 'argument and tool admission';

function docker(args, { input, display = args, expected = 0, timeoutMs = 120_000 } = {}) {
  const outcome = spawnSync(
    hostExecutable('docker', settings.options.env),
    [...settings.prefix, ...args],
    {
      ...settings.options,
      input,
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  const stderrText = (outcome.stderr ?? '').toString();
  receipt.commands.push({
    args: [...settings.prefix, ...display],
    exit: outcome.status,
    ...(outcome.status !== expected ? { stderrTail: stderrText.slice(-900) } : {}),
  });
  const detail =
    stderrText.split(/\r?\n/).find((line) => /Error|Cannot|ERR_|error:/.test(line)) ?? '';
  assert.equal(
    outcome.status,
    expected,
    'Docker command failed: ' +
      display.slice(0, 3).join(' ') +
      (detail ? ' :: ' + detail.slice(0, 240) : ''),
  );
  return outcome.stdout;
}

function inspect(type, id) {
  return JSON.parse(docker([type, 'inspect', id]))[0];
}

function list(args) {
  return docker(args).trim().split(/\s+/).filter(Boolean).sort();
}

function inventory() {
  // Preservation identity is the retained set itself: container/volume IDs,
  // names, images, mounts and networks. Wall-clock start/creation timestamps
  // are excluded because a retained container in a restart-backoff loop
  // (pre-NAC-1 Auth copy) rewrites StartedAt without any harness action; the
  // 2026-12-07 equality sweep receipt was BLOCKED solely by that churn.
  const containers = list(['ps', '-aq', '--no-trunc']).map((id) => {
    const c = inspect('container', id);
    return {
      id,
      name: c.Name,
      image: c.Image,
      mounts: c.Mounts,
      networks: Object.values(c.NetworkSettings.Networks)
        .map((n) => n.NetworkID)
        .sort(),
    };
  });
  const volumes = list(['volume', 'ls', '-q']).map((name) => {
    const v = inspect('volume', name);
    return { name, driver: v.Driver };
  });
  return { containers, volumes };
}

function checkNetwork() {
  const network = inspect('network', networkId);
  assert.equal(network.Id, networkId);
  assert.equal(network.Name, networkName);
  assert.equal(network.Labels[label], run);
  assert.equal(network.Driver, 'bridge');
  assert.equal(network.Internal, true);
  for (const id of Object.keys(network.Containers ?? {})) {
    assert.ok(
      receipt.containers.some((c) => c.id === id && c.network === networkId),
      'Unknown network peer',
    );
  }
}

function checkContainer(resource) {
  assert.match(resource.id, fullId);
  assert.ok(!before.containers.some((c) => c.id === resource.id), 'Retained container denied');
  const c = inspect('container', resource.id);
  assert.equal(c.Id, resource.id);
  assert.equal(c.Name, '/' + resource.name);
  assert.equal(c.Image, resource.image);
  assert.equal(c.Config.Labels?.[label], run);
  const host = c.HostConfig;
  assert.equal(host.Privileged, false);
  assert.equal(host.PublishAllPorts, false);
  assert.deepEqual(Object.keys(host.PortBindings ?? {}), []);
  for (const key of ['Binds', 'Mounts', 'VolumesFrom', 'Devices', 'DeviceRequests']) {
    assert.deepEqual(host[key] ?? [], []);
  }
  assert.deepEqual(host.Tmpfs ?? {}, resource.tmpfs);
  assert.ok(
    c.Mounts.every((m) => m.Type === 'tmpfs' && Object.hasOwn(resource.tmpfs, m.Destination)),
    'Unexpected persistent or host mount',
  );
  const attached = Object.entries(c.NetworkSettings.Networks);
  assert.equal(host.NetworkMode, resource.network);
  const disconnected = resource.network === 'none';
  assert.deepEqual(
    attached.map(([name]) => name),
    [disconnected ? 'none' : networkName],
  );
  if (c.State.Running) {
    assert.equal(attached[0][1].NetworkID, disconnected ? receipt.noneNetworkId : networkId);
  }
  checkNetwork();
  return c;
}

function create(
  role,
  image,
  { network = networkId, flags = [], command = [], env = {}, tmpfs = {} } = {},
) {
  const name = networkName + '-' + role;
  const environment = Object.entries(env).flatMap(([key, value]) => ['--env', key + '=' + value]);
  const mounts = Object.entries(tmpfs).flatMap(([target, options]) => [
    '--tmpfs',
    target + ':' + options,
  ]);
  const prefix = [
    'create',
    '--pull=never',
    '--name',
    name,
    '--network',
    network,
    '--label',
    label + '=' + run,
    '--pids-limit=128',
    '--memory=768m',
    '--cpus=1',
    '--security-opt=no-new-privileges',
    ...mounts,
    ...flags,
  ];
  const visibleEnv = Object.keys(env).flatMap((key) => ['--env', key + '=<generated>']);
  const id = docker([...prefix, ...environment, image, ...command], {
    display: [...prefix, ...visibleEnv, image, ...command],
  }).trim();
  assert.match(id, fullId);
  const resource = { id, name, image, network, tmpfs, role };
  receipt.containers.push(resource);
  checkContainer(resource);
  docker(['start', id]);
  checkContainer(resource);
  return resource;
}

function exec(resource, args, options) {
  assert.equal(checkContainer(resource).State.Running, true);
  return docker(['exec', '-i', resource.id, ...args], options);
}

const sql = (resource, input) =>
  exec(
    resource,
    ['psql', '-XAt', '--set=ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', 'postgres'],
    { input },
  );

function startDatabase(role, network) {
  const db = create(role, receipt.images.postgres, {
    network,
    tmpfs: { [dataDir]: 'rw,nosuid,nodev,size=768m' },
    env: { POSTGRES_PASSWORD: dbPassword, JWT_SECRET: jwtSecret, JWT_EXP: '900' },
    flags: network === 'none' ? [] : ['--network-alias', 'db'],
  });
  const started = Date.now();
  while (Date.now() - started < 45_000) {
    try {
      // The image's bootstrap server listens only on a Unix socket.
      exec(db, ['pg_isready', '-h', '127.0.0.1', '-U', 'supabase_admin', '-d', 'postgres']);
      const system = sql(db, 'select system_identifier from pg_control_system();\n').trim();
      assert.match(system, /^\d{19}$/);
      return { ...db, system };
    } catch (error) {
      if (!String(error.message).startsWith('Docker command failed: exec')) throw error;
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 800);
  }
  throw new Error('Database never passed readiness');
}

function probeSchema() {
  return (
    'begin;\n' +
    [
      'create schema f012_admission;',
      "create role f012_probe login nosuperuser nocreatedb nocreaterole noinherit nobypassrls password '" +
        apiPassword +
        "';",
      'revoke all on schema f012_admission from public;',
      'grant usage on schema f012_admission to f012_probe;',
      'create table f012_admission.person (subject uuid primary key, person uuid unique not null, hits int not null default 0);',
      'alter table f012_admission.person enable row level security;',
      'alter table f012_admission.person force row level security;',
      "create policy probe_person on f012_admission.person to f012_probe using (subject = nullif(current_setting('f012_probe.subject', true), '')::uuid);",
      'grant select, update(hits) on f012_admission.person to f012_probe;',
      'commit;',
    ].join('\n') +
    '\n'
  );
}

const nativeSessionPolicy = {
  GOTRUE_SESSIONS_TIMEBOX: '23h45m',
  GOTRUE_SESSIONS_INACTIVITY_TIMEOUT: '45m',
  GOTRUE_SESSIONS_SINGLE_PER_USER: 'false',
  GOTRUE_SECURITY_REFRESH_TOKEN_ROTATION_ENABLED: 'true',
  GOTRUE_SECURITY_REFRESH_TOKEN_REUSE_INTERVAL: '10',
  GOTRUE_SECURITY_REFRESH_TOKEN_ALLOW_REUSE: 'false',
  GOTRUE_MFA_TOTP_ENROLL_ENABLED: 'true',
  GOTRUE_MFA_TOTP_VERIFY_ENABLED: 'true',
  GOTRUE_MFA_MAX_ENROLLED_FACTORS: '10',
  GOTRUE_HOOK_MFA_VERIFICATION_ATTEMPT_ENABLED: 'false',
  GOTRUE_HOOK_PASSWORD_VERIFICATION_ATTEMPT_ENABLED: 'false',
  GOTRUE_HOOK_CUSTOM_ACCESS_TOKEN_ENABLED: 'false',
  GOTRUE_HOOK_SEND_EMAIL_ENABLED: 'false',
  GOTRUE_HOOK_SEND_SMS_ENABLED: 'false',
  GOTRUE_HOOK_BEFORE_USER_CREATED_ENABLED: 'false',
  GOTRUE_HOOK_AFTER_USER_CREATED_ENABLED: 'false',
};

function startAuth(
  readSessionPolicy,
  signingKey,
  issuer = 'http://auth:9999',
  recoveryMail = false,
) {
  return create('auth', receipt.images.auth, {
    env: {
      API_EXTERNAL_URL: issuer,
      GOTRUE_SITE_URL: 'http://auth:9999',
      GOTRUE_API_HOST: '0.0.0.0',
      GOTRUE_API_PORT: '9999',
      GOTRUE_DB_DRIVER: 'postgres',
      GOTRUE_DB_DATABASE_URL:
        'postgres://supabase_auth_admin:' + authPassword + '@db:5432/postgres?sslmode=disable',
      GOTRUE_DB_MIGRATIONS_PATH: '/usr/local/etc/auth/migrations',
      GOTRUE_JWT_SECRET: jwtSecret,
      ...(signingKey ? { GOTRUE_JWT_KEYS: JSON.stringify([signingKey]) } : {}),
      GOTRUE_JWT_ISSUER: issuer,
      GOTRUE_JWT_EXP: '900',
      GOTRUE_JWT_AUD: 'authenticated',
      GOTRUE_JWT_DEFAULT_GROUP_NAME: 'authenticated',
      GOTRUE_EXTERNAL_EMAIL_ENABLED: 'true',
      GOTRUE_MAILER_AUTOCONFIRM: 'true',
      GOTRUE_DISABLE_SIGNUP: 'false',
      ...(readSessionPolicy ? nativeSessionPolicy : {}),
      ...(recoveryMail
        ? {
            GOTRUE_SMTP_HOST: 'mailpit',
            GOTRUE_SMTP_PORT: '1025',
            GOTRUE_SMTP_ADMIN_EMAIL: 'auth@synthetic.shifaa.test',
            GOTRUE_SMTP_SENDER_NAME: 'SHIFAA disposable recovery',
            GOTRUE_MAILER_SUBJECTS_RECOVERY: 'SHIFAA local recovery code',
            GOTRUE_MAILER_TEMPLATES_RECOVERY: 'http://probe:8123/f007-recovery.html',
          }
        : {}),
    },
    flags: ['--network-alias', 'auth'],
    command: ['auth'],
  });
}

function startRecoveryGateway(anonToken, clinicNative) {
  // Auth route from the pinned Supabase CLI's Kong declaration. The other
  // CLI services and its dashboard are outside this disposable focus.
  const outageBound = clinicNative
    ? '    connect_timeout: 1000\n    read_timeout: 10000\n    write_timeout: 10000\n    retries: 0\n'
    : '';
  const route = `_format_version: "1.1"
services:
  - name: auth-v1
    url: http://auth:9999/
${outageBound}    routes:
      - name: auth-v1-all
        strip_path: true
        paths:
          - /auth/v1/
    plugins:
      - name: cors
      - name: request-transformer
        config:
          add:
            headers:
              - "Authorization: Bearer ${anonToken}"
`;
  const gateway = create('kong', receipt.images.kong, {
    tmpfs: { '/tmp': 'rw,nosuid,nodev,size=48m,mode=1777' },
    env: {
      F012_KONG_ROUTE: route,
      KONG_DATABASE: 'off',
      KONG_PREFIX: '/tmp/kong',
      KONG_DECLARATIVE_CONFIG: '/tmp/f012-kong.yml',
      KONG_PROXY_LISTEN: '0.0.0.0:8000',
      KONG_ADMIN_LISTEN: 'off',
      KONG_STATUS_LISTEN: 'off',
      KONG_NGINX_WORKER_PROCESSES: '1',
      KONG_PLUGINS: 'request-transformer,cors',
      KONG_DNS_ORDER: 'LAST,A,CNAME',
    },
    flags: ['--network-alias', 'kong', '--read-only', '--cap-drop=ALL', '--entrypoint=/bin/sh'],
    command: [
      '-ec',
      'umask 077; printf "%s" "$F012_KONG_ROUTE" > "$KONG_DECLARATIVE_CONFIG"; unset F012_KONG_ROUTE; exec /docker-entrypoint.sh kong docker-start',
    ],
  });
  const gatewayHost = checkContainer(gateway).HostConfig;
  assert.equal(gatewayHost.ReadonlyRootfs, true);
  assert.deepEqual(gatewayHost.CapDrop, ['ALL']);
  return gateway;
}

function observeNativePolicy(auth) {
  const configuration = checkContainer(auth).Config;
  const expected = { ...nativeSessionPolicy, GOTRUE_JWT_EXP: '900' };
  const actual = Object.fromEntries(
    configuration.Env.map((entry) => entry.split(/=(.*)/s, 2)).filter(([key]) =>
      Object.hasOwn(expected, key),
    ),
  );
  assert.deepEqual(actual, expected);
  const absent = ['GOTRUE_SESSIONS_TAGS', 'GOTRUE_SESSIONS_ALLOW_LOW_AAL'];
  for (const key of absent) {
    assert.ok(configuration.Env.every((entry) => !entry.startsWith(key + '=')));
  }
  assert.deepEqual(configuration.Cmd, ['auth']);
  receipt.nativePolicy = { environment: actual, absent, command: configuration.Cmd };
}

function disposableNativeToken(role) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const data = [
    part({ alg: 'HS256', typ: 'JWT' }),
    part({ role, exp: Math.floor(Date.now() / 1000) + 180 }),
  ].join('.');
  return data + '.' + createHmac('sha256', jwtSecret).update(data).digest('base64url');
}

function trial(name, action, expected) {
  assert.throws(action, expected);
  receipt.negatives.push(name);
}

function pinnedImage(reference, inputs) {
  const image = inspect('image', reference);
  assert.match(image.Id, /^sha256:[a-f0-9]{64}$/);
  if (inputs) {
    assert.equal(image.Config.Labels?.['shifaa.verify.inputs'], inputs);
  } else {
    assert.ok(image.RepoDigests.includes(reference), 'Image digest could not be verified');
  }
  assert.deepEqual(Object.keys(image.Config.Volumes ?? {}), []);
  return image.Id;
}

function verifyRestore(db, restore) {
  assert.notEqual(db.id, restore.id);
  assert.notEqual(db.system, restore.system);
  assert.equal(restore.network, 'none');
  const dump = exec(db, [
    'pg_dump',
    '-U',
    'supabase_admin',
    '-d',
    'postgres',
    '--schema=f012_admission',
    '--no-owner',
    '--no-privileges',
  ]);
  assert.ok(dump.includes('CREATE TABLE f012_admission.person'));
  // The throwaway target requires the replica policy role; no login is needed.
  sql(restore, 'create role f012_probe nologin;\n');
  sql(restore, dump);
  const readRows = 'select subject,person,hits from f012_admission.person order by subject;\n';
  const original = sql(db, readRows).trim();
  const rows = original.split('\n').map((row) => row.split('|'));
  assert.equal(rows.length, 2);
  for (const [subject, person, hits] of rows) {
    assert.ok(
      receipt.syntheticSessions.some(
        (entry) => entry.subject === subject && entry.person === person,
      ),
    );
    assert.equal(hits, subject === receipt.syntheticSessions[0].subject ? '1' : '2');
  }
  assert.equal(sql(restore, readRows).trim(), original);
  receipt.restore = {
    rows: rows.length,
    exactMatch: true,
    dumpSha256: createHash('sha256').update(dump).digest('hex'),
  };
}

function teardown() {
  for (const c of [...receipt.containers].reverse()) {
    checkContainer(c);
    docker(['rm', '-f', c.id]);
  }
  checkNetwork();
  docker(['network', 'rm', networkId]);
}

function observeSqlCommand(db) {
  assert.equal(checkContainer(db).State.Running, true);
  return [
    ...settings.prefix,
    'exec',
    '-i',
    db.id,
    'psql',
    '-XAt',
    '--set=ON_ERROR_STOP=1',
    '-U',
    'supabase_admin',
    '-d',
    'postgres',
  ];
}

function observedSql(db, input) {
  const args = observeSqlCommand(db);
  const result = spawnSync(hostExecutable('docker', settings.options.env), args, {
    ...settings.options,
    input,
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 120_000,
    maxBuffer: 1024 * 1024,
  });
  const stdout = result.stdout?.toString() ?? '';
  const stderr = result.stderr?.toString() ?? '';
  receipt.commands.push({ args, exit: result.status });
  return { exit: result.status, stdout, stderr };
}

async function nativeAuthorityBaseline(db, probe, source, fixtures) {
  const fixture = readFileSync(safeSource(root, 'infra/db/tests/feature-012-native-guard.sql'));
  const catalog = observedSql(db, fixture);
  const receiptEntry = (receipt.nativeAuthorityBaseline = {
    fixtureSha256: createHash('sha256').update(fixture).digest('hex'),
    catalog,
    trials: [],
  });
  assert.equal(catalog.exit, 0, catalog.stderr);
  assert.match(catalog.stdout, /^probe_nobypass_nonowner\|t$/m);
  assert.match(catalog.stdout, /^probe_has_native_table_access\|f$/m);

  // bindFixtures validated both IDs and checked the relationship in Auth.
  const { subject, session } = fixtures[0];
  const userRow = `SELECT 'user', count(*) FROM (
    SELECT id FROM auth.users WHERE id = '${subject}' FOR SHARE
  ) locked;`;
  const sessionRow = `SELECT 'session', count(*) FROM (
    SELECT id FROM auth.sessions WHERE id = '${session}' AND user_id = '${subject}' FOR SHARE
  ) locked;`;
  const reader = userRow + '\n' + sessionRow;
  const mutations = [
    [
      'user ban',
      `UPDATE auth.users SET banned_until = clock_timestamp() + interval '1 minute'
       WHERE id = '${subject}';`,
    ],
    [
      'session removal',
      `DELETE FROM auth.sessions WHERE id = '${session}' AND user_id = '${subject}';`,
    ],
  ];
  for (const [name, mutation] of mutations) {
    const relation = name === 'user ban' ? 'users' : 'sessions';
    for (const writerFirst of [false, true]) {
      const trial = { name, writerFirst };
      receiptEntry.trials.push(trial);
      await observeNativeLockConflict(db, relation, reader, mutation, trial);
    }
  }
  const intact = observedSql(db, reader);
  receiptEntry.afterRollback = intact;
  assert.equal(intact.exit, 0, intact.stderr);
  assert.equal(intact.stdout, 'user|1\nsession|1\n');
  receiptEntry.localLogout = {};
  await observeNativeLogout(db, probe, source, reader, receiptEntry.localLogout);
}

async function observeNativeLogout(db, probe, source, reader, observation) {
  const holderArgs = observeSqlCommand(db);
  assert.equal(checkContainer(probe).State.Running, true);
  const cli = hostExecutable('docker', settings.options.env);
  const holder = spawn(cli, holderArgs, { ...settings.options, stdio: ['pipe', 'pipe', 'pipe'] });
  const holderClosed = once(holder, 'close');
  let holderOutput = '';
  let holderError = '';
  let readyTimeout;
  let logout;
  holder.stderr.setEncoding('utf8').on('data', (chunk) => (holderError += chunk));
  try {
    const ready = new Promise((resolve, reject) => {
      holder.stdout.setEncoding('utf8').on('data', (chunk) => {
        holderOutput += chunk;
        if (/^T010_LOGOUT_READY$/m.test(holderOutput)) resolve(true);
      });
      holder.stdin.on('error', reject);
      readyTimeout = setTimeout(() => reject(new Error('Logout holder did not start')), 10_000);
    });
    holder.stdin.write(`BEGIN;
      SET LOCAL idle_in_transaction_session_timeout = '15s';
      SET SESSION AUTHORIZATION supabase_auth_admin;
      SELECT 'holder', pg_backend_pid();
      ${reader}
      \\echo T010_LOGOUT_READY
    `);
    assert.equal(await Promise.race([ready, holderClosed]), true, holderError);
    assert.match(holderOutput, /^user\|1\nsession\|1$/m);
    const holderPid = holderOutput.match(/^holder\|(\d+)$/m)?.[1];
    assert.ok(holderPid);
    observation.holder = holderOutput;

    const args = [...settings.prefix, 'exec', '-i', probe.id, 'node', '-', 'local-logout'];
    const request = spawn(cli, args, { ...settings.options, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    request.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
    request.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
    logout = once(request, 'close').then(([exit]) => {
      receipt.commands.push({ args, exit });
      return { exit, stdout, stderr };
    });
    request.stdin.on('error', () => request.kill());
    request.stdin.end(source);

    const deadline = Date.now() + 2_000;
    while (Date.now() < deadline) {
      const wait = observedSql(
        db,
        `SELECT pid, usename, wait_event_type FROM pg_stat_activity
        WHERE usename = 'supabase_auth_admin' AND ${holderPid} = ANY(pg_blocking_pids(pid));`,
      );
      assert.equal(wait.exit, 0, wait.stderr);
      if (wait.stdout) {
        assert.match(wait.stdout, /^\d+\|supabase_auth_admin\|Lock\n$/);
        observation.nativeWait = wait.stdout;
        break;
      }
      await delay(80);
    }
  } finally {
    clearTimeout(readyTimeout);
    holder.stdin.end('ROLLBACK;\n');
    const [exit] = await holderClosed;
    receipt.commands.push({ args: holderArgs, exit });
    if (logout) observation.http = await logout;
    assert.equal(exit, 0, holderError);
  }
  assert.ok(observation.nativeWait, 'Did not observe GoTrue waiting on the native session holder');
  assert.equal(observation.http.exit, 0, observation.http.stderr);
  assert.deepEqual(JSON.parse(observation.http.stdout), { status: 204 });
  observation.afterLogout = observedSql(db, reader);
  assert.equal(observation.afterLogout.exit, 0, observation.afterLogout.stderr);
  assert.equal(observation.afterLogout.stdout, 'user|1\nsession|0\n');
}

async function observeNativeLockConflict(db, relation, reader, mutation, trial) {
  const { writerFirst } = trial;
  const args = observeSqlCommand(db);
  const holder = spawn(hostExecutable('docker', settings.options.env), args, {
    ...settings.options,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const closed = once(holder, 'close');
  let stdout = '';
  let stderr = '';
  let timeout;
  holder.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
  const contend = () =>
    observedSql(
      db,
      `\\set VERBOSITY verbose
        BEGIN;
        SET LOCAL lock_timeout = '500ms';
        SET LOCAL statement_timeout = '3s';
        SET SESSION AUTHORIZATION supabase_auth_admin;
        SELECT 'contender', pg_backend_pid(), session_user;
        ${writerFirst ? reader : mutation}
        ROLLBACK;`,
    );
  try {
    const ready = new Promise((resolve, reject) => {
      holder.stdout.setEncoding('utf8').on('data', (chunk) => {
        stdout += chunk;
        if (/^T010_HOLDER_READY$/m.test(stdout)) resolve(true);
      });
      holder.stdin.on('error', reject);
      timeout = setTimeout(() => reject(new Error('Native holder did not become ready')), 10_000);
    });
    holder.stdin.write(`
        BEGIN;
        SET LOCAL idle_in_transaction_session_timeout = '15s';
        SET LOCAL statement_timeout = '3s';
        SET SESSION AUTHORIZATION supabase_auth_admin;
        SELECT 'holder', pg_backend_pid(), session_user;
        ${writerFirst ? mutation : reader}
        \\echo T010_HOLDER_READY
      `);
    assert.equal(await Promise.race([ready, closed]), true, stderr);
    trial.holder = stdout;
    const blocked = (trial.blocked = contend());
    assert.match(stdout, writerFirst ? /^(?:UPDATE|DELETE) 1$/m : /^user\|1\nsession\|1$/m);
    const holderPid = stdout.match(/^holder\|(\d+)\|supabase_auth_admin$/m)?.[1];
    const contenderPid = blocked.stdout.match(/^contender\|(\d+)\|supabase_auth_admin$/m)?.[1];
    assert.ok(holderPid && contenderPid, 'Missing independent native backend evidence');
    assert.notEqual(holderPid, contenderPid);
    assert.equal(blocked.exit, 3, blocked.stdout);
    assert.match(blocked.stderr, /55P03:.*lock timeout/);
    assert.ok(blocked.stderr.includes('relation "' + relation + '"'), blocked.stderr);
  } finally {
    clearTimeout(timeout);
    holder.stdin.end('ROLLBACK;\n');
    const [exit] = await closed;
    receipt.commands.push({ args, exit });
    assert.equal(exit, 0, stderr);
  }
  const released = (trial.released = contend());
  assert.equal(released.exit, 0, released.stderr);
  assert.match(released.stdout, writerFirst ? /^user\|1\nsession\|1$/m : /^(?:UPDATE|DELETE) 1$/m);
  assert.match(released.stdout, /^ROLLBACK$/m);
}

async function withNativeFixtureLock(db, statement, trial, exercise, role = 'supabase_auth_admin') {
  const args = observeSqlCommand(db);
  const holder = spawn(hostExecutable('docker', settings.options.env), args, {
    ...settings.options,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const closed = once(holder, 'close');
  let stdout = '';
  let stderr = '';
  let timer;
  holder.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
  try {
    const ready = new Promise((resolve, reject) => {
      holder.stdout.setEncoding('utf8').on('data', (chunk) => {
        stdout += chunk;
        if (/^T010_NATIVE_FIXTURE_READY$/m.test(stdout)) resolve(true);
      });
      holder.stdin.on('error', reject);
      timer = setTimeout(() => reject(new Error('Native fixture lock was not ready')), 10_000);
    });
    holder.stdin.write(`BEGIN;
      SET LOCAL idle_in_transaction_session_timeout = '20s';
      SET LOCAL statement_timeout = '3s';
      SET SESSION AUTHORIZATION ${role};
      SELECT 'holder', pg_backend_pid();
      ${statement}
      \\echo T010_NATIVE_FIXTURE_READY
    `);
    assert.equal(await Promise.race([ready, closed]), true, stderr);
    trial.holder = stdout;
    const pid = stdout.match(/^holder\|(\d+)$/m)?.[1];
    assert.ok(pid);
    await exercise(pid);
  } finally {
    clearTimeout(timer);
    holder.stdin.end('ROLLBACK;\n');
    const [exit] = await closed;
    receipt.commands.push({ args, exit });
    assert.equal(exit, 0, stderr);
  }
}

async function nativeRefreshTrials(db, probe, source, fixtures) {
  const results = (receipt.nativeRefresh = { readerFirst: {}, refreshFirst: {} });
  const lockRows = ({ subject, session }) => `
    SELECT 'user', id FROM auth.users WHERE id = '${subject}' FOR SHARE;
    SELECT 'session', id FROM auth.sessions
      WHERE id = '${session}' AND user_id = '${subject}' FOR SHARE;`;
  const sessionState = ({ subject, session }) =>
    observedSql(
      db,
      `SELECT id, user_id, refreshed_at IS NOT NULL
      FROM auth.sessions WHERE id = '${session}' AND user_id = '${subject}';`,
    );
  const [first, second] = fixtures;
  const firstTrial = results.readerFirst;
  firstTrial.before = sessionState(first);
  assert.equal(firstTrial.before.exit, 0, firstTrial.before.stderr);
  assert.equal(firstTrial.before.stdout, `${first.session}|${first.subject}|f\n`);
  await withNativeFixtureLock(db, lockRows(first), firstTrial, () => {
    assert.match(firstTrial.holder, /^user\|.+\nsession\|.+$/m);
    firstTrial.exhausted = JSON.parse(
      exec(probe, ['node', '-', 'native-refresh'], { input: source }),
    );
    firstTrial.whileHeld = sessionState(first);
    assert.deepEqual(firstTrial.exhausted, { status: 409 });
    assert.deepEqual(firstTrial.whileHeld, firstTrial.before);
  });
  const success = { status: 200, sessionBinding: true, refreshIssued: true };
  firstTrial.retry = JSON.parse(exec(probe, ['node', '-', 'native-refresh'], { input: source }));
  assert.deepEqual(firstTrial.retry, success);
  firstTrial.after = sessionState(first);
  assert.equal(firstTrial.after.exit, 0, firstTrial.after.stderr);
  assert.equal(firstTrial.after.stdout, `${first.session}|${first.subject}|t\n`);

  const secondTrial = results.refreshFirst;
  let pendingRefresh;
  try {
    // The pinned refresh writes its audit entry only after locking the session.
    await withNativeFixtureLock(
      db,
      'LOCK TABLE auth.audit_log_entries IN SHARE MODE;',
      secondTrial,
      async (auditHolderPid) => {
        assert.equal(checkContainer(probe).State.Running, true);
        const args = [
          ...settings.prefix,
          'exec',
          '-i',
          probe.id,
          'node',
          '-',
          'native-refresh-second',
        ];
        const cli = hostExecutable('docker', settings.options.env);
        const request = spawn(cli, args, { ...settings.options, stdio: ['pipe', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        request.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
        request.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
        pendingRefresh = once(request, 'close').then(([exit]) => {
          receipt.commands.push({ args, exit });
          return { exit, stdout, stderr };
        });
        request.stdin.on('error', () => request.kill());
        request.stdin.end(source);
        const deadline = Date.now() + 4_000;
        while (Date.now() < deadline) {
          const wait = observedSql(
            db,
            `SELECT pid, wait_event_type FROM pg_stat_activity
              WHERE usename = 'supabase_auth_admin'
                AND ${auditHolderPid} = ANY(pg_blocking_pids(pid));`,
          );
          assert.equal(wait.exit, 0, wait.stderr);
          if (wait.stdout) {
            secondTrial.refreshWait = wait;
            break;
          }
          await delay(80);
        }
        assert.match(secondTrial.refreshWait?.stdout ?? '', /^\d+\|Lock\n$/);
        secondTrial.reader = observedSql(
          db,
          `\\set VERBOSITY verbose
          BEGIN;
          SET LOCAL lock_timeout = '500ms';
          SET LOCAL statement_timeout = '3s';
          SET SESSION AUTHORIZATION supabase_auth_admin;
          SELECT 'reader', pg_backend_pid();
          ${lockRows(second)}
          ROLLBACK;`,
        );
        assert.equal(secondTrial.reader.exit, 3, secondTrial.reader.stdout);
        assert.match(secondTrial.reader.stderr, /55P03:.*lock timeout/);
        assert.match(secondTrial.reader.stderr, /relation "sessions"/);
        assert.match(secondTrial.reader.stdout, new RegExp('^user\\|' + second.subject + '$', 'm'));
      },
    );
  } finally {
    if (pendingRefresh) secondTrial.http = await pendingRefresh;
  }
  assert.equal(secondTrial.http.exit, 0, secondTrial.http.stderr);
  assert.deepEqual(JSON.parse(secondTrial.http.stdout), success);
  secondTrial.retry = observedSql(db, lockRows(second));
  assert.equal(secondTrial.retry.exit, 0, secondTrial.retry.stderr);
  assert.equal(secondTrial.retry.stdout, `user|${second.subject}\nsession|${second.session}\n`);
  secondTrial.after = sessionState(second);
  assert.equal(secondTrial.after.exit, 0, secondTrial.after.stderr);
  assert.equal(secondTrial.after.stdout, `${second.session}|${second.subject}|t\n`);
}

async function nativeLogoutFirstTrial(db, probe, source, { subject, session }) {
  const trial = (receipt.nativeLogoutFirst = {});
  // Hold a disposable AFTER DELETE barrier to observe the real logout before commit.
  const barrier = observedSql(
    db,
    `CREATE FUNCTION auth.t010_logout_barrier() RETURNS trigger
      LANGUAGE plpgsql SET search_path = pg_catalog AS $fixture$
      BEGIN PERFORM pg_advisory_xact_lock(7412, 10); RETURN NULL; END $fixture$;
    CREATE TRIGGER t010_logout_barrier AFTER DELETE ON auth.sessions FOR EACH ROW
      WHEN (OLD.id = '${session}'::uuid AND OLD.user_id = '${subject}'::uuid)
      EXECUTE FUNCTION auth.t010_logout_barrier();`,
  );
  trial.barrier = barrier;
  assert.equal(barrier.exit, 0, barrier.stderr);
  const read = `SELECT 'user', id FROM auth.users WHERE id = '${subject}' FOR SHARE;
    SELECT 'session', id FROM auth.sessions
      WHERE id = '${session}' AND user_id = '${subject}' FOR SHARE;`;
  let logout;
  try {
    await withNativeFixtureLock(
      db,
      'SELECT pg_advisory_xact_lock(7412, 10);',
      trial,
      async (pid) => {
        assert.equal(checkContainer(probe).State.Running, true);
        const args = [...settings.prefix, 'exec', '-i', probe.id, 'node', '-', 'local-logout-held'];
        const cli = hostExecutable('docker', settings.options.env);
        const request = spawn(cli, args, { ...settings.options, stdio: ['pipe', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        request.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
        request.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
        logout = once(request, 'close').then(([exit]) => {
          receipt.commands.push({ args, exit });
          return { exit, stdout, stderr };
        });
        request.stdin.on('error', () => request.kill());
        request.stdin.end(source);

        const deadline = Date.now() + 4_000;
        while (Date.now() < deadline) {
          const wait = observedSql(
            db,
            `SELECT pid, wait_event FROM pg_stat_activity WHERE usename = 'supabase_auth_admin'
            AND ${pid} = ANY(pg_blocking_pids(pid));`,
          );
          assert.equal(wait.exit, 0, wait.stderr);
          if (wait.stdout) {
            trial.logoutWait = wait;
            break;
          }
          await delay(80);
        }
        assert.match(trial.logoutWait?.stdout ?? '', /^\d+\|advisory\n$/);
        trial.reader = observedSql(
          db,
          `\\set VERBOSITY verbose
          BEGIN;
          SET LOCAL lock_timeout = '500ms';
          SET LOCAL statement_timeout = '3s';
          SET SESSION AUTHORIZATION supabase_auth_admin;
          SELECT 'reader', pg_backend_pid();
          ${read}
          ROLLBACK;`,
        );
        assert.equal(trial.reader.exit, 3, trial.reader.stdout);
        assert.match(trial.reader.stderr, /55P03:.*lock timeout/);
        assert.match(trial.reader.stderr, /relation "sessions"/);
        assert.ok(trial.reader.stdout.includes(`user|${subject}\n`));
        assert.notEqual(
          trial.reader.stdout.match(/^reader\|(\d+)$/m)?.[1],
          trial.logoutWait.stdout.split('|')[0],
        );
      },
    );
  } finally {
    if (logout) trial.http = await logout;
  }
  assert.equal(trial.http.exit, 0, trial.http.stderr);
  assert.deepEqual(JSON.parse(trial.http.stdout), { status: 204 });
  trial.afterCommit = observedSql(db, read);
  assert.equal(trial.afterCommit.exit, 0, trial.afterCommit.stderr);
  assert.equal(trial.afterCommit.stdout, `user|${subject}\n`);
}

function startNativeMutation(probe, source, operation, fixtureIndex) {
  assert.equal(checkContainer(probe).State.Running, true);
  const args = [
    ...settings.prefix,
    'exec',
    '-i',
    probe.id,
    'node',
    '-',
    'native-mutation',
    operation,
    String(fixtureIndex),
  ];
  const cli = hostExecutable('docker', settings.options.env);
  const request = spawn(cli, args, { ...settings.options, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  request.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
  request.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
  const closed = once(request, 'close').then(([exit]) => {
    receipt.commands.push({ args, exit });
    return { exit, stdout, stderr };
  });
  request.stdin.on('error', () => request.kill());
  request.stdin.end(source);
  return closed;
}

async function waitForNativeWriter(db, holderPid, expectedEvent) {
  assert.match(holderPid, /^\d+$/);
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const wait = observedSql(
      db,
      `SELECT pid, wait_event FROM pg_stat_activity WHERE usename = 'supabase_auth_admin'
        AND ${holderPid} = ANY(pg_blocking_pids(pid));`,
    );
    assert.equal(wait.exit, 0, wait.stderr);
    if (wait.stdout) {
      assert.match(wait.stdout, expectedEvent);
      return wait;
    }
    await delay(80);
  }
  throw new Error('Pinned Auth writer did not wait on the expected holder');
}

async function nativeMutationTrials(db, probe, source, fixtures, operation) {
  const result = (receipt.nativeMutation = { operation, readerFirst: {}, writerFirst: {} });
  const details =
    operation === 'ban'
      ? []
      : JSON.parse(
          exec(probe, ['node', '-', 'prepare-native-mutation', operation], { input: source }),
        );
  result.prepared = details;
  const targetsUser = operation !== 'downgrade';
  const relation = targetsUser ? 'users' : 'sessions';
  const initial = { ban: 'f|1\n', downgrade: 'aal2|1\n', recovery: '1|1\n' }[operation];
  const expected = { ban: 't|1\n', downgrade: 'aal1|0\n', recovery: '0|1\n' }[operation];
  const expectedHttp =
    operation === 'downgrade' ? { status: 200 } : { status: 200, previousLogin: 400 };
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  for (const fixtureIndex of [0, 1]) {
    const { subject, session } = fixtures[fixtureIndex];
    const trial = fixtureIndex === 0 ? result.readerFirst : result.writerFirst;
    const detail = details[fixtureIndex];
    const fixtureId = detail?.factor ?? detail?.recoverySession;
    if (detail) assert.match(fixtureId, uuid);
    const boundSession = `user_id = '${subject}' AND id = '${session}'`;
    const lockRows = `
      SELECT 'user', id FROM auth.users WHERE id = '${subject}' FOR SHARE;
      SELECT 'session', id FROM auth.sessions WHERE ${boundSession} FOR SHARE;`;
    const readState = {
      ban: `SELECT coalesce(banned_until > clock_timestamp(), false),
        (SELECT count(*) FROM auth.sessions WHERE ${boundSession})
        FROM auth.users WHERE id = '${subject}';`,
      downgrade: `SELECT aal, (SELECT count(*) FROM auth.mfa_factors
        WHERE id = '${fixtureId}' AND user_id = '${subject}') FROM auth.sessions WHERE ${boundSession};`,
      recovery: `SELECT count(*) FILTER (WHERE id = '${session}'),
        count(*) FILTER (WHERE id = '${fixtureId}') FROM auth.sessions WHERE user_id = '${subject}';`,
    }[operation];
    trial.before = observedSql(db, readState);
    assert.equal(trial.before.exit, 0, trial.before.stderr);
    assert.equal(trial.before.stdout, initial);

    let mutation;
    try {
      if (fixtureIndex === 0) {
        await withNativeFixtureLock(db, lockRows, trial, async (holderPid) => {
          assert.match(trial.holder, /^user\|[\da-f-]+\nsession\|[\da-f-]+$/m);
          mutation = startNativeMutation(probe, source, operation, fixtureIndex);
          trial.wait = await waitForNativeWriter(db, holderPid, /^\d+\|(transactionid|tuple)\n$/);
          assert.deepEqual(observedSql(db, readState), trial.before);
        });
      } else {
        const target = targetsUser ? subject : session;
        const changedColumn = {
          ban: 'banned_until',
          downgrade: 'aal',
          recovery: 'encrypted_password',
        }[operation];
        trial.barrier = observedSql(
          db,
          `CREATE FUNCTION auth.t010_mutation_barrier() RETURNS trigger
            LANGUAGE plpgsql SET search_path = pg_catalog AS $fixture$
            BEGIN PERFORM pg_advisory_xact_lock(7412, 11); RETURN NULL; END $fixture$;
          CREATE TRIGGER t010_mutation_barrier AFTER UPDATE OF ${changedColumn}
            ON auth.${relation} FOR EACH ROW WHEN (OLD.id = '${target}'::uuid)
            EXECUTE FUNCTION auth.t010_mutation_barrier();`,
        );
        assert.equal(trial.barrier.exit, 0, trial.barrier.stderr);
        await withNativeFixtureLock(
          db,
          'SELECT pg_advisory_xact_lock(7412, 11);',
          trial,
          async (holderPid) => {
            mutation = startNativeMutation(probe, source, operation, fixtureIndex);
            trial.wait = await waitForNativeWriter(db, holderPid, /^\d+\|advisory\n$/);
            trial.reader = observedSql(
              db,
              `\\set VERBOSITY verbose
            BEGIN;
            SET LOCAL lock_timeout = '500ms';
            SET LOCAL statement_timeout = '3s';
            SET SESSION AUTHORIZATION supabase_auth_admin;
            SELECT 'reader', pg_backend_pid();
            ${lockRows}
            ROLLBACK;`,
            );
            assert.equal(trial.reader.exit, 3, trial.reader.stdout);
            assert.match(trial.reader.stderr, /55P03:.*lock timeout/);
            assert.ok(trial.reader.stderr.includes('relation "' + relation + '"'));
            const readerPid = trial.reader.stdout.match(/^reader\|(\d+)$/m)?.[1];
            assert.ok(readerPid);
            assert.notEqual(readerPid, trial.wait.stdout.split('|')[0]);
            assert.deepEqual(observedSql(db, readState), trial.before);
          },
        );
      }
    } finally {
      if (mutation) trial.http = await mutation;
    }
    assert.equal(trial.http.exit, 0, trial.http.stderr);
    assert.deepEqual(JSON.parse(trial.http.stdout), expectedHttp);
    trial.after = observedSql(db, readState);
    assert.equal(trial.after.exit, 0, trial.after.stderr);
    assert.equal(trial.after.stdout, expected);
    trial.freshReader = observedSql(db, lockRows);
    assert.equal(trial.freshReader.exit, 0, trial.freshReader.stderr);
    assert.ok(trial.freshReader.stdout.includes(`user|${subject}\n`));
    assert.equal(
      trial.freshReader.stdout.includes(`session|${session}\n`),
      operation !== 'recovery',
    );
  }
}

async function nativeDeadlineTrials(db, { subject, session }) {
  const results = (receipt.nativeDeadlines = {});
  const setExpiry = observedSql(
    db,
    `UPDATE auth.sessions
    SET not_after = clock_timestamp() + interval '7 seconds'
    WHERE id = '${session}' AND user_id = '${subject}'
    RETURNING not_after::text;`,
  );
  assert.equal(setExpiry.exit, 0, setExpiry.stderr);
  const expiry = setExpiry.stdout.trim().split('\n')[0];
  assert.match(expiry, /^[\d +:.-]+$/);
  results.deadline = expiry;
  results.boundary = observedSql(
    db,
    `
    SELECT clock.as_of < candidate.not_after
    FROM auth.sessions candidate
    CROSS JOIN LATERAL (VALUES
      (1, candidate.not_after - interval '1 microsecond'),
      (2, candidate.not_after),
      (3, candidate.not_after + interval '1 microsecond')
    ) clock(ordinal, as_of)
    WHERE candidate.id = '${session}' AND candidate.user_id = '${subject}'
    ORDER BY clock.ordinal;`,
  );
  assert.equal(results.boundary.exit, 0, results.boundary.stderr);
  assert.equal(results.boundary.stdout, 't\nf\nf\n');

  let pendingReader;
  try {
    await withNativeFixtureLock(
      db,
      `SELECT id FROM auth.sessions WHERE id = '${session}' FOR UPDATE;`,
      results,
      async (holderPid) => {
        const args = observeSqlCommand(db);
        const reader = spawn(hostExecutable('docker', settings.options.env), args, {
          ...settings.options,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = '';
        reader.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
        reader.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
        pendingReader = once(reader, 'close').then(([exit]) => {
          receipt.commands.push({ args, exit });
          return { exit, stdout, stderr };
        });
        reader.stdin.on('error', () => reader.kill());
        reader.stdin.end(`BEGIN;
          SET LOCAL statement_timeout = '12s';
          SET SESSION AUTHORIZATION supabase_auth_admin;
          SELECT 'reader', pg_backend_pid();
          SELECT id FROM auth.users WHERE id = '${subject}' FOR SHARE;
          WITH retained AS MATERIALIZED (
            SELECT not_after FROM auth.sessions
            WHERE id = '${session}' AND user_id = '${subject}' FOR SHARE
          )
          SELECT 'deadline', statement_timestamp() < not_after, clock_timestamp() < not_after
          FROM retained;
          ROLLBACK;`);
        const deadline = Date.now() + 4_000;
        while (Date.now() < deadline) {
          const wait = observedSql(
            db,
            `SELECT pid, wait_event_type FROM pg_stat_activity
              WHERE ${holderPid} = ANY(pg_blocking_pids(pid));`,
          );
          assert.equal(wait.exit, 0, wait.stderr);
          if (wait.stdout) {
            results.readerWait = wait;
            break;
          }
          await delay(80);
        }
        assert.match(results.readerWait?.stdout ?? '', /^\d+\|Lock\n$/);
        results.advance = observedSql(
          db,
          `SET statement_timeout = '10s'; SELECT pg_sleep_until('${expiry}'::timestamptz);`,
        );
        assert.equal(results.advance.exit, 0, results.advance.stderr);
      },
    );
  } finally {
    if (pendingReader) results.reader = await pendingReader;
  }
  assert.equal(results.reader.exit, 0, results.reader.stderr);
  assert.equal(
    results.readerWait.stdout.split('|')[0],
    results.reader.stdout.match(/^reader\|(\d+)$/m)?.[1],
  );
  assert.match(results.reader.stdout, /^deadline\|t\|f$/m);
}

function applySealedF011(db, coreApiPeers) {
  if (coreApiPeers) {
    const [auth, probe, gateway, mail] = coreApiPeers;
    const peers = !auth
      ? [db, probe]
      : mail
        ? [db, mail, auth, gateway, probe]
        : [db, auth, ...(gateway ? [gateway] : []), probe];
    assert.deepEqual(
      peers.map(({ role }) => role),
      !auth
        ? ['db', 'probe']
        : mail
          ? ['db', 'mailpit', 'auth', 'kong', 'probe']
          : gateway
            ? ['db', 'auth', 'kong', 'probe']
            : ['db', 'auth', 'probe'],
    );
    assert.deepEqual(
      receipt.containers.map(({ id }) => id),
      peers.map(({ id }) => id),
    );
    for (const resource of peers) {
      assert.equal(resource.network, networkId);
      assert.equal(checkContainer(resource).State.Running, true);
    }
  } else {
    assert.equal(db.network, 'none');
  }
  const predecessor = 'fbd2b5312a5038aad21db0001a17dac22bdcbf7e';
  const files = git(root, ['ls-tree', '--name-only', predecessor, 'supabase/migrations/'])
    .toString()
    .trim()
    .split(/\r?\n/);
  assert.equal(files.length, 38);
  receipt.predecessor = { commit: predecessor, migrations: [] };
  for (const path of files) {
    assert.match(path, /^supabase\/migrations\/\d{14}_[a-z0-9_]+\.sql$/);
    const bytes = git(root, ['show', predecessor + ':' + path]);
    const result = observedSql(db, bytes);
    receipt.predecessor.migrations.push({
      path,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      exit: result.exit,
      stderr: result.stderr,
    });
    assert.equal(result.exit, 0, path);
  }
}

async function nativeRetainedGuardTrials(db, auth, probe, source, fixtures) {
  applySealedF011(db, [auth, probe]);
  const result = (receipt.nativeRetainedGuard = { migrations: [], cases: {} });
  for (const path of [
    'supabase/migrations/20261112001200_f012_source_admission.sql',
    'supabase/migrations/20261112001201_f012_native_guard.sql',
  ]) {
    const bytes = readFileSync(safeSource(root, path));
    const migration = observedSql(db, bytes);
    result.migrations.push({
      path,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      ...migration,
    });
    assert.equal(migration.exit, 0, migration.stderr);
  }
  const [fixture, other] = fixtures;
  const deployment = randomUUID();
  const epoch = randomUUID();
  const seeded = observedSql(
    db,
    `INSERT INTO platform.f012_source_admission VALUES ('${deployment}', '${epoch}');
      SET SESSION AUTHORIZATION shifaa_api;
      SELECT person_id FROM platform.register_identity_onboarding(
        '${fixture.subject}', 'native-guard-${fixture.subject}', 'en-EG'
      );
      SELECT person_id FROM platform.register_identity_onboarding(
        '${other.subject}', 'native-guard-${other.subject}', 'en-EG'
      );
      RESET SESSION AUTHORIZATION;
      SELECT instance_id FROM auth.users WHERE id = '${fixture.subject}';`,
  );
  result.seed = seeded;
  assert.equal(seeded.exit, 0, seeded.stderr);
  const [person, otherPerson, instance] = seeded.stdout
    .trim()
    .split('\n')
    .filter((line) => /^[\da-f-]{36}$/.test(line));
  assert.ok(person && otherPerson && instance, 'Expected exact native instance and both mappings');

  const admission = `SELECT platform.f012_lock_admission_v1('${deployment}', '${epoch}', false);`;
  const facility = randomUUID();
  const context = (actorPerson, role = 'PAT', aal = 1) => `
    SET LOCAL shifaa.person_id = '${actorPerson}';
    SET LOCAL shifaa.principal = '${fixture.subject}';
    SET LOCAL shifaa.session_id = '${fixture.session}';
    SET LOCAL shifaa.aal = '${aal}';
    SET LOCAL shifaa.actor_role = '${role}';
    SET LOCAL shifaa.action = 'getPrescription';
    SET LOCAL shifaa.facility_id = '${role === 'PAT' ? '' : facility}';
    SET LOCAL shifaa.purposes = 'synthetic.feature012';`;
  const guard = ({
    actorPerson = person,
    nativeInstance = instance,
    nativeSession = fixture.session,
    expiresAt = 'floor(extract(epoch from clock_timestamp()))::bigint + 60',
    aal = 1,
    totpAt = 'NULL',
    profile = 'subject_projection_read',
  } = {}) => `SELECT platform.f012_retain_native_authority_v1(
      '${deployment}', '${epoch}', '${nativeInstance}', '${fixture.subject}',
      '${nativeSession}', '${actorPerson}', ${aal}, ${expiresAt}, ${totpAt},
      '${profile}', 'getPrescription',
      ${profile === 'workforce_sensitive' ? "'" + facility + "'" : 'NULL'}, 'synthetic.feature012', NULL
    );`;
  function execute(name, statement, expected = null, role = 'shifaa_api') {
    const observed = observedSql(
      db,
      `\\set VERBOSITY verbose
        BEGIN; SET SESSION AUTHORIZATION ${role};
        SET LOCAL lock_timeout = '500ms'; SET LOCAL statement_timeout = '3s';
        SELECT 'contender', pg_backend_pid();
        ${statement}
        COMMIT;`,
    );
    result.cases[name] = observed;
    if (expected) {
      assert.equal(observed.exit, 3, observed.stdout);
      assert.match(observed.stderr, expected);
    } else {
      assert.equal(observed.exit, 0, observed.stderr);
      assert.match(observed.stdout, /^COMMIT$/m);
    }
    return observed;
  }
  const denied = /42501:/;
  execute('current subject at AAL1', admission + context(person) + guard());
  execute('missing retained admission', context(person) + guard(), denied);
  execute('missing trusted context', admission + guard(), denied);
  execute(
    'substituted case context',
    admission + context(person) + `SET LOCAL shifaa.case_id = '${randomUUID()}';` + guard(),
    denied,
  );
  const absentSession = randomUUID();
  execute(
    'bound session row is absent',
    admission +
      context(person).replace(fixture.session, absentSession) +
      guard({ nativeSession: absentSession }),
    denied,
  );
  execute(
    'signed subject and mapped person mismatch',
    admission + context(otherPerson) + guard({ actorPerson: otherPerson }),
    denied,
  );
  execute(
    'session context mismatch',
    admission + context(person) + guard({ nativeSession: other.session }),
    denied,
  );
  execute(
    'cross-subject session row',
    admission +
      context(person).replace(fixture.session, other.session) +
      guard({ nativeSession: other.session }),
    denied,
  );
  execute(
    'instance mismatch',
    admission + context(person) + guard({ nativeInstance: randomUUID() }),
    denied,
  );
  execute(
    'workforce cannot fall back to subject',
    admission + context(person, 'CLN') + guard(),
    denied,
  );
  execute(
    'access expiry equality',
    admission +
      context(person) +
      guard({ expiresAt: 'floor(extract(epoch from clock_timestamp()))::bigint' }),
    denied,
  );
  for (const role of ['anon', 'authenticated', 'service_role', 'shifaa_worker']) {
    execute(
      `${role} cannot execute with matching settings`,
      context(person) + guard(),
      denied,
      role,
    );
  }
  execute('Core API cannot assume executor role', 'SET ROLE shifaa_f012_native_executor;', denied);
  execute('Core API cannot read Auth users', 'SELECT id FROM auth.users;', denied);
  execute('Core API cannot read Auth sessions', 'SELECT id FROM auth.sessions;', denied);
  execute('Core API cannot update Auth users', 'UPDATE auth.users SET id = id;', denied);
  execute('Core API cannot update Auth sessions', 'UPDATE auth.sessions SET id = id;', denied);
  const boundRows = `SET LOCAL shifaa.f012_bound_subject = '${fixture.subject}';
    SET LOCAL shifaa.f012_bound_session = '${fixture.session}';`;
  const executor = 'shifaa_f012_native_executor';
  for (const [relation, id] of [
    ['users', fixture.subject],
    ['sessions', fixture.session],
  ]) {
    const visible = execute(
      `executor sees only the bound ${relation} row`,
      boundRows + `SELECT id FROM auth.${relation};`,
      null,
      executor,
    );
    assert.deepEqual(visible.stdout.match(/^[\da-f-]{36}$/gm), [id]);
    execute(
      `executor RLS rejects an actual ${relation} update`,
      boundRows + `UPDATE auth.${relation} SET id = id WHERE id = '${id}';`,
      /42501:.*row-level security/,
      executor,
    );
  }
  const patientRead = admission + context(person) + guard();
  const timeout = /55P03:.*lock timeout/;
  result.locks = {};
  for (const [relation, write] of [
    [
      'users',
      `UPDATE auth.users SET banned_until = clock_timestamp() + interval '1 minute' WHERE id = '${fixture.subject}';`,
    ],
    [
      'sessions',
      `UPDATE auth.sessions SET not_after = clock_timestamp() WHERE id = '${fixture.session}';`,
    ],
  ]) {
    const evidence = (result.locks[relation] = { guardFirst: {}, writerFirst: {} });
    const proveConflict = (name, statement, role, pid) => {
      const contender = execute(name, statement, timeout, role);
      assert.match(contender.stderr, new RegExp('relation "' + relation + '"'));
      assert.notEqual(contender.stdout.match(/^contender\|(\d+)$/m)?.[1], pid);
    };
    await withNativeFixtureLock(
      db,
      patientRead,
      evidence.guardFirst,
      (pid) =>
        proveConflict(`guard-first ${relation} writer waits`, write, 'supabase_auth_admin', pid),
      'shifaa_api',
    );
    await withNativeFixtureLock(db, write, evidence.writerFirst, (pid) =>
      proveConflict(`writer-first ${relation} guard waits`, patientRead, 'shifaa_api', pid),
    );
    execute(`fresh retry after ${relation} rollback`, patientRead);
  }

  result.mfa = JSON.parse(
    exec(probe, ['node', '-', 'prepare-native-mutation', 'downgrade'], { input: source }),
  );
  assert.equal(result.mfa[0].verifiedAal, 'aal2');
  const workforce = (totpAt) =>
    admission +
    context(person, 'CLN', 2) +
    guard({ aal: 2, profile: 'workforce_sensitive', totpAt });
  const seconds = 'floor(extract(epoch from statement_timestamp()))::bigint';
  execute('native AAL2 with recent TOTP', workforce(seconds + ' - 120'));
  execute(
    'native AAL2 at inclusive five-minute TOTP boundary',
    "SELECT pg_sleep_until(date_trunc('second', clock_timestamp()) + interval '1 second');" +
      workforce(seconds + ' - 300'),
  );
  execute('workforce without qualifying TOTP', workforce('NULL'), denied);
  execute('workforce with stale TOTP', workforce(seconds + ' - 301'), denied);
  execute('workforce with future TOTP', workforce(seconds + ' + 5'), denied);
  execute('AAL1 claim no longer matches current native session', patientRead, denied);

  // The existing idempotency row is claimed before native locks, then its
  // synthetic response can be read only after the same transaction retains them.
  const responseMarker = randomUUID();
  const principalHash = randomBytes(32).toString('hex');
  const requestHash = randomBytes(32).toString('hex');
  const keyHash = randomBytes(32).toString('hex');
  const responseId = randomUUID();
  const scope = `SET LOCAL shifaa.principal_hash = '${principalHash}';`;
  const retainedWorkforce =
    context(person, 'CLN', 2) +
    guard({ aal: 2, profile: 'workforce_sensitive', totpAt: seconds + ' - 120' });
  execute(
    'guarded synthetic idempotent result',
    admission +
      scope +
      `
    INSERT INTO platform.idempotency_records
      (id, principal_type, principal_hash, method, route_template, key_hash,
       request_hash, state, expires_at)
    VALUES ('${responseId}', 'sha256-v1', '${principalHash}', 'POST', '/synthetic-f012-guard',
      '${keyHash}', '${requestHash}', 'processing', clock_timestamp() + interval '1 minute');` +
      retainedWorkforce +
      `
    UPDATE platform.idempotency_records
    SET state = 'completed', response_status = 200,
        response_body = jsonb_build_object('marker', '${responseMarker}')
    WHERE id = '${responseId}' AND state = 'processing';`,
  );
  const replay =
    admission +
    scope +
    `
    SELECT id FROM platform.idempotency_records
    WHERE id = '${responseId}' AND request_hash = '${requestHash}' FOR UPDATE;` +
    retainedWorkforce +
    `
    SELECT response_body->>'marker' FROM platform.idempotency_records
    WHERE id = '${responseId}' AND state = 'completed';`;
  const currentReplay = execute('fresh authority can replay original synthetic result', replay);
  assert.ok(currentReplay.stdout.split('\n').includes(responseMarker));
  result.downgrade = await startNativeMutation(probe, source, 'downgrade', 0);
  assert.equal(result.downgrade.exit, 0, result.downgrade.stderr);
  assert.equal(JSON.parse(result.downgrade.stdout).status, 200);
  execute(
    'stale workforce claim after committed native downgrade',
    workforce(seconds + ' - 120'),
    denied,
  );
  execute('current subject after committed native downgrade', patientRead);
  const revokedReplay = execute(
    'downgraded authority cannot replay original result',
    replay,
    denied,
  );
  assert.ok(!revokedReplay.stdout.includes(responseMarker));
  result.replayReceipt = observedSql(
    db,
    `SELECT count(*), min(state) FROM platform.idempotency_records WHERE id = '${responseId}';`,
  );
  assert.equal(result.replayReceipt.stdout, '1|completed\n', result.replayReceipt.stderr);
  await nativeGuardExpiryAfterWait(
    db,
    fixture.session,
    (deadline) => admission + context(person) + guard({ expiresAt: deadline }),
    (result.expiryAfterWait = {}),
  );
  const endSession = execute(
    'fixture stores elapsed native NotAfter',
    `UPDATE auth.sessions SET not_after = clock_timestamp() WHERE id = '${fixture.session}';`,
    null,
    'supabase_auth_admin',
  );
  assert.match(endSession.stdout, /^UPDATE 1$/m);
  execute('current JWT cannot outlive native NotAfter', patientRead, denied);
}

async function nativeGuardExpiryAfterWait(db, session, guard, trial) {
  const expiry = sql(db, 'select floor(extract(epoch from clock_timestamp()))::bigint + 7;').trim();
  assert.match(expiry, /^\d+$/);
  let pending;
  try {
    await withNativeFixtureLock(
      db,
      `SELECT id FROM auth.sessions WHERE id = '${session}' FOR UPDATE;`,
      trial,
      async (holderPid) => {
        const args = observeSqlCommand(db);
        const reader = spawn(hostExecutable('docker', settings.options.env), args, {
          ...settings.options,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = '';
        reader.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
        reader.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
        pending = once(reader, 'close').then(([exit]) => {
          receipt.commands.push({ args, exit });
          return { exit, stdout, stderr };
        });
        reader.stdin.on('error', () => reader.kill());
        reader.stdin.end(`\\set VERBOSITY verbose
          BEGIN; SET LOCAL statement_timeout = '12s';
          SET SESSION AUTHORIZATION shifaa_api;
          SELECT 'reader', pg_backend_pid(), floor(extract(epoch from clock_timestamp()))::bigint < ${expiry};
          ${guard(expiry)}
          SELECT 'effect admitted';
          COMMIT;`);
        const waitDeadline = Date.now() + 4_000;
        while (Date.now() < waitDeadline) {
          const wait = observedSql(
            db,
            `SELECT pid, wait_event_type FROM pg_stat_activity
            WHERE ${holderPid} = ANY(pg_blocking_pids(pid));`,
          );
          assert.equal(wait.exit, 0, wait.stderr);
          if (wait.stdout) {
            trial.wait = wait;
            break;
          }
          await delay(80);
        }
        assert.match(trial.wait?.stdout ?? '', /^\d+\|Lock\n$/);
        trial.clock = observedSql(
          db,
          `SET statement_timeout = '10s';
          SELECT pg_sleep_until(to_timestamp(${expiry}));`,
        );
        assert.equal(trial.clock.exit, 0, trial.clock.stderr);
      },
    );
  } finally {
    if (pending) trial.reader = await pending;
  }
  assert.equal(trial.reader.exit, 3, trial.reader.stdout);
  assert.match(trial.reader.stderr, /42501: NAC-1 current authority denied/);
  assert.ok(trial.reader.stdout.includes(`reader|${trial.wait.stdout.split('|')[0]}|t\n`));
  assert.ok(!trial.reader.stdout.includes('effect admitted'));
}

function runAtomicity(db) {
  applySealedF011(db);
  const fixture = readFileSync(safeSource(root, 'infra/db/tests/feature-012-atomicity.sql'));
  const observed = observedSql(db, fixture);
  receipt.atomicity = {
    fixtureSha256: createHash('sha256').update(fixture).digest('hex'),
    ...observed,
  };
  assert.equal(observed.exit, 0, 'T016 SQL fixture');
}

const writerFixtureDeployment = '01000000-0000-4000-8000-000000000001';
const writerFixtureEpoch = '02000000-0000-4000-8000-000000000001';

function seedWriterAdmission(db) {
  sql(
    db,
    `INSERT INTO platform.f012_source_admission
    VALUES ('${writerFixtureDeployment}', '${writerFixtureEpoch}');`,
  );
}

async function sourceFenceLockConflict(db) {
  const deployment = writerFixtureDeployment;
  const epoch = writerFixtureEpoch;
  seedWriterAdmission(db);
  receipt.lockTrials = [];
  for (const write of [false, true]) {
    const args = observeSqlCommand(db);
    const holder = spawn(hostExecutable('docker', settings.options.env), args, {
      ...settings.options,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const closed = once(holder, 'close');
    let stdout = '';
    let stderr = '';
    holder.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
    const hold = (exclusive) =>
      `SELECT platform.f012_lock_admission_v1('${deployment}', '${epoch}', ${exclusive});`;
    try {
      const ready = new Promise((resolve) => {
        holder.stdout.setEncoding('utf8').on('data', (chunk) => {
          stdout += chunk;
          if (stdout.includes('FENCE_LOCK_READY')) resolve();
        });
      });
      holder.stdin.write(`
        BEGIN;
        SET LOCAL idle_in_transaction_session_timeout = '10s';
        SET SESSION AUTHORIZATION shifaa_api;
        SELECT 'holder_pid', pg_backend_pid();
        ${hold(write)}
        \\echo FENCE_LOCK_READY
      `);
      const result = await Promise.race([ready, closed]);
      assert.equal(result, undefined, 'Source fence holder exited before taking the lock');
      const borrow = observedSql(
        db,
        `\\set VERBOSITY verbose
          BEGIN;
          SET SESSION AUTHORIZATION shifaa_api;
          SELECT 'borrower_pid', pg_backend_pid();
          SELECT clinical.f012_read_generation_v1('${deployment}', '${epoch}',
            'f011_content_status', 'deployment', '1', false);
          ROLLBACK;`,
      );
      const shared = write
        ? null
        : observedSql(
            db,
            `BEGIN; SET LOCAL lock_timeout = '250ms';
          SET SESSION AUTHORIZATION shifaa_api;
          SELECT 'reader_pid', pg_backend_pid(); ${hold(false)} COMMIT;`,
          );
      const contender = observedSql(
        db,
        `\\set VERBOSITY verbose
          BEGIN;
          SET LOCAL lock_timeout = '250ms';
          SET SESSION AUTHORIZATION shifaa_api;
          SELECT 'contender_pid', pg_backend_pid();
          ${hold(!write)}
          COMMIT;`,
      );
      receipt.lockTrials.push({ write, holder: stdout, borrow, shared, contender });
      assert.notEqual(
        stdout.match(/holder_pid\|(\d+)/)?.[1],
        borrow.stdout.match(/borrower_pid\|(\d+)/)?.[1],
      );
      assert.equal(borrow.exit, 3);
      assert.match(borrow.stderr, /42501: F012 source admission was not retained/);
      if (shared) {
        assert.equal(shared.exit, 0, shared.stderr);
        assert.match(shared.stdout, /reader_pid\|\d+/);
      }
      assert.notEqual(
        stdout.match(/holder_pid\|(\d+)/)?.[1],
        contender.stdout.match(/contender_pid\|(\d+)/)?.[1],
      );
      assert.equal(contender.exit, 3);
      assert.match(contender.stderr, /55P03:.*lock timeout/);
    } finally {
      holder.stdin.end('ROLLBACK;\n');
      const [exit] = await closed;
      receipt.commands.push({ args, exit });
      assert.equal(exit, 0, stderr);
    }
    const released = observedSql(
      db,
      `BEGIN; SET SESSION AUTHORIZATION shifaa_api; ${hold(!write)} COMMIT;`,
    );
    receipt.lockTrials.at(-1).released = released;
    assert.equal(released.exit, 0);
  }
}

function captureWriterCatalog(db) {
  const catalog = readFileSync(
    safeSource(root, 'infra/db/tests/feature-012-participating-writers.sql'),
  );
  const result = {
    sha256: createHash('sha256').update(catalog).digest('hex'),
    ...observedSql(db, catalog),
  };
  (receipt.participatingWriters ??= {}).catalog = result;
  assert.equal(result.exit, 0, result.stderr);
  const rows = result.stdout.split(/\r?\n/);
  for (const name of [
    'identity.people',
    'identity.patients',
    'identity.care_relationships',
    'clinical.content_artifact_admissibility_bindings',
    'consent.purpose_versions',
  ]) {
    const prefix = `relation|${name}|`;
    const relation = rows.find((line) => line.startsWith(prefix));
    assert.ok(relation, `Missing RLS catalog observation for ${name}`);
    const policy = JSON.parse(relation.slice(prefix.length));
    assert.equal(policy.rls, true, name);
    assert.equal(policy.forceRls, true, name);
  }
}

function applyWriterBaseline(db, coreApiPeers) {
  applySealedF011(db, coreApiPeers);
  const migration = readFileSync(
    safeSource(root, 'supabase/migrations/20261112001200_f012_source_admission.sql'),
  );
  receipt.migrationSha256 = createHash('sha256').update(migration).digest('hex');
  receipt.migration = observedSql(db, migration);
  assert.equal(receipt.migration.exit, 0, 'F012 source fence migration');
}

function runWriterCatalog(db, coreApiPeers) {
  applyWriterBaseline(db, coreApiPeers);
  captureWriterCatalog(db);
}

function runPredecessorSqlFixtures(db, paths) {
  applyWriterBaseline(db);
  receipt.predecessorWriterBehaviors = paths.map((path) => {
    const fixture = readFileSync(safeSource(root, path));
    assert.deepEqual(fixture, git(root, ['show', receipt.base + ':' + path]), path);
    return {
      path,
      sha256: createHash('sha256').update(fixture).digest('hex'),
      ...observedSql(db, fixture),
    };
  });
  const failed = receipt.predecessorWriterBehaviors.filter(
    (result) => result.exit !== 0 || !/^ROLLBACK$/m.test(result.stdout),
  );
  assert.equal(failed.length, 0, failed.map(({ path }) => path).join(', '));
}

function verifyPredecessorCarePredicates(
  db,
  { patient, clinician, unrelated, facility, encounter, starts },
  results,
) {
  const otherPatient = randomUUID();
  const otherFacility = randomUUID();
  results.careFixture = observedSql(
    db,
    `BEGIN;
    INSERT INTO identity.patients(id,person_id,medical_record_number,record_status)
    VALUES ('${otherPatient}','${unrelated}','T012-other-care-subject','active');
    INSERT INTO identity.facilities
      (id,facility_type,name_ar,name_en,facility_status,governorate_code,city,district,address_line,created_by_person_id)
    VALUES ('${otherFacility}','clinic','عيادة اختبار','Other synthetic clinic','active',
      'C','Cairo','Test','Synthetic address','${clinician}');
    COMMIT;`,
  );
  assert.equal(results.careFixture.exit, 0, results.careFixture.stderr);
  results.carePredicates = [];

  const check = (
    name,
    { action, actor = clinician, at = starts, scope = facility, subject = patient, expected },
  ) => {
    const statement =
      action === 'getEncounter'
        ? `SELECT clinical.feature_010_authorize_v1('getEncounter','${encounter}');`
        : `SELECT jsonb_typeof(clinical.list_allergies_api_v1('${subject}','{}'::jsonb));`;
    const output = observedSql(
      db,
      `\\set VERBOSITY verbose
      BEGIN;
      SET SESSION AUTHORIZATION shifaa_api;
      SELECT session_user,current_user;
      ${encounterWriterContext(action, action === 'getEncounter' ? 'appointment.scheduling' : 'synthetic.feature011')}
      SET LOCAL shifaa.test_now = '${at}';
      SET LOCAL shifaa.person_id = '${actor}';
      SET LOCAL shifaa.facility_id = '${scope}';
      SET LOCAL shifaa.encounter_id = '${encounter}';
      ${statement}
      ROLLBACK;`,
    );
    results.carePredicates.push({ name, ...output });
    assert.match(output.stdout, /^shifaa_api\|shifaa_api$/m);
    if (expected === '42501') {
      assert.equal(output.exit, 3);
      assert.match(output.stderr, /42501:.*allergy authority denied/);
    } else {
      assert.equal(output.exit, 0, output.stderr);
      assert.ok(output.stdout.endsWith(expected + '\nROLLBACK\n'), name);
    }
  };

  check('responsible participant before start', {
    action: 'getEncounter',
    at: '2030-04-05T06:59:59.999999Z',
    expected: 'f',
  });
  check('responsible participant at start', { action: 'getEncounter', expected: 't' });
  check('consulting participant without workforce authority', {
    action: 'getEncounter',
    actor: unrelated,
    expected: 'f',
  });
  check('linked patient and facility', { action: 'listAllergies', expected: 'object' });
  check('different active patient', {
    action: 'listAllergies',
    subject: otherPatient,
    expected: '42501',
  });
  check('different active facility', {
    action: 'listAllergies',
    scope: otherFacility,
    expected: '42501',
  });

  results.careReadback = observedSql(
    db,
    `SELECT e.status,e.version,a.status,
    (SELECT count(*) FROM clinical.encounter_participants p WHERE p.encounter_id=e.id AND p.ended_at IS NULL),
    (SELECT count(*) FROM audit.events WHERE resource_id IN (e.id,a.id)),
    (SELECT count(*) FROM platform.outbox_events WHERE aggregate_id IN (e.id,a.id))
    FROM clinical.encounters e JOIN clinical.appointments a ON a.id=e.appointment_id
    WHERE e.id='${encounter}';`,
  );
  assert.equal(results.careReadback.exit, 0, results.careReadback.stderr);
  assert.equal(results.careReadback.stdout.trim(), 'open|1|in_consultation|2|0|0');
}

function runPredecessorAllergyWriters(db, mode) {
  applyWriterBaseline(db);
  const results = (receipt.predecessorAllergy = {});
  const patientPerson = randomUUID();
  const patient = randomUUID();
  const clinician = randomUUID();
  const unrelated = randomUUID();
  results.people = observedSql(
    db,
    `BEGIN;
     INSERT INTO identity.people(id,user_id,display_name,profile_status)
     SELECT person,gen_random_uuid(),'Synthetic T012 actor','active'
     FROM unnest(ARRAY['${patientPerson}','${clinician}','${unrelated}']::uuid[]) person;
     INSERT INTO identity.patients(id,person_id,medical_record_number,record_status)
     VALUES ('${patient}','${patientPerson}','T012-allergy-writers','active');
     COMMIT;`,
  );
  assert.equal(results.people.exit, 0, results.people.stderr);
  const fixture = seedEncounterWriter(db, { patientPerson, clinician, unrelated }, results);
  const { facility, encounter } = fixture;
  const facilityEvidence = randomUUID();
  const observeWriter = (writer) =>
    observedSql(
      db,
      `\\set VERBOSITY verbose
       BEGIN;
       SET SESSION AUTHORIZATION shifaa_api;
       SELECT 'writer', session_user, current_user;
       SET LOCAL shifaa.person_id = '${clinician}';
       SET LOCAL shifaa.actor_role = 'CLN';
       SET LOCAL shifaa.test_now = '2030-04-05T08:00:00Z';
       SET LOCAL shifaa.facility_id = '${facility}';
       SET LOCAL shifaa.encounter_id = '${encounter}';
       ${writer.write}
       COMMIT;`,
    );
  results.licence = observedSql(
    db,
    `BEGIN;${syntheticFacilityLicence(facilityEvidence, facility, clinician)} COMMIT;`,
  );
  assert.equal(results.licence.exit, 0, results.licence.stderr);
  if (mode === 'care-predicates') {
    verifyPredecessorCarePredicates(db, { ...fixture, patient }, results);
    return;
  }
  const first = allergyInsertWriter(patient);
  results.create = observeWriter(first);
  assert.equal(results.create.exit, 0, results.create.stderr);
  if (mode === 'refutation') {
    const verification = allergyVerificationWriter(db, {
      ...fixture,
      patient,
      first,
      results,
      targetStatus: 'refuted',
      facilityEvidence,
    });
    results.refutation = observeWriter(verification);
    assert.equal(results.refutation.exit, 0, results.refutation.stderr);
    results.head = observedSql(db, verification.state);
    assert.equal(results.head.exit, 0, results.head.stderr);
    assert.equal(results.head.stdout, verification.after);
    results.refutationEffects = observedSql(
      db,
      `SELECT previous.verification_status,
        current_revision.action_actor_person_id='${clinician}',
        s.previous_revision_id=previous.id, s.target_status=current_revision.verification_status,
        (SELECT count(*) FROM audit.events WHERE resource_id=h.id),
        (SELECT count(*) FROM clinical.mutation_receipts mr
         JOIN platform.idempotency_records ir ON ir.id=mr.idempotency_record_id AND ir.state='completed'
         WHERE mr.resource_id=h.id AND mr.resource_version=2 AND mr.operation_id='verifyAllergy')
      FROM clinical.allergy_heads h
      JOIN clinical.allergies current_revision ON current_revision.id=h.current_revision_id
      JOIN clinical.allergies previous ON previous.id='${first.revision}'
      JOIN clinical.allergy_verification_bindings b ON b.revision_id=current_revision.id
      JOIN clinical.allergy_verification_support s ON s.id=b.evidence_ref
      WHERE h.id='${first.allergy}' AND current_revision.verification_status='refuted';`,
    );
    assert.equal(results.refutationEffects.exit, 0, results.refutationEffects.stderr);
    assert.equal(results.refutationEffects.stdout.trim(), 'self_reported|t|t|t|2|1');
    return;
  }
  const correction = allergyInsertWriter(patient, first.allergy);
  results.prematureCorrection = observeWriter(correction);
  assert.equal(results.prematureCorrection.exit, 3);
  assert.match(
    results.prematureCorrection.stderr,
    /23514: allergy correction target is not current terminal error/,
  );
  results.afterDenial = observedSql(db, first.state);
  assert.equal(results.afterDenial.exit, 0, results.afterDenial.stderr);
  assert.equal(results.afterDenial.stdout, first.after);

  const terminal = allergyVerificationWriter(db, {
    ...fixture,
    patient,
    first,
    results,
    targetStatus: 'entered_in_error',
    facilityEvidence,
  });
  results.enteredInError = observeWriter(terminal);
  assert.equal(results.enteredInError.exit, 0, results.enteredInError.stderr);
  results.correction = observeWriter(correction);
  assert.equal(results.correction.exit, 0, results.correction.stderr);
  results.effects = observedSql(
    db,
    `SELECT
       original_head.current_version,
       original_revision.verification_status,
       replacement_head.current_version,
       replacement_revision.verification_status,
       replacement_head.corrects_allergy_id = original_head.id,
       replacement_revision.corrects_allergy_id = original_head.id,
       replacement_revision.action_actor_person_id = '${clinician}',
       replacement_revision.facility_id = '${facility}',
       replacement_revision.encounter_id = '${encounter}',
       (SELECT count(*) FROM clinical.allergies WHERE patient_id = '${patient}'),
       (SELECT count(*) FROM audit.events WHERE resource_id IN (original_head.id,replacement_head.id)),
       (SELECT count(*) FROM platform.outbox_events
         WHERE aggregate_type='clinical.allergy_revision' AND aggregate_id IN (original_head.id,replacement_head.id)),
       (SELECT count(*) FROM clinical.mutation_receipts receipt
         JOIN platform.idempotency_records idem ON idem.id=receipt.idempotency_record_id AND idem.state='completed'
         WHERE receipt.resource_id IN (original_head.id,replacement_head.id))
     FROM clinical.allergy_heads original_head
     JOIN clinical.allergies original_revision ON original_revision.id=original_head.current_revision_id
     CROSS JOIN clinical.allergy_heads replacement_head
     JOIN clinical.allergies replacement_revision ON replacement_revision.id=replacement_head.current_revision_id
     WHERE original_head.id='${first.allergy}' AND replacement_head.id='${correction.allergy}';`,
  );
  assert.equal(results.effects.exit, 0, results.effects.stderr);
  assert.equal(
    results.effects.stdout.trim(),
    '2|entered_in_error|1|self_reported|t|t|t|t|t|3|3|3|3',
  );
}

async function runOnboardingWriterOrder(db, focusedWriters, installedF011 = false) {
  const deployment = writerFixtureDeployment;
  const epoch = writerFixtureEpoch;
  const firstSubject = '74120000-0000-4000-8000-000000000001';
  const secondSubject = '74120000-0000-4000-8000-000000000002';
  const deniedSubject = '74120000-0000-4000-8000-000000000003';
  const admission = `SELECT platform.f012_lock_admission_v1('${deployment}', '${epoch}', true);`;
  const onboard = (subject) =>
    `${focusedWriters ? admission + '\n' : ''}SELECT 'onboarded', count(*) FROM platform.register_identity_onboarding(
      '${subject}', '${subject}@t012.invalid', 'en-EG');`;
  const identity = (subject) =>
    observedSql(
      db,
      `SELECT count(p.id), count(patient.id), count(rel.id)
       FROM identity.people p
       LEFT JOIN identity.patients patient ON patient.person_id = p.id
       LEFT JOIN identity.care_relationships rel ON rel.actor_person_id = p.id
         AND rel.subject_patient_id = patient.id AND rel.relationship_type = 'self'
       WHERE p.user_id = '${subject}';`,
    );
  const contend = (statement, role = 'shifaa_api') =>
    observedSql(
      db,
      `\\set VERBOSITY verbose
       BEGIN;
       SET LOCAL lock_timeout = '250ms';
       SET LOCAL statement_timeout = '3s';
       SET SESSION AUTHORIZATION ${role};
       SELECT 'contender', pg_backend_pid(), session_user;
       ${statement}
       COMMIT;`,
    );

  const writerMigration = 'supabase/migrations/20261112001202_f012_writer_participation.sql';
  const results = (receipt.participatingWriters = {});
  if (existsSync(resolve(root, writerMigration))) {
    const migration = readFileSync(safeSource(root, writerMigration));
    results.migration = {
      sha256: createHash('sha256').update(migration).digest('hex'),
      ...observedSql(db, migration),
    };
    assert.equal(results.migration.exit, 0, writerMigration);
  }

  const t013Builder = resolve(root, 'experiments/f012-t013-recovery/build-online-writer-sql.mjs');
  if (focusedWriters && existsSync(t013Builder)) {
    const writerSource = 'supabase/migrations/20261112001211_f012_f011_source_writers.sql';
    const writerSql = installedF011
      ? readCandidateMigration(root, writerSource)
      : (await import(pathToFileURL(t013Builder).href)).buildOnlineWriterSql();
    const onboardingSql = readFileSync(
      safeSource(root, 'experiments/f012-t013-recovery/onboarding-participation.sql'),
    );
    const compositionSql = [
      { name: 'onboarding-participation', result: observedSql(db, onboardingSql) },
      {
        name: installedF011 ? writerSource : 'online-writers',
        result: observedSql(db, writerSql),
      },
    ];
    results.compositionSql = compositionSql.map(({ name, result }) => ({
      name,
      exit: result.exit,
      stdout: result.stdout,
      stderr: result.stderr,
    }));
    for (const { name, result } of compositionSql)
      assert.equal(result.exit, 0, name + ': ' + result.stderr);
  }

  captureWriterCatalog(db);

  function expectIdentity(observation, counts) {
    assert.equal(observation.exit, 0, observation.stderr);
    assert.equal(observation.stdout.trim(), counts);
  }
  function backendPid(output, label, role = 'shifaa_api') {
    const pid = output.match(new RegExp('^' + label + '\\|(\\d+)\\|' + role + '$', 'm'))?.[1];
    assert.ok(pid, 'Missing session evidence for ' + role);
    return pid;
  }
  function expectTimeout(observation) {
    assert.equal(observation.exit, 3, observation.stdout);
    assert.match(observation.stderr, /55P03:.*lock timeout/);
    assert.match(observation.stderr, /relation "f012_source_admission"/);
  }
  async function hold(statement, observe, role = 'shifaa_api') {
    const args = observeSqlCommand(db);
    const holder = spawn(hostExecutable('docker', settings.options.env), args, {
      ...settings.options,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const closed = once(holder, 'close');
    let stdout = '';
    let stderr = '';
    let timer;
    holder.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
    try {
      const ready = new Promise((resolve, reject) => {
        holder.stdout.setEncoding('utf8').on('data', (chunk) => {
          stdout += chunk;
          if (/^T012_HOLDER_READY$/m.test(stdout)) resolve(true);
        });
        holder.stdin.on('error', reject);
        timer = setTimeout(() => reject(new Error('T012 holder did not become ready')), 10_000);
      });
      holder.stdin.write(`
        BEGIN;
        SET LOCAL idle_in_transaction_session_timeout = '15s';
        SET LOCAL statement_timeout = '3s';
        SET SESSION AUTHORIZATION ${role};
        SELECT 'holder', pg_backend_pid(), session_user;
        ${statement}
        \\echo T012_HOLDER_READY
      `);
      assert.equal(await Promise.race([ready, closed]), true, stderr);
      return observe(stdout);
    } finally {
      clearTimeout(timer);
      holder.stdin.end('ROLLBACK;\n');
      const [exit] = await closed;
      receipt.commands.push({ args, exit });
      assert.equal(exit, 0, stderr);
    }
  }

  if (focusedWriters) {
    seedWriterAdmission(db);
    if (results.compositionSql) {
      sql(
        db,
        `INSERT INTO clinical.safety_source_generations
           (deployment_id, admission_epoch, producer_key, scope_key, contract_version, generation)
         VALUES ('${writerFixtureDeployment}', '${writerFixtureEpoch}', 'f011_content_status', 'deployment', '1', 1)
         ON CONFLICT DO NOTHING;`,
      );
    }
    results[focusedWriters] = [];
    await runContextWriterOrder(db, results[focusedWriters], focusedWriters, {
      admission,
      onboard,
      contend,
      hold,
      backendPid,
      expectTimeout,
      installedF011,
    });
    assert.deepEqual(
      results[focusedWriters].flatMap(({ failedOrderings }) => failedOrderings),
      [],
      'T012 tested writers must serialize with rank-zero admission',
    );
    return;
  }

  results.initial = [firstSubject, secondSubject, deniedSubject].map(identity);
  for (const observation of results.initial) expectIdentity(observation, '0|0|0');
  results.nonCoreApi = contend(onboard(deniedSubject), 'authenticated');
  assert.equal(results.nonCoreApi.exit, 3);
  assert.match(results.nonCoreApi.stderr, /42501: permission denied for (schema|function)/);
  results.deniedIdentity = identity(deniedSubject);
  expectIdentity(results.deniedIdentity, '0|0|0');

  results.admissionFirst = await hold(admission, (holder) => ({
    holder,
    control: contend(admission),
    writer: contend(onboard(firstSubject)),
    visible: identity(firstSubject),
  }));
  results.writerFirst = await hold(onboard(secondSubject), (holder) => ({
    holder,
    contender: contend(admission),
    visible: identity(secondSubject),
  }));
  results.afterRollback = identity(secondSubject);
  results.released = contend(admission);

  const { admissionFirst, writerFirst } = results;
  expectTimeout(admissionFirst.control);
  for (const [trial, contender] of [
    [admissionFirst, admissionFirst.writer],
    [writerFirst, writerFirst.contender],
  ]) {
    assert.notEqual(backendPid(trial.holder, 'holder'), backendPid(contender.stdout, 'contender'));
  }
  assert.match(writerFirst.holder, /^onboarded\|1$/m);
  expectIdentity(writerFirst.visible, '0|0|0');
  expectIdentity(results.afterRollback, '0|0|0');
  assert.equal(results.released.exit, 0, results.released.stderr);

  // Capture both independent orderings before failing the verification.
  const failures = [];
  for (const [name, check] of [
    [
      'admission first',
      () => {
        expectTimeout(admissionFirst.writer);
        expectIdentity(admissionFirst.visible, '0|0|0');
      },
    ],
    ['writer first', () => expectTimeout(writerFirst.contender)],
  ]) {
    try {
      check();
    } catch {
      failures.push(name);
    }
  }
  results.failedOrderings = failures;
  results.recoveryWorker = await runRecoveryWorkerOrder(db, {
    admission,
    onboard,
    contend,
    hold,
    backendPid,
  });
  assert.deepEqual(
    [...failures, ...results.recoveryWorker.failedOrderings],
    [],
    'T012 onboarding and recovery worker must serialize with rank-zero admission in both orders',
  );
  results.successAfterRelease = contend(onboard(firstSubject));
  assert.equal(results.successAfterRelease.exit, 0, results.successAfterRelease.stderr);
  assert.match(results.successAfterRelease.stdout, /^onboarded\|1$/m);
  results.committed = identity(firstSubject);
  expectIdentity(results.committed, '1|1|1');
}

async function runContextWriterOrder(
  db,
  results,
  focusedWriters,
  { admission, onboard, contend, hold, backendPid, expectTimeout, installedF011 },
) {
  const prefix = '74120000-0000-4000-8000-0000000000';
  const ownerSubject = prefix + '11';
  const delegateSubject = prefix + '12';
  const unrelatedSubject = prefix + '13';
  for (const subject of [ownerSubject, delegateSubject, unrelatedSubject]) {
    const result = contend(onboard(subject));
    assert.equal(result.exit, 0, result.stderr);
    assert.match(result.stdout, /^onboarded\|1$/m);
  }
  const identities = observedSql(
    db,
    `SELECT person.id, patient.id
    FROM identity.people person JOIN identity.patients patient ON patient.person_id = person.id
    WHERE person.user_id IN ('${ownerSubject}', '${delegateSubject}', '${unrelatedSubject}')
    ORDER BY person.user_id;`,
  );
  assert.equal(identities.exit, 0, identities.stderr);
  const rows = identities.stdout.trim().split('\n');
  assert.equal(rows.length, 3);
  for (const row of rows) assert.match(row, /^[\da-f-]{36}\|[\da-f-]{36}$/);
  const [[patientPerson, patient], [delegate], [unrelated]] = rows.map((row) => row.split('|'));
  if (focusedWriters === 'allergy') {
    // Onboarding creates a pending profile. F011 self-reporting needs an active person.
    const activated = observedSql(
      db,
      `UPDATE identity.people SET profile_status = 'active'
       WHERE id = '${patientPerson}' AND profile_status = 'pending';`,
    );
    receipt.participatingWriters.allergyFixtureActivation = activated;
    assert.equal(activated.exit, 0, activated.stderr);
    assert.match(activated.stdout, /^UPDATE 1$/m);
  }
  const context = (person) => `SET LOCAL shifaa.person_id = '${person}';
    SET LOCAL shifaa.actor_role = 'PAT'; SET LOCAL shifaa.aal = '1';
    SET LOCAL shifaa.purposes = 'family_support';`;
  const contendWriter = (statement, role) => contend(admission + '\n' + statement, role);
  let cases;
  if (focusedWriters === 'allergy') {
    cases = [allergyInsertWriter(patient)];
  } else if (focusedWriters === 'familyGrant') {
    cases = [familyGrantWriter(db, contendWriter, context, { patientPerson, patient, delegate })];
  } else if (focusedWriters === 'workforceTermination') {
    cases = [workforceTerminationWriter(db, { owner: patientPerson, clinician: delegate })];
  } else if (focusedWriters === 'appointmentCancellation') {
    const fixture = seedEncounterWriter(db, { patientPerson, clinician: delegate, unrelated });
    cases = [appointmentCancellationWriter(db, fixture)];
  } else if (focusedWriters === 'queueCall' || focusedWriters === 'encounterCreate') {
    const fixture = seedEncounterWriter(db, { patientPerson, clinician: delegate, unrelated });
    const call = queueCallWriter(db, fixture);
    if (focusedWriters === 'encounterCreate') {
      const called = contendWriter(context(delegate) + call.write);
      receipt.participatingWriters.encounterCreateCalledQueue = called;
      assert.equal(called.exit, 0, called.stderr);
      assert.match(called.stdout, call.written);
      cases = [encounterCreateWriter(fixture, call)];
    } else {
      cases = [call];
    }
  } else if (focusedWriters === 'recoveryRestriction') {
    cases = [recoveryRestrictionWriter(db, patientPerson)];
  } else if (focusedWriters === 'allergyVerification') {
    const fixture = seedEncounterWriter(db, { patientPerson, clinician: delegate, unrelated });
    const first = allergyInsertWriter(patient);
    const seeded = contendWriter(context(patientPerson) + first.write);
    results.allergyVerificationSeed = seeded;
    assert.equal(seeded.exit, 0, seeded.stderr);
    assert.match(seeded.stdout, first.written);
    cases = [allergyVerificationWriter(db, { ...fixture, patient, first })];
  } else if (
    focusedWriters === 'encounterParticipant' ||
    focusedWriters === 'encounterCompletion'
  ) {
    const fixture = seedEncounterWriter(db, { patientPerson, clinician: delegate, unrelated });
    cases = [
      focusedWriters === 'encounterCompletion'
        ? encounterCompletionWriter(db, fixture)
        : encounterParticipantWriter(fixture),
    ];
  } else {
    cases = familyAndConsentWriters(contendWriter, context, {
      patientPerson,
      patient,
      delegate,
      prefix,
    });
  }
  const admissionControl = await hold(admission, (holder) => ({
    holder,
    contender: contend(admission),
  }));
  expectTimeout(admissionControl.contender);
  assert.notEqual(
    backendPid(admissionControl.holder, 'holder'),
    backendPid(admissionControl.contender.stdout, 'contender'),
  );
  receipt.participatingWriters.focusedAdmissionControl = admissionControl;
  for (const test of cases) {
    const state = () => observedSql(db, test.state);
    const write = admission + '\n' + context(test.actor ?? patientPerson) + test.write;
    const initial = state();
    assert.equal(initial.exit, 0, initial.stderr);
    assert.equal(initial.stdout, test.before);
    const generation = () => {
      const observation = observedSql(
        db,
        `SELECT generation FROM clinical.safety_source_generations
         WHERE producer_key = 'f011_allergy' AND scope_key = '${patient}';`,
      );
      assert.equal(observation.exit, 0, observation.stderr);
      assert.match(observation.stdout, /^[1-9]\d*\s*$/);
      return Number(observation.stdout.trim());
    };
    const initialGeneration = installedF011 ? generation() : null;
    const unrelatedWriter = contendWriter(context(unrelated) + test.write);
    assert.equal(unrelatedWriter.exit, test.deniedExit, unrelatedWriter.stderr);
    assert.match(unrelatedWriter.stdout + unrelatedWriter.stderr, test.denied);
    assert.deepEqual(state(), initial);

    const writerFirst = await hold(write, (holder) => ({
      holder,
      contender: contend(admission),
      visible: state(),
      ...(installedF011 && { generation: generation() }),
    }));
    assert.match(writerFirst.holder, test.written);
    if (installedF011) {
      assert.equal(writerFirst.generation, initialGeneration);
      assert.equal(generation(), initialGeneration, 'Rolled-back writer advanced generation');
    }
    assert.deepEqual(writerFirst.visible, initial);
    assert.deepEqual(state(), initial);
    const admissionFirst = await hold(admission, (holder) => ({
      holder,
      contender: contend(write),
      visible: state(),
    }));

    const failedOrderings = [];
    for (const [order, trial] of Object.entries({ writerFirst, admissionFirst })) {
      assert.notEqual(
        backendPid(trial.holder, 'holder'),
        backendPid(trial.contender.stdout, 'contender'),
      );
      if (trial.contender.exit === 3) {
        expectTimeout(trial.contender);
      } else {
        assert.equal(trial.contender.exit, 0, trial.contender.stderr);
        failedOrderings.push(order);
      }
    }
    const wasBlocked = admissionFirst.contender.exit === 3;
    if (!wasBlocked) assert.match(admissionFirst.contender.stdout, test.written);
    assert.equal(admissionFirst.visible.exit, 0, admissionFirst.visible.stderr);
    assert.equal(admissionFirst.visible.stdout, wasBlocked ? test.before : test.after);
    const retry = wasBlocked ? contend(write) : null;
    if (retry) {
      assert.equal(retry.exit, 0, retry.stderr);
      assert.match(retry.stdout, test.written);
    }
    const committed = state();
    assert.equal(committed.exit, 0, committed.stderr);
    assert.equal(committed.stdout, test.after);
    const committedGeneration = installedF011 ? generation() : null;
    if (initialGeneration !== null) assert.equal(committedGeneration, initialGeneration + 1);
    results.push({
      ...(installedF011 && { initialGeneration, committedGeneration }),
      name: test.name,
      unrelatedWriter,
      initial,
      writerFirst,
      admissionFirst,
      retry,
      committed,
      failedOrderings,
    });
  }
}

function familyGrantWriter(db, contend, context, { patientPerson, patient, delegate }) {
  const relationship = randomUUID();
  const effect = 'relationship.delegation.accepted';
  const seed = contend(`${context(patientPerson)}
    INSERT INTO identity.care_relationships
      (id,subject_patient_id,actor_person_id,relationship_type,status,purpose_code,
       valid_from,valid_until,created_by_person_id,invite_token_digest,invite_key_version,invite_expires_at)
    VALUES ('${relationship}','${patient}','${delegate}','delegation','pending','family_support',
            now(),now()+interval '1 year','${patientPerson}',decode(repeat('aa',32),'hex'),
            1,now()+interval '1 day');
    INSERT INTO identity.care_relationship_permissions
      (relationship_id,permission_code,created_by_person_id)
    VALUES ('${relationship}','record.view','${patientPerson}');`);
  receipt.participatingWriters.familyGrantInvitation = seed;
  assert.equal(seed.exit, 0, seed.stderr);
  const audit = observedSql(
    db,
    `SELECT event_id FROM audit.append_event_v1(
      '${randomUUID()}', '${randomUUID()}', '${effect}', 'family-care', 'success',
      p_actor_person_id => '${delegate}', p_resource_id => '${randomUUID()}');`,
  );
  assert.equal(audit.exit, 0, audit.stderr);
  return {
    name: 'F004 invitee activates a pending delegation',
    actor: delegate,
    write: `DO $accept$
    DECLARE accepted_version integer;
    BEGIN
      UPDATE identity.care_relationships
        SET status = 'active', invite_token_digest = NULL, invite_expires_at = NULL, invite_consumed_at = now()
        WHERE id = '${relationship}' AND version = 1
        RETURNING version INTO accepted_version;
      IF NOT FOUND THEN RAISE EXCEPTION 'invitation unavailable' USING ERRCODE = '42501'; END IF;
      PERFORM platform.append_family_mutation_audit_v1(
        '${randomUUID()}', '${effect}', '${delegate}', '${patient}', '${relationship}', accepted_version);
      INSERT INTO platform.outbox_events(aggregate_type,aggregate_id,event_type,payload)
        VALUES ('family-care','${relationship}','${effect}',
          jsonb_build_object('version', accepted_version, 'status', 'active', 'permissions', jsonb_build_array('record.view')));
      RAISE NOTICE 'delegation accepted %', accepted_version;
    END
    $accept$;`,
    written: /^DO$/m,
    deniedExit: 3,
    denied: /42501:.*invitation unavailable/,
    state: `SET shifaa.purposes = 'family_support';
      SELECT r.status, r.version, r.invite_consumed_at IS NOT NULL,
        platform.person_has_family_relationship('${patient}', '${delegate}', 'record.view'),
        (SELECT count(*) FROM audit.events WHERE resource_id = r.id AND action_code = '${effect}'),
        (SELECT count(*) FROM platform.outbox_events WHERE aggregate_id = r.id AND event_type = '${effect}')
      FROM identity.care_relationships r WHERE r.id = '${relationship}';`,
    before: 'SET\npending|1|f|f|0|0\n',
    after: 'SET\nactive|2|t|t|1|1\n',
  };
}

function familyAndConsentWriters(contend, context, { patientPerson, patient, delegate, prefix }) {
  const relationship = prefix + '14';
  const granted = prefix + '15';
  const withdrawn = prefix + '16';
  const seed = contend(`${context(patientPerson)}
    INSERT INTO identity.care_relationships
      (id,subject_patient_id,actor_person_id,relationship_type,status,purpose_code,
       valid_from,valid_until,created_by_person_id,invite_token_digest,invite_key_version,invite_expires_at)
    VALUES ('${relationship}','${patient}','${delegate}','delegation','pending','family_support',
            now(),now()+interval '1 year','${patientPerson}',decode(repeat('aa',32),'hex'),
            1,now()+interval '1 day');
    INSERT INTO identity.care_relationship_permissions
      (relationship_id,permission_code,created_by_person_id)
    VALUES ('${relationship}','record.view','${patientPerson}');
    ${context(delegate)}
    UPDATE identity.care_relationships
      SET status = 'active', invite_token_digest = NULL, invite_expires_at = NULL, invite_consumed_at = now()
      WHERE id = '${relationship}' AND version = 1;`);
  assert.equal(seed.exit, 0, seed.stderr);
  assert.match(seed.stdout, /^UPDATE 1$/m);

  const seedConsent = contend(`${context(patientPerson)}
    INSERT INTO consent.records
      (id,person_id,purpose_code,purpose_version,decision,capture_channel,notice_version,occurred_at)
    VALUES ('${granted}','${patientPerson}','care_updates','1.0.0','granted','patient_app','1.0.0',now());`);
  assert.equal(seedConsent.exit, 0, seedConsent.stderr);
  return [
    {
      name: 'family delegation revocation',
      write: `UPDATE identity.care_relationships SET status = 'revoked',
        revoked_by_person_id = '${patientPerson}', revoked_at = now()
        WHERE id = '${relationship}' AND version = 2;`,
      written: /^UPDATE 1$/m,
      deniedExit: 0,
      denied: /^UPDATE 0$/m,
      state: `SELECT status, version FROM identity.care_relationships WHERE id = '${relationship}';`,
      before: 'active|2\n',
      after: 'revoked|3\n',
    },
    {
      name: 'consent withdrawal append',
      write: `INSERT INTO consent.records
        (id,person_id,purpose_code,purpose_version,decision,capture_channel,notice_version,
         occurred_at,supersedes_id,version)
        VALUES ('${withdrawn}','${patientPerson}','care_updates','1.0.0','withdrawn','patient_app',
                '1.0.0',now(),'${granted}',2);`,
      written: /^INSERT 0 1$/m,
      deniedExit: 3,
      denied: /42501:.*row-level security/,
      state: `SELECT decision, version FROM consent.records
        WHERE id IN ('${granted}', '${withdrawn}') ORDER BY version;`,
      before: 'granted|1\n',
      after: 'granted|1\nwithdrawn|2\n',
    },
  ];
}

// Structural envelopes use the same synthetic shape as the F011 component fixture.
function syntheticF011Envelope(contractId, suffix) {
  return {
    contractId,
    keyRef: 'synthetic-kms/' + suffix + '/versions/1',
    nonce: randomBytes(12).toString('hex'),
    ciphertext: 'aabb',
    authTag: '0102030405060708090a0b0c0d0e0f10',
  };
}

function allergyInsertWriter(patient, correctsAllergyId = null) {
  const allergy = randomUUID();
  const revision = randomUUID();
  const request = randomUUID();
  const key = randomUUID();
  const payload = {
    responseLanguage: 'en-EG',
    responseRequestId: request,
    preparation: {
      allergyId: allergy,
      revisionId: revision,
      revisionVersion: 1,
      previousRevisionId: null,
      protectedFacts: syntheticF011Envelope('SHIFAA-F011-ALLERGY-PROTECTED/1', 'facts'),
      protectedReason: null,
      correctsAllergyId,
    },
  };
  const finalizer = syntheticF011Envelope('SHIFAA-F011-RECEIPT-PROTECTED/1', 'receipt');
  return {
    name: 'F011 allergy empty-to-first insertion',
    allergy,
    revision,
    write: `SET LOCAL shifaa.environment = 'local';
      SET LOCAL shifaa.action = 'createAllergy';
      SET LOCAL shifaa.aal = '2';
      SET LOCAL shifaa.purposes = 'synthetic.feature011';
      SET LOCAL shifaa.request_id = '${request}';
      SET LOCAL shifaa.idempotency_key = '${key}';
      SET LOCAL shifaa.request_hash = '${'a'.repeat(64)}';
      DO $fixture$
        DECLARE result jsonb;
        BEGIN
          result := clinical.create_allergy_api_v1('${patient}', '${JSON.stringify(payload)}'::jsonb);
          PERFORM clinical.f011_finalize_receipt_v1(
            (result->>'receiptId')::uuid, '${JSON.stringify(finalizer)}'::jsonb
          );
          IF result->>'resourceVersion' IS DISTINCT FROM '1' THEN
            RAISE EXCEPTION 'expected first allergy revision';
          END IF;
        END
      $fixture$;`,
    written: /^DO$/m,
    deniedExit: 3,
    denied: /42501:.*(allergy authority|patient)/i,
    state: `SELECT
      (SELECT count(*) FROM clinical.allergy_heads WHERE patient_id = '${patient}'),
      (SELECT count(*) FROM clinical.allergies WHERE patient_id = '${patient}'),
      (SELECT count(*) FROM platform.outbox_events
        WHERE aggregate_id = '${allergy}' AND aggregate_type = 'clinical.allergy_revision');`,
    before: '0|0|0\n',
    after: '1|1|1\n',
  };
}

function syntheticFacilityLicence(evidence, facility, clinician) {
  return `INSERT INTO identity.private_evidence_objects
      (id,bucket_code,object_key,owner_person_id,facility_id,sha256,mime_type,size_bytes,scan_status,released_at)
    VALUES ('${evidence}','facility-license-evidence','synthetic/${evidence}',
      '${clinician}','${facility}',repeat('1',64),'application/pdf',10,'released',now());
    INSERT INTO identity.facility_licenses
      (facility_id,license_type,number_ciphertext,number_hash,issuer,expires_on,licensed_activities,status,evidence_object_id)
    VALUES ('${facility}','clinic',decode('01','hex'),decode('01','hex'),'Synthetic issuer',
      '2035-12-31',ARRAY['consultation'],'verified','${evidence}');`;
}

function allergyVerificationWriter(
  db,
  {
    patient,
    clinician,
    facility,
    encounter,
    first,
    results = receipt.participatingWriters,
    targetStatus = 'clinician_confirmed',
    facilityEvidence,
  },
) {
  const allergyId = first.allergy;
  const previousRevisionId = first.revision;
  const revisionId = randomUUID();
  const evidenceRef = randomUUID();
  const responseRequestId = randomUUID();
  const source = 'synthetic.internal_clinician_provenance';
  const producer = 'f011.allergy_evidence_boundary';
  const verifiedAt = '2030-04-05T07:15:00Z';
  const seed = observedSql(
    db,
    `BEGIN;
    ${facilityEvidence ? '' : syntheticFacilityLicence(randomUUID(), facility, clinician)}
    INSERT INTO clinical.allergy_verification_support
    (id,patient_id,allergy_id,previous_revision_id,previous_version,target_status,
      attestor_person_id,source_identity,source_evidence_identity,producer_id,recorded_at,synthetic)
    VALUES ('${evidenceRef}','${patient}','${allergyId}','${previousRevisionId}',1,
      '${targetStatus}','${clinician}','${source}','${evidenceRef}','${producer}',
      '${verifiedAt}',true);
    COMMIT;`,
  );
  results.allergyVerificationSupport = seed;
  assert.equal(seed.exit, 0, seed.stderr);
  const payload = {
    responseLanguage: 'en-EG',
    responseRequestId,
    preparation: {
      protectedRevision: {
        allergyId,
        revisionId,
        revisionVersion: 2,
        previousRevisionId,
        protectedFacts: syntheticF011Envelope(
          'SHIFAA-F011-ALLERGY-PROTECTED/1',
          'verification-facts',
        ),
        protectedReason: syntheticF011Envelope(
          'SHIFAA-F011-ALLERGY-PROTECTED/1',
          'verification-reason',
        ),
      },
      verifiedEvidence: {
        contractId: 'SHIFAA-F011-VERIFIED-EVIDENCE-BINDING/1',
        profile: 'allergy_verification',
        bindingId: randomUUID(),
        producerId: producer,
        verifiedAt,
        evidenceRef,
        patientId: patient,
        allergyId,
        previousRevisionId,
        previousVersion: 1,
        revisionId,
        revisionVersion: 2,
        targetStatus,
        attestorPersonId: clinician,
        sourceIdentity: source,
        sourceEvidenceIdentity: evidenceRef,
        synthetic: true,
      },
    },
  };
  const finalizer = syntheticF011Envelope('SHIFAA-F011-RECEIPT-PROTECTED/1', 'verify-receipt');
  return {
    name: 'F011 clinician allergy verification and head replacement',
    actor: clinician,
    write: `${encounterWriterContext('verifyAllergy')}
      SET LOCAL shifaa.request_id = '${responseRequestId}';
      SET LOCAL shifaa.purposes = 'synthetic.feature011';
      SET LOCAL shifaa.facility_id = '${facility}';
      SET LOCAL shifaa.encounter_id = '${encounter}';
      DO $fixture$
        DECLARE result jsonb;
        BEGIN
          result := clinical.verify_allergy_api_v1('${allergyId}',1,'${JSON.stringify(payload)}'::jsonb);
          PERFORM clinical.f011_finalize_receipt_v1(
            (result->>'receiptId')::uuid, '${JSON.stringify(finalizer)}'::jsonb
          );
          IF result->>'resourceVersion' IS DISTINCT FROM '2' THEN
            RAISE EXCEPTION 'expected second allergy revision';
          END IF;
        END
      $fixture$;`,
    written: /^DO$/m,
    deniedExit: 3,
    denied: /42501:.*allergy authority denied/i,
    state: `SELECT head.current_version, revision.verification_status,
      (SELECT count(*) FROM clinical.allergies WHERE allergy_id = head.id),
      (SELECT count(*) FROM platform.outbox_events
        WHERE aggregate_id = head.id AND aggregate_type = 'clinical.allergy_revision')
      FROM clinical.allergy_heads head JOIN clinical.allergies revision ON head.current_revision_id = revision.id
      WHERE head.id = '${allergyId}';`,
    before: '1|self_reported|1|1\n',
    after: `2|${targetStatus}|2|2\n`,
  };
}

function recoveryRestrictionWriter(db, person) {
  const caseId = randomUUID();
  const seeded = observedSql(
    db,
    `INSERT INTO identity.continuity_cases
      (id,case_type,subject_person_id,status,public_token_digest,recovery_handle_digest,
       token_key_version,expires_at)
    VALUES ('${caseId}','account_recovery','${person}','proof_required',
      decode(repeat('c1',32),'hex'),decode(repeat('d2',32),'hex'),1,now() + interval '1 hour');`,
  );
  receipt.participatingWriters.recoveryRestrictionFixture = seeded;
  assert.equal(seeded.exit, 0, seeded.stderr);
  return {
    name: 'F007 Core API recovery restriction staging',
    actor: person,
    write: `SET LOCAL shifaa.actor_role = 'PAT';
      SET LOCAL shifaa.aal = '1';
      SET LOCAL shifaa.purposes = '';
      SET LOCAL shifaa.action = 'completeRecovery';
      SET LOCAL shifaa.case_id = '${caseId}';
      UPDATE identity.continuity_cases
      SET restriction_scope = 'mfa_enrollment_only', version = version + 1, updated_at = now()
      WHERE id = '${caseId}' AND subject_person_id = platform.context_person_id()
        AND status = 'proof_required'
      RETURNING id;`,
    written: /^UPDATE 1$/m,
    deniedExit: 0,
    denied: /^UPDATE 0$/m,
    state: `SELECT status, version, coalesce(restriction_scope, '')
      FROM identity.continuity_cases WHERE id = '${caseId}';`,
    before: 'proof_required|1|\n',
    after: 'proof_required|2|mfa_enrollment_only\n',
  };
}

function workforceTerminationWriter(db, { owner, clinician }) {
  const facility = randomUUID();
  const licence = randomUUID();
  const membership = randomUUID();
  const seeded = observedSql(
    db,
    `BEGIN;
    UPDATE identity.people SET profile_status = 'active' WHERE id IN ('${owner}', '${clinician}');
    INSERT INTO identity.facilities
      (id,facility_type,name_ar,name_en,facility_status,governorate_code,city,district,address_line,created_by_person_id)
    VALUES ('${facility}','clinic','عيادة اختبار','Synthetic clinic','active','C','Cairo','Test','Synthetic address','${owner}');
    INSERT INTO identity.professional_licenses
      (id,person_id,profession,number_ciphertext,number_hash,issuer,expires_on,status)
    VALUES ('${licence}','${clinician}','doctor',decode(repeat('12',16),'hex'),decode(repeat('53',32),'hex'),
      'Synthetic issuer','2035-12-31','verified');
    INSERT INTO identity.facility_memberships
      (id,facility_id,person_id,role_code,employment_license_id,valid_from,membership_status,created_by_person_id)
    VALUES ('${membership}','${facility}','${clinician}','doctor','${licence}','2020-01-01','active','${owner}');
    COMMIT;`,
  );
  receipt.participatingWriters.workforceTerminationFixture = seeded;
  assert.equal(seeded.exit, 0, seeded.stderr);
  return {
    name: 'F003 clinical workforce membership termination',
    actor: owner,
    write: `SET LOCAL shifaa.actor_role = 'ADM-FACILITY';
      SET LOCAL shifaa.aal = '2';
      INSERT INTO identity.facility_memberships
        (id,facility_id,person_id,role_code,employment_license_id,valid_from,membership_status,created_by_person_id,version)
      VALUES ('${membership}','${facility}','${clinician}','doctor','${licence}','2020-01-01',
        'ended',platform.context_person_id(),2)
      ON CONFLICT (id) DO UPDATE SET role_code = excluded.role_code,
        employment_license_id = excluded.employment_license_id, invite_token_hash = excluded.invite_token_hash,
        invite_expires_at = excluded.invite_expires_at, valid_from = excluded.valid_from,
        valid_until = excluded.valid_until, membership_status = excluded.membership_status,
        version = excluded.version;`,
    written: /^INSERT 0 1$/m,
    deniedExit: 3,
    denied: /42501:.*row-level security/i,
    state: `SELECT membership_status, version, valid_until IS NOT NULL
      FROM identity.facility_memberships WHERE id = '${membership}';`,
    before: 'active|1|f\n',
    after: 'ended|2|f\n',
  };
}

function seedEncounterWriter(
  db,
  { patientPerson, clinician, unrelated },
  results = receipt.participatingWriters,
) {
  const facility = randomUUID();
  const licence = randomUUID();
  const schedule = randomUUID();
  const appointment = randomUUID();
  const encounter = randomUUID();
  const starts = '2030-04-05T07:00:00Z';
  const seed = observedSql(
    db,
    `BEGIN;
    UPDATE identity.people SET profile_status = 'active'
      WHERE id IN ('${patientPerson}', '${clinician}', '${unrelated}');
    INSERT INTO identity.facilities
      (id,facility_type,name_ar,name_en,facility_status,governorate_code,city,district,address_line,created_by_person_id)
    VALUES ('${facility}','clinic','عيادة اختبار','Synthetic clinic','active','C','Cairo','Test','Synthetic address','${clinician}');
    INSERT INTO identity.professional_licenses
      (id,person_id,profession,number_ciphertext,number_hash,issuer,expires_on,status)
    VALUES ('${licence}','${clinician}','doctor',decode(repeat('12',16),'hex'),decode(repeat('53',32),'hex'),
      'Synthetic issuer','2035-12-31','verified');
    INSERT INTO identity.facility_memberships
      (facility_id,person_id,role_code,employment_license_id,valid_from,membership_status,created_by_person_id)
    VALUES ('${facility}','${clinician}','doctor','${licence}','2020-01-01','active','${clinician}');
    INSERT INTO clinical.schedules
      (id,facility_id,doctor_person_id,timezone_name,valid_from,valid_to,slot_duration_minutes,
       fee_minor_units,currency_code,created_by_person_id,updated_by_person_id)
    VALUES ('${schedule}','${facility}','${clinician}','Africa/Cairo','2030-04-01','2030-04-30',30,
      100,'EGP','${clinician}','${clinician}');
    INSERT INTO clinical.appointments
      (id,patient_person_id,facility_id,doctor_person_id,schedule_id,starts_at,ends_at,timezone_name,
       civil_date,local_start,fee_minor_units,currency_code,payment_method,status,created_by_person_id,updated_by_person_id)
    VALUES ('${appointment}','${patientPerson}','${facility}','${clinician}','${schedule}',
      '${starts}','2030-04-05T07:30:00Z','Africa/Cairo','2030-04-05','09:00',100,'EGP',
      'cash_on_arrival','confirmed','${clinician}','${clinician}');
    UPDATE clinical.appointments SET status = 'checked_in' WHERE id = '${appointment}';
    SET LOCAL shifaa.clinic_internal_transition = 'f010_create_encounter';
    UPDATE clinical.appointments SET status = 'in_consultation' WHERE id = '${appointment}';
    INSERT INTO clinical.encounters
      (id,patient_person_id,facility_id,appointment_id,responsible_clinician_id,encounter_type,status,started_at)
    VALUES ('${encounter}','${patientPerson}','${facility}','${appointment}','${clinician}','consultation','open','${starts}');
    INSERT INTO clinical.encounter_participants (encounter_id,person_id,role_code,started_at) VALUES
      ('${encounter}','${clinician}','responsible_clinician','${starts}'),
      ('${encounter}','${unrelated}','consulting_clinician','${starts}');
    COMMIT;`,
  );
  results.encounterFixture = seed;
  assert.equal(seed.exit, 0, seed.stderr);
  assert.match(seed.stdout, /^INSERT 0 2\nCOMMIT\n$/m);
  return {
    appointment,
    encounter,
    facility,
    schedule,
    patientPerson,
    clinician,
    unrelated,
    starts,
  };
}

function encounterWriterContext(action, purpose = 'appointment.scheduling') {
  const request = randomUUID();
  return `SET LOCAL shifaa.environment = 'local';
    SET LOCAL shifaa.test_now = '2030-04-05T08:00:00Z';
    SET LOCAL shifaa.actor_role = 'CLN';
    SET LOCAL shifaa.action = '${action}';
    SET LOCAL shifaa.aal = '2';
    SET LOCAL shifaa.purposes = '${purpose}';
    SET LOCAL shifaa.request_id = '${request}';
    SET LOCAL shifaa.trace_id = '${request}';
    SET LOCAL shifaa.idempotency_key = '${randomUUID()}';
    SET LOCAL shifaa.request_hash = '${'b'.repeat(64)}';`;
}

function standaloneAppointment(db, { facility, schedule, patientPerson, clinician }) {
  const appointment = randomUUID();
  const seed = observedSql(
    db,
    `INSERT INTO clinical.appointments
      (id,patient_person_id,facility_id,doctor_person_id,schedule_id,starts_at,ends_at,timezone_name,
       civil_date,local_start,fee_minor_units,currency_code,payment_method,status,created_by_person_id,updated_by_person_id)
    VALUES ('${appointment}','${patientPerson}','${facility}','${clinician}','${schedule}',
      '2030-04-06T07:00:00Z','2030-04-06T07:30:00Z','Africa/Cairo','2030-04-06','09:00',100,'EGP',
      'cash_on_arrival','confirmed','${clinician}','${clinician}');`,
  );
  assert.equal(seed.exit, 0, seed.stderr);
  assert.match(seed.stdout, /^INSERT 0 1$/m);
  return appointment;
}

function appointmentCancellationWriter(db, fixture) {
  const { clinician } = fixture;
  const appointment = standaloneAppointment(db, fixture);
  const seed = observedSql(
    db,
    `BEGIN;
    SET LOCAL shifaa.environment = 'local';
    SET LOCAL shifaa.test_now = '2030-04-05T08:00:00Z';
    -- Initialize the synthetic audit partition before racing the installed writer.
    SELECT event_id FROM audit.append_event_v1(
      '${randomUUID()}', '${randomUUID()}', 'appointment.cancelled', 'appointment', 'success',
      p_actor_person_id => '${clinician}', p_resource_id => '${randomUUID()}');
    COMMIT;`,
  );
  receipt.participatingWriters.appointmentCancellationFixture = seed;
  assert.equal(seed.exit, 0, seed.stderr);
  return {
    name: 'F010 independent appointment cancellation',
    actor: clinician,
    write: `${encounterWriterContext('appointment.manage')}
      SELECT 'cancelled', result->>'status', result->>'version'
        FROM clinical.cancel_appointment_v1('${appointment}',1,'Synthetic cancellation') AS result;`,
    written: /^cancelled\|cancelled\|2$/m,
    deniedExit: 3,
    denied: /42501:.*clinic facility, membership, or licence scope denied/,
    state: `SELECT a.status, a.version, a.cancelled_at IS NOT NULL,
      (SELECT count(*) FROM platform.idempotency_records
        WHERE resource_id = a.id AND route_template = '/v1/appointments/{appointmentId}/cancel'
          AND state = 'completed'),
      (SELECT count(*) FROM audit.events
        WHERE resource_id = a.id AND action_code = 'appointment.cancelled'),
      (SELECT count(*) FROM platform.outbox_events
        WHERE aggregate_id = a.id AND event_type = 'clinical.appointment.changed.v1')
      FROM clinical.appointments a WHERE a.id = '${appointment}';`,
    before: 'confirmed|1|f|0|0|0\n',
    after: 'cancelled|2|t|1|1|1\n',
  };
}

function queueCallWriter(db, fixture) {
  const { facility, clinician } = fixture;
  const appointment = standaloneAppointment(db, fixture);
  const scope = randomUUID();
  const queue = randomUUID();
  const seed = observedSql(
    db,
    `BEGIN;
    UPDATE clinical.appointments SET status = 'checked_in' WHERE id = '${appointment}';
    INSERT INTO clinical.queue_scopes(id,facility_id,doctor_person_id,civil_date,timezone_name)
      VALUES ('${scope}','${facility}','${clinician}','2030-04-06','Africa/Cairo');
    INSERT INTO clinical.queue_entries
      (id,queue_scope_id,appointment_id,facility_id,doctor_person_id,civil_date,queue_number,state,waiting_order)
      VALUES ('${queue}','${scope}','${appointment}','${facility}','${clinician}',
        '2030-04-06',1,'waiting',1);
    SET LOCAL shifaa.environment = 'local';
    SET LOCAL shifaa.test_now = '2030-04-05T08:00:00Z';
    SELECT event_id FROM audit.append_event_v1(
      '${randomUUID()}', '${randomUUID()}', 'queue.entry.called', 'queue_entry', 'success',
      p_actor_person_id => '${clinician}', p_resource_id => '${randomUUID()}');
    COMMIT;`,
  );
  receipt.participatingWriters.queueCallFixture = seed;
  assert.equal(seed.exit, 0, seed.stderr);
  return {
    name: 'F010 independent queue entry call',
    actor: clinician,
    appointment,
    queue,
    write: `${encounterWriterContext('queue.manage', 'queue.operation')}
      SELECT 'called', result->>'state', result->>'version'
        FROM clinical.call_queue_entry_v1('${queue}',1) AS result;`,
    written: /^called\|called\|2$/m,
    deniedExit: 3,
    denied: /42501:.*clinic facility, membership, or licence scope denied/,
    state: `SELECT q.state, q.version, q.called_at IS NOT NULL, q.waiting_order IS NOT NULL,
      (SELECT count(*) FROM platform.idempotency_records
        WHERE resource_id = q.id AND route_template = '/v1/queue-entries/{queueEntryId}/call'
          AND state = 'completed'),
      (SELECT count(*) FROM audit.events
        WHERE resource_id = q.id AND action_code = 'queue.entry.called'),
      (SELECT count(*) FROM platform.outbox_events
        WHERE aggregate_id = q.id AND event_type = 'clinical.queue.changed.v1')
      FROM clinical.queue_entries q WHERE q.id = '${queue}';`,
    before: 'waiting|1|f|t|0|0|0\n',
    after: 'called|2|t|f|1|1|1\n',
  };
}

function encounterCreateWriter({ patientPerson, clinician }, { appointment, queue }) {
  const payload = JSON.stringify({
    appointmentId: appointment,
    patientId: patientPerson,
    encounterType: 'consultation',
  });
  return {
    name: 'F010 independent encounter creation',
    actor: clinician,
    write: `${encounterWriterContext('createEncounter')}
      SELECT 'created', result #>> '{encounter,status}', result #>> '{encounter,version}'
        FROM clinical.create_encounter_api_v1('${payload}'::jsonb) AS result;`,
    written: /^created\|open\|1$/m,
    deniedExit: 3,
    denied: /42501:.*current treating appointment scope denied/,
    state: `SELECT a.status, a.version, q.state, q.version, coalesce(e.status, ''),
      (SELECT count(*) FROM clinical.encounter_participants WHERE encounter_id = e.id),
      (SELECT count(*) FROM platform.idempotency_records
        WHERE resource_id = e.id AND route_template = '/v1/encounters' AND state = 'completed'),
      (SELECT count(*) FROM audit.events WHERE resource_id = e.id AND action_code = 'encounter.created'),
      (SELECT count(*) FROM platform.outbox_events
        WHERE aggregate_id = e.id AND event_type = 'clinical.encounter.opened.v1')
      FROM clinical.appointments a JOIN clinical.queue_entries q ON q.appointment_id = a.id
      LEFT JOIN clinical.encounters e ON e.appointment_id = a.id
      WHERE a.id = '${appointment}' AND q.id = '${queue}';`,
    before: 'checked_in|2|called|2||0|0|0|0\n',
    after: 'in_consultation|3|in_service|3|open|1|1|1|1\n',
  };
}

function encounterParticipantWriter({ encounter, clinician, unrelated, starts }) {
  const payload = JSON.stringify({
    participantIntervalsEnd: [
      { personId: unrelated, roleCode: 'consulting_clinician', startedAt: starts },
    ],
  });
  return {
    name: 'F010 encounter participant interval closure',
    actor: clinician,
    write: `${encounterWriterContext('updateEncounter')}
      SELECT 'updated', clinical.update_encounter_api_v1('${encounter}',1,'${payload}'::jsonb)->>'version';`,
    written: /^updated\|2$/m,
    deniedExit: 3,
    denied: /P0002:.*encounter was not found/,
    state: `SELECT encounter.version, participant.version, participant.ended_at IS NOT NULL,
      (SELECT count(*) FROM platform.outbox_events WHERE aggregate_id = encounter.id)
      FROM clinical.encounters encounter JOIN clinical.encounter_participants participant
        ON participant.encounter_id = encounter.id
      WHERE encounter.id = '${encounter}' AND participant.person_id = '${unrelated}';`,
    before: '1|1|f|0\n',
    after: '2|2|t|1\n',
  };
}

function encounterCompletionWriter(db, { appointment, encounter, facility, clinician, starts }) {
  const scope = randomUUID();
  const queue = randomUUID();
  const seed = observedSql(
    db,
    `BEGIN;
      INSERT INTO clinical.queue_scopes(id,facility_id,doctor_person_id,civil_date,timezone_name)
        VALUES ('${scope}','${facility}','${clinician}','2030-04-05','Africa/Cairo');
      INSERT INTO clinical.queue_entries
        (id,queue_scope_id,appointment_id,facility_id,doctor_person_id,civil_date,queue_number,state,waiting_order)
        VALUES ('${queue}','${scope}','${appointment}','${facility}','${clinician}',
          '2030-04-05',1,'waiting',1);
      UPDATE clinical.queue_entries SET state = 'called', waiting_order = NULL, called_at = '${starts}'
        WHERE id = '${queue}';
      SET LOCAL shifaa.clinic_internal_transition = 'f010_create_encounter';
      UPDATE clinical.queue_entries SET state = 'in_service' WHERE id = '${queue}';
      -- Pre-provision the month with a synthetic event so concurrent audit reads
      -- observe the transaction without waiting for first-write partition DDL.
      SET LOCAL shifaa.environment = 'local';
      SET LOCAL shifaa.test_now = '2030-04-05T08:00:00Z';
      SELECT event_id FROM audit.append_event_v1(
        '${randomUUID()}', '${randomUUID()}', 'encounter.updated', 'encounter', 'success',
        p_actor_person_id => '${clinician}', p_resource_id => '${randomUUID()}');
      COMMIT;`,
  );
  receipt.participatingWriters.queueFixture = seed;
  assert.equal(seed.exit, 0, seed.stderr);
  return {
    name: 'F010 encounter, appointment and queue completion',
    actor: clinician,
    write: `${encounterWriterContext('completeEncounter')}
      SELECT 'completed', result->'encounter'->>'status', result->>'appointmentStatus',
        result->>'queueStatus'
      FROM clinical.complete_encounter_api_v1('${encounter}',1,
        '{"summary":"Synthetic completion","structuralConfirmation":true}'::jsonb) AS result;`,
    written: /^completed\|completed\|completed\|completed$/m,
    deniedExit: 3,
    denied: /P0002:.*encounter was not found/,
    state: `SELECT encounter.status, encounter.version, appointment.status, appointment.version,
      queue.state, queue.version,
      (SELECT count(*) FROM platform.idempotency_records
        WHERE resource_id = encounter.id AND route_template = '/v1/encounters/{encounterId}/complete'
          AND state = 'completed'),
      (SELECT count(*) FROM audit.events
        WHERE resource_id = encounter.id AND action_code = 'encounter.completed'),
      (SELECT count(*) FROM platform.outbox_events
        WHERE aggregate_id = encounter.id AND event_type = 'clinical.encounter.completed.v1')
      FROM clinical.encounters encounter
      JOIN clinical.appointments appointment ON appointment.id = encounter.appointment_id
      JOIN clinical.queue_entries queue ON queue.appointment_id = appointment.id
      WHERE encounter.id = '${encounter}';`,
    before: 'open|1|in_consultation|3|in_service|3|0|0|0\n',
    after: 'completed|2|completed|4|completed|4|1|1|1\n',
  };
}

async function runRecoveryWorkerOrder(db, { admission, onboard, contend, hold, backendPid }) {
  const worker = 'shifaa_worker';
  const subject = '74120000-0000-4000-8000-000000000004';
  const before = contend(onboard(subject));
  assert.equal(before.exit, 0, before.stderr);
  assert.match(before.stdout, /^onboarded\|1$/m);
  const seed = observedSql(
    db,
    `INSERT INTO identity.continuity_cases
      (case_type, subject_person_id, status, public_token_digest, recovery_handle_digest,
       token_key_version, restriction_scope, bound_native_session_id, created_at, expires_at)
      SELECT 'account_recovery', id, 'restricted_enrollment',
             decode(repeat('a1', 32), 'hex'), decode(repeat('b2', 32), 'hex'),
             1, 'mfa_enrollment_only', '74120000-0000-4000-8000-000000000005',
             now() - interval '2 hours', now() - interval '1 hour'
      FROM identity.people WHERE user_id = '${subject}';`,
  );
  assert.equal(seed.exit, 0, seed.stderr);
  assert.match(seed.stdout, /^INSERT 0 1$/m);
  const state = () =>
    observedSql(
      db,
      `SELECT c.status, c.version, c.restriction_scope
    FROM identity.continuity_cases c JOIN identity.people p ON p.id = c.subject_person_id
    WHERE p.user_id = '${subject}';`,
    );
  const expire = "SELECT 'purged', platform.purge_expired_continuity_decoys(clock_timestamp());";
  const coreApi = contend(expire);
  assert.equal(coreApi.exit, 3);
  assert.match(coreApi.stderr, /42501: permission denied for (schema|function)/);
  const initial = state();
  assert.equal(initial.stdout, 'restricted_enrollment|1|mfa_enrollment_only\n');

  // Run worker-first before the admission-first trial can commit the expiry.
  const writerFirst = await hold(
    expire,
    (holder) => ({ holder, admission: contend(admission), visible: state() }),
    worker,
  );
  assert.match(writerFirst.holder, /^purged\|0$/m);
  assert.notEqual(
    backendPid(writerFirst.holder, 'holder', worker),
    backendPid(writerFirst.admission.stdout, 'contender'),
  );
  assert.deepEqual(writerFirst.visible, initial);
  const rollback = state();
  assert.deepEqual(rollback, initial);

  const admissionFirst = await hold(admission, (holder) => ({
    holder,
    writer: contend(expire, worker),
    visible: state(),
  }));
  assert.notEqual(
    backendPid(admissionFirst.holder, 'holder'),
    backendPid(admissionFirst.writer.stdout, 'contender', worker),
  );
  const failedOrderings = [];
  for (const [name, observation] of [
    ['worker first', writerFirst.admission],
    ['admission first with worker', admissionFirst.writer],
  ]) {
    if (observation.exit === 3) {
      assert.match(observation.stderr, /55P03:.*lock timeout/);
      assert.match(observation.stderr, /relation "f012_source_admission"/);
    } else {
      assert.equal(observation.exit, 0, observation.stderr);
      failedOrderings.push(name);
    }
  }
  const blocked = admissionFirst.writer.exit === 3;
  assert.equal(
    admissionFirst.visible.stdout,
    blocked ? initial.stdout : 'expired|2|mfa_enrollment_only\n',
  );
  const retry = blocked ? contend(expire, worker) : null;
  if (retry) assert.equal(retry.exit, 0, retry.stderr);
  const committed = state();
  assert.equal(committed.stdout, 'expired|2|mfa_enrollment_only\n');
  return {
    seed,
    coreApi,
    initial,
    writerFirst,
    rollback,
    admissionFirst,
    retry,
    committed,
    failedOrderings,
  };
}

function sourceFenceRawBypass(db) {
  // Golden negative. The mutator must fail before the generation UPDATE when
  // an API connection skips rank zero. A rollback keeps the probe disposable.
  const result = observedSql(
    db,
    `\\set VERBOSITY verbose
      BEGIN;
      INSERT INTO clinical.safety_source_generations VALUES (
        '01000000-0000-4000-8000-000000000001', '02000000-0000-4000-8000-000000000001',
        'f011_content_status', 'deployment', '1', 1
      );
      SET SESSION AUTHORIZATION shifaa_api;
      SELECT 'unretained-generation', clinical.f012_advance_generation_v1(
        '01000000-0000-4000-8000-000000000001', '02000000-0000-4000-8000-000000000001',
        'f011_content_status', 'deployment', '1', 1
      );
      ROLLBACK;`,
  );
  receipt.rawBypass = result;
  assert.equal(result.exit, 3, 'Direct generation call skipped rank zero');
  assert.match(result.stderr, /42501:/);
  const upgrade = observedSql(
    db,
    `\\set VERBOSITY verbose
      BEGIN;
      SET SESSION AUTHORIZATION shifaa_api;
      SELECT platform.f012_lock_admission_v1(
        '01000000-0000-4000-8000-000000000001', '02000000-0000-4000-8000-000000000001', false
      );
      DISCARD TEMP;
      SELECT 'unlawful-upgrade', platform.f012_lock_admission_v1(
        '01000000-0000-4000-8000-000000000001', '02000000-0000-4000-8000-000000000001', true
      );
      ROLLBACK;`,
  );
  receipt.rawUpgrade = upgrade;
  assert.equal(upgrade.exit, 3, 'Discarding temp state allowed a lock upgrade');
  assert.match(upgrade.stderr, /42501: F012 source admission denied/);
  assert.doesNotMatch(upgrade.stdout, /unlawful-upgrade/);
  const sharedAdvance = observedSql(
    db,
    `\\set VERBOSITY verbose
      BEGIN;
      SET SESSION AUTHORIZATION shifaa_api;
      SELECT platform.f012_lock_admission_v1(
        '01000000-0000-4000-8000-000000000001', '02000000-0000-4000-8000-000000000001', false
      );
      SELECT 'shared-advance', clinical.f012_advance_generation_v1(
        '01000000-0000-4000-8000-000000000001', '02000000-0000-4000-8000-000000000001',
        'f011_content_status', 'deployment', '1', 1
      );
      ROLLBACK;`,
  );
  receipt.rawSharedAdvance = sharedAdvance;
  assert.equal(sharedAdvance.exit, 3);
  assert.match(sharedAdvance.stderr, /42501: F012 source admission was not retained/);
  assert.doesNotMatch(sharedAdvance.stdout, /shared-advance/);
  const snapshot = observedSql(
    db,
    `\\set VERBOSITY verbose
    BEGIN ISOLATION LEVEL REPEATABLE READ;
    SET SESSION AUTHORIZATION shifaa_api;
    SELECT platform.f012_lock_admission_v1(
      '01000000-0000-4000-8000-000000000001', '02000000-0000-4000-8000-000000000001', false
    );
    ROLLBACK;`,
  );
  receipt.repeatableReadDenied = snapshot;
  assert.equal(snapshot.exit, 3);
  assert.match(snapshot.stderr, /42501: F012 source admission denied/);
  const duplicate = observedSql(
    db,
    `\\set VERBOSITY verbose
      BEGIN;
      INSERT INTO clinical.safety_source_generations VALUES (
        '01000000-0000-4000-8000-000000000001', '02000000-0000-4000-8000-000000000001',
        'f011_content_status', 'deployment', '1', 1
      );
      SET SESSION AUTHORIZATION shifaa_api;
      SELECT platform.f012_lock_admission_v1(
        '01000000-0000-4000-8000-000000000001', '02000000-0000-4000-8000-000000000001', true
      );
      SAVEPOINT first_mutation;
      SELECT 'first-advance', clinical.f012_advance_generation_v1(
        '01000000-0000-4000-8000-000000000001', '02000000-0000-4000-8000-000000000001',
        'f011_content_status', 'deployment', '1', 1
      );
      RELEASE SAVEPOINT first_mutation;
      SELECT 'second-advance', clinical.f012_advance_generation_v1(
        '01000000-0000-4000-8000-000000000001', '02000000-0000-4000-8000-000000000001',
        'f011_content_status', 'deployment', '1', 2
      );
      ROLLBACK;`,
  );
  receipt.rawDuplicateAdvance = duplicate;
  assert.equal(duplicate.exit, 3, 'Same transaction advanced the same generation twice');
  assert.match(duplicate.stdout, /first-advance\|2/);
  assert.match(duplicate.stderr, /40001:.*already advanced in this transaction/);
  assert.doesNotMatch(duplicate.stdout, /second-advance/);
}

function sourceFenceDurability(db) {
  const deployment = '01000000-0000-4000-8000-000000000001';
  const epoch = '02000000-0000-4000-8000-000000000001';
  const scope = `'${deployment}', '${epoch}', 'f011_content_status', 'deployment', '1'`;
  const other = `'${deployment}', '${epoch}', 'f012_projection_policy', 'deployment', '1'`;
  const lock = `SELECT platform.f012_lock_admission_v1('${deployment}', '${epoch}', true);`;
  const advance = (revision) =>
    `SELECT 'advance', clinical.f012_advance_generation_v1(${scope}, ${revision});`;
  sql(
    db,
    `CREATE TABLE platform.f012_probe_head (revision integer NOT NULL);
    INSERT INTO platform.f012_probe_head VALUES (1);
    GRANT SELECT, UPDATE ON platform.f012_probe_head TO shifaa_api;
    INSERT INTO clinical.safety_source_generations
      (deployment_id, admission_epoch, producer_key, scope_key, contract_version, generation)
      VALUES (${scope}, 1), (${other}, 1);`,
  );
  const write = (revision, finish, before = '', after = '') =>
    observedSql(
      db,
      `\\set VERBOSITY verbose
    BEGIN;
    SET SESSION AUTHORIZATION shifaa_api;
    SELECT 'pid', pg_backend_pid();
    ${lock}
    ${before}
    UPDATE platform.f012_probe_head SET revision = revision + 1;
    ${advance(revision)}
    ${after}
    ${finish};`,
    );
  const state = () =>
    observedSql(
      db,
      `SELECT 'state', revision, generation,
    last_advance_xid IS NOT NULL FROM platform.f012_probe_head
    CROSS JOIN clinical.safety_source_generations
    WHERE producer_key = 'f011_content_status';`,
    );
  const rolledBack = write(1, 'ROLLBACK');
  const afterRollback = state();
  const retry = write(
    1,
    'COMMIT',
    `SAVEPOINT abandoned;
    UPDATE platform.f012_probe_head SET revision = revision + 1;
    ${advance(1)}
    ROLLBACK TO SAVEPOINT abandoned;
    RELEASE SAVEPOINT abandoned;`,
  );
  const afterFirst = state();
  const distinct = write(
    2,
    'COMMIT',
    '',
    `SELECT 'other-scope-advance',
    clinical.f012_advance_generation_v1(${other}, 1);`,
  );
  const afterDistinct = state();
  const stale = write(2, 'COMMIT');
  const afterStale = state();
  const nestedUpgrade = observedSql(
    db,
    `\\set VERBOSITY verbose
    BEGIN;
    SET SESSION AUTHORIZATION shifaa_api;
    SAVEPOINT choose_read;
    SELECT platform.f012_lock_admission_v1('${deployment}', '${epoch}', false);
    RELEASE SAVEPOINT choose_read;
    SELECT 'forbidden-after-release', platform.f012_lock_admission_v1('${deployment}', '${epoch}', true);
    ROLLBACK;`,
  );
  receipt.durability = {
    rolledBack,
    afterRollback,
    retry,
    afterFirst,
    distinct,
    afterDistinct,
    stale,
    afterStale,
    nestedUpgrade,
  };
  assert.equal(rolledBack.exit, 0, rolledBack.stderr);
  assert.match(rolledBack.stdout, /advance\|2/);
  assert.deepEqual(afterRollback, { exit: 0, stdout: 'state|1|1|f\n', stderr: '' });
  assert.equal(retry.exit, 0, retry.stderr);
  assert.equal((retry.stdout.match(/advance\|2/g) ?? []).length, 2);
  assert.deepEqual(afterFirst, { exit: 0, stdout: 'state|2|2|t\n', stderr: '' });
  assert.equal(distinct.exit, 0, distinct.stderr);
  assert.match(distinct.stdout, /advance\|3/);
  assert.match(distinct.stdout, /other-scope-advance\|2/);
  assert.notEqual(retry.stdout.match(/pid\|(\d+)/)?.[1], distinct.stdout.match(/pid\|(\d+)/)?.[1]);
  assert.deepEqual(afterDistinct, { exit: 0, stdout: 'state|3|3|t\n', stderr: '' });
  assert.equal(stale.exit, 3, 'A stale generation committed its preceding source write');
  assert.match(stale.stderr, /40001: F012 generation is missing, stale or already advanced/);
  assert.deepEqual(afterStale, afterDistinct, 'Stale CAS left a partial source mutation');
  assert.equal(nestedUpgrade.exit, 3, 'Releasing a savepoint allowed rank-zero upgrade');
  assert.match(
    nestedUpgrade.stderr,
    /42501: F012 source admission denied: top-level acquisition required/,
  );
  assert.doesNotMatch(nestedUpgrade.stdout, /forbidden-after-release/);
}

function sourceFenceMigrationRecovery(db, migration) {
  const stateSql = `SELECT 'migration-state',
    to_regclass('platform.f012_source_admission') IS NOT NULL,
    to_regclass('clinical.safety_source_generations') IS NOT NULL,
    EXISTS (SELECT FROM pg_roles WHERE rolname = 'shifaa_f012_fence_executor'),
    EXISTS (SELECT FROM pg_extension WHERE extname = 'pgrowlocks');`;
  const beforeFailure = observedSql(db, stateSql);
  assert.equal(beforeFailure.exit, 0, beforeFailure.stderr);
  assert.equal(beforeFailure.stdout, 'migration-state|f|f|f|f\n');
  const source = migration.toString('utf8');
  assert.match(source, /COMMIT;\s*$/);
  const failed = observedSql(
    db,
    '\\set VERBOSITY verbose\n' + source.replace(/COMMIT;\s*$/, 'SELECT 1 / 0;\nCOMMIT;\n'),
  );
  const afterFailure = observedSql(db, stateSql);
  receipt.migrationRecovery = { beforeFailure, failed, afterFailure };
  assert.equal(failed.exit, 3, 'Injected migration failure was not observed');
  assert.match(failed.stderr, /22012: division by zero/);
  assert.deepEqual(afterFailure, beforeFailure, 'Failed migration left partial F012 objects');
}

function sourceFencePrivilegeNegatives(db) {
  const deployment = "'01000000-0000-4000-8000-000000000001'";
  const epoch = "'02000000-0000-4000-8000-000000000001'";
  const deniedStatements = [
    'SELECT * FROM platform.f012_source_admission',
    'SELECT * FROM clinical.safety_source_generations',
    `INSERT INTO platform.f012_source_admission VALUES (${deployment}, ${epoch})`,
    `INSERT INTO clinical.safety_source_generations VALUES (${deployment}, ${epoch},
      'f012_reviewer_roster', 'deployment', '1', 1)`,
    'UPDATE platform.f012_source_admission SET admission_epoch = admission_epoch',
    'UPDATE clinical.safety_source_generations SET generation = generation + 1',
    'DELETE FROM platform.f012_source_admission',
    'DELETE FROM clinical.safety_source_generations',
    'SET ROLE shifaa_f012_fence_executor',
    "SELECT * FROM platform.pgrowlocks('platform.f012_source_admission')",
  ];
  receipt.privilegeNegatives = [];
  for (const role of ['shifaa_api', 'anon', 'authenticated', 'service_role']) {
    const statements = [...deniedStatements];
    if (role !== 'shifaa_api') {
      statements.push(
        `SELECT platform.f012_lock_admission_v1(${deployment}, ${epoch}, false)`,
        `SELECT clinical.f012_read_generation_v1(${deployment}, ${epoch},
          'f011_content_status', 'deployment', '1', false)`,
        `SELECT clinical.f012_advance_generation_v1(${deployment}, ${epoch},
          'f011_content_status', 'deployment', '1', 3)`,
      );
    }
    const quoted = statements.map((statement) => "'" + statement.replaceAll("'", "''") + "'");
    const result = observedSql(
      db,
      `BEGIN;
      SET SESSION AUTHORIZATION ${role};
      DO $$
      DECLARE command text; denied integer := 0;
      BEGIN
        FOREACH command IN ARRAY ARRAY[${quoted.join(',')}]
        LOOP
          BEGIN
            EXECUTE command;
            RAISE EXCEPTION 'Unexpected success for role %: %', session_user, command;
          EXCEPTION WHEN insufficient_privilege THEN
            denied := denied + 1;
            RAISE NOTICE 'T009 denied role=%, command=%, sqlstate=%', session_user, command, SQLSTATE;
          END;
        END LOOP;
        RAISE NOTICE 'T009 role=% denials=%', session_user, denied;
      END
      $$;
      ROLLBACK;`,
    );
    receipt.privilegeNegatives.push({ role, expectedDenials: statements.length, ...result });
    assert.equal(result.exit, 0, result.stderr);
    assert.match(result.stderr, new RegExp(`T009 role=${role} denials=${statements.length}`));
  }
}

function sourceFenceScopeNegatives(db) {
  const deployment = "'01000000-0000-4000-8000-000000000001'";
  const epoch = "'02000000-0000-4000-8000-000000000001'";
  const scope = `${deployment}, ${epoch}, 'f011_content_status', 'deployment', '1'`;
  const invalidReads = [
    `${deployment}, ${epoch}, NULL, 'deployment', '1', false`,
    `${deployment}, ${epoch}, 'unknown', 'deployment', '1', false`,
    `${deployment}, ${epoch}, 'f011_content_status', NULL, '1', false`,
    `${deployment}, ${epoch}, 'f011_content_status', 'deployment', '2', false`,
    `${scope}, NULL`,
  ];
  receipt.scopeNegatives = [];
  for (const args of invalidReads) {
    const result = observedSql(
      db,
      `\\set VERBOSITY verbose
      BEGIN;
      SET SESSION AUTHORIZATION shifaa_api;
      SELECT platform.f012_lock_admission_v1(${deployment}, ${epoch}, true);
      SELECT clinical.f012_read_generation_v1(${args});
      COMMIT;`,
    );
    receipt.scopeNegatives.push({ args, ...result });
    assert.equal(result.exit, 3, 'Invalid generation scope was accepted');
    assert.match(result.stderr, /42501: F012 generation scope denied/);
  }
  const nullExpected = observedSql(
    db,
    `\\set VERBOSITY verbose
    BEGIN;
    SET SESSION AUTHORIZATION shifaa_api;
    SELECT platform.f012_lock_admission_v1(${deployment}, ${epoch}, true);
    SELECT clinical.f012_advance_generation_v1(${scope}, NULL);
    COMMIT;`,
  );
  receipt.scopeNegatives.push({ args: 'null expected generation', ...nullExpected });
  assert.equal(nullExpected.exit, 3);
  assert.match(nullExpected.stderr, /40001: F012 generation is missing, stale or already advanced/);
}

function sourceFenceRlsNegatives(db) {
  const result = observedSql(
    db,
    `BEGIN;
    CREATE ROLE f012_rls_probe NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT;
    GRANT USAGE ON SCHEMA platform, clinical TO f012_rls_probe;
    GRANT SELECT, INSERT, UPDATE ON platform.f012_source_admission,
      clinical.safety_source_generations TO f012_rls_probe;
    SELECT 'forced-rls', count(*) FROM pg_class
      WHERE oid IN ('platform.f012_source_admission'::regclass,
        'clinical.safety_source_generations'::regclass)
      AND relrowsecurity AND relforcerowsecurity;
    SET SESSION AUTHORIZATION f012_rls_probe;
    SELECT set_config('request.jwt.claims', '{"role":"shifaa_f012_fence_executor"}', true);
    SELECT 'rls-visible-admission', count(*) FROM platform.f012_source_admission;
    SELECT 'rls-visible-generations', count(*) FROM clinical.safety_source_generations;
    WITH changed AS (
      UPDATE clinical.safety_source_generations SET generation = generation + 1 RETURNING 1
    ) SELECT 'rls-updated-generations', count(*) FROM changed;
    DO $$
    BEGIN
      BEGIN
        INSERT INTO platform.f012_source_admission VALUES (
          '01000000-0000-4000-8000-000000000002', '02000000-0000-4000-8000-000000000002'
        );
        RAISE EXCEPTION 'Default-deny RLS admitted a forged deployment';
      EXCEPTION WHEN insufficient_privilege THEN
        RAISE NOTICE 'T009 RLS admission insert denied: %', SQLSTATE;
      END;
    END
    $$;
    ROLLBACK;`,
  );
  receipt.rlsNegatives = result;
  assert.equal(result.exit, 0, result.stderr);
  for (const expected of [
    'forced-rls|2',
    'rls-visible-admission|0',
    'rls-visible-generations|0',
    'rls-updated-generations|0',
  ])
    assert.ok(result.stdout.includes(expected), 'Missing RLS observation: ' + expected);
  assert.match(result.stderr, /T009 RLS admission insert denied: 42501/);
}

function sourceFence(db, red, upgrade) {
  assert.equal(db.network, 'none');
  if (upgrade) applySealedF011(db);
  else
    sql(
      db,
      `CREATE SCHEMA platform;
        CREATE SCHEMA clinical;
        CREATE ROLE shifaa_api LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOINHERIT;
        GRANT USAGE ON SCHEMA platform, clinical TO shifaa_api;`,
    );
  if (!red) {
    const migration = readFileSync(
      safeSource(root, 'supabase/migrations/20261112001200_f012_source_admission.sql'),
    );
    receipt.migrationSha256 = createHash('sha256').update(migration).digest('hex');
    sourceFenceMigrationRecovery(db, migration);
    receipt.migration = observedSql(db, migration);
    assert.equal(receipt.migration.exit, 0, 'F012 source fence migration');
  }
  const fixture = readFileSync(safeSource(root, 'infra/db/tests/feature-012-source-fence.sql'));
  receipt.fixtureSha256 = createHash('sha256').update(fixture).digest('hex');
  const result = observedSql(db, fixture);
  receipt.sourceFence = result;
  assert.match(result.stdout, /T008 raw member evidence/);
  assert.match(result.stdout, /T008 raw clock evidence/);
  if (red) {
    assert.equal(result.exit, 3, 'Expected test-first SQL failure');
    assert.match(result.stderr, /42P01:.*platform\.f012_source_admission/);
  } else {
    assert.equal(result.exit, 0, 'Source fence assertions');
    assert.match(result.stdout, /ROLLBACK/);
  }
}

function stageCoreApi(probe, workspaces, sources, base = receipt.base) {
  const paths = [
    ...sources,
    ...workspaces.flatMap((workspace) => [workspace + '/package.json', workspace + '/src']),
  ];
  const entries = git(root, ['ls-tree', '-rz', base, '--', ...paths])
    .toString()
    .split('\0')
    .filter(Boolean);
  assert.ok(entries.length > paths.length);
  for (const entry of entries) {
    const [mode, path] = entry.split('\t');
    assert.match(mode, /^100(?:644|755) blob [a-f0-9]+$/);
    assert.ok(path && !excluded(path), 'Unexpected Core API source path');
    safeSource(root, path);
  }
  const archive = git(root, ['archive', '--format=tar', base, '--', ...paths]);
  assert.ok(archive.length < 16 * 1024 * 1024, 'Core API source exceeds disposable budget');
  const target = '/tmp/f012-core-api';
  exec(probe, ['mkdir', '-p', target]);
  exec(probe, ['tar', '-xf', '-', '-C', target], { input: archive });
  return createHash('sha256').update(archive).digest('hex');
}

function coreApiWriter(db, probe, fixture, signingKeyId, admission) {
  const api = 'services/api';
  const workspaces = [
    api,
    'packages/auth',
    'packages/contracts',
    'packages/core',
    'packages/observability',
  ];
  const entry = 'tools/feature-012-core-api-writer.mjs';
  const sourceArchiveSha256 = stageCoreApi(probe, workspaces, [
    entry,
    'tools/feature-012-probe-workspaces.mjs',
  ]);
  const target = '/tmp/f012-core-api';
  const outcome = JSON.parse(
    exec(probe, [
      'node',
      '--import',
      '/opt/deps/services/api/node_modules/tsx/dist/loader.mjs',
      `${target}/${entry}`,
      fixture.subject,
      signingKeyId ?? 'local-fixture',
      admission?.deploymentId ?? '',
      admission?.admissionEpoch ?? '',
      ...workspaces,
    ]),
  );
  assert.equal(outcome.sessionRole, 'shifaa_api');
  assert.equal(outcome.effectiveRole, 'shifaa_api');
  assert.equal(outcome.database, 'postgres');
  assert.equal(outcome.serverAddress, outcome.configuredAddress);
  assert.equal(outcome.serverPort, 5432);
  assert.ok(Number.isInteger(outcome.backend) && outcome.backend > 0);
  assert.match(outcome.requestId, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
  const effect = observedSql(
    db,
    `SELECT count(DISTINCT p.id), count(DISTINCT pt.id),
      count(DISTINCT cr.id), count(DISTINCT a.id)
    FROM identity.people p
    JOIN identity.patients pt ON pt.person_id = p.id
    JOIN identity.care_relationships cr ON cr.actor_person_id = p.id
      AND cr.subject_patient_id = pt.id AND cr.relationship_type = 'self'
    JOIN audit.events a ON a.resource_id = p.id AND a.actor_person_id = p.id
      AND a.action_code = 'identity.registration.created' AND a.outcome = 'success'
      AND a.request_id = '${outcome.requestId}'
    WHERE p.user_id = '${fixture.subject}';`,
  );
  receipt.coreApiWriter = {
    sourceArchiveSha256,
    outcome,
    effect,
  };
  assert.equal(effect.exit, 0, effect.stderr);
  assert.equal(effect.stdout, '1|1|1|1\n');
  if (admission) {
    const { writerFirst, admissionFirst, rolledBackRequestId } = outcome.ordering;
    for (const { holderPid, wait } of [writerFirst, admissionFirst]) {
      assert.ok(Number.isInteger(holderPid) && holderPid > 0);
      assert.ok(Number.isInteger(wait.pid) && wait.pid > 0);
      assert.notEqual(wait.pid, holderPid);
      assert.equal(wait.waitType, 'Lock');
    }
    assert.match(rolledBackRequestId, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
    const rollback = observedSql(
      db,
      `SELECT count(*) FROM audit.events
      WHERE request_id = '${rolledBackRequestId}' AND action_code = 'identity.registration.created';`,
    );
    receipt.coreApiWriter.rollback = rollback;
    assert.equal(rollback.exit, 0, rollback.stderr);
    assert.equal(rollback.stdout, '0\n');
  }
  if (signingKeyId) {
    assert.equal(outcome.authenticated?.session, fixture.session);
    assert.equal(outcome.authenticated.keyId, signingKeyId);
    const { consent, requestId, withdrawal, withdrawalRequestId } = outcome.authenticated;
    for (const id of [consent, requestId, withdrawal, withdrawalRequestId]) {
      assert.match(id, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
    }
    const consentEffect = observedSql(
      db,
      `SELECT count(DISTINCT c.id), count(DISTINCT a.id), count(DISTINCT o.id)
      FROM consent.records c
      JOIN identity.people p ON p.id = c.person_id
      JOIN audit.events a ON a.resource_id = c.id AND a.actor_person_id = p.id
        AND a.action_code = 'consent.decision.recorded' AND a.request_id = '${requestId}'
      JOIN platform.outbox_events o ON o.aggregate_id = c.id AND o.event_type = 'consent.changed'
      WHERE c.id = '${consent}' AND p.user_id = '${fixture.subject}'
        AND c.purpose_code = 'care_updates' AND c.decision = 'granted'
        AND c.version = 1 AND c.supersedes_id IS NULL;`,
    );
    receipt.coreApiWriter.consentEffect = consentEffect;
    assert.equal(consentEffect.exit, 0, consentEffect.stderr);
    assert.equal(consentEffect.stdout, '1|1|1\n');
    const withdrawalEffect = observedSql(
      db,
      `SELECT count(DISTINCT c.id), count(DISTINCT a.id), count(DISTINCT o.id)
      FROM consent.records c
      JOIN identity.people p ON p.id = c.person_id
      JOIN audit.events a ON a.resource_id = c.id AND a.actor_person_id = p.id
        AND a.action_code = 'consent.withdrawn' AND a.request_id = '${withdrawalRequestId}'
      JOIN platform.outbox_events o ON o.aggregate_id = c.id AND o.event_type = 'consent.changed'
      WHERE c.id = '${withdrawal}' AND p.user_id = '${fixture.subject}'
        AND c.purpose_code = 'care_updates' AND c.decision = 'withdrawn'
        AND c.version = 2 AND c.supersedes_id = '${consent}';`,
    );
    receipt.coreApiWriter.withdrawalEffect = withdrawalEffect;
    assert.equal(withdrawalEffect.exit, 0, withdrawalEffect.stderr);
    assert.equal(withdrawalEffect.stdout, '1|1|1\n');
  }
}

function preparePredecessorActors(db, report, fixtures, actors) {
  const sealed = receipt.predecessor.commit;
  for (const path of [
    'infra/db/fixtures/feature-011.sql',
    'infra/db/fixtures/feature-011-k06.sql',
  ]) {
    const bytes = git(root, ['show', sealed + ':' + path]);
    const result = observedSql(db, bytes);
    report.inputs.push({ path, sha256: createHash('sha256').update(bytes).digest('hex'), result });
    assert.equal(result.exit, 0, path);
  }
  for (const [index, number] of actors.entries()) {
    const { subject } = fixtures[index];
    assert.match(subject, /^[a-f0-9-]{36}$/);
    const person = 'f0110000-0000-4000-8000-' + String(number).padStart(12, '0');
    const roleMapping = sql(
      db,
      `UPDATE identity.people SET user_id='${subject}'::uuid
      WHERE id='${person}'::uuid RETURNING user_id;`,
    );
    assert.equal(roleMapping.trim().split(/\r?\n/)[0], subject);
  }
  sql(db, `ALTER ROLE shifaa_api PASSWORD '${coreApiPassword}';`);
}

function stageLinkedCoreApi(resource, entries, extraWorkspaces = [], base) {
  const target = '/tmp/f012-core-api';
  const workspaces = [
    'services/api',
    'packages/auth',
    'packages/contracts',
    'packages/core',
    'packages/observability',
    ...extraWorkspaces,
  ];
  const sha256 = stageCoreApi(
    resource,
    workspaces,
    ['tools/feature-012-probe-workspaces.mjs', ...entries],
    base,
  );
  // Restaging (mixed-version drain) replaces sources in the same target
  // tree; clear prior workspace links so either revision's linker can
  // recreate them without EEXIST.
  exec(resource, [
    'rm',
    '-rf',
    ...workspaces.map((workspace) => `${target}/${workspace}/node_modules`),
  ]);
  exec(resource, [
    'node',
    '--input-type=module',
    '-e',
    "import { linkProbeWorkspaces } from '/tmp/f012-core-api/tools/feature-012-probe-workspaces.mjs'; linkProbeWorkspaces(process.argv[1], process.argv.slice(2));",
    target,
    ...workspaces,
  ]);
  return sha256;
}

function readyRecoveryGateway(gateway, probe) {
  const keyPath = '/.well-known/jwks.json';
  const readiness = JSON.parse(
    exec(probe, [
      'node',
      '-e',
      `(async () => {
          const check = async (endpoint) => {
            let status = null;
            try {
              const reply = await fetch(endpoint, { signal: AbortSignal.timeout(3000) });
              status = reply.status;
              const keys = reply.ok ? (await reply.json()).keys : null;
              if (!reply.ok) await reply.body?.cancel();
              return { status, es256: !!keys?.some((key) =>
                key.kty === 'EC' && key.crv === 'P-256' && key.alg === 'ES256') };
            } catch (error) {
              const errors = error.cause?.errors ?? [error.cause ?? error];
              return { status, es256: false, errors: errors.map(({code, name}) =>
                [code, name].filter((value) => typeof value === 'string' &&
                  /^[A-Za-z0-9_]{1,35}$/.test(value))) };
            }
          };
          const direct = await check(process.argv[1]);
          let routed;
          for (let attempt = 0; attempt < 5; attempt++) {
            routed = await check(process.argv[2]);
            if (routed.es256) break;
            await new Promise((resolve) => setTimeout(resolve, 1000));
          }
          console.log(JSON.stringify({ direct, routed }));
        })();`,
      'http://auth:9999' + keyPath,
      recoveryGateway + '/auth/v1' + keyPath,
    ]),
  );
  const state = checkContainer(gateway).State;
  receipt.recoveryGateway = { running: state.Running, exit: state.ExitCode, jwks: readiness };
  assert.equal(state.Running, true, 'The disposable Auth gateway stopped before Core API startup');
  assert.equal(readiness.direct.es256, true, 'GoTrue did not serve its configured signing key');
  assert.equal(readiness.routed.status, 200, 'The gateway JWKS endpoint is unavailable');
  assert.equal(
    readiness.routed.es256,
    true,
    'The gateway did not serve the configured Auth signing key',
  );
}

function runPredecessorNative(db, auth, probe, fixtures, mode, gateway, mail) {
  applyWriterBaseline(db, [auth, probe, gateway, mail]);
  if (existsSync(resolve(root, 'experiments/f012-t013-recovery/build-online-writer-sql.mjs')))
    seedWriterAdmission(db);
  const report = (receipt.predecessorNative = { inputs: [] });
  const workforceCandidate = mode === 'f003-workforce-correction-candidate';
  if (workforceCandidate) {
    // Deferred until after the live predecessor drain phase below: the
    // corrected migration's policies are not visible to the predecessor
    // adapter, so the transition order is drain -> install -> corrected.
    report.correctionInstallDeferred = true;
  } else if (mode === 'f003-workforce-correction-candidate') {
    installWorkforceCorrection(db, report);
  }
  preparePredecessorActors(db, report, fixtures, [2, 1, 8, 4]);
  const seedPath = 'infra/db/tests/feature-012-predecessor-encounter-setup.sql';
  const seed = git(root, ['show', receipt.base + ':' + seedPath]);
  const setup = observedSql(db, seed);
  report.inputs.push({
    path: seedPath,
    sha256: createHash('sha256').update(seed).digest('hex'),
    result: setup,
  });
  assert.equal(setup.exit, 0, setup.stderr);
  const recoveryCase = '74122000-0000-4000-8100-000000000001';
  const recoveryActor = 'f0110000-0000-4000-8000-000000000004';
  const { subject, session } = fixtures[3];
  assert.match(session, /^[a-f0-9-]{36}$/);
  if (mode !== 'recovery-intake' && mode !== 'recovery-mail-api')
    sql(
      db,
      `INSERT INTO identity.continuity_cases(
    id,case_type,subject_person_id,status,public_token_digest,recovery_handle_digest,
    token_key_version,restriction_scope,bound_native_session_id,created_at,expires_at
  ) VALUES ('${recoveryCase}','account_recovery','${recoveryActor}','restricted_enrollment',
    decode(repeat('21',32),'hex'),decode(repeat('22',32),'hex'),1,'mfa_enrollment_only',
    '${session}',now(),now()+interval '15 minutes');`,
    );
  const entry = 'tools/feature-012-predecessor-native.mjs';
  const entries = [
    entry,
    'tools/feature-012-predecessor-identity.mjs',
    'tools/feature-012-harness-probe.cjs',
    'tools/feature-012-recovery-mail.mjs',
    ...(mail ? ['supabase/templates/recovery.html'] : []),
  ];
  const worker = mode === 'recovery-worker';
  const allergy = ['allergy-verification-api', 'allergy-clinician-api'].includes(mode);
  const workerEntry = 'tools/feature-012-recovery-worker.mjs';
  if (worker) entries.push(workerEntry);
  if (allergy) entries.push('tools/feature-012-predecessor-allergy.mjs');
  report.sourceArchiveSha256 = stageLinkedCoreApi(
    probe,
    entries,
    worker ? ['services/worker'] : [],
  );
  const invoke = (phase, input) => {
    report.lastStep = phase;
    const outcome = JSON.parse(
      exec(probe, [
        'node',
        '--import',
        '/opt/deps/services/api/node_modules/tsx/dist/loader.mjs',
        '/tmp/f012-core-api/' + entry,
        phase,
        ...(input ? [JSON.stringify(input)] : []),
      ]),
    );
    if (outcome.failure) {
      report.failure = outcome.failure;
      throw new Error('Predecessor API assertion failed during ' + phase);
    }
    assert.equal(
      outcome.actorBindings.address,
      checkContainer(db).NetworkSettings.Networks[networkName].IPAddress,
    );
    return outcome;
  };
  const read = (query) => {
    const result = observedSql(db, query);
    assert.equal(result.exit, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  if (workforceCandidate) {
    verifyWorkforceLegacyLivePhase(report, db, probe, entries, invoke, read);
    installWorkforceCorrection(db, report);
    report.sourceArchiveSha256 = stageLinkedCoreApi(probe, entries, []);
  }
  if (allergy) {
    exec(probe, [
      'node',
      '-e',
      "require('fs').writeFileSync('/tmp/f012-allergy-key', require('crypto').randomBytes(32), { mode: 0o600, flag: 'wx' });",
    ]);
    verifyPredecessorAllergyApi(report, db, invoke, read, mode === 'allergy-clinician-api');
    return;
  }
  if (mode === 'recovery-mail-api') {
    const recovered = (report.recoveryMail = invoke(mode));
    for (const value of [recovered.caseId, recovered.session, recovered.requestId]) {
      assert.match(value, /^[a-f0-9-]{36}$/);
    }
    assert.equal(recovered.subject, subject);
    assert.notEqual(recovered.session, session);
    recovered.effects = read(`SELECT json_build_object(
      'status',c.status,'version',c.version,'boundPerson',c.subject_person_id='${recoveryActor}',
      'hasRestriction',c.restriction_scope IS NOT NULL,'hasNativeBinding',c.bound_native_session_id IS NOT NULL,
      'completed',c.completed_at IS NOT NULL,
      'oldSessions',(SELECT count(*) FROM auth.sessions WHERE id='${session}' AND user_id='${subject}'),
      'freshSessions',(SELECT count(*) FROM auth.sessions WHERE id='${recovered.session}' AND user_id='${subject}'),
      'audit',(SELECT count(*) FROM audit.events WHERE resource_id=c.id
        AND actor_person_id=c.subject_person_id AND request_id='${recovered.requestId}'
        AND action_code='identity.recovery.completed'),
      'outbox',(SELECT count(*) FROM platform.outbox_events WHERE aggregate_id=c.id
        AND event_type='identity.recovery.completed' AND aggregate_version=c.version
        AND payload ? 'action_time' AND payload->>'support_action'='completed'
        AND payload - 'action_time' - 'support_action'='{}'::jsonb))
      FROM identity.continuity_cases c WHERE c.id='${recovered.caseId}' AND c.case_type='account_recovery';`);
    assert.deepEqual(recovered.effects, {
      status: 'completed',
      version: 4,
      boundPerson: true,
      hasRestriction: false,
      hasNativeBinding: false,
      completed: true,
      oldSessions: 0,
      freshSessions: 1,
      audit: 1,
      outbox: 1,
    });
    return;
  }
  if (worker) {
    sql(
      db,
      `ALTER ROLE shifaa_worker PASSWORD '${workerPassword}';
      UPDATE identity.people SET email_normalized='f012-worker-recipient@synthetic.shifaa.test'
      WHERE id='${recoveryActor}' AND email_normalized IS NULL;`,
    );
    report.workerRecipient = read(`SELECT json_build_object(
      'active',profile_status='active',
      'hasSyntheticAddress',email_normalized='f012-worker-recipient@synthetic.shifaa.test')
      FROM identity.people WHERE id='${recoveryActor}';`);
    assert.deepEqual(report.workerRecipient, { active: true, hasSyntheticAddress: true });
    report.recovery = invoke('recovery');
    assert.equal(report.recovery.subject, subject);
    assert.equal(report.recovery.session, session);
    const outbox = read(`SELECT json_build_object(
      'id',e.id,'state',e.state,'caseStatus',c.status,'subjectMatch',c.subject_person_id='${recoveryActor}',
      'fields',e.payload)
      FROM platform.outbox_events e JOIN identity.continuity_cases c ON c.id=e.aggregate_id
      WHERE c.id='${recoveryCase}' AND e.aggregate_version=c.version
        AND e.event_type='identity.recovery.completed';`);
    assert.match(outbox.id, /^[a-f0-9-]{36}$/);
    assert.equal(outbox.state, 'pending');
    assert.equal(outbox.caseStatus, 'completed');
    assert.equal(outbox.subjectMatch, true);
    assert.deepEqual(Object.keys(outbox.fields).sort(), ['action_time', 'support_action']);
    assert.equal(outbox.fields.support_action, 'completed');
    report.worker = JSON.parse(
      exec(probe, [
        'node',
        '--import',
        '/opt/deps/services/api/node_modules/tsx/dist/loader.mjs',
        '/tmp/f012-core-api/' + workerEntry,
      ]),
    );
    assert.equal(report.worker.failureCode, undefined, 'Worker phase ' + report.worker.phase);
    assert.equal(
      report.worker.identity.address,
      checkContainer(db).NetworkSettings.Networks[networkName].IPAddress,
    );
    assert.deepEqual(report.worker.outcomes, ['delivered', 'idle']);
    assert.equal(report.worker.syntheticDeliveries, 1);
    assert.equal(report.worker.syntheticAttempts, 1);
    report.worker.effects = read(`SELECT json_build_object(
      'outbox',e.state,'notification',n.status,'recipientType',n.recipient_type,
      'subjectMatch',n.recipient_person_id='${recoveryActor}','sameFields',n.field_values=e.payload,
      'attempts',(SELECT count(*) FROM platform.notification_delivery_attempts d
        WHERE d.source_event_id=e.id AND d.adapter_code='local-synthetic' AND d.outcome='delivered'),
      'receipts',(SELECT count(*) FROM platform.event_receipts r WHERE r.event_id=e.id
        AND r.consumer='identity-continuity-notification' AND r.result_code='delivered'),
      'notifications',(SELECT count(*) FROM platform.notifications nn WHERE nn.source_event_id=e.id))
      FROM platform.outbox_events e JOIN platform.notifications n ON n.source_event_id=e.id
      WHERE e.id='${outbox.id}';`);
    assert.deepEqual(report.worker.effects, {
      outbox: 'delivered',
      notification: 'delivered',
      recipientType: 'patient',
      subjectMatch: true,
      sameFields: true,
      attempts: 1,
      receipts: 1,
      notifications: 1,
    });
    return;
  }
  if (mode === 'recovery-intake') {
    const intake = (report.recoveryIntake = invoke(mode));
    assert.match(intake.caseId, /^[a-f0-9-]{36}$/);
    assert.equal(intake.subject, subject);
    assert.equal(intake.personId, recoveryActor);
    intake.effects = read(`SELECT json_build_object(
      'status',status,'version',version,'boundPerson',subject_person_id='${recoveryActor}',
      'hasRestriction',restriction_scope IS NOT NULL,'hasNativeBinding',bound_native_session_id IS NOT NULL,
      'completed',completed_at IS NOT NULL,
      'audit',(SELECT count(*) FROM audit.events WHERE resource_id=cc.id),
      'outbox',(SELECT count(*) FROM platform.outbox_events WHERE aggregate_id=cc.id))
      FROM identity.continuity_cases cc WHERE cc.id='${intake.caseId}' AND case_type='account_recovery';`);
    assert.deepEqual(intake.effects, {
      status: 'proof_required',
      version: 2,
      boundPerson: true,
      hasRestriction: false,
      hasNativeBinding: false,
      completed: false,
      audit: 0,
      outbox: 0,
    });
    return;
  }
  if (mode === 'guardianship-api') {
    verifyPredecessorGuardianship(report, db, invoke, read);
    return;
  }
  if (mode === 'licence-scope-api') {
    verifyPredecessorLicenceScope(report, db, invoke, read);
    return;
  }
  if (mode === 'membership-scope-api' || mode === 'membership-owner-clinician-api') {
    verifyPredecessorMembershipScope(
      report,
      db,
      invoke,
      read,
      mode === 'membership-owner-clinician-api',
    );
    return;
  }
  if (mode === 'membership-invite-api' || mode === 'f003-workforce-correction-candidate') {
    verifyPredecessorMembershipInvite(
      report,
      db,
      invoke,
      read,
      mode === 'f003-workforce-correction-candidate',
      mode === 'f003-workforce-correction-candidate'
        ? {
            predecessorBase: 'ed1b5707b3a71d207e369b2ff9f2e1bf5b08cdac',
            restage: (base) =>
              stageLinkedCoreApi(probe, entries, worker ? ['services/worker'] : [], base),
          }
        : undefined,
    );
    return;
  }
  if (mode === 'facility-scope-api') {
    verifyPredecessorFacilityScope(report, invoke, read);
    return;
  }
  if (mode === 'professional-omitted-specialty-api') {
    verifyPredecessorProfessionalOmittedSpecialty(report, invoke, read);
    return;
  }
  if (mode === 'professional-review-api') {
    verifyPredecessorProfessionalReview(report, invoke, read);
    return;
  }
  if (mode === 'appointment-link-api') {
    verifyPredecessorAppointmentLink(report, db, invoke, read);
    return;
  }
  if (mode === 'facility-evidence-loss') {
    verifyPredecessorFacility(report, invoke, read, true);
    return;
  }
  if (mode === 'booking-api' || mode === 'absence-api') {
    const scheduleId = 'f0120100-0000-4000-8600-000000000003';
    const secondId = 'f0120100-0000-4000-8500-000000000004';
    const setup = read(`WITH anchor AS (
      SELECT a.facility_id,a.doctor_person_id,a.patient_person_id,
        (now() AT TIME ZONE 'Africa/Cairo')::date+2 AS civil
      FROM clinical.appointments a WHERE a.id='f0120100-0000-4000-8500-000000000001'
    )
    SELECT json_build_object('facilityId',facility_id,'doctorId',doctor_person_id,'patientId',patient_person_id,
      'civilDate',civil,'timezone','Africa/Cairo',
      'startsAt',(civil+time '14:00') AT TIME ZONE 'Africa/Cairo',
      'endsAt',(civil+time '14:30') AT TIME ZONE 'Africa/Cairo',
      'rescheduledStart',(civil+time '14:30') AT TIME ZONE 'Africa/Cairo',
      'rescheduledEnd',(civil+time '15:00') AT TIME ZONE 'Africa/Cairo') FROM anchor;`);
    assert.match(setup.civilDate, /^\d{4}-\d{2}-\d{2}$/);
    const d = setup.civilDate;
    sql(
      db,
      `BEGIN;
      INSERT INTO clinical.schedules(id,facility_id,doctor_person_id,timezone_name,valid_from,valid_to,
          slot_duration_minutes,fee_minor_units,currency_code,created_by_person_id,updated_by_person_id)
      SELECT '${scheduleId}',facility_id,doctor_person_id,'Africa/Cairo','${d}','${d}',30,0,'EGP',
        doctor_person_id,doctor_person_id FROM clinical.appointments
        WHERE id='f0120100-0000-4000-8500-000000000001';
      INSERT INTO clinical.schedule_windows(schedule_id,iso_weekday,local_start,local_end)
      VALUES ('${scheduleId}',extract(isodow from '${d}'::date)::smallint,'14:00','16:00');
      INSERT INTO clinical.appointments
        (id,patient_person_id,facility_id,doctor_person_id,schedule_id,starts_at,ends_at,timezone_name,
          civil_date,local_start,fee_minor_units,currency_code,status,created_by_person_id,updated_by_person_id)
      SELECT '${secondId}',patient_person_id,facility_id,doctor_person_id,'${scheduleId}',
        ('${d}'::date+time '15:00') AT TIME ZONE 'Africa/Cairo',
        ('${d}'::date+time '15:30') AT TIME ZONE 'Africa/Cairo','Africa/Cairo',
        '${d}','15:00',0,'EGP','confirmed',patient_person_id,patient_person_id
      FROM clinical.appointments WHERE id='f0120100-0000-4000-8500-000000000001';
      COMMIT;`,
    );
    if (mode === 'absence-api') {
      const interval = read(`SELECT json_build_object('facilityId',facility_id,
        'doctorId',doctor_person_id,'appointmentId',id,'civilDate',civil_date,
        'startsAt',starts_at,'endsAt',ends_at) FROM clinical.appointments WHERE id='${secondId}';`);
      report.absence = invoke(mode, interval);
      const { absenceId, queueEntryId, calls } = report.absence;
      for (const value of [absenceId, queueEntryId, ...calls.map((call) => call.requestId)]) {
        assert.match(value, /^[a-f0-9-]{36}$/);
      }
      report.absence.effects = read(`SELECT json_build_object(
        'appointment',a.status,'queue',q.state,'sameScope',e.facility_id=a.facility_id AND e.doctor_person_id=a.doctor_person_id,
        'clinicianActor',e.created_by_person_id=a.doctor_person_id,
        'audit',(SELECT json_agg(action_code ORDER BY action_code) FROM audit.events
          WHERE request_id='${calls[2].requestId}' AND actor_person_id=a.doctor_person_id
            AND resource_id IN(e.id,a.id,q.id)),
        'deniedAudit',(SELECT count(*) FROM audit.events WHERE request_id='${calls[1].requestId}'
          AND action_code='doctor.absence.declared'),
        'outbox',(SELECT count(*) FROM platform.outbox_events
          WHERE aggregate_id IN(e.id,a.id,q.id) AND (event_type='clinical.doctor_absence.declared.v1'
            OR (aggregate_id=a.id AND aggregate_version=a.version)
            OR (aggregate_id=q.id AND aggregate_version=q.version))),
        'idempotency',(SELECT count(*) FROM platform.idempotency_records WHERE resource_id=e.id AND state='completed'))
        FROM clinical.appointments a JOIN clinical.queue_entries q ON q.appointment_id=a.id
        JOIN clinical.schedule_exceptions e ON e.id='${absenceId}' AND e.exception_type='absence'
        WHERE a.id='${secondId}' AND q.id='${queueEntryId}';`);
      assert.deepEqual(report.absence.effects, {
        appointment: 'reschedule_required',
        queue: 'removed',
        sameScope: true,
        clinicianActor: true,
        audit: [
          'appointment.reschedule_required',
          'doctor.absence.declared',
          'queue.entry.removed',
        ],
        deniedAudit: 0,
        outbox: 3,
        idempotency: 1,
      });
      return;
    }
    const { rescheduledStart, rescheduledEnd, ...booking } = setup;
    report.booking = invoke(mode, {
      booking: { ...booking, paymentMethod: 'cash_on_arrival' },
      nextSlot: {
        startsAt: rescheduledStart,
        endsAt: rescheduledEnd,
        timezone: booking.timezone,
        civilDate: d,
        reason: 'Synthetic booking reschedule',
      },
      secondId,
    });
    const { appointmentId, firstId, secondEntryId } = report.booking;
    for (const id of [appointmentId, firstId, secondEntryId]) assert.match(id, /^[a-f0-9-]{36}$/);
    report.booking.effects = read(`SELECT json_build_object(
      'status',a.status,'version',a.version,'rescheduled',a.local_start=time '14:30',
      'order',(SELECT json_agg(q.id ORDER BY q.waiting_order) FROM clinical.queue_entries q
        WHERE q.id IN ('${firstId}','${secondEntryId}') AND q.state='waiting'),
      'audit',(SELECT json_agg(action_code ORDER BY action_code) FROM audit.events
        WHERE resource_id IN(a.id,'${secondId}','${firstId}','${secondEntryId}')),
      'outbox',(SELECT count(*) FROM platform.outbox_events
        WHERE aggregate_id IN(a.id,'${secondId}','${firstId}','${secondEntryId}')))
      FROM clinical.appointments a WHERE a.id='${appointmentId}' AND a.schedule_id='${scheduleId}';`);
    assert.deepEqual(report.booking.effects, {
      status: 'checked_in',
      version: 3,
      rescheduled: true,
      order: [secondEntryId, firstId],
      audit: [
        'appointment.checked_in',
        'appointment.checked_in',
        'appointment.created',
        'appointment.rescheduled',
        'queue.entry.created',
        'queue.entry.created',
        'queue.entry.reordered',
      ],
      outbox: 7,
    });
    return;
  }
  if (mode === 'participant-api') {
    const encounterId = 'f0110000-0000-4000-8400-000000000001';
    const consultantId = 'f0110000-0000-4000-8000-000000000008';
    const facilityId = 'f0110000-0000-4000-8200-000000000001';
    const licenceId = 'f0120100-0000-4000-8300-000000000001';
    const startedAt = '2020-01-01T00:00:00.000Z';
    sql(
      db,
      `BEGIN;
      INSERT INTO identity.professional_licenses(id,person_id,profession,number_ciphertext,number_hash,issuer,expires_on,status)
      VALUES ('${licenceId}','${consultantId}','doctor',decode(repeat('31',16),'hex'),decode(repeat('31',32),'hex'),
        'Synthetic issuer','2099-12-31','verified');
      INSERT INTO identity.facility_memberships(facility_id,person_id,role_code,employment_license_id,valid_from,membership_status,created_by_person_id)
      SELECT '${facilityId}','${consultantId}','doctor','${licenceId}','${startedAt}','active',e.responsible_clinician_id
      FROM clinical.encounters e WHERE e.id='${encounterId}';
      INSERT INTO clinical.encounter_participants(encounter_id,person_id,role_code,started_at)
      VALUES ('${encounterId}','${consultantId}','consulting_clinician','${startedAt}');
      COMMIT;`,
    );
    report.participant = invoke(mode, { encounterId, consultantId, startedAt });
    report.participant.effects = read(`SELECT json_build_object(
      'participantVersion',p.version,'ended',p.ended_at>p.started_at,
      'responsibleActive',(SELECT count(*) FROM clinical.encounter_participants r
        WHERE r.encounter_id=e.id AND r.person_id=e.responsible_clinician_id AND r.ended_at IS NULL),
      'encounterVersion',e.version,
      'audit',(SELECT count(*) FROM audit.events a WHERE a.resource_id=e.id AND a.resource_version=e.version
        AND a.actor_person_id=e.responsible_clinician_id AND a.action_code='encounter.updated'),
      'outbox',(SELECT count(*) FROM platform.outbox_events o WHERE o.aggregate_id=e.id AND o.event_type='clinical.encounter.updated.v1'),
      'idempotency',(SELECT count(*) FROM platform.idempotency_records i WHERE i.resource_id=e.id AND i.state='completed'))
      FROM clinical.encounter_participants p JOIN clinical.encounters e ON e.id=p.encounter_id
      WHERE p.encounter_id='${encounterId}' AND p.person_id='${consultantId}'
        AND p.role_code='consulting_clinician' AND p.started_at='${startedAt}';`);
    assert.deepEqual(report.participant.effects, {
      participantVersion: 2,
      ended: true,
      responsibleActive: 1,
      encounterVersion: report.participant.version,
      audit: 1,
      outbox: 1,
      idempotency: 1,
    });
    return;
  }
  if (mode === 'recovery-api') {
    report.recoveryApi = invoke(mode);
    const { factorId, verify, begin } = report.recoveryApi;
    assert.equal(report.recoveryApi.subject, subject);
    assert.equal(report.recoveryApi.session, session);
    for (const id of [factorId, verify.requestId, begin.requestId])
      assert.match(id, /^[a-f0-9-]{36}$/);
    report.recoveryApi.effects = read(`SELECT json_build_object(
      'completed',c.status='completed' AND c.version=2 AND c.completed_at IS NOT NULL,
      'restriction',c.restriction_scope,'binding',c.bound_native_session_id,
      'nativeFactor',(SELECT status::text FROM auth.mfa_factors WHERE id='${factorId}' AND user_id='${subject}'),
      'recoveryAudit',(SELECT count(*) FROM audit.events WHERE resource_id=c.id AND actor_person_id=c.subject_person_id
        AND request_id='${verify.requestId}' AND action_code='identity.recovery.enrollment_completed'),
      'factorAudit',(SELECT count(*) FROM audit.events WHERE actor_person_id=c.subject_person_id
        AND request_id='${verify.requestId}' AND action_code='identity.factor.verified'),
      'beginAudit',(SELECT count(*) FROM audit.events WHERE actor_person_id=c.subject_person_id
        AND request_id='${begin.requestId}' AND action_code='identity.factor.enrollment_started'),
      'recoveryOutbox',(SELECT count(*) FROM platform.outbox_events WHERE aggregate_id=c.id AND event_type='identity.recovery.completed'),
      'factorOutbox',(SELECT count(*) FROM platform.outbox_events WHERE aggregate_id='${factorId}' AND event_type='identity.factor.changed'))
      FROM identity.continuity_cases c WHERE c.id='${recoveryCase}';`);
    assert.deepEqual(report.recoveryApi.effects, {
      completed: true,
      restriction: null,
      binding: null,
      nativeFactor: 'verified',
      recoveryAudit: 1,
      factorAudit: 1,
      beginAudit: 1,
      recoveryOutbox: 1,
      factorOutbox: 1,
    });
    return;
  }
  if (mode === 'scheduling') {
    const checkInId = 'f0120100-0000-4000-8500-000000000002';
    const cancelId = 'f0120100-0000-4000-8500-000000000003';
    sql(
      db,
      `INSERT INTO clinical.appointments
      (id,patient_person_id,facility_id,doctor_person_id,schedule_id,starts_at,ends_at,timezone_name,
       civil_date,local_start,fee_minor_units,currency_code,status,created_by_person_id,updated_by_person_id)
      SELECT seed.id,a.patient_person_id,a.facility_id,a.doctor_person_id,a.schedule_id,
        (seed.civil+time '14:00') AT TIME ZONE 'Africa/Cairo',
        (seed.civil+time '14:30') AT TIME ZONE 'Africa/Cairo','Africa/Cairo',
        seed.civil,'14:00',0,'EGP','confirmed',a.patient_person_id,a.patient_person_id
      FROM clinical.appointments a CROSS JOIN (VALUES
       ('${checkInId}'::uuid,(now() AT TIME ZONE 'Africa/Cairo')::date),
       ('${cancelId}'::uuid,(now() AT TIME ZONE 'Africa/Cairo')::date+1)
      ) AS seed(id,civil) WHERE a.id='f0120100-0000-4000-8500-000000000001';`,
    );
    report.scheduling = invoke('scheduling', { checkInId, cancelId });
    const { queueId } = report.scheduling;
    assert.match(queueId, /^[a-f0-9-]{36}$/);
    report.scheduling.effects = read(`SELECT json_build_object(
      'checkedIn',a.status,'cancelled',c.status,'queue',q.state,
      'audit',(SELECT json_agg(action_code ORDER BY action_code) FROM audit.events
        WHERE resource_id IN (a.id,c.id,q.id)),
      'outbox',(SELECT count(*) FROM platform.outbox_events WHERE aggregate_id IN (a.id,c.id,q.id)))
      FROM clinical.appointments a JOIN clinical.queue_entries q ON q.appointment_id=a.id
      CROSS JOIN clinical.appointments c WHERE a.id='${checkInId}' AND c.id='${cancelId}' AND q.id='${queueId}';`);
    assert.deepEqual(report.scheduling.effects, {
      checkedIn: 'checked_in',
      cancelled: 'cancelled',
      queue: 'completed',
      audit: [
        'appointment.cancelled',
        'appointment.checked_in',
        'queue.entry.called',
        'queue.entry.completed',
        'queue.entry.created',
      ],
      outbox: 5,
    });
    return;
  }
  report.encounter = invoke('encounter');
  const { id, queueId } = report.encounter;
  for (const value of [id, queueId]) assert.match(value, /^[a-f0-9-]{36}$/);
  report.encounter.effects = read(`SELECT json_build_object(
    'state',e.status,'version',e.version,'participant',(SELECT count(*) FROM clinical.encounter_participants p
      WHERE p.encounter_id=e.id AND p.person_id=e.responsible_clinician_id AND p.role_code='responsible_clinician' AND p.ended_at IS NULL),
    'appointment',a.status,'queue',q.state,
    'audit',(SELECT json_agg(action_code ORDER BY action_code) FROM audit.events WHERE resource_id=e.id
      AND actor_person_id=e.responsible_clinician_id AND action_code IN ('encounter.created','encounter.updated','encounter.completed')),
    'outbox',(SELECT json_agg(event_type ORDER BY event_type) FROM platform.outbox_events WHERE aggregate_id=e.id),
    'idempotency',(SELECT count(*) FROM platform.idempotency_records WHERE resource_id=e.id AND state='completed'))
    FROM clinical.encounters e JOIN clinical.appointments a ON a.id=e.appointment_id
    JOIN clinical.queue_entries q ON q.appointment_id=a.id
    WHERE e.id='${id}' AND q.id='${queueId}';`);
  assert.deepEqual(report.encounter.effects, {
    state: 'completed',
    version: 3,
    participant: 1,
    appointment: 'completed',
    queue: 'completed',
    audit: ['encounter.completed', 'encounter.created', 'encounter.updated'],
    outbox: [
      'clinical.encounter.completed.v1',
      'clinical.encounter.opened.v1',
      'clinical.encounter.updated.v1',
    ],
    idempotency: 3,
  });
  report.recovery = invoke('recovery');
  assert.equal(report.recovery.subject, subject);
  assert.equal(report.recovery.session, session);
  const { requestId } = report.recovery;
  assert.match(requestId, /^[a-f0-9-]{36}$/);
  report.recovery.effects = read(`SELECT json_build_object(
    'state',c.status,'version',c.version,'restriction',c.restriction_scope,'bound',c.bound_native_session_id,
    'completed',c.completed_at IS NOT NULL,
    'audit',(SELECT count(*) FROM audit.events a WHERE a.resource_id=c.id AND a.resource_version=c.version
      AND a.actor_person_id=c.subject_person_id AND a.request_id='${requestId}'
      AND a.action_code='identity.recovery.enrollment_completed'),
    'outbox',(SELECT count(*) FROM platform.outbox_events o WHERE o.aggregate_id=c.id
      AND o.aggregate_version=c.version AND o.event_type='identity.recovery.completed'))
    FROM identity.continuity_cases c WHERE c.id='${recoveryCase}';`);
  assert.deepEqual(report.recovery.effects, {
    state: 'completed',
    version: 2,
    restriction: null,
    bound: null,
    completed: true,
    audit: 1,
    outbox: 1,
  });
  sql(
    db,
    `INSERT INTO consent.records(
    id,person_id,purpose_code,purpose_version,decision,capture_channel,notice_version,occurred_at,supersedes_id,version
    ) VALUES
    ('f0120400-0000-4000-8100-000000000001','f0110000-0000-4000-8000-000000000001',
     'care_updates','1.0.0','granted','patient_app','1.0.0',now()-interval '2 minutes',NULL,1),
    ('f0120400-0000-4000-8100-000000000002','f0110000-0000-4000-8000-000000000001',
     'care_updates','1.0.0','withdrawn','patient_app','1.0.0',now()-interval '1 minute',
     'f0120400-0000-4000-8100-000000000001',2);`,
  );
  report.consent = invoke('consent');

  verifyPredecessorFacility(report, invoke, read);
}

function verifyPredecessorAllergyApi(report, db, invoke, read, clinicianReport) {
  const patient = 'f0110000-0000-4000-8100-000000000001';
  const clinician = 'f0110000-0000-4000-8000-000000000002';
  const facility = 'f0110000-0000-4000-8200-000000000001';
  const encounter = 'f0110000-0000-4000-8400-000000000001';
  const mode = 'allergy-verification-api';
  const snapshot = () =>
    read(`SELECT json_build_object(
    'heads',(SELECT count(*) FROM clinical.allergy_heads),
    'revisions',(SELECT count(*) FROM clinical.allergies),
    'audit',(SELECT count(*) FROM audit.events),
    'outbox',(SELECT count(*) FROM platform.outbox_events),
    'receipts',(SELECT count(*) FROM clinical.mutation_receipts),
    'obligations',(SELECT count(*) FROM clinical.mutation_commit_obligations),
    'idempotency',(SELECT count(*) FROM platform.idempotency_records WHERE state='completed'));`);
  const calls = (report.allergyApi = { calls: [] }).calls;
  const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
  const call = (name, input, status, effect) => {
    const before = snapshot();
    const { result } = invoke(mode, input);
    const after = snapshot();
    const delta = Object.fromEntries(
      Object.keys(before).map((key) => [key, after[key] - before[key]]),
    );
    calls.push({ name, ...result, delta });
    assert.equal(result.status, status, name + ': ' + result.code);
    assert.deepEqual(delta, {
      heads: effect === 'new' ? 1 : 0,
      revisions: effect ? 1 : 0,
      audit: effect ? 1 : 0,
      outbox: effect ? 1 : 0,
      receipts: effect ? 1 : 0,
      obligations: effect ? 1 : 0,
      idempotency: effect ? 1 : 0,
    });
    for (const revision of result.revisions ?? []) {
      assert.match(revision.allergyId, uuid);
      assert.match(revision.revisionId, uuid);
    }
    return result.revisions;
  };
  const hashRevision = (id) =>
    read(`SELECT to_json(encode(
    sha256(convert_to(to_jsonb(r)::text,'UTF8')),'hex')) FROM clinical.allergies r WHERE id='${id}';`);
  const reporter = clinicianReport ? 'clinician' : 'patient';
  const checkClinicianReport = (revision) => {
    const result = read(`SELECT json_build_object(
      'actor',r.action_actor_person_id='${clinician}' AND r.original_recorder_person_id='${clinician}',
      'care',r.facility_id='${facility}' AND r.encounter_id='${encounter}',
      'receipt',EXISTS(SELECT 1 FROM clinical.mutation_receipts mr
        WHERE mr.resource_id=r.allergy_id AND mr.resource_version=1 AND mr.operation_id='createAllergy'))
      FROM clinical.allergies r WHERE r.id='${revision.revisionId}';`);
    calls.at(-1).readback = result;
    assert.deepEqual(result, { actor: true, care: true, receipt: true });
  };
  const [initial] = call(reporter + ' report', { action: 'create', reporter }, 201, 'new');
  assert.equal(initial.status, 'self_reported');
  assert.equal(initial.version, 1);
  if (clinicianReport) checkClinicianReport(initial);
  const initialHash = hashRevision(initial.revisionId);
  assert.match(initialHash, /^[a-f0-9]{64}$/);
  const targets = clinicianReport
    ? ['entered_in_error']
    : ['clinician_confirmed', 'refuted', 'clinician_confirmed', 'entered_in_error'];
  let current = initial;
  for (const targetStatus of targets) {
    const support = {
      id: randomUUID(),
      allergyId: current.allergyId,
      previousRevisionId: current.revisionId,
      previousVersion: current.version,
      targetStatus,
      verifiedAt: new Date().toISOString().replace(/\.(\d{3})Z$/, '.$1000Z'),
    };
    sql(
      db,
      `INSERT INTO clinical.allergy_verification_support
      (id,patient_id,allergy_id,previous_revision_id,previous_version,target_status,attestor_person_id,
       source_identity,source_evidence_identity,producer_id,recorded_at,synthetic)
      VALUES ('${support.id}','${patient}','${support.allergyId}','${support.previousRevisionId}',
       ${support.previousVersion},'${targetStatus}','${clinician}','synthetic.internal_clinician_provenance',
       '${support.id}','f011.allergy_evidence_boundary','${support.verifiedAt}',true);`,
    );
    const [next] = call(targetStatus, { action: 'verify', support }, 200, 'revision');
    assert.equal(next.previousRevisionId, current.revisionId);
    assert.equal(next.version, current.version + 1);
    assert.equal(next.allergyId, current.allergyId);
    assert.equal(next.status, targetStatus);
    const binding = read(`SELECT json_build_object('head',h.current_revision_id=r.id,
      'actor',r.action_actor_person_id='${clinician}','evidence',b.evidence_ref='${support.id}',
      'receipt',EXISTS(SELECT 1 FROM clinical.mutation_receipts mr
        WHERE mr.resource_id=h.id AND mr.resource_version=r.version AND mr.operation_id='verifyAllergy'))
      FROM clinical.allergy_heads h JOIN clinical.allergies r ON r.id=h.current_revision_id
      JOIN clinical.allergy_verification_bindings b ON b.revision_id=r.id
      WHERE h.id='${next.allergyId}' AND r.id='${next.revisionId}';`);
    calls.at(-1).readback = binding;
    assert.deepEqual(binding, { head: true, actor: true, evidence: true, receipt: true });
    current = next;
  }
  const [corrected] = call(
    reporter + ' linked correction',
    { action: 'correct', allergyId: initial.allergyId, reporter },
    201,
    'new',
  );
  assert.notEqual(corrected.allergyId, initial.allergyId);
  assert.equal(corrected.correctsAllergyId, initial.allergyId);
  assert.equal(corrected.status, 'self_reported');
  assert.equal(corrected.version, 1);
  if (clinicianReport) checkClinicianReport(corrected);
  const history = call(
    'patient immutable history',
    { action: 'history', allergyId: initial.allergyId },
    200,
  );
  assert.deepEqual(
    history.sort((a, b) => a.version - b.version).map((revision) => revision.status),
    ['self_reported', ...targets],
  );
  assert.equal(hashRevision(initial.revisionId), initialHash);
  report.allergyApi.initialRevisionUnchanged = true;
  const lineage =
    read(`SELECT json_build_object('linked',correction.corrects_allergy_id=original.id,
    'oldHead',original.current_revision_id='${current.revisionId}',
    'newHead',correction.current_revision_id='${corrected.revisionId}')
    FROM clinical.allergy_heads original JOIN clinical.allergy_heads correction
      ON correction.corrects_allergy_id=original.id
    WHERE original.id='${initial.allergyId}' AND correction.id='${corrected.allergyId}';`);
  report.allergyApi.lineage = lineage;
  assert.deepEqual(lineage, { linked: true, oldHead: true, newHead: true });
}

const workforceCorrectionMigration =
  'supabase/migrations/20261112001209_f003_workforce_eligibility.sql';

function installWorkforceCorrection(db, report) {
  const migration = git(root, ['show', receipt.base + ':' + workforceCorrectionMigration]);
  assert.deepEqual(migration, readFileSync(safeSource(root, workforceCorrectionMigration)));
  const status = observedSql(db, migration);
  report.candidateMigration = {
    path: workforceCorrectionMigration,
    sha256: createHash('sha256').update(migration).digest('hex'),
    result: status,
  };
  assert.equal(status.exit, 0, 'The disposable candidate migration failed');
}

function verifyPredecessorMembershipInvite(report, db, invoke, read, verifyReplay, liveDrain) {
  const facility = 'f0110000-0000-4000-8200-000000000001';
  const owner = 'f0110000-0000-4000-8000-000000000004';
  const invitee = 'f0110000-0000-4000-8000-000000000003';
  const licence = 'f0110000-0000-4000-8300-000000000003';
  sql(db, `UPDATE identity.facilities SET created_by_person_id='${owner}' WHERE id='${facility}';`);
  const preflight = read(`SELECT json_build_object(
    'active',f.facility_status='active','ownerMatch',f.created_by_person_id='${owner}',
    'eligible',l.person_id='${invitee}' AND l.profession='pharmacist'
      AND l.status='verified' AND l.expires_on>current_date)
    FROM identity.facilities f CROSS JOIN identity.professional_licenses l
    WHERE f.id='${facility}' AND l.id='${licence}';`);
  assert.deepEqual(preflight, { active: true, ownerMatch: true, eligible: true });
  const snapshot = `SELECT json_build_object(
    'membership',(SELECT json_agg(json_build_object('id',id,'status',membership_status,
      'role',role_code,'version',version,'licenceMatch',employment_license_id='${licence}',
      'hasInvite',invite_token_hash IS NOT NULL))
      FROM identity.facility_memberships WHERE facility_id='${facility}' AND person_id='${invitee}'),
    'audit',(SELECT count(*) FROM audit.events),
    'outbox',(SELECT count(*) FROM platform.outbox_events),
    'idempotency',(SELECT count(*) FROM platform.idempotency_records));`;
  const credentialSnapshot = `SELECT json_build_object(
    'licenceDigest', (SELECT encode(sha256(convert_to(to_jsonb(l)::text, 'UTF8')), 'hex')
      FROM identity.professional_licenses l WHERE l.id = '${licence}'),
    'evidenceDigest', (SELECT encode(sha256(convert_to(to_jsonb(e)::text, 'UTF8')), 'hex')
      FROM identity.professional_licenses l JOIN identity.private_evidence_objects e
        ON e.id = l.evidence_object_id WHERE l.id = '${licence}'));`;
  const credentialsBefore = verifyReplay ? read(credentialSnapshot) : undefined;
  const before = read(snapshot);
  assert.equal(before.membership, null);
  if (verifyReplay) {
    report.workforceRollback = [];
    for (const [effect, table, predicate] of [
      ['audit', 'audit.events', "action_code <> 'membership.invited'"],
      ['outbox', 'platform.outbox_events', "event_type <> 'membership.changed'"],
      ['receipt', 'platform.idempotency_records', "state <> 'completed'"],
    ]) {
      const constraint = 'f003_candidate_test_failpoint';
      sql(db, `ALTER TABLE ${table} ADD CONSTRAINT ${constraint} CHECK (${predicate}) NOT VALID;`);
      try {
        const result = invoke('membership-invite-api', {
          facility,
          owner,
          invitee,
          licence,
          inviteOnly: true,
        });
        const after = read(snapshot);
        report.workforceRollback.push({ effect, result: result.invite, after });
        assert.equal(
          result.invite.status,
          500,
          'Expected the installed ' + effect + ' failpoint to reject',
        );
        assert.deepEqual(after, before, 'The failed transaction left effects at ' + effect);
      } finally {
        sql(db, `ALTER TABLE ${table} DROP CONSTRAINT ${constraint};`);
      }
    }
  }
  const result = invoke('membership-invite-api', {
    facility,
    owner,
    invitee,
    licence,
    verifyReplay,
  });
  const after = read(snapshot);
  report.membershipInvite = { preflight, before, result, after };
  if (result.invite.status !== 201) {
    assert.deepEqual(after, before);
    assert.fail(
      'Facility owner invitation returned ' + result.invite.status + ' ' + result.invite.code,
    );
  }
  assert.equal(result.accept.status, 200);
  if (verifyReplay) {
    assert.deepEqual(result.replay, {
      invite: 201,
      accept: 200,
      sameKeyInvite: 201,
      sameKeyAcceptance: 200,
    });
    const legacyDenial = { status: 409, code: 'idempotency-key-reused', slotUnchanged: true };
    assert.deepEqual(result.legacy, { invite: legacyDenial, accept: legacyDenial });
    const protection = read(`SELECT json_build_object(
      'privateNumbers', NOT has_column_privilege('shifaa_workforce_invite_executor_v1',
        'identity.professional_licenses', 'number_ciphertext', 'SELECT'),
      'acceptLicence', NOT has_column_privilege('shifaa_workforce_accept_executor_v1',
        'identity.professional_licenses', 'id', 'SELECT'),
      'apiExecute', has_function_privilege('shifaa_api',
        'identity.workforce_invite_eligible_v1(uuid,uuid,text,uuid)', 'EXECUTE')
        AND has_function_privilege('shifaa_api',
        'identity.workforce_accept_facility_eligible_v1(uuid,bytea)', 'EXECUTE'),
      'nativeDenied', NOT has_function_privilege('authenticated',
        'identity.workforce_invite_eligible_v1(uuid,uuid,text,uuid)', 'EXECUTE')
        AND NOT has_function_privilege('authenticated',
        'identity.workforce_accept_facility_eligible_v1(uuid,bytea)', 'EXECUTE'),
      'restrictedExecutors', (SELECT count(*) = 2 FROM pg_roles
        WHERE rolname IN ('shifaa_workforce_invite_executor_v1', 'shifaa_workforce_accept_executor_v1')
          AND NOT (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolinherit)),
      'noOwnedMembership', (SELECT count(*) = 0 FROM pg_auth_members m JOIN pg_roles r
        ON r.oid IN (m.member, m.roleid)
        WHERE r.rolname IN ('shifaa_workforce_invite_executor_v1', 'shifaa_workforce_accept_executor_v1')),
      'protectedReceipts', (SELECT count(*) = ${liveDrain ? 6 : 4} AND bool_and(
        state = 'completed' AND request_hash ~ '^[0-9a-f]{64}$'
        AND response_body->>'encoding' = 'aes-256-gcm-v1'
        AND route_template IN ('/v1/facilities/:facilityId/memberships',
          '/v1/facility-membership-invites/:token/accept')) FROM platform.idempotency_records));`);
    report.membershipInvite.protection = protection;
    assert.deepEqual(read(credentialSnapshot), credentialsBefore);
    report.membershipInvite.credentialsUnchanged = true;
    assert.deepEqual(protection, {
      privateNumbers: true,
      acceptLicence: true,
      apiExecute: true,
      nativeDenied: true,
      restrictedExecutors: true,
      noOwnedMembership: true,
      protectedReceipts: true,
    });
    const denials = observedSql(
      db,
      `
      BEGIN;
      SELECT set_config('shifaa.person_id', '${owner}', true);
      SET LOCAL ROLE authenticated;
      DO $native$
      BEGIN
        BEGIN
          PERFORM identity.workforce_invite_eligible_v1('${facility}', '${invitee}', 'pharmacist', '${licence}');
          RAISE EXCEPTION 'native client unexpectedly obtained invite predicate EXECUTE';
        EXCEPTION WHEN insufficient_privilege THEN
          RAISE NOTICE 'native client denied invite predicate';
        END;
        BEGIN
          PERFORM identity.workforce_accept_facility_eligible_v1(NULL, NULL);
          RAISE EXCEPTION 'native client unexpectedly obtained acceptance predicate EXECUTE';
        EXCEPTION WHEN insufficient_privilege THEN
          RAISE NOTICE 'native client denied acceptance predicate';
        END;
      END $native$;
      RESET ROLE;
      SET LOCAL ROLE shifaa_workforce_invite_executor_v1;
      DO $executor$
      BEGIN
        IF NOT EXISTS (SELECT FROM identity.facilities WHERE id = '${facility}') THEN
          RAISE EXCEPTION 'executor write denial fixture is not scope-visible';
        END IF;
        BEGIN
          UPDATE identity.facilities SET id = id WHERE id = '${facility}';
          RAISE EXCEPTION 'executor unexpectedly completed persistent update';
        EXCEPTION WHEN insufficient_privilege THEN
          RAISE NOTICE 'executor denied persistent update';
        END;
      END $executor$;
      RESET ROLE;
      ROLLBACK;`,
    );
    report.membershipInvite.denials = denials;
    assert.equal(denials.exit, 0);

    verifyAcceptanceReceiptRollback(report, db, invoke, read, {
      facility,
      owner,
      invitee,
      licence,
    });
    verifyAcceptancePolicyOrders(report, db, invoke, read, { facility, owner, invitee, licence });
    verifyWorkforceEligibilityCases(report, db, invoke, read, {
      facility,
      owner,
      invitee,
      licence,
    });
    verifyAcceptanceReceiptRollback(
      report,
      db,
      invoke,
      read,
      { facility, owner, invitee, licence },
      true,
    );
    report.membershipInvite.liveDrain = verifyWorkforceLiveDrain(
      report,
      db,
      invoke,
      read,
      { facility, owner, invitee, licence },
      liveDrain,
    );
  }
  assert.deepEqual(after.membership, [
    {
      id: result.id,
      status: 'active',
      role: 'pharmacist',
      version: 2,
      licenceMatch: true,
      hasInvite: false,
    },
  ]);
  assert.equal(after.audit - before.audit, 2);
  assert.equal(after.outbox - before.outbox, 2);
  assert.equal(after.idempotency - before.idempotency, verifyReplay ? 4 : 2);
}

const workforceLegacyRoutes =
  "route_template IN ('/v1/facilities/:facilityId/memberships'," +
  "'/v1/facility-membership-invites/:token/accept')";

function workforceLegacySnapshot(read) {
  // Both revisions encrypt stored responses; legacy and corrected receipts
  // are distinguished by route/request-hash identity, not encoding. The
  // transition assertion is superset preservation of those identities.
  return read(`SELECT json_build_object(
    'workforceCount',(SELECT count(*) FROM platform.idempotency_records
      WHERE ${workforceLegacyRoutes}),
    'workforceHashes',(SELECT string_agg(route_template || ':' || request_hash, ',' ORDER BY route_template, request_hash)
      FROM platform.idempotency_records
      WHERE ${workforceLegacyRoutes}));`);
}

function workforceHashesPreserved(before, after) {
  const beforeHashes = new Set((before.workforceHashes ?? '').split(',').filter(Boolean));
  const afterHashes = new Set((after.workforceHashes ?? '').split(',').filter(Boolean));
  return [...beforeHashes].every((hash) => afterHashes.has(hash));
}

function verifyWorkforceLegacyLivePhase(report, db, probe, entries, invoke, read) {
  // Runs BEFORE the corrected migration is installed: the predecessor
  // revision (active on main before #642) completes an invite+accept cycle
  // on cloned fixtures, creating legacy body-only receipts. Its step
  // process then exits drained (no idle-in-transaction API backend).
  const facility = 'f0110000-0000-4000-8200-000000000001';
  const owner = 'f0110000-0000-4000-8000-000000000004';
  const invitee = 'f0110000-0000-4000-8000-000000000003';
  const licence = 'f0110000-0000-4000-8300-000000000003';
  const predecessorBase = 'ed1b5707b3a71d207e369b2ff9f2e1bf5b08cdac';
  const before = workforceLegacySnapshot(read);
  const drainFacility = cloneWorkforceFacility(db, facility);
  const drainLicence = cloneWorkforceLicence(db, licence);
  // The predecessor adapter loads licences under the actor's RLS visibility
  // (the original #642 defect: an invitee-held licence is invisible to the
  // facility owner). An owner-held clone licence is visible, so the live
  // predecessor cycle can complete and create genuine legacy receipts.
  sql(
    db,
    `UPDATE identity.professional_licenses SET person_id = '${owner}' WHERE id = '${drainLicence}';`,
  );
  sql(
    db,
    `INSERT INTO identity.facility_licenses
       (facility_id,license_type,number_ciphertext,number_hash,issuer,expires_on,licensed_activities,status,evidence_object_id)
     SELECT '${drainFacility}',license_type,number_ciphertext,
       sha256(convert_to('${drainFacility}','UTF8')),issuer,expires_on,licensed_activities,status,evidence_object_id
       FROM identity.facility_licenses WHERE facility_id='${facility}';
     UPDATE identity.facilities SET created_by_person_id = '${owner}'
       WHERE id = '${drainFacility}';`,
  );
  report.legacyLivePhaseArchiveSha256 = stageLinkedCoreApi(probe, entries, [], predecessorBase);
  const visibilityOut = sql(
    db,
    `BEGIN;
     SET LOCAL shifaa.person_id = '${owner}';
     SET SESSION AUTHORIZATION shifaa_api;
     SELECT count(*) FROM identity.facilities WHERE id = '${drainFacility}';
     ROLLBACK;`,
  );
  report.legacyLivePhaseVisibility = visibilityOut
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^\d+$/.test(line));
  const legacy = invoke('membership-invite-api', {
    facility: drainFacility,
    owner,
    invitee: owner,
    licence: drainLicence,
  });
  report.legacyLivePhase = {
    facility: drainFacility,
    licence: drainLicence,
    invite: legacy.invite,
    accept: legacy.accept,
    id: legacy.id,
    legacyReceiptsBefore: before,
  };
  assert.equal(legacy.invite.status, 201, 'Predecessor invite did not complete');
  assert.equal(legacy.accept.status, 200, 'Predecessor acceptance did not complete');
  const drained = read(`SELECT json_build_object(
    'idleInTransaction',(SELECT count(*) FROM pg_stat_activity
      WHERE usename = 'shifaa_api' AND state = 'idle in transaction'));`);
  assert.equal(drained.idleInTransaction, 0, 'Predecessor API transactions did not drain');
  const afterLegacy = workforceLegacySnapshot(read);
  assert.equal(
    afterLegacy.workforceCount,
    before.workforceCount + 2,
    'Predecessor revision did not create its two legacy receipts',
  );
  assert.ok(workforceHashesPreserved(before, afterLegacy));
  report.legacyLivePhase.drainedIdleInTransaction = drained.idleInTransaction;
  report.legacyLivePhase.legacyReceiptsAfterLegacy = afterLegacy;
}

function verifyWorkforceLiveDrain(
  report,
  db,
  invoke,
  read,
  { facility, owner, invitee, licence },
  liveDrain,
) {
  // Corrected half of the live transition: the predecessor cycle already
  // ran and drained before the corrected migration was installed (see
  // verifyWorkforceLegacyLivePhase). A corrected cycle on the same cloned
  // fixtures now completes exactly once without altering legacy receipts.
  assert.ok(liveDrain, 'Live-drain context is required for the workforce candidate');
  const phase = report.legacyLivePhase;
  assert.ok(phase, 'Legacy live phase did not run before the corrected cycle');
  const drainFacility = phase.facility;
  const drainLicence = phase.licence;
  const before = workforceLegacySnapshot(read);
  const legacy = {
    invite: phase.invite,
    accept: phase.accept,
    id: phase.id,
  };
  const drained = { idleInTransaction: phase.drainedIdleInTransaction };
  const afterLegacy = phase.legacyReceiptsAfterLegacy;
  const correctedLicence = cloneWorkforceLicence(db, licence);
  const corrected = invoke('workforce-legacy-drain-api', {
    facility: drainFacility,
    owner,
    invitee,
    licence: correctedLicence,
  });
  report.membershipInvite.liveDrainCorrected = {
    invite: corrected.invite,
    accept: corrected.accept,
    replay: corrected.replay,
    id: corrected.id,
  };
  assert.equal(corrected.invite.status, 201, 'Corrected invite after drain did not complete');
  assert.equal(corrected.accept.status, 200, 'Corrected acceptance after drain did not complete');
  assert.equal(corrected.replay.status, 200, 'Corrected replay after drain did not complete');
  assert.deepEqual(corrected.replay.body, corrected.accept.body);
  const afterCorrected = workforceLegacySnapshot(read);
  assert.equal(afterCorrected.workforceCount, before.workforceCount + 2);
  assert.ok(
    workforceHashesPreserved(before, afterCorrected),
    'Corrected cycle altered predecessor receipt identities',
  );
  return {
    predecessorBase: liveDrain.predecessorBase,
    correctedBase: receipt.base,
    legacy: { invite: legacy.invite, accept: legacy.accept, id: legacy.id },
    drainedIdleInTransaction: drained.idleInTransaction,
    legacyReceiptsBefore: before,
    legacyReceiptsAfterLegacy: afterLegacy,
    legacyReceiptsAfterCorrected: afterCorrected,
    corrected: {
      invite: corrected.invite,
      accept: corrected.accept,
      replay: corrected.replay,
      id: corrected.id,
    },
  };
}

function cloneWorkforceFacility(db, facility) {
  const id = randomUUID();
  sql(
    db,
    `INSERT INTO identity.facilities (
    id,facility_type,name_ar,name_en,facility_status,governorate_code,city,district,
    address_line,created_by_person_id
  ) SELECT '${id}',facility_type,name_ar,name_en,facility_status,governorate_code,
    city,district,address_line,created_by_person_id
    FROM identity.facilities WHERE id='${facility}';`,
  );
  return id;
}

function workforceEffectTotals(read) {
  return read(`SELECT json_build_object(
    'audit',(SELECT count(*) FROM audit.events),
    'outbox',(SELECT count(*) FROM platform.outbox_events),
    'receipts',(SELECT count(*) FROM platform.idempotency_records));`);
}

function verifyAcceptanceReceiptRollback(
  report,
  db,
  invoke,
  read,
  actors,
  skipCompareAndSet = false,
) {
  const rollbackFacility = cloneWorkforceFacility(db, actors.facility);
  const before = workforceEffectTotals(read);
  const receiptFailpoint = {
    add: `ALTER TABLE platform.idempotency_records
      ADD CONSTRAINT f003_candidate_accept_failpoint
      CHECK (state <> 'completed' OR route_template <> '/v1/facility-membership-invites/:token/accept') NOT VALID;`,
    remove:
      'ALTER TABLE platform.idempotency_records DROP CONSTRAINT f003_candidate_accept_failpoint;',
  };
  const casFailpoint = {
    add: `CREATE FUNCTION identity.f003_candidate_skip_cas() RETURNS trigger
      LANGUAGE plpgsql SET search_path = '' AS $fixture$
      BEGIN RETURN NULL; END; $fixture$;
      CREATE TRIGGER f003_candidate_skip_cas BEFORE UPDATE OF membership_status
      ON identity.facility_memberships FOR EACH ROW
      WHEN (NEW.facility_id = '${rollbackFacility}'::uuid AND NEW.membership_status = 'active')
      EXECUTE FUNCTION identity.f003_candidate_skip_cas();`,
    remove: `DROP TRIGGER f003_candidate_skip_cas ON identity.facility_memberships;
      DROP FUNCTION identity.f003_candidate_skip_cas();`,
  };
  const failpoint = skipCompareAndSet ? casFailpoint : receiptFailpoint;
  sql(db, failpoint.add);
  try {
    const result = invoke('membership-invite-api', { ...actors, facility: rollbackFacility });
    const after = workforceEffectTotals(read);
    const membership = read(`SELECT json_build_object(
      'status',membership_status,'version',version,'tokenBound',invite_token_hash IS NOT NULL,
      'expiryBound',invite_expires_at IS NOT NULL)
      FROM identity.facility_memberships
      WHERE facility_id='${rollbackFacility}' AND person_id='${actors.invitee}';`);
    const resultKey = skipCompareAndSet ? 'acceptanceCasRollback' : 'acceptanceReceiptRollback';
    report[resultKey] = { result, before, after, membership };
    assert.equal(result.invite.status, 201);
    assert.equal(result.accept.status, skipCompareAndSet ? 404 : 500);
    if (skipCompareAndSet) assert.equal(result.accept.code, 'not-found');
    assert.deepEqual(membership, {
      status: 'invited',
      version: 1,
      tokenBound: true,
      expiryBound: true,
    });
    assert.deepEqual(after, {
      audit: before.audit + 1,
      outbox: before.outbox + 1,
      receipts: before.receipts + 1,
    });
  } finally {
    sql(db, failpoint.remove);
  }
}

function verifyAcceptancePolicyOrders(report, db, invoke, read, actors) {
  report.acceptancePolicyOrders = [];
  const orders = ['facility', 'licence', 'revocation', 'disclosure'].flatMap((kind) =>
    [true, false].map((writerFirst) => ({ kind, writerFirst })),
  );
  for (const { kind, writerFirst } of orders) {
    const facility = cloneWorkforceFacility(db, actors.facility);
    const licence = kind === 'licence' ? cloneWorkforceLicence(db, actors.licence) : actors.licence;
    const fixture = read(`SELECT json_build_object(
      'status',facility_status,'version',version,'ownerMatch',created_by_person_id='${actors.owner}')
      FROM identity.facilities WHERE id='${facility}';`);
    const trial = { kind, writerFirst, fixture };
    report.acceptancePolicyOrders.push(trial);
    assert.deepEqual(fixture, { status: 'active', version: 1, ownerMatch: true });
    const before = workforceEffectTotals(read);
    const result = invoke('workforce-authority-order-api', {
      ...actors,
      facility,
      licence,
      kind,
      writerFirst,
    });
    assert.match(result.id, /^[a-f0-9-]{36}$/);
    assert.equal(result.invite.status, 201);
    const expectedStatus = {
      facility: [409, 200],
      licence: [409, 200],
      revocation: [404, 200],
      disclosure: [404, 201],
    }[kind][writerFirst ? 0 : 1];
    assert.equal(result.operation.status, expectedStatus);
    assert.equal(result.wait.waitType, 'Lock');
    assert.ok(result.wait.blocked && result.wait.holderPid !== result.wait.contenderPid);
    const state = read(`SELECT json_build_object(
      'facilityStatus',f.facility_status,'facilityVersion',f.version,
      'ownerMatch',f.created_by_person_id='${actors.owner}',
      'licenceStatus',l.status,
      'membershipStatus',m.membership_status,'membershipVersion',m.version,
      'hasInvite',m.invite_token_hash IS NOT NULL,'hasExpiry',m.invite_expires_at IS NOT NULL)
      FROM identity.facilities f JOIN identity.facility_memberships m ON m.facility_id=f.id
      JOIN identity.professional_licenses l ON l.id=m.employment_license_id
      WHERE f.id='${facility}' AND m.id='${result.id}' AND m.person_id='${actors.invitee}';`);
    const after = workforceEffectTotals(read);
    Object.assign(trial, { result, before, after, state });
    const accepted = !writerFirst && kind !== 'disclosure';
    const retainedInvite = kind !== 'revocation' && !accepted;
    assert.deepEqual(state, {
      facilityStatus: kind === 'facility' ? 'suspended' : 'active',
      facilityVersion: kind === 'facility' || kind === 'disclosure' ? 2 : 1,
      ownerMatch: kind !== 'disclosure',
      licenceStatus: kind === 'licence' ? 'suspended' : 'verified',
      membershipStatus: kind === 'revocation' ? 'ended' : accepted ? 'active' : 'invited',
      membershipVersion: 1 + Number(accepted) + Number(kind === 'revocation'),
      hasInvite: retainedInvite,
      hasExpiry: retainedInvite,
    });
    // The run-owned direct status fixture emits no service effects.
    const expectedMutations = accepted ? 2 : 1;
    assert.deepEqual(after, {
      audit: before.audit + expectedMutations,
      outbox: before.outbox + expectedMutations,
      receipts: before.receipts + expectedMutations,
    });
  }
}

function verifyWorkforceEligibilityCases(report, db, invoke, read, actors) {
  const names = ['regular', 'inactive', 'today', 'future', 'elapsed'];
  const facilities = Object.fromEntries(
    names.map((name) => [name, cloneWorkforceFacility(db, actors.facility)]),
  );
  sql(
    db,
    `UPDATE identity.facilities SET facility_status = 'suspended' WHERE id = '${facilities.inactive}';`,
  );
  const utcDate = "SELECT to_json((clock_timestamp() AT TIME ZONE 'UTC')::date::text);";
  const date = read(utcDate);
  assert.match(date, /^\d{4}-\d{2}-\d{2}$/);
  const licences = {
    pending: cloneWorkforceLicence(db, actors.licence, "'pending'", 'expires_on'),
    expired: cloneWorkforceLicence(db, actors.licence, 'status', `date '${date}' - 1`),
    today: cloneWorkforceLicence(db, actors.licence, 'status', `date '${date}'`),
  };
  const before = workforceEffectTotals(read);
  const result = invoke('workforce-eligibility-api', { ...actors, facilities, licences });
  const after = workforceEffectTotals(read);
  const state = read(`SELECT json_build_object(
    'denied', (SELECT count(*) FROM identity.facility_memberships
      WHERE facility_id IN ('${facilities.regular}', '${facilities.inactive}')),
    'today', (SELECT count(*) FROM identity.facility_memberships
      WHERE facility_id = '${facilities.today}' AND employment_license_id = '${licences.today}'
        AND membership_status = 'active' AND version = 2 AND invite_token_hash IS NULL),
    'outsideInterval', (SELECT count(*) FROM identity.facility_memberships
      WHERE facility_id IN ('${facilities.future}', '${facilities.elapsed}')
        AND membership_status = 'invited' AND version = 1 AND invite_token_hash IS NOT NULL));`);
  report.workforceEligibility = { result, before, after, state, date };
  assert.equal(read(utcDate), date, 'The date fixture crossed the UTC rollover during execution');
  assert.equal(Object.keys(result.denials).length, 7);
  assert.deepEqual(state, { denied: 0, today: 1, outsideInterval: 2 });
  assert.deepEqual(after, {
    audit: before.audit + 4,
    outbox: before.outbox + 4,
    receipts: before.receipts + 4,
  });
}

function cloneWorkforceLicence(db, licence, status = 'status', expires = 'expires_on') {
  const id = randomUUID();
  sql(
    db,
    `INSERT INTO identity.professional_licenses (
    id,person_id,profession,specialty_code,number_ciphertext,number_hash,issuer,
    expires_on,status,evidence_object_id,masked_license_number
  ) SELECT '${id}',person_id,profession,specialty_code,number_ciphertext,
    sha256(convert_to('${id}', 'UTF8')),issuer,${expires},${status},evidence_object_id,masked_license_number
    FROM identity.professional_licenses WHERE id='${licence}';`,
  );
  return id;
}

function verifyPredecessorAppointmentLink(report, db, invoke, read) {
  const linked = 'f0120100-0000-4000-8500-000000000001';
  const missing = 'f0120100-0000-4000-8500-000000000005';
  const waiting = 'f0120100-0000-4000-8500-000000000006';
  const confirmed = 'f0120100-0000-4000-8500-000000000007';
  const patient = 'f0110000-0000-4000-8000-000000000001';
  const unrelated = 'f0110000-0000-4000-8000-000000000004';
  const stateIds = [linked, missing, waiting, confirmed].map((id) => "'" + id + "'").join(',');
  sql(
    db,
    `BEGIN;
    INSERT INTO clinical.appointments
      (id,patient_person_id,facility_id,doctor_person_id,schedule_id,starts_at,ends_at,timezone_name,
       civil_date,local_start,fee_minor_units,currency_code,status,created_by_person_id,updated_by_person_id)
    SELECT s.id, a.patient_person_id,a.facility_id,a.doctor_person_id,a.schedule_id,
      (a.civil_date+s.starts) AT TIME ZONE a.timezone_name,
      (a.civil_date+s.starts+interval '30 minutes') AT TIME ZONE a.timezone_name,
      a.timezone_name,a.civil_date,s.starts,0,'EGP','confirmed',a.doctor_person_id,a.doctor_person_id
    FROM clinical.appointments a CROSS JOIN (VALUES
      ('${missing}'::uuid,time '16:00'),('${waiting}'::uuid,time '16:30'),('${confirmed}'::uuid,time '17:00')
    ) AS s(id,starts) WHERE a.id='${linked}';
    SELECT set_config('shifaa.clinic_internal_transition','allowed',true);
    UPDATE clinical.appointments SET status='checked_in' WHERE id IN ('${missing}','${waiting}');
    INSERT INTO clinical.queue_entries(queue_scope_id,appointment_id,facility_id,doctor_person_id,
      civil_date,queue_number,waiting_order,state)
      SELECT queue_scope_id,'${waiting}',facility_id,doctor_person_id,civil_date,2,1,'waiting'
      FROM clinical.queue_entries WHERE appointment_id='${linked}';
    COMMIT;`,
  );
  const snapshot = `SELECT json_build_object(
    'states',(SELECT json_agg(json_build_array(a.status,q.state) ORDER BY a.id)
      FROM clinical.appointments a LEFT JOIN clinical.queue_entries q ON q.appointment_id=a.id
      WHERE a.id IN (${stateIds})),
    'versions',(SELECT json_agg(json_build_array(a.version,q.version) ORDER BY a.id)
      FROM clinical.appointments a LEFT JOIN clinical.queue_entries q ON q.appointment_id=a.id
      WHERE a.id IN (${stateIds})),
    'encounters',(SELECT count(*) FROM clinical.encounters WHERE appointment_id IN (${stateIds})),
    'audit',(SELECT count(*) FROM audit.events),
    'outbox',(SELECT count(*) FROM platform.outbox_events),
    'idempotency',(SELECT count(*) FROM platform.idempotency_records));`;
  const before = read(snapshot);
  assert.deepEqual(before.states, [
    ['checked_in', 'called'],
    ['checked_in', null],
    ['checked_in', 'waiting'],
    ['confirmed', null],
  ]);
  assert.equal(before.encounters, 0);
  const cases = [
    {
      name: 'different patient',
      appointmentId: linked,
      patientId: unrelated,
      status: 403,
      code: 'forbidden',
    },
    ...[
      ['missing queue', missing],
      ['waiting queue', waiting],
      ['confirmed appointment', confirmed],
    ].map(([name, appointmentId]) => ({
      name,
      appointmentId,
      patientId: patient,
      status: 409,
      code: 'state-transition-invalid',
    })),
  ];
  report.appointmentLink = invoke('appointment-link-api', cases);
  const after = read(snapshot);
  assert.deepEqual(after, before);
  Object.assign(report.appointmentLink, { before, after });

  // Change only the scope timezone on this disposable fixture. The queue-entry
  // trigger stays enabled and the called entry still matches its appointment.
  const readScope = () =>
    read(`SELECT json_build_object(
      'appointmentTimezone',a.timezone_name,'scopeTimezone',s.timezone_name,
      'matchingFacilityClinicianDate',
        (a.facility_id,a.doctor_person_id,a.civil_date)=(s.facility_id,s.doctor_person_id,s.civil_date)
        AND (a.facility_id,a.doctor_person_id,a.civil_date)=(q.facility_id,q.doctor_person_id,q.civil_date),
      'queueGuardEnabled',EXISTS (
        SELECT 1 FROM pg_trigger WHERE tgrelid='clinical.queue_entries'::regclass
        AND tgname='queue_entries_guard' AND tgenabled='O'))
      FROM clinical.appointments a JOIN clinical.queue_entries q ON q.appointment_id=a.id
      JOIN clinical.queue_scopes s ON s.id=q.queue_scope_id WHERE a.id='${linked}';`);
  const matchingScope = readScope();
  assert.deepEqual(matchingScope, {
    appointmentTimezone: 'Africa/Cairo',
    scopeTimezone: 'Africa/Cairo',
    matchingFacilityClinicianDate: true,
    queueGuardEnabled: true,
  });
  sql(
    db,
    `UPDATE clinical.queue_scopes SET timezone_name='Etc/UTC'
      WHERE id=(SELECT queue_scope_id FROM clinical.queue_entries WHERE appointment_id='${linked}');`,
  );
  const mismatchedScope = readScope();
  assert.deepEqual(mismatchedScope, { ...matchingScope, scopeTimezone: 'Etc/UTC' });
  assert.deepEqual(read(snapshot), before);
  const mismatch = (report.appointmentLink.calledScopeMismatch = {
    matchingScope,
    mismatchedScope,
    ...invoke('appointment-link-api', [
      {
        name: 'called queue with mismatched scope timezone',
        appointmentId: linked,
        patientId: patient,
        status: 409,
        code: 'state-transition-invalid',
      },
    ]),
    after: read(snapshot),
    scopeAfter: readScope(),
  });
  assert.deepEqual(mismatch.after, before);
  assert.deepEqual(mismatch.scopeAfter, mismatchedScope);
}

function verifyPredecessorProfessionalOmittedSpecialty(report, invoke, read) {
  const result = (report.professionalOmittedSpecialty = invoke(
    'professional-omitted-specialty-api',
  ));
  for (const id of [result.id, result.requestId]) assert.match(id, /^[a-f0-9-]{36}$/);
  result.effects = read(`SELECT json_build_object(
    'omittedSpecialtyIsNull',l.specialty_code IS NULL,'status',l.status,'version',l.version,
    'audit',(SELECT count(*) FROM audit.events WHERE resource_id=l.id
      AND request_id='${result.requestId}' AND action_code='professional_license.created'
      AND actor_person_id=l.person_id),
    'outbox',(SELECT count(*) FROM platform.outbox_events WHERE aggregate_id=l.id
      AND event_type='professional_license.changed'),
    'receipt',(SELECT count(*) FROM platform.idempotency_records
      WHERE route_template='/v1/people/me/professional-licenses'
      AND state='completed' AND response_status=201))
    FROM identity.professional_licenses l
    WHERE l.id='${result.id}' AND l.person_id='f0110000-0000-4000-8000-000000000005';`);
  assert.deepEqual(result.effects, {
    omittedSpecialtyIsNull: true,
    status: 'pending',
    version: 1,
    audit: 1,
    outbox: 1,
    receipt: 1,
  });
}

function verifyPredecessorProfessionalReview(report, invoke, read) {
  const cases = invoke('professional-review-api').cases;
  report.professionalReview = cases;
  for (const fixture of cases) {
    const { licenceId, objectId, decision } = fixture;
    for (const id of [licenceId, objectId]) assert.match(id, /^[a-f0-9-]{36}$/);
    fixture.fixtureRelease = read(`WITH released AS (
      UPDATE identity.private_evidence_objects SET scan_status='released',released_at=now()
      WHERE id='${objectId}' AND scan_status='quarantined' RETURNING id
      ) SELECT json_build_object('role',session_user,'rows',count(*)) FROM released;`);
    assert.deepEqual(fixture.fixtureRelease, { role: 'supabase_admin', rows: 1 });
    const reviewed = (fixture.reviewed = invoke('professional-review-api', fixture));
    assert.match(reviewed.requestId, /^[a-f0-9-]{36}$/);
    const state = decision === 'verify' ? 'verified' : 'rejected';
    fixture.effects = read(`SELECT json_build_object(
      'status',l.status,'version',l.version,'evidence',e.scan_status,
      'decisionAudit',(SELECT count(*) FROM audit.events WHERE resource_id=l.id
        AND request_id='${reviewed.requestId}' AND action_code='professional_license.${state}'
        AND actor_person_id='f0110000-0000-4000-8000-000000000008'),
      'outbox',(SELECT count(*) FROM platform.outbox_events WHERE aggregate_id=l.id
        AND event_type='professional_license.changed'))
      FROM identity.professional_licenses l JOIN identity.private_evidence_objects e ON e.id=l.evidence_object_id
      WHERE l.id='${licenceId}' AND e.id='${objectId}';`);
    assert.deepEqual(fixture.effects, {
      status: state,
      version: 3,
      evidence: 'released',
      decisionAudit: 1,
      outbox: 3,
    });
  }
}

function verifyPredecessorFacilityScope(report, invoke, read) {
  const facility = 'f0110000-0000-4000-8200-000000000001';
  const evidence = 'f011c000-0000-4000-8000-000000000001';
  const reviewer = 'f0110000-0000-4000-8000-000000000008';
  const result = (report.facilityScope = invoke('facility-scope-api', { facility, evidence }));
  for (const id of [result.id, result.suspend.requestId, result.complete.requestId]) {
    assert.match(id, /^[a-f0-9-]{36}$/);
  }
  result.effects = read(`SELECT json_build_object(
    'facility',f.facility_status,'facilityVersion',f.version,'evidence',ev.scan_status,
    'membership',m.membership_status,'licence',l.status,'encounter',e.status,
    'encounterVersion',e.version,'appointment',a.status,'queue',q.state,
    'suspensionAudit',(SELECT count(*) FROM audit.events WHERE resource_id=f.id
      AND request_id='${result.suspend.requestId}' AND actor_person_id='${reviewer}'
      AND action_code='facility.suspended'),
    'suspensionOutbox',(SELECT count(*) FROM platform.outbox_events WHERE aggregate_id=f.id
      AND event_type='facility.changed'),
    'completionAudit',(SELECT count(*) FROM audit.events WHERE resource_id=e.id
      AND request_id='${result.complete.requestId}' AND action_code='encounter.completed'),
    'completionOutbox',(SELECT count(*) FROM platform.outbox_events WHERE aggregate_id=e.id
      AND event_type='clinical.encounter.completed.v1'),
    'completionReceipt',(SELECT count(*) FROM platform.idempotency_records WHERE resource_id=e.id
      AND route_template='/v1/encounters/{encounterId}/complete'))
    FROM clinical.encounters e JOIN clinical.appointments a ON a.id=e.appointment_id
    JOIN clinical.queue_entries q ON q.appointment_id=a.id
    JOIN identity.facilities f ON f.id=e.facility_id
    JOIN identity.private_evidence_objects ev ON ev.facility_id=f.id
    JOIN identity.facility_memberships m ON m.facility_id=f.id AND m.person_id=e.responsible_clinician_id
    JOIN identity.professional_licenses l ON l.id=m.employment_license_id
    WHERE e.id='${result.id}' AND f.id='${facility}' AND ev.id='${evidence}';`);
  assert.deepEqual(result.effects, {
    facility: 'suspended',
    facilityVersion: 2,
    evidence: 'released',
    membership: 'active',
    licence: 'verified',
    encounter: 'open',
    encounterVersion: result.version,
    appointment: 'in_consultation',
    queue: 'in_service',
    suspensionAudit: 1,
    suspensionOutbox: 1,
    completionAudit: 0,
    completionOutbox: 0,
    completionReceipt: 0,
  });
}

function verifyPredecessorMembershipScope(report, db, invoke, read, ownerIsClinician) {
  const facility = 'f0110000-0000-4000-8200-000000000001';
  const clinician = 'f0110000-0000-4000-8000-000000000002';
  const facilityOwner = ownerIsClinician ? clinician : 'f0110000-0000-4000-8000-000000000004';
  // The distinct owner variant changes only the run-local fixture's owner.
  if (!ownerIsClinician)
    sql(
      db,
      `UPDATE identity.facilities SET created_by_person_id='${facilityOwner}'
    WHERE id='${facility}' AND created_by_person_id='${clinician}';`,
    );
  const membership = read(`SELECT to_json(m.id) FROM identity.facility_memberships m
    JOIN identity.facilities f ON f.id=m.facility_id
    WHERE f.id='${facility}' AND f.created_by_person_id='${facilityOwner}'
      AND m.person_id='${clinician}' AND m.role_code='doctor' AND m.membership_status='active';`);
  assert.match(membership, /^[a-f0-9-]{36}$/);
  const licenceFingerprint = () =>
    read(`SELECT to_json(md5(row_to_json(l)::text))
    FROM identity.facility_memberships m JOIN identity.professional_licenses l
      ON l.id=m.employment_license_id WHERE m.id='${membership}';`);
  const before = licenceFingerprint();
  const result = (report.membershipScope = invoke('membership-scope-api', {
    membership,
    facility,
    facilityOwner,
    ownerIsClinician,
  }));
  assert.match(before, /^[a-f0-9]{32}$/);
  result.licenceUnchanged = licenceFingerprint() === before;
  assert.equal(result.licenceUnchanged, true);
  for (const id of [membership, result.id, result.end.requestId, result.complete.requestId]) {
    assert.match(id, /^[a-f0-9-]{36}$/);
  }
  result.effects = read(`SELECT json_build_object(
    'membership',m.membership_status,'membershipVersion',m.version,'licence',l.status,
    'encounter',e.status,'encounterVersion',e.version,'appointment',a.status,'queue',q.state,
    'endAudit',(SELECT count(*) FROM audit.events WHERE resource_id=m.id
      AND request_id='${result.end.requestId}' AND actor_person_id='${facilityOwner}'
      AND action_code='membership.ended'),
    'endOutbox',(SELECT count(*) FROM platform.outbox_events WHERE aggregate_id=m.id
      AND event_type='membership.changed'),
    'endReceipt',(SELECT count(*) FROM platform.idempotency_records
      WHERE route_template='/v1/facilities/:facilityId/memberships/:membershipId/end'
      AND state='completed' AND response_status=200),
    'completionAudit',(SELECT count(*) FROM audit.events WHERE resource_id=e.id
      AND request_id='${result.complete.requestId}' AND action_code='encounter.completed'),
    'completionOutbox',(SELECT count(*) FROM platform.outbox_events WHERE aggregate_id=e.id
      AND event_type='clinical.encounter.completed.v1'),
    'completionReceipt',(SELECT count(*) FROM platform.idempotency_records WHERE resource_id=e.id
      AND route_template='/v1/encounters/{encounterId}/complete'))
    FROM clinical.encounters e JOIN clinical.appointments a ON a.id=e.appointment_id
    JOIN clinical.queue_entries q ON q.appointment_id=a.id
    JOIN identity.facility_memberships m ON m.facility_id=e.facility_id AND m.person_id=e.responsible_clinician_id
    JOIN identity.professional_licenses l ON l.id=m.employment_license_id
    WHERE e.id='${result.id}' AND m.id='${membership}';`);
  assert.deepEqual(result.effects, {
    membership: 'ended',
    membershipVersion: 2,
    licence: 'verified',
    encounter: 'open',
    encounterVersion: result.version,
    appointment: 'in_consultation',
    queue: 'in_service',
    endAudit: 1,
    endOutbox: 1,
    endReceipt: 1,
    completionAudit: 0,
    completionOutbox: 0,
    completionReceipt: 0,
  });
}

function verifyPredecessorLicenceScope(report, db, invoke, read) {
  const licence = 'f0110000-0000-4000-8300-000000000002';
  const doctor = 'f0110000-0000-4000-8000-000000000002';
  const reviewer = 'f0110000-0000-4000-8000-000000000008';
  const evidence = 'f0120100-0000-4000-8300-000000000008';
  sql(
    db,
    `BEGIN;
    INSERT INTO identity.private_evidence_objects
      (id,bucket_code,object_key,owner_person_id,sha256,mime_type,size_bytes,scan_status,released_at)
    VALUES ('${evidence}','professional-license-evidence','synthetic/t012-scope','${doctor}',
      repeat('4',64),'application/pdf',10,'released',now());
    UPDATE identity.professional_licenses SET evidence_object_id='${evidence}'
    WHERE id='${licence}' AND person_id='${doctor}';
    COMMIT;`,
  );
  const result = (report.licenceScope = invoke('licence-scope-api', { licence }));
  for (const id of [result.id, result.suspend.requestId, result.complete.requestId]) {
    assert.match(id, /^[a-f0-9-]{36}$/);
  }
  result.effects = read(`SELECT json_build_object(
    'licence',l.status,'licenceVersion',l.version,'evidence',ev.scan_status,
    'encounter',e.status,'encounterVersion',e.version,'appointment',a.status,'queue',q.state,
    'suspensionAudit',(SELECT count(*) FROM audit.events WHERE resource_id=l.id
      AND request_id='${result.suspend.requestId}' AND actor_person_id='${reviewer}'
      AND action_code='professional_license.suspended'),
    'suspensionOutbox',(SELECT count(*) FROM platform.outbox_events WHERE aggregate_id=l.id
      AND event_type='professional_license.changed'),
    'completionAudit',(SELECT count(*) FROM audit.events WHERE resource_id=e.id
      AND request_id='${result.complete.requestId}' AND action_code='encounter.completed'),
    'completionOutbox',(SELECT count(*) FROM platform.outbox_events WHERE aggregate_id=e.id
      AND event_type='clinical.encounter.completed.v1'),
    'completionReceipt',(SELECT count(*) FROM platform.idempotency_records WHERE resource_id=e.id
      AND route_template='/v1/encounters/{encounterId}/complete'))
    FROM clinical.encounters e JOIN clinical.appointments a ON a.id=e.appointment_id
    JOIN clinical.queue_entries q ON q.appointment_id=a.id
    JOIN identity.professional_licenses l ON l.person_id=e.responsible_clinician_id
    JOIN identity.private_evidence_objects ev ON ev.id=l.evidence_object_id
    WHERE e.id='${result.id}' AND l.id='${licence}' AND ev.id='${evidence}';`);
  assert.deepEqual(result.effects, {
    licence: 'suspended',
    licenceVersion: 2,
    evidence: 'released',
    encounter: 'open',
    encounterVersion: result.version,
    appointment: 'in_consultation',
    queue: 'in_service',
    suspensionAudit: 1,
    suspensionOutbox: 1,
    completionAudit: 0,
    completionOutbox: 0,
    completionReceipt: 0,
  });
}

function verifyPredecessorGuardianship(report, db, invoke, read) {
  // Fixed F004 synthetic fixtures from the sealed chain.
  const relationship = '43000000-0000-4000-8000-000000000002';
  const patient = '41000000-0000-4000-8000-000000000002';
  const guardian = '40000000-0000-4000-8000-000000000003';
  const reviewer = '40000000-0000-4000-8000-000000000006';
  const evidence = '42000000-0000-4000-8000-000000000001';
  const authority = () => {
    const verdict = observedSql(
      db,
      `BEGIN;
      SET SESSION AUTHORIZATION shifaa_api;
      SET LOCAL shifaa.purposes = 'dependent_care';
      SELECT session_user,current_user,platform.person_has_family_relationship(
        '${patient}','${guardian}','record.view');
      ROLLBACK;`,
    );
    assert.equal(verdict.exit, 0, verdict.stderr);
    return verdict.stdout.split(/\r?\n/).find((line) => line.startsWith('shifaa_api|'));
  };
  const allergyAuthority = () =>
    observedSql(
      db,
      `\\set VERBOSITY verbose
      BEGIN;
      SET SESSION AUTHORIZATION shifaa_api;
      SET LOCAL shifaa.environment = 'local';
      SET LOCAL shifaa.person_id = '${guardian}';
      SET LOCAL shifaa.actor_role = 'GUA';
      SET LOCAL shifaa.aal = '2';
      SET LOCAL shifaa.purposes = 'dependent_care';
      SET LOCAL shifaa.action = 'listAllergies';
      SELECT session_user,current_user,
        jsonb_typeof(clinical.list_allergies_api_v1('${patient}','{}'::jsonb));
      ROLLBACK;`,
    );

  const result = (report.guardianship = {});
  result.approval = invoke('guardianship-api', { phase: 'approve', patient, relationship });
  result.approvedAuthority = authority();
  assert.equal(result.approvedAuthority, 'shifaa_api|shifaa_api|t');
  result.approvedAllergyAuthority = allergyAuthority();
  assert.equal(result.approvedAllergyAuthority.exit, 0, result.approvedAllergyAuthority.stderr);
  assert.match(result.approvedAllergyAuthority.stdout, /^shifaa_api\|shifaa_api\|object$/m);
  result.fixtureEvidenceLoss = read(`WITH rejected AS (
    UPDATE identity.private_evidence_objects SET scan_status='rejected',released_at=NULL
    WHERE id='${evidence}' AND scan_status='released' RETURNING id
    ) SELECT json_build_object('role',session_user,'rows',count(*)) FROM rejected;`);
  assert.deepEqual(result.fixtureEvidenceLoss, { role: 'supabase_admin', rows: 1 });
  result.evidenceLossBeforeRevocation =
    read(`SELECT json_build_object('status',status,'version',version)
    FROM identity.care_relationships WHERE id='${relationship}' AND evidence_object_id='${evidence}';`);
  assert.deepEqual(result.evidenceLossBeforeRevocation, { status: 'active', version: 2 });
  result.rejectedAllergyAuthority = allergyAuthority();
  assert.equal(result.rejectedAllergyAuthority.exit, 3);
  assert.match(
    result.rejectedAllergyAuthority.stderr,
    /42501: Feature 011 allergy authority denied/,
  );
  result.revocation = invoke('guardianship-api', { phase: 'revoke', patient, relationship });
  result.revokedAuthority = authority();
  assert.equal(result.revokedAuthority, 'shifaa_api|shifaa_api|f');
  for (const id of [result.approval.requestId, result.revocation.requestId]) {
    assert.match(id, /^[a-f0-9-]{36}$/);
  }
  result.effects = read(`SELECT json_build_object(
    'state',r.status,'version',r.version,'approvalActor',r.reviewed_by_person_id='${reviewer}',
    'revocationActor',r.revoked_by_person_id='${reviewer}','revoked',r.revoked_at IS NOT NULL,
    'evidence',e.scan_status,'evidenceReleased',e.released_at IS NOT NULL,
    'audit',(SELECT count(*) FROM audit.events WHERE resource_id=r.id AND actor_person_id='${reviewer}'
      AND ((request_id='${result.approval.requestId}' AND action_code='relationship.guardianship.active')
        OR (request_id='${result.revocation.requestId}' AND action_code='relationship.guardianship.revoked'))),
    'outbox',(SELECT count(*) FROM platform.outbox_events WHERE aggregate_id=r.id AND
      event_type IN ('relationship.guardianship.active','relationship.guardianship.revoked')))
    FROM identity.care_relationships r JOIN identity.private_evidence_objects e ON e.id=r.evidence_object_id
    WHERE r.id='${relationship}' AND e.id='${evidence}';`);
  assert.deepEqual(result.effects, {
    state: 'revoked',
    version: 3,
    approvalActor: true,
    revocationActor: true,
    revoked: true,
    evidence: 'rejected',
    evidenceReleased: false,
    audit: 2,
    outbox: 2,
  });
}

function verifyPredecessorFacility(report, invoke, read, evidenceLoss = false) {
  report.facility = invoke('facility');
  const { facilityId, objectId } = report.facility;
  for (const value of [facilityId, objectId]) assert.match(value, /^[a-f0-9-]{36}$/);
  const facilityEffects = () =>
    read(`SELECT json_build_object(
    'facility',f.facility_status,'licence',l.status,'scan',e.scan_status,'released',e.released_at IS NOT NULL,
    'reviewer',(SELECT actor_person_id FROM audit.events
      WHERE resource_id=f.id AND action_code='facility.active'),'owner',f.created_by_person_id)
    FROM identity.facilities f JOIN identity.facility_licenses l ON l.facility_id=f.id
    JOIN identity.private_evidence_objects e ON e.id=l.evidence_object_id
    WHERE f.id='${facilityId}' AND e.id='${objectId}';`);
  const before = facilityEffects();
  assert.equal(before.scan, 'quarantined');
  assert.equal(before.released, false);
  report.lastStep = 'fixture-owner-release';
  report.facility.fixtureRelease = read(`WITH changed AS (
    UPDATE identity.private_evidence_objects SET scan_status='released',released_at=now()
    WHERE id='${objectId}' AND facility_id='${facilityId}' AND scan_status='quarantined' RETURNING id
    ) SELECT json_build_object('role',current_user,'rows',count(*)) FROM changed;`);
  assert.deepEqual(report.facility.fixtureRelease, { role: 'supabase_admin', rows: 1 });
  if (evidenceLoss) {
    report.facility.submission = invoke('facility', { facilityId, phase: 'submit-only' });
    const submitted = facilityEffects();
    assert.equal(submitted.facility, 'pending_review');
    assert.equal(submitted.licence, 'pending');
    report.lastStep = 'fixture-owner-evidence-loss';
    report.facility.fixtureLoss = read(`WITH changed AS (
      UPDATE identity.private_evidence_objects SET scan_status='rejected',released_at=NULL
      WHERE id='${objectId}' AND facility_id='${facilityId}' AND scan_status='released' RETURNING id
      ) SELECT json_build_object('role',current_user,'rows',count(*)) FROM changed;`);
    assert.deepEqual(report.facility.fixtureLoss, { role: 'supabase_admin', rows: 1 });
    report.facility.review = invoke('facility', {
      facilityId,
      phase: 'review-after-evidence-loss',
    });
    report.facility.effects = facilityEffects();
    assert.deepEqual(report.facility.effects, { ...submitted, scan: 'rejected', released: false });
    assert.equal(report.facility.effects.reviewer, null);
    return;
  }
  report.facility.review = invoke('facility', { facilityId });
  report.facility.effects = facilityEffects();
  assert.deepEqual(report.facility.effects, {
    facility: 'active',
    licence: 'verified',
    scan: 'released',
    released: true,
    reviewer: 'f0110000-0000-4000-8000-000000000008',
    owner: 'f0110000-0000-4000-8000-000000000005',
  });
}

async function publicationWriter(db, auth, probe, fixtures, signingKeyId, mode) {
  applyWriterBaseline(db, [auth, probe]);
  const installed = mode === 'installed' || mode === 'installed-clock';
  const report = (receipt.publication = { inputs: [], requests: [], offline: [], readback: [] });
  const sealed = receipt.predecessor.commit;
  const vector =
    'specs/011-allergies-clinical-content-governance/contracts/artifact-canonicalization-v1-vectors.json';
  const k17Path =
    'specs/011-allergies-clinical-content-governance/evidence/fresh-implementation/K17/publish-api.json';
  const k17 = git(root, ['show', receipt.base + ':' + k17Path]);
  const historical = JSON.parse(k17).physicalSourceDigests;
  report.historical = {
    path: k17Path,
    sha256: createHash('sha256').update(k17).digest('hex'),
    migrations: receipt.predecessor.migrations
      .filter(({ path }) => path.includes('_f011_'))
      .map(({ path, sha256 }) => ({ path, installed: sha256, historical: historical[path] })),
  };
  assert.equal(report.historical.migrations.length, 10);
  assert.ok(
    report.historical.migrations.every(({ historical }) => /^[a-f0-9]{64}$/.test(historical)),
  );
  assert.equal(report.historical.migrations.filter((x) => x.installed !== x.historical).length, 7);

  preparePredecessorActors(db, report, fixtures, [2, 3, 5, 6]);
  const generation = () =>
    Number(
      sql(
        db,
        `SELECT generation FROM clinical.safety_source_generations
        WHERE deployment_id='${writerFixtureDeployment}' AND admission_epoch='${writerFixtureEpoch}'
          AND producer_key='f011_content_status' AND scope_key='deployment';`,
      ).trim(),
    );
  if (installed) {
    for (const path of [
      'supabase/migrations/20261112001201_f012_native_guard.sql',
      'supabase/migrations/20261112001204_f012_prescribing.sql',
      'supabase/migrations/20261112001211_f012_f011_source_writers.sql',
      'supabase/migrations/20261112001212_f012_f011_evidence_projection.sql',
    ]) {
      const bytes = readCandidateMigration(root, path);
      const result = observedSql(db, bytes);
      report.inputs.push({
        path,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        result,
      });
      assert.equal(result.exit, 0, path + ': ' + result.stderr);
    }
    sql(
      db,
      `BEGIN;
      INSERT INTO platform.f012_source_admission VALUES ('${writerFixtureDeployment}', '${writerFixtureEpoch}');
      INSERT INTO clinical.safety_source_generations
        (deployment_id, admission_epoch, producer_key, scope_key, contract_version, generation)
      VALUES
        ('${writerFixtureDeployment}', '${writerFixtureEpoch}', 'f011_content_status', 'deployment', '1', 1),
        ('${writerFixtureDeployment}', '${writerFixtureEpoch}', 'f011_allergy', 'f0110000-0000-4000-8100-000000000001', '1', 1),
        ('${writerFixtureDeployment}', '${writerFixtureEpoch}', 'f012_prescribed_statements', 'f0110000-0000-4000-8000-000000000001', '1', 1);
      COMMIT;`,
    );
    assert.equal(generation(), 1);
    report.generations = [];
    report.projection = [];
    report.installedCapture = [];
  }
  const captureMetadata = (
    producer,
    { patient = 'f0110000-0000-4000-8000-000000000001', role = 'shifaa_api' } = {},
  ) => {
    const { subject, session } = fixtures[0];
    for (const id of [subject, session, patient]) assert.match(id, /^[a-f0-9-]{36}$/);
    return observedSql(
      db,
      `\\set VERBOSITY verbose
      BEGIN;
      SET SESSION AUTHORIZATION ${role};
      SET LOCAL shifaa.actor_role = 'CLN';
      SET LOCAL shifaa.aal = '2';
      SET LOCAL shifaa.purposes = 'care';
      SET LOCAL shifaa.action = 'createPrescription';
      SET LOCAL shifaa.principal = '${subject}';
      SET LOCAL shifaa.session_id = '${session}';
      SET LOCAL shifaa.person_id = 'f0110000-0000-4000-8000-000000000002';
      SET LOCAL shifaa.facility_id = 'f0110000-0000-4000-8200-000000000001';
      SET LOCAL shifaa.case_id = 'f0110000-0000-4000-8400-000000000001';
      ${role === 'shifaa_api' ? `SELECT platform.f012_lock_admission_v1('${writerFixtureDeployment}', '${writerFixtureEpoch}', false);` : ''}
      SELECT 'evidence', pg_backend_pid(), session_user, clinical.f012_f011_evidence_batch_v1(
        '${writerFixtureDeployment}', '${writerFixtureEpoch}', 'f0110000-0000-4000-8400-000000000001',
        '${patient}', 'f0110000-0000-4000-8100-000000000001', '${producer}', NULL);
      ROLLBACK;`,
    );
  };
  const inspectMetadata = (producer) => {
    const observed = captureMetadata(producer);
    assert.equal(observed.exit, 0, observed.stderr);
    const line = observed.stdout.split(/\r?\n/).find((row) => row.startsWith('evidence|'));
    assert.ok(line);
    const [, pid, role, json] = line.split('|');
    assert.equal(role, 'shifaa_api');
    assert.match(pid, /^\d+$/);
    const result = JSON.parse(json);
    assert.equal(result.state, 'scanned');
    assert.ok(Array.isArray(result.members));
    report.projection.push({ producer, pid: Number(pid), role, count: result.members.length });
    return result.members;
  };
  if (installed) {
    assert.deepEqual(inspectMetadata('f011_allergy'), []);
    for (const options of [
      { patient: 'f0110000-0000-4000-8000-000000000004' },
      { role: 'authenticated' },
    ]) {
      const denied = captureMetadata('f011_allergy', options);
      assert.equal(denied.exit, 3);
      assert.match(denied.stderr, /42501:/);
      report.projection.push({ producer: 'f011_allergy', denied: options, sqlState: '42501' });
    }
  }
  const onlineEntry = 'tools/feature-012-publication-api.mjs';
  const evidenceEntry = 'tools/feature-012-evidence-probe.mjs';
  const offlineEntry = 'tools/feature-012-publication-offline.mjs';
  const offlineSource = 'tools/provision-feature-011-evidence.mjs';
  const admittedOffline = 'tools/provision-feature-012-f011-evidence.mjs';
  for (const path of [vector, offlineSource]) {
    const original = git(root, ['show', sealed + ':' + path]);
    assert.deepEqual(git(root, ['show', receipt.base + ':' + path]), original);
    report.inputs.push({ path, sha256: createHash('sha256').update(original).digest('hex') });
  }
  const target = '/tmp/f012-core-api';
  report.apiSourceArchiveSha256 = stageLinkedCoreApi(probe, [
    onlineEntry,
    vector,
    ...(installed ? [evidenceEntry] : []),
  ]);
  exec(probe, [
    'node',
    '-e',
    "require('fs').writeFileSync('/tmp/f012-publication-key', require('crypto').randomBytes(32), { mode: 0o600, flag: 'wx' });",
  ]);
  const owner = create('offline-fixture', receipt.images.probe, {
    env: {
      F012_FIXTURE_OWNER_PASSWORD: dbPassword,
      ...(installed
        ? {
            F012_T025_CONTENT_WRITERS: '1',
            F012_WRITER_DEPLOYMENT_ID: writerFixtureDeployment,
            F012_WRITER_ADMISSION_EPOCH: writerFixtureEpoch,
          }
        : {}),
    },
    tmpfs: { '/tmp': 'rw,nosuid,nodev,size=48m' },
    flags: ['--read-only', '--cap-drop=ALL', '--user=1000:1000', '--entrypoint=node'],
    command: ['-e', 'setTimeout(() => {}, 180000)'],
  });
  report.offlineSourceArchiveSha256 = stageLinkedCoreApi(owner, [
    offlineEntry,
    offlineSource,
    admittedOffline,
  ]);
  const stepCommand = (entry, args) => [
    'node',
    '--import',
    '/opt/deps/services/api/node_modules/tsx/dist/loader.mjs',
    `${target}/${entry}`,
    ...args,
  ];
  const runStep = (step, resource, entry, args, payload) => {
    report.lastStep = step;
    const outcome = exec(resource, stepCommand(entry, args), { input: JSON.stringify(payload) });
    return JSON.parse(outcome);
  };
  const runWaitingStep = async (trial, statement, role, entry, argv, payload) => {
    let pending;
    try {
      await withNativeFixtureLock(
        db,
        statement,
        trial,
        async (holderPid) => {
          assert.equal(checkContainer(probe).State.Running, true);
          const args = [...settings.prefix, 'exec', '-i', probe.id, ...stepCommand(entry, argv)];
          const process = spawn(hostExecutable('docker', settings.options.env), args, {
            ...settings.options,
            stdio: ['pipe', 'pipe', 'pipe'],
          });
          let stdout = '';
          let stderr = '';
          process.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
          process.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
          process.stdin.on('error', () => {});
          pending = once(process, 'close').then(([exit]) => {
            receipt.commands.push({ args, exit });
            return { exit, stdout, stderr };
          });
          process.stdin.end(JSON.stringify(payload));
          const deadline = Date.now() + 3_000;
          while (Date.now() < deadline) {
            const wait = observedSql(
              db,
              `
              SELECT pid, wait_event_type FROM pg_stat_activity
              WHERE usename='shifaa_api' AND ${holderPid} = ANY(pg_blocking_pids(pid));`,
            );
            assert.equal(wait.exit, 0, wait.stderr);
            if (wait.stdout) {
              const [pid, event] = wait.stdout.trim().split('|');
              assert.match(pid, /^\d+$/);
              assert.notEqual(pid, holderPid);
              assert.equal(event, 'Lock');
              trial.wait = { holderPid: Number(holderPid), waiterPid: Number(pid), event };
              return;
            }
            await delay(60);
          }
          assert.fail(
            'Expected an independent API session waiting on the retained source admission',
          );
        },
        role,
      );
    } finally {
      if (pending) trial.request = await pending;
    }
    assert.equal(trial.request.exit, 0, trial.request.stderr);
    return JSON.parse(trial.request.stdout);
  };
  const fixtureInstanceId = () => {
    const { subject } = fixtures[0];
    assert.match(subject, /^[a-f0-9-]{36}$/);
    const instanceId = sql(db, `SELECT instance_id FROM auth.users WHERE id='${subject}';`).trim();
    assert.match(instanceId, /^[a-f0-9-]{36}$/);
    return instanceId;
  };
  const committedKeys = new Set();
  const capturedSets = new Set();
  let priorCapture;
  const clockOnly = mode === 'clock' || mode === 'installed-clock';
  const verifyResponse = (action, input, observed, before) => {
    const expected = fixtures[[2, 3, 5, 6].indexOf(input.actor)];
    assert.equal(observed.subject, expected.subject);
    assert.equal(observed.session, expected.session);
    assert.equal(observed.aal, 'aal2');
    assert.equal(
      observed.binding.address,
      checkContainer(db).NetworkSettings.Networks[networkName].IPAddress,
    );
    if (installed) {
      const committed = input.key && observed.status < 300 && !committedKeys.has(input.key);
      if (committed) committedKeys.add(input.key);
      const after = generation();
      assert.equal(after, before + Number(Boolean(committed)), action);
      report.generations.push({ action, before, after, status: observed.status });
      if (action === 'status') {
        const members = inspectMetadata('f011_content_status');
        assert.deepEqual(members.map(({ id }) => id).sort(), [...observed.current].sort());
        for (const member of members) {
          assert.deepEqual(Object.keys(member).sort(), [
            'id',
            'revisionId',
            'state',
            'updatedAt',
            'version',
          ]);
          assert.equal(member.state, 'effective');
        }
        const ids = [...observed.current].sort();
        const membership = [after, ...ids].join(',');
        if (!capturedSets.has(membership)) {
          const captured = runStep('prescribing-evidence', probe, evidenceEntry, [], {
            instanceId: fixtureInstanceId(),
            priorCapture: priorCapture?.fingerprints,
          });
          assert.equal(captured.role, 'shifaa_api');
          assert.equal(captured.revalidated, true);
          assert.deepEqual(captured.declarations, [
            { producer: 'f011_allergy', generation: '1', state: 'verified_empty', members: [] },
            {
              producer: 'f011_content_status',
              generation: String(after),
              state: ids.length ? 'present' : 'verified_empty',
              members: ids,
            },
            {
              producer: 'f012_prescribed_statements',
              generation: '1',
              state: 'missing',
              members: [],
            },
          ]);
          if (priorCapture) assert.equal(captured.priorRejected, true);
          priorCapture = captured;
          report.installedCapture.push(captured);
          capturedSets.add(membership);
        }
      }
    }
    return observed;
  };
  await publicationScenario({
    clockOnly,
    invoke(action, input) {
      const before = installed ? generation() : null;
      const observed = runStep(
        action + ':' + input.actor,
        probe,
        onlineEntry,
        [action, signingKeyId],
        input,
      );
      return verifyResponse(action, input, observed, before);
    },
    ...(installed &&
      !clockOnly && {
        async publishRequest(action, input) {
          const before = generation();
          const trial = {
            before,
            priorMembers: inspectMetadata('f011_content_status').map(({ id }) => id),
          };
          (report.publicationOrdering ??= []).push(trial);
          const statement = `SELECT platform.f012_lock_admission_v1('${writerFixtureDeployment}', '${writerFixtureEpoch}', false);
          SELECT clinical.f012_read_generation_v1('${writerFixtureDeployment}', '${writerFixtureEpoch}', 'f011_content_status', 'deployment', '1', false);`;
          const observed = await runWaitingStep(
            trial,
            statement,
            'shifaa_api',
            onlineEntry,
            [action, signingKeyId],
            input,
          );
          assert.match(trial.holder, new RegExp('^' + before + '$', 'm'));
          trial.after = generation();
          assert.equal(trial.after, before + 1);
          return verifyResponse(action, input, observed, before);
        },
        async beforeRevocation(approvalId, releaseId) {
          assert.match(approvalId, /^[a-f0-9-]{36}$/);
          const before = generation();
          const trial = (report.revocationOrdering = { before });
          const statement = `
          SELECT platform.f012_retain_f011_offline_writer_v1('${writerFixtureDeployment}', '${writerFixtureEpoch}');
          UPDATE clinical.content_admissibility_evidence SET status='revoked',version=version+1
          WHERE id='${approvalId}'::uuid AND synthetic AND status='active' AND version=1;
          SELECT generation FROM clinical.safety_source_generations
          WHERE deployment_id='${writerFixtureDeployment}' AND admission_epoch='${writerFixtureEpoch}'
            AND producer_key='f011_content_status' AND scope_key='deployment';`;
          const captured = await runWaitingStep(
            trial,
            statement,
            'supabase_admin',
            evidenceEntry,
            [],
            {
              instanceId: fixtureInstanceId(),
            },
          );
          assert.match(trial.holder, /UPDATE 1/m);
          assert.match(trial.holder, new RegExp('^' + (before + 1) + '$', 'm'));
          assert.equal(captured.pid, trial.wait.waiterPid);
          assert.equal(captured.role, 'shifaa_api');
          assert.equal(captured.revalidated, true);
          assert.deepEqual(
            captured.declarations.find(({ producer }) => producer === 'f011_content_status'),
            {
              producer: 'f011_content_status',
              generation: String(before),
              state: 'present',
              members: [releaseId],
            },
          );
          assert.equal(generation(), before);
          trial.captureAfterRollback = captured;
        },
      }),
    offline(action, input) {
      const before = installed ? generation() : null;
      if (installed && action === 'revoke-admission') {
        const reverted = runStep(action + ':rollback', owner, offlineEntry, [action], {
          ...input,
          rollback: true,
        });
        assert.equal(reverted.failed, undefined);
        assert.ok(Number.isInteger(reverted.rollback.pid));
        assert.equal(reverted.rollback.generation, String(before + 1));
        assert.match(input.approvalId, /^[a-f0-9-]{36}$/);
        const preserved = sql(
          db,
          `SELECT pg_backend_pid(), status, version
          FROM clinical.content_admissibility_evidence WHERE id='${input.approvalId}';`,
        ).trim();
        const [pid, status, version] = preserved.split('|');
        assert.match(pid, /^\d+$/);
        assert.notEqual(Number(pid), reverted.rollback.pid);
        assert.equal(status, 'active');
        assert.equal(version, '1');
        assert.equal(generation(), before);
        report.offlineRollback = {
          before,
          inside: reverted.rollback,
          readbackPid: Number(pid),
          status,
          version,
        };
      }
      const outcome = runStep(action, owner, offlineEntry, [action], input);
      if (outcome.failed) report.offlineFailure = { action, sqlState: outcome.sqlState };
      assert.equal(outcome.failed, undefined, 'Offline publication fixture failed');
      if (installed) {
        const after = generation();
        assert.equal(after, before + (action === 'admit' ? 2 : 1), action);
        report.generations.push({ action, before, after });
      }
      return outcome;
    },
    read(query) {
      const result = observedSql(db, query);
      assert.equal(result.exit, 0, result.stderr);
      return JSON.parse(result.stdout);
    },
    report,
  });
}

async function runRoster(db, probe) {
  applySealedF011(db, [null, probe]);
  const roster = (receipt.roster = { migrations: [] });
  for (const path of additivePaths) {
    const bytes = readCandidateMigration(root, path);
    const observed = observedSql(db, bytes);
    roster.migrations.push({
      path,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      ...observed,
    });
    assert.equal(observed.exit, 0, path);
  }
  const preflight = 'infra/db/tests/feature-012-roster.sql';
  const bytes = readFileSync(safeSource(root, preflight));
  roster.preflight = {
    path: preflight,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    ...observedSql(db, bytes),
  };
  assert.equal(roster.preflight.exit, 0, 'T014 roster SQL preflight');
  stage = 'T015 synthetic admission and generation seed';
  const deployment = writerFixtureDeployment;
  const epoch = writerFixtureEpoch;
  seedWriterAdmission(db);
  sql(
    db,
    `ALTER ROLE shifaa_api PASSWORD '${coreApiPassword}';
    INSERT INTO clinical.safety_source_generations
      (deployment_id, admission_epoch, producer_key, scope_key, contract_version, generation)
    VALUES ('${deployment}', '${epoch}', 'f012_reviewer_roster', 'deployment', '1', 1);`,
  );
  stage = 'T015 committed roster fixture staging';
  roster.sourceSha256 = stageLinkedCoreApi(
    probe,
    ['tools/feature-012-roster-installed.test.mjs', 'tools/provision-feature-012-roster.mjs'],
    ['packages/test-kit'],
  );
  const target = '/tmp/f012-core-api';
  exec(probe, ['ln', '-s', '/opt/deps/node_modules', target + '/node_modules']);
  stage = 'T015 installed roster cases';
  const runCases = `
    import { spawnSync } from 'node:child_process';
    import { existsSync, readFileSync } from 'node:fs';
    const env = { ...process.env, F012_ROSTER_SYSTEM: process.argv[1] };
    const output = '/tmp/roster-vitest.json';
    const run = spawnSync(process.execPath, [
      '/opt/deps/node_modules/vitest/vitest.mjs', 'run', '--maxWorkers=1',
      '--reporter=json', '--outputFile=' + output, 'tools/feature-012-roster-installed.test.mjs',
    ], { cwd: '/tmp/f012-core-api', env, encoding: 'utf8' });
    const report = existsSync(output) ? JSON.parse(readFileSync(output, 'utf8')) : {};
    console.log(JSON.stringify({ exit: run.status ?? 1, report, stdout: run.stdout, stderr: run.stderr }));
  `;
  const result = JSON.parse(
    exec(probe, ['node', '--input-type=module', '-e', runCases, db.system]),
  );
  roster.caseDiagnostics = result;
  roster.cases = {
    exit: result.exit,
    passed: result.report.numPassedTests ?? 0,
    failed: result.report.numFailedTests ?? 0,
    skipped: (result.report.numPendingTests ?? 0) + (result.report.numTodoTests ?? 0),
    suiteErrors: (result.report.testResults ?? []).filter(
      (suite) => suite.status === 'failed' && suite.assertionResults.length === 0,
    ).length,
    failedCasePositions: (result.report.testResults ?? []).flatMap((suite) =>
      suite.assertionResults.flatMap((test, position) =>
        test.status === 'failed' ? [position + 1] : [],
      ),
    ),
  };
  assert.equal(roster.cases.exit, 0);
  assert.equal(roster.cases.passed, 21, 'T014 authored and supplementary installed cases');
  assert.equal(roster.cases.skipped, 0);
}

function runCoordinator(db, auth, probe, fixtures, foundationCheckpoint, signingKeyId) {
  applySealedF011(db, [auth, probe]);
  const result = (receipt.coordinator = { migrations: [] });
  for (const path of additivePaths) {
    const bytes = readCandidateMigration(root, path);
    const observed = observedSql(db, bytes);
    result.migrations.push({
      path,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      ...observed,
    });
    assert.equal(observed.exit, 0, path);
  }
  seedWriterAdmission(db);
  sql(
    db,
    `ALTER ROLE shifaa_api PASSWORD '${coreApiPassword}';
      INSERT INTO clinical.safety_source_generations
        (deployment_id, admission_epoch, producer_key, scope_key, contract_version, generation)
      VALUES
        ('${writerFixtureDeployment}', '${writerFixtureEpoch}', 'f011_content_status', 'deployment', '1', 1),
        ('${writerFixtureDeployment}', '${writerFixtureEpoch}', 'f012_reviewer_roster', 'deployment', '1', 1);
      CREATE TABLE f012_admission.coordinator_authority (
        person uuid PRIMARY KEY, facility uuid NOT NULL, allowed boolean NOT NULL
      );
      CREATE TABLE f012_admission.coordinator_effects (id uuid PRIMARY KEY, person uuid NOT NULL);
      GRANT USAGE ON SCHEMA f012_admission TO shifaa_api;
      GRANT SELECT ON f012_admission.coordinator_authority TO shifaa_api;
      GRANT INSERT ON f012_admission.coordinator_effects TO shifaa_api;
      SET SESSION AUTHORIZATION shifaa_api;
      ${fixtures
        .slice(0, 2)
        .map(
          ({ subject }) => `SELECT person_id FROM platform.register_identity_onboarding(
        '${subject}', 'coordinator-${subject}', 'en-EG'
      );`,
        )
        .join('\n')}
      RESET SESSION AUTHORIZATION;`,
  );
  if (foundationCheckpoint) {
    stage = 'T021 current authenticated Core API writer on the full foundation';
    coreApiWriter(db, probe, fixtures[2], signingKeyId, {
      deploymentId: writerFixtureDeployment,
      admissionEpoch: writerFixtureEpoch,
    });
    stage = 'T021 installed coordinator composition and retry matrix';
  }
  const entry = 'services/api/test/feature-012-coordinator.installed.test.ts';
  result.sourceArchiveSha256 = stageLinkedCoreApi(probe, [entry]);
  const target = '/tmp/f012-core-api';
  exec(probe, ['ln', '-s', '/opt/deps/node_modules', target + '/node_modules']);
  const launch = `
    import { spawnSync } from 'node:child_process';
    import { existsSync, readFileSync } from 'node:fs';
    const [system, entry, checkpoint] = process.argv.slice(1);
    const output = '/tmp/coordinator-vitest.json';
    const run = spawnSync(process.execPath, [
      '/opt/deps/node_modules/vitest/vitest.mjs', 'run', '--maxWorkers=1',
      '--reporter=default', '--reporter=json', '--outputFile=' + output, entry,
    ], {
      cwd: '/tmp/f012-core-api',
      env: { ...process.env, F012_COORDINATOR_SYSTEM: system, F012_RUN_FOUNDATION_CHECKPOINT: checkpoint },
      encoding: 'utf8',
      timeout: 90000,
    });
    const report = existsSync(output) ? JSON.parse(readFileSync(output, 'utf8')) : {};
    console.log(JSON.stringify({ exit: run.status ?? 1, report, stdout: run.stdout, stderr: run.stderr }));
  `;
  const observed = JSON.parse(
    exec(probe, [
      'node',
      '--input-type=module',
      '-e',
      launch,
      db.system,
      entry,
      foundationCheckpoint ? '1' : '0',
    ]),
  );
  result.diagnostics = observed;
  result.cases = {
    passed: observed.report.numPassedTests ?? 0,
    failed: observed.report.numFailedTests ?? 0,
    skipped: (observed.report.numPendingTests ?? 0) + (observed.report.numTodoTests ?? 0),
  };
  assert.equal(observed.exit, 0, 'Installed T017 suite failed');
  assert.equal(result.cases.passed, foundationCheckpoint ? 20 : 16, 'Installed coordinator cases');
  assert.equal(result.cases.skipped, 0);
}

async function runPrescribingRoutes(
  db,
  auth,
  probe,
  fixtures,
  draftCases,
  gateway,
  reviewerCurrentness = false,
  reviewerRouteCases = false,
) {
  applySealedF011(db, [auth, probe, gateway]);
  const result = (receipt.prescribingRoutes = { inputs: [], migrations: [] });
  preparePredecessorActors(db, result, fixtures, [2, 3, 5, 6]);
  for (const path of additivePaths) {
    const bytes = readCandidateMigration(root, path);
    const observation = observedSql(db, bytes);
    result.migrations.push({
      path,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      ...observation,
    });
    assert.equal(observation.exit, 0, path);
  }
  seedWriterAdmission(db);
  sql(
    db,
    `
    INSERT INTO clinical.safety_source_generations
      (deployment_id, admission_epoch, producer_key, scope_key, contract_version, generation)
    VALUES
      ('${writerFixtureDeployment}', '${writerFixtureEpoch}', 'f011_content_status', 'deployment', '1', 1),
      ('${writerFixtureDeployment}', '${writerFixtureEpoch}', 'f011_allergy', 'f0110000-0000-4000-8100-000000000001', '1', 1),
      ('${writerFixtureDeployment}', '${writerFixtureEpoch}', 'f012_prescribed_statements', 'f0110000-0000-4000-8000-000000000001', '1', 1);
  `,
  );
  if (reviewerCurrentness) {
    runReviewerCurrentness(db, probe, fixtures, result, reviewerCurrentness);
    return;
  }
  if (reviewerRouteCases) {
    runReviewerCurrentness(db, probe, fixtures, result, 'N', true);
    return;
  }
  const entry = gateway
    ? 'tools/feature-012-clinic-native-probe.mjs'
    : draftCases
      ? 'services/api/test/feature-012-drafts.integration.test.ts'
      : 'tools/feature-012-prescribing-probe.mjs';
  const spec = 'specs/012-prescription-safety-governed-overrides/';
  result.sourceSha256 = stageLinkedCoreApi(probe, [
    entry,
    spec + 'readiness/engineering-fixtures.candidate.json',
    ...(draftCases
      ? [
          'services/api/test/support/feature-012-draft-scenario.ts',
          'packages/test-kit/src/feature-012.ts',
          spec + 'test-preparation/us1.json',
          spec + 'evidence/implementation/t003-candidate/manifest.json',
          spec + 'evidence/implementation/t003-candidate/vectors.json',
        ]
      : []),
  ]);
  const actor = fixtures[0].subject;
  assert.match(actor, /^[a-f0-9-]{36}$/);
  const instance = sql(db, "SELECT instance_id FROM auth.users WHERE id='" + actor + "';").trim();
  assert.match(instance, /^[a-f0-9-]{36}$/);
  if (gateway) {
    stage = 'US1 real Clinic browser through Core API and disposable native Auth';
    const { runClinicNativeBrowser } = await import('./feature-012-clinic-native-browser.mjs');
    const args = [
      ...settings.prefix,
      'exec',
      '-i',
      probe.id,
      'node',
      '--import',
      '/opt/deps/services/api/node_modules/tsx/dist/loader.mjs',
      '/tmp/f012-core-api/' + entry,
      instance,
    ];
    result.browserProgress = { cases: [] };
    const originalHistory = () =>
      sql(
        db,
        `
      SELECT encode(sha256(convert_to(jsonb_build_object(
        'revision', to_jsonb(r),
        'items', (SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id)
          FROM clinical.prescription_items i WHERE i.prescription_revision_id=r.id),
        'checks', (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id)
          FROM clinical.prescription_safety_checks c WHERE c.prescription_revision_id=r.id),
        'snapshots', (SELECT jsonb_agg(to_jsonb(s) ORDER BY s.id)
          FROM clinical.f012_evidence_snapshots s WHERE s.prescription_revision_id=r.id)
      )::text, 'UTF8')), 'hex')
      FROM clinical.prescription_revisions r WHERE r.prescription_version=1;
    `,
      ).trim();
    let historyBeforeCorrection;
    result.browser = await runClinicNativeBrowser({
      root,
      evidence: result.browserProgress,
      preserveRevision: () => {
        historyBeforeCorrection = originalHistory();
        assert.match(historyBeforeCorrection, /^[a-f0-9]{64}$/);
      },
      startApi: () => {
        assert.equal(checkContainer(probe).State.Running, true);
        return spawn(hostExecutable('docker', settings.options.env), args, {
          ...settings.options,
          stdio: ['pipe', 'pipe', 'ignore'],
        });
      },
      stopAuth: () => {
        assert.equal(checkContainer(auth).State.Running, true);
        docker(['stop', auth.id]);
      },
      expireSession: (session) => {
        assert.match(session, /^[a-f0-9-]{36}$/);
        const changed = sql(
          db,
          "UPDATE auth.sessions SET not_after=clock_timestamp() WHERE id='" +
            session +
            "' AND user_id='" +
            actor +
            "' RETURNING 'expired';",
        );
        assert.match(changed, /^expired\nUPDATE 1/);
      },
    });
    receipt.commands.push({ args, exit: result.browser.apiExit });
    assert.equal(result.browser.calls.filter(({ proof }) => proof?.totp).length, 4);
    assert.equal(result.browser.calls.filter(({ status }) => status === 201).length, 1);
    assert.equal(result.browser.calls.find(({ url }) => url === '/v1/auth/logout')?.status, 200);
    assert.equal(result.browser.calls.at(-1)?.status, 503);
    assert.equal(
      result.browser.calls.filter(({ name }) => name === 'correction-committed').length,
      1,
    );
    assert.equal(
      result.browser.calls.filter(({ name }) => name === 'original-correction-replayed').length,
      1,
    );
    assert.equal(originalHistory(), historyBeforeCorrection);
    const effects = JSON.parse(
      sql(
        db,
        `
        SELECT jsonb_build_object(
          'prescriptions', (SELECT count(*) FROM clinical.prescriptions),
          'version', p.version,
          'substitutionAllowed', p.substitution_allowed,
          'unsigned', p.status='draft' AND p.signed_revision_id IS NULL,
          'revisions', (SELECT count(*) FROM clinical.prescription_revisions),
          'checks', (SELECT count(*) FROM clinical.prescription_safety_checks),
          'snapshots', (SELECT count(*) FROM clinical.f012_evidence_snapshots),
          'completedReceipts', (SELECT count(*) FROM platform.idempotency_records
            WHERE resource_type='f012-canonical-receipt' AND state='completed'),
          'atomicEffects', (SELECT jsonb_agg(jsonb_build_array(o.action, r.prescription_version)
            ORDER BY r.prescription_version, o.action)
            FROM clinical.f012_unsigned_commit_obligations o
            JOIN clinical.prescription_safety_checks c ON c.id=o.check_id
            JOIN clinical.prescription_revisions r ON r.id=c.prescription_revision_id
            JOIN audit.events a ON a.id=o.audit_event_id AND a.occurred_at=o.audit_at
              AND a.resource_id=p.id AND a.resource_version=r.prescription_version
              AND a.outcome='success'
            JOIN platform.outbox_events b ON b.id=o.outbox_event_id AND b.payload='{}'::jsonb
            JOIN platform.idempotency_records i ON i.id=o.receipt_record_id AND i.resource_id=p.id
              AND i.state='completed'
            WHERE o.prescription_id=p.id)
        ) FROM clinical.prescriptions p;
      `,
      ),
    );
    assert.deepEqual(effects, {
      prescriptions: 1,
      version: 2,
      substitutionAllowed: true,
      unsigned: true,
      revisions: 2,
      checks: 4,
      snapshots: 4,
      completedReceipts: 4,
      atomicEffects: [
        ['createPrescription', 1],
        ['runPrescriptionSafety', 1],
        ['runPrescriptionSafety', 2],
        ['updatePrescription', 2],
      ],
    });
    result.effects = { ...effects, originalHistoryPreserved: true };
    return;
  }
  if (draftCases) {
    runPrescribingDraftCases(db, probe, result, instance, entry);
    return;
  }
  result.probe = JSON.parse(
    exec(probe, [
      'node',
      '--import',
      '/opt/deps/services/api/node_modules/tsx/dist/loader.mjs',
      '/tmp/f012-core-api/' + entry,
      instance,
    ]),
  );
  assert.equal(result.probe.failure, undefined, 'The generated route probe failed');
  assert.deepEqual(
    result.probe.calls.map(({ status }) => status),
    [201, 200, 200, 201, 409, 409, 403, 403, 400, 503],
  );
  assert.deepEqual(
    result.probe.calls.slice(0, 4).map(({ version }) => version),
    [1, 2, 2, 1],
  );
  const { prescription } = result.probe;
  assert.match(prescription, /^[a-f0-9-]{36}$/);
  result.effects = JSON.parse(
    sql(
      db,
      `
    SELECT jsonb_build_object(
      'version', root.version,
      'revisions', (SELECT count(*) FROM clinical.prescription_revisions r WHERE r.prescription_id = root.id),
      'checks', (SELECT count(*) FROM clinical.prescription_safety_checks c WHERE c.prescription_id = root.id),
      'completedReceipts', (SELECT count(*) FROM platform.idempotency_records i
        WHERE i.resource_id = root.id AND i.resource_type = 'f012-canonical-receipt' AND i.state = 'completed'),
      'effects', (SELECT jsonb_agg(jsonb_build_object(
          'action', commitment.action, 'requestId', event.request_id,
          'revision', revision.prescription_version, 'receiptStatus', receipt.response_status,
          'minimalOutbox', outbox.payload = '{}'::jsonb, 'assessment', snapshot.overall_assessment
        ) ORDER BY commitment.action)
        FROM clinical.f012_unsigned_commit_obligations commitment
        JOIN clinical.prescription_safety_checks checked ON checked.id = commitment.check_id
        JOIN clinical.prescription_revisions revision ON revision.id = checked.prescription_revision_id
        JOIN clinical.f012_evidence_snapshots snapshot ON snapshot.id = checked.evidence_snapshot_id
        JOIN audit.events event ON event.id = commitment.audit_event_id AND event.occurred_at = commitment.audit_at
          AND event.resource_id = root.id AND event.resource_version = revision.prescription_version
          AND event.outcome = 'success'
        JOIN platform.outbox_events outbox ON outbox.id = commitment.outbox_event_id
        JOIN platform.idempotency_records receipt ON receipt.id = commitment.receipt_record_id
          AND receipt.resource_id = root.id AND receipt.state = 'completed'
        WHERE commitment.prescription_id = root.id)
    ) FROM clinical.prescriptions root WHERE root.id = '${prescription}'::uuid;
  `,
    ),
  );
  assert.deepEqual(result.effects, {
    version: 2,
    revisions: 2,
    checks: 3,
    completedReceipts: 3,
    effects: [
      ['createPrescription', 0, 1, 201],
      ['runPrescriptionSafety', 2, 2, 200],
      ['updatePrescription', 1, 2, 200],
    ].map(([action, call, revision, receiptStatus]) => ({
      action,
      requestId: result.probe.calls[call].requestId,
      revision,
      receiptStatus,
      minimalOutbox: true,
      assessment: 'not_fully_checked',
    })),
  });
}

const signingModes = new Set([
  '--signing-service',
  '--signing-normal-service',
  '--signing-revoked-reviewer',
]);
const lifecycleRouteMode = '--prescription-lifecycle-routes';
const lifecycleRaceMode = '--prescription-lifecycle-race';
const lifecycleModes = new Set([lifecycleRouteMode, lifecycleRaceMode]);
const twoFacilitySigningMode = '--t037-two-facility-signing';
const twoFacilityApproval = '.tmp/t044-two-facility-approval.json';
const twoFacilitySetup = 'infra/db/tests/feature-012-signing-two-facility-fixture.sql';
const twoFacilityProbe = 'services/api/test/support/feature-012-reviewer-scenario.ts';
const twoFacilityAssertions = 'infra/db/tests/feature-012-signing.sql';
const t037SigningSqlDigest = '83c9239fed08cac4a26f8795c46bf16af6e92bb41b870ae4112c65e72399e05a';

function t037ExecutableAssertions(original) {
  assert.equal(createHash('sha256').update(original).digest('hex'), t037SigningSqlDigest);
  const authored = original.toString('utf8');
  const declarationAnchor = "SELECT pg_temp.t037_require('disposable-signed-fixture-is-admitted',";
  const finalAssertion = [
    "SELECT pg_temp.t037_require('client-cannot-fabricate-signature-directly',",
    "  pg_temp.t037_insert_denied('audit.signature_evidence'::regclass));",
  ].join('\n');
  assert.equal(authored.split(declarationAnchor).length, 2, 'Expected one declaration anchor');
  assert.equal(authored.split(finalAssertion).length, 2, 'Expected one authored client denial');
  // Preserve the SQL artifact and every assertion. For only the last client
  // case, catch an ordinary schema denial during the target lookup as well as
  // the insert denial caught by the existing helper. Neither runs as owner.
  const capture = `CREATE FUNCTION pg_temp.t037_insert_denied(target text) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  RETURN pg_temp.t037_insert_denied(target::regclass);
EXCEPTION WHEN insufficient_privilege THEN
  RETURN true;
END;
$$;

`;
  return Buffer.from(
    authored
      .replace(declarationAnchor, () => capture + declarationAnchor)
      .replace(finalAssertion, finalAssertion.replace('::regclass', '::text')),
  );
}

function requireTwoFacilityApproval() {
  stage = 'T044 exact two-facility fixture admission';
  assert.equal(git(root, ['status', '--porcelain=v1']).toString(), '', 'Clean candidate required');
  assert.ok(
    existsSync(resolve(root, twoFacilityApproval)),
    'Exact T044 two-facility fixture execution approval is required',
  );
  const bytes = readFileSync(safeSource(root, twoFacilityApproval));
  const approval = JSON.parse(bytes.toString());
  assert.equal(approval.decision, 'T044_TWO_FACILITY_EXECUTION_APPROVED');
  assert.equal(approval.scope, 'disposable-synthetic-only');
  assert.match(approval.decisionRef, /^\S{1,220}$/);
  assert.equal(approval.commit, receipt.base);
  const artifacts = Object.fromEntries(
    [
      twoFacilitySetup,
      twoFacilityProbe,
      twoFacilityAssertions,
      'tools/verify-feature-012-harness.mjs',
    ].map((path) => [
      path,
      createHash('sha256')
        .update(readFileSync(safeSource(root, path)))
        .digest('hex'),
    ]),
  );
  assert.equal(
    artifacts[twoFacilityAssertions],
    t037SigningSqlDigest,
    'Do not change the T037 assertions',
  );
  assert.deepEqual(
    approval.artifacts,
    artifacts,
    'Execution approval must bind every exact fixture byte',
  );
  const assertions = t037ExecutableAssertions(
    readFileSync(safeSource(root, twoFacilityAssertions)),
  );
  receipt.twoFacilityApproval = {
    sha256: createHash('sha256').update(bytes).digest('hex'),
    artifacts,
    executedAssertionSha256: createHash('sha256').update(assertions).digest('hex'),
  };
}

function twoFacilityBindings(db) {
  assert.match(db.system, /^\d+$/);
  return [
    'f_system ' + db.system,
    'f_deployment ' + writerFixtureDeployment,
    'f_epoch ' + writerFixtureEpoch,
  ];
}

const psqlBindings = (bindings) =>
  Buffer.from(bindings.map((entry) => '\\set ' + entry + '\n').join(''));

function checkTwoFacilitySigning(db, fixtures, result) {
  const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
  const sites = result.reviewerCurrentness.map((site) => {
    assert.equal(site.failure, undefined, 'T044 signed-fixture route failed');
    assert.ok(site.signedFixture, 'Missing committed signed fixture');
    return site.signedFixture;
  });
  assert.deepEqual(
    sites.map(({ site }) => site),
    ['first', 'second'],
  );
  const keys = [
    'prescription',
    'revision',
    'request',
    'assignment',
    'decision',
    'facility',
    'encounter',
    'patient',
    'signer',
    'reviewer',
  ];
  for (const site of sites) {
    for (const key of keys) assert.match(site[key], uuid);
    assert.notEqual(site.signer, site.reviewer);
    assert.match(site.evidenceRevision, /^[a-f0-9]{64}$/);
    assert.ok([403, 404].includes(site.foreignReadStatus));
  }
  for (const key of keys) assert.notEqual(sites[0][key], sites[1][key]);
  assert.equal(new Set(sites.flatMap(({ signer, reviewer }) => [signer, reviewer])).size, 4);
  const inputs = (site, index) => {
    const subjects = fixtures.slice(index * 2, index * 2 + 2).map(({ subject }) => subject);
    for (const subject of subjects) assert.match(subject, uuid);
    return [...keys.map((key) => site[key]), ...subjects]
      .map((value) => "'" + value + "'::uuid")
      .concat("decode('" + site.evidenceRevision + "', 'hex')")
      .join(', ');
  };
  // Independent owner readback proves both roots came from actual installed
  // native sign transactions, not a seeded status or replay from another site.
  const provenance = `
    WITH expected(prescription, revision, request, assignment, decision, facility, encounter,
      patient, signer, reviewer, signer_subject, reviewer_subject, evidence_digest) AS
      (VALUES ${sites.map((site, index) => '(' + inputs(site, index) + ')').join(', ')})
    SELECT root.id, statement.id
    FROM expected x
    JOIN clinical.prescriptions root ON (root.id, root.signed_revision_id, root.status,
      root.facility_id, root.encounter_id, root.patient_id, root.prescriber_person_id, root.prescriber_user_id) =
      (x.prescription, x.revision, 'signed', x.facility, x.encounter, x.patient, x.signer, x.signer_subject)
    JOIN clinical.f012_prescription_signatures signature ON
      (signature.prescription_id, signature.signed_revision_id, signature.signer_person_id,
        signature.signer_user_id, signature.deployment_id, signature.admission_epoch) =
      (root.id, x.revision, x.signer, x.signer_subject, '${writerFixtureDeployment}'::uuid, '${writerFixtureEpoch}'::uuid)
    JOIN clinical.f012_signing_commits signed ON
      (signed.signature_id, signed.prescription_id, signed.assignment_id, signed.signed_version, signed.evidence_digest) =
      (signature.id, root.id, x.assignment, root.version, x.evidence_digest)
    JOIN clinical.override_requests request ON
      (request.id, request.prescription_id, request.pathway, request.requester_person_id) =
      (x.request, root.id, 'normal', x.signer)
    JOIN clinical.override_review_lanes lane ON
      (lane.request_id, lane.lane, lane.decision_state, lane.current_assignment_id, lane.decision_id) =
      (request.id, 'pharmacist', 'approved', x.assignment, x.decision)
    JOIN clinical.override_review_assignments held ON
      (held.id, held.lane_id, held.assignee_person_id, held.assignee_user_id) =
      (x.assignment, lane.id, x.reviewer, x.reviewer_subject)
    JOIN clinical.override_review_decisions decision ON
      (decision.id, decision.assignment_id, decision.actor_person_id, decision.actor_user_id, decision.evidence_digest,
        decision.decision) = (x.decision, held.id, x.reviewer, x.reviewer_subject, x.evidence_digest, 'approve')
    JOIN platform.idempotency_records receipt_record ON
      (receipt_record.id, receipt_record.resource_id, receipt_record.state, receipt_record.route_template) =
      (signed.receipt_id, root.id, 'completed', '/v1/prescriptions/{prescriptionId}/sign')
    JOIN clinical.medication_statements statement ON
      (statement.prescription_id, statement.signed_revision_id, statement.source_id, statement.medication_status) =
      (root.id, x.revision, 'F012-sign', 'prescribed')
    JOIN clinical.projection_controls control ON (control.prescription_id, control.signed_revision_id, control.version) =
      (root.id, x.revision, 1)
    WHERE signature.signed_at < signed.eligible_until AND signature.signed_at >= decision.created_at
    ORDER BY root.id;
  `;
  stage = 'T044 independently read both installed normal signing commits';
  const before = observedSql(db, provenance);
  assert.equal(before.exit, 0, 'T044 signed provenance read failed');
  const rows = before.stdout
    .trim()
    .split(/\r?\n/)
    .map((row) => row.split('|'));
  assert.equal(
    rows.length,
    2,
    'Expected exactly one prescribed statement per one-item signed root',
  );
  const committed = new Map(rows);
  assert.equal(
    committed.size,
    2,
    'Expected two actual signed roots with P3 and the current approval',
  );
  for (const site of sites) assert.match(committed.get(site.prescription), uuid);
  const [primary, foreign] = sites;
  const { subject, session } = fixtures[0];
  assert.match(session, uuid);
  const statements = t037ExecutableAssertions(
    readFileSync(safeSource(root, twoFacilityAssertions)),
  );
  const executedAssertionSha256 = createHash('sha256').update(statements).digest('hex');
  assert.equal(executedAssertionSha256, receipt.twoFacilityApproval.executedAssertionSha256);
  stage = 'T037 raw non-owner signing matrix, two authentically signed facilities';
  const observed = observedSql(
    db,
    Buffer.concat([
      psqlBindings([
        ...twoFacilityBindings(db),
        'f_prescription ' + primary.prescription,
        'f_foreign_prescription ' + foreign.prescription,
        'f_facility ' + primary.facility,
        'f_actor ' + primary.signer,
        'f_principal ' + subject,
        'f_session ' + session,
        'f_statement_table clinical.medication_statements',
        'f_control_table clinical.projection_controls',
        'f_statement ' + committed.get(primary.prescription),
      ]),
      statements,
    ]),
  );
  const cases = [...observed.stdout.matchAll(/^T037\|([a-z0-9_-]+)\|pass\r?$/gm)].map(
    (match) => match[1],
  );
  result.twoFacilitySigning = {
    assertionSource: twoFacilityAssertions,
    assertionSha256: t037SigningSqlDigest,
    executedAssertionSha256,
    sites,
    cases,
    ...observed,
  };
  assert.equal(observed.exit, 0, 'T037 SQL matrix failed; inspect the admitted receipt');
  assert.equal(cases.length, 16, 'Every authored T037 SQL assertion must run');
  assert.equal(new Set(cases).size, 16);
  assert.match(observed.stdout, /^T037_COMPLETE\r?$/m);
  assert.equal(
    sql(db, provenance),
    before.stdout,
    'Both committed sign bundles must remain intact',
  );
  result.twoFacilitySigning.preservation = true;
}

function runReviewerCurrentness(db, probe, fixtures, result, mechanismContext, routeCases = false) {
  const signingCases = signingModes.has(process.argv[2]);
  const lifecycleCases = lifecycleModes.has(process.argv[2]);
  const twoFacilitySigning = process.argv[2] === twoFacilitySigningMode;
  const revokedReview = process.argv[2] === '--signing-revoked-reviewer';
  const path = 'infra/db/tests/feature-012-reviewer-source-fixture.sql';
  const bytes = readFileSync(safeSource(root, path));
  const installed = observedSql(db, bytes);
  result.reviewerFixture = {
    path,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    ...installed,
  };
  assert.equal(installed.exit, 0, installed.stderr);
  sql(
    db,
    `
    INSERT INTO clinical.safety_source_generations
      (deployment_id, admission_epoch, producer_key, scope_key, contract_version, generation)
    VALUES ('${writerFixtureDeployment}', '${writerFixtureEpoch}', 'f012_reviewer_roster', 'deployment', '1', 1);
  `,
  );
  if (twoFacilitySigning) {
    stage = 'T044 disposable native two-facility fixture provisioning';
    const setup = readFileSync(safeSource(root, twoFacilitySetup));
    const sha256 = createHash('sha256').update(setup).digest('hex');
    assert.equal(sha256, receipt.twoFacilityApproval.artifacts[twoFacilitySetup]);
    const observed = observedSql(db, Buffer.concat([psqlBindings(twoFacilityBindings(db)), setup]));
    result.twoFacilitySetup = { path: twoFacilitySetup, sha256, ...observed };
    assert.equal(
      observed.exit,
      0,
      'T044 fixture provisioning failed; inspect the admitted receipt',
    );
    assert.match(observed.stdout, /^T044_SYNTHETIC_TWO_FACILITY_SETUP\r?$/m);
    stage = 'T044 two independent installed native normal sign routes';
  }
  const entry = 'services/api/test/support/feature-012-reviewer-scenario.ts';
  const spec = 'specs/012-prescription-safety-governed-overrides/';
  const approval = spec + 'decisions/t003-reusable-nonclinical-acceptance-2026-11-22.md';
  const approvalHash = createHash('sha256')
    .update(readFileSync(safeSource(root, approval)))
    .digest('hex');
  assert.equal(approvalHash, 'bdec8d03db2b93861babc26e968ab425d9f9c820d151bb0d012fdffc562222c5');
  result.sourceSha256 = stageLinkedCoreApi(probe, [
    entry,
    'services/api/test/support/feature-012-review-route-authority.ts',
    'services/api/test/support/feature-012-review-native-fixture.ts',
    ...(routeCases
      ? [
          'services/api/test/feature-012-normal-review.integration.test.ts',
          'services/api/test/support/feature-012-review-routes-scenario.ts',
          'tools/feature-012-harness-probe.cjs',
        ]
      : []),
    ...(twoFacilitySigning ? ['tools/feature-012-harness-probe.cjs'] : []),
    'tools/provision-feature-012-roster.mjs',
    'services/api/test/support/feature-012-draft-scenario.ts',
    'packages/test-kit/src/feature-012.ts',
    spec + 'readiness/engineering-fixtures.candidate.json',
    spec + 'evidence/implementation/t003-candidate/manifest.json',
    spec + 'evidence/implementation/t003-candidate/vectors.json',
  ]);
  const actor = fixtures[0].subject;
  assert.match(actor, /^[a-f0-9-]{36}$/);
  const instance = sql(db, "SELECT instance_id FROM auth.users WHERE id='" + actor + "';").trim();
  assert.match(instance, /^[a-f0-9-]{36}$/);
  const command = [
    'node',
    '--import',
    '/opt/deps/services/api/node_modules/tsx/dist/loader.mjs',
    '--input-type=module',
    '-e',
    "process.chdir('/tmp/f012-core-api'); await import(process.argv[1]);",
    '/tmp/f012-core-api/' + entry,
    db.system,
    instance,
    mechanismContext,
  ];
  const contexts = twoFacilitySigning
    ? ['N', 'N']
    : routeCases
      ? ['W-M', 'W-NA', 'N']
      : [mechanismContext];
  result.reviewerCurrentness = [];
  for (const [index, context] of contexts.entries()) {
    const output = exec(
      probe,
      [
        ...command.slice(0, -1),
        context,
        ...(routeCases ? ['--review-route-cases'] : []),
        ...(signingCases
          ? [revokedReview ? '--signing-revoked-reviewer' : '--signing-service']
          : []),
        ...(lifecycleCases ? [process.argv[2]] : []),
        ...(twoFacilitySigning ? [twoFacilitySigningMode, index === 0 ? 'first' : 'second'] : []),
      ],
      routeCases || lifecycleCases ? { timeoutMs: 660_000 } : undefined,
    )
      .toString()
      .trim()
      .split(/\r?\n/)
      .at(-1);
    const observed = JSON.parse(output);
    result.reviewerCurrentness.push(observed);
  }
  if (twoFacilitySigning) {
    checkTwoFacilitySigning(db, fixtures, result);
    return;
  }
  if (routeCases) {
    result.routeCaseCounts = result.reviewerCurrentness.map(({ routeCases: cases }, index) => ({
      context: contexts[index],
      passed: cases?.passed ?? 0,
      failed: cases?.failed ?? 0,
      skipped: cases?.skipped ?? 0,
      names: cases?.names ?? [],
      routeAuthority: cases?.routeAuthority ?? [],
    }));
    assert.deepEqual(
      result.routeCaseCounts.map(({ passed, failed, skipped }) => ({ passed, failed, skipped })),
      [
        { passed: 3, failed: 0, skipped: 0 },
        { passed: 3, failed: 0, skipped: 0 },
        { passed: 24, failed: 0, skipped: 0 },
      ],
      'All 30 installed review and sign-denial cases must execute in their admitted context',
    );
    return;
  }
  result.reviewerCurrentness = result.reviewerCurrentness[0];
  assert.equal(
    result.reviewerCurrentness.failure,
    undefined,
    signingCases ? 'Installed T039 signing probe failed' : 'Installed T034 reviewer probe failed',
  );
  if (signingCases) {
    result.signingCases = result.reviewerCurrentness.signingCases;
    assert.equal(
      result.signingCases?.length,
      revokedReview ? 2 : mechanismContext === 'W-NA' ? 10 : 9,
      'Every installed T039 observation',
    );
    assert.equal(new Set(result.signingCases).size, result.signingCases.length);
    return;
  }
  if (lifecycleCases) {
    const cases = result.reviewerCurrentness.prescriptionLifecycleRoutes;
    assert.ok(Array.isArray(cases), 'Missing installed T040 observations');
    assert.equal(
      cases.length,
      process.argv[2] === lifecycleRaceMode ? 1 : 17,
      'Expected every installed prescription lifecycle observation',
    );
    assert.equal(new Set(cases).size, cases.length, 'Duplicate installed T040 observations');
    result.lifecycleCases = cases;
    return;
  }
  assert.equal(
    result.reviewerCurrentness.cases.length,
    mechanismContext === 'N' ? 57 : 14,
    'Every installed reviewer or warning-effect observation',
  );
  assert.equal(
    new Set(result.reviewerCurrentness.cases).size,
    result.reviewerCurrentness.cases.length,
  );
}

function runPrescribingDraftCases(db, probe, result, instance, entry) {
  exec(probe, ['ln', '-s', '/opt/deps/node_modules', '/tmp/f012-core-api/node_modules']);
  const launch = `
    import { spawnSync } from 'node:child_process';
    import { existsSync, readFileSync } from 'node:fs';
    const [system, instance, entry] = process.argv.slice(1);
    const output = '/tmp/prescribing-drafts-vitest.json';
    const run = spawnSync(process.execPath, [
      '/opt/deps/node_modules/vitest/vitest.mjs', 'run', '--maxWorkers=1',
      '--reporter=default', '--reporter=json', '--outputFile=' + output, entry,
    ], {
      cwd: '/tmp/f012-core-api',
      env: { ...process.env, F012_US1_TEST_SYSTEM: system, F012_US1_TEST_AUTH_INSTANCE: instance },
      encoding: 'utf8',
      timeout: 90000,
    });
    const report = existsSync(output) ? JSON.parse(readFileSync(output, 'utf8')) : {};
    console.log(JSON.stringify({ exit: run.status ?? 1, report, stdout: run.stdout, stderr: run.stderr }));
  `;
  const observed = JSON.parse(
    exec(probe, ['node', '--input-type=module', '-e', launch, db.system, instance, entry]),
  );
  result.diagnostics = observed;
  result.cases = {
    passed: observed.report.numPassedTests ?? 0,
    failed: observed.report.numFailedTests ?? 0,
    skipped: (observed.report.numPendingTests ?? 0) + (observed.report.numTodoTests ?? 0),
  };
  assert.equal(observed.exit, 0, 'Installed T022 draft route suite failed');
  assert.deepEqual(result.cases, { passed: 29, failed: 0, skipped: 0 });
}

function runIsolatedSchemaTail(db, phase, input, { task, proof, baseline, bindings, parse }) {
  assert.equal(db.network, 'none');
  assert.match(db.system, /^\d{19}$/);
  const namespace = randomUUID();
  const result = (receipt[proof] = { phase, migrations: [], observations: {} });
  stage = `${task} sealed F011 baseline`;
  applySealedF011(db);
  function install({ path, bytes, sha256 }) {
    stage = `${task} installing ${path}`;
    assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256);
    const observed = observedSql(db, bytes);
    result.migrations.push({ path, sha256, ...observed });
    assert.equal(observed.exit, 0, `${task} migration failed; inspect the private receipt`);
  }
  function observe(observationPhase, predecessorSha256) {
    stage = `${task} ${observationPhase} structural schema assertions`;
    const args = [
      'f_system ' + db.system,
      'f_mode ' + observationPhase,
      'f_namespace ' + namespace,
      ...bindings,
    ];
    if (observationPhase === 'upgrade') {
      assert.match(predecessorSha256, /^[a-f0-9]{64}$/);
      args.push('f_predecessor_digest ' + predecessorSha256);
    }
    const observed = observedSql(db, Buffer.concat([psqlBindings(args), input.assertions]));
    const entry = (result.observations[observationPhase] = { ...observed });
    assert.equal(observed.exit, 0, `${task} schema SQL failed; inspect the private receipt`);
    entry.coverage = parse(observed.stdout, observationPhase, predecessorSha256);
    return entry.coverage;
  }
  for (const migration of input.predecessorMigrations) install(migration);
  if (phase === 'upgrade') {
    baseline();
    // Read the committed predecessor in a separate connection and use its
    // exact digest after installing only the new tail migration.
    const seed = observe('seed-upgrade');
    install(input.migration);
    observe('upgrade', seed.predecessorSha256);
  } else {
    install(input.migration);
    baseline();
    observe('fresh');
  }
  stage = `${task} ${phase} assertions complete`;
}

function runT046EmergencySchema(db, phase, input) {
  const { caseId, manifestSha256, fixtureSha256, virtualStartSeconds } = input.fixture;
  runIsolatedSchemaTail(db, phase, input, {
    task: 'T046',
    proof: 'emergencySchema',
    baseline: () => seedWriterAdmission(db),
    bindings: [
      'f_manifest_digest ' + manifestSha256,
      'f_case_id ' + caseId,
      'f_fixture_digest ' + fixtureSha256,
      'f_virtual_start ' + virtualStartSeconds,
    ],
    parse: parseT046EmergencyObservations,
  });
}

function t055FixtureDigests(input) {
  return Object.fromEntries(
    Object.entries(input.structuralFixtures).map(([task, { sha256 }]) => [task, sha256]),
  );
}

function runT055ProjectionSchema(db, phase, input) {
  const { T023, T038, T040 } = input.structuralFixtures;
  runIsolatedSchemaTail(db, phase, input, {
    task: 'T055',
    proof: 'projectionSchema',
    baseline: () => {
      // These are the existing isolated structural fixtures. A T038 schema
      // signature is not a T039/native signing commit or a release.
      stage = 'T055 committed T023 structural predecessor';
      seedWriterAdmission(db);
      receipt.t055PrescribingBaseline = { path: T023.path };
      runSchemaReadbackAssertions(db, 'T023', receipt.t055PrescribingBaseline, T023.bytes);
      stage = 'T055 committed T038 signed no-release structural predecessor';
      runSigningSchema(db, T038.bytes);
      stage = 'T055 T040 structural lifecycle regressions';
      runPrescriptionLifecycleSchema(db, T040.bytes);
    },
    bindings: [],
    parse: parseT055ProjectionObservations,
  });
}

function isolatedSchemaPrivatePath(task) {
  const path = resolve(root, '.tmp');
  const entry = lstatSync(path);
  assert.ok(entry.isDirectory() && !entry.isSymbolicLink(), 'Linked private receipt directory');
  assert.equal(realpathSync(path), resolve(realpathSync(root), '.tmp'));
  const filename = {
    T046: `f012-t046-emergency-schema-${run}.json`,
    T055: `f012-t055-projections-schema-${run}.json`,
  }[task];
  assert.ok(filename, 'Unknown isolated schema receipt');
  return resolve(path, filename);
}

function t046SchemaSummary(phase, privateReceiptSha256) {
  const proof = receipt.emergencySchema;
  const coverage = proof?.observations[phase]?.coverage;
  const seed = proof?.observations['seed-upgrade']?.coverage;
  return {
    record: 'F012-T046-ISOLATED-SCHEMA-RUN/1',
    run,
    testedHead: receipt.base,
    phase,
    status: receipt.status,
    stage: receipt.stage ?? stage,
    resourcesPreserved: receipt.preservation?.matches,
    sealedF011Migrations: receipt.predecessor?.migrations.filter(({ exit }) => exit === 0).length,
    additiveMigrations: proof?.migrations.filter(({ exit }) => exit === 0).length,
    migrationSha256: t046Inputs?.migration.sha256,
    assertionsSha256: t046Inputs?.assertionsSha256,
    admissionSha256: t046Inputs?.approvalSha256,
    manifestSha256: t046Inputs?.fixture.manifestSha256,
    fixtureSha256: t046Inputs?.fixture.fixtureSha256,
    vectorSha256: t046Inputs?.fixture.vectorSha256,
    fixtureEntriesVerified: t046Inputs?.fixture.verifiedEntries,
    assertions: coverage,
    ...(seed && {
      predecessorSeedAssertions: seed.passed,
      predecessorReadbackPreserved: proof.observations.upgrade?.coverage !== undefined,
    }),
    privateReceiptSha256,
  };
}

function t055SchemaSummary(phase, privateReceiptSha256) {
  const proof = receipt.projectionSchema;
  const coverage = proof?.observations[phase]?.coverage;
  const seed = proof?.observations['seed-upgrade']?.coverage;
  return {
    record: 'F012-T055-ISOLATED-SCHEMA-RUN/1',
    scope: 'synthetic-structural-no-native-signing',
    run,
    testedHead: receipt.base,
    phase,
    status: receipt.status,
    stage: receipt.stage ?? stage,
    resourcesPreserved: receipt.preservation?.matches,
    sealedF011Migrations: receipt.predecessor?.migrations.filter(({ exit }) => exit === 0).length,
    additiveMigrations: proof?.migrations.filter(({ exit }) => exit === 0).length,
    migrationSha256: t055Inputs?.migration.sha256,
    assertionsSha256: t055Inputs?.assertionsSha256,
    admissionSha256: t055Inputs?.approvalSha256,
    structuralFixtureHashes: t055Inputs && t055FixtureDigests(t055Inputs),
    structuralBaselineAssertions: {
      T023: receipt.t055PrescribingBaseline?.cases?.filter(({ result }) => result === 'pass')
        .length,
      T038: receipt.signingSchema?.cases.filter(({ result }) => result === 'pass').length,
      T040: receipt.prescriptionLifecycleSchema?.cases.filter(({ result }) => result === 'pass')
        .length,
    },
    ...(coverage && {
      assertions: { passed: coverage.passed, failed: coverage.failed, skipped: coverage.skipped },
      signedPredecessorSha256: coverage.predecessorSha256,
    }),
    ...(seed && {
      predecessorSeedAssertions: seed.passed,
      predecessorSeedSha256: seed.predecessorSha256,
      predecessorReadbackPreserved:
        proof.observations.upgrade?.coverage?.predecessorSha256 === seed.predecessorSha256,
    }),
    privateReceiptSha256,
  };
}

async function runPrescribingSchema(db, upgrade, review = false, admittedPeers) {
  applySealedF011(db, admittedPeers);
  const { beforeAssertions, afterAssertions } = schemaMigrationPlan(upgrade, review);
  const proof = review ? 'reviewSchema' : 'prescribingSchema';
  const result = (receipt[proof] = { upgrade, migrations: [] });
  function applyMigration(path) {
    const bytes = readCandidateMigration(root, path);
    const observed = observedSql(db, bytes);
    result.migrations.push({
      path,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      ...observed,
    });
    assert.equal(observed.exit, 0, path);
  }
  for (const path of beforeAssertions) applyMigration(path);
  seedWriterAdmission(db);
  const path = `infra/db/tests/feature-012-${review ? 'review' : 'prescribing'}-schema.sql`;
  runSchemaReadbackAssertions(
    db,
    review ? 'T032' : 'T023',
    result,
    readFileSync(safeSource(root, path)),
  );
  if (review) {
    await runReviewClaimRace(db, result);
    runReviewerAuthorizationBoundary(db);
  } else {
    // Upgrade installs signing on top of the committed T023 fixture. A
    // fresh run installs every migration before provisioning any fixture.
    for (const path of afterAssertions) applyMigration(path);
    runSigningSchema(db);
    runPrescriptionLifecycleSchema(db);
  }
}

function runSchemaReadbackAssertions(db, task, result, bytes) {
  assert.ok(task === 'T023' || task === 'T032');
  result.assertions = observedSql(db, bytes);
  result.assertions.sha256 = createHash('sha256').update(bytes).digest('hex');
  const observation = new RegExp(`^${task}[|]([a-z0-9_-]+)[|](pass|fail)\\r?$`, 'gm');
  const cases = [...result.assertions.stdout.matchAll(observation)].map((match) => ({
    name: match[1],
    result: match[2],
  }));
  result.cases = cases;
  assert.equal(result.assertions.exit, 0, result.assertions.stderr);
  assert.ok(
    result.assertions.stdout.split(/\r?\n/).includes(task + '_COMPLETE'),
    `Incomplete ${task} transcript`,
  );
  assert.equal(
    cases.length,
    task === 'T032' ? 53 : 48,
    `Expected every contracted ${task} observation`,
  );
  assert.equal(
    new Set(cases.map(({ name }) => name)).size,
    cases.length,
    `Duplicate ${task} observation`,
  );
  const failed = cases.filter(({ result }) => result === 'fail');
  assert.deepEqual(failed, [], `${task} schema assertions failed`);
}

function runSigningSchema(db, admittedBytes) {
  const path = 'infra/db/tests/feature-012-signing-schema.sql';
  const bytes = admittedBytes ?? readFileSync(safeSource(root, path));
  assert.match(db.system, /^\d+$/);
  const observed = observedSql(
    db,
    Buffer.concat([Buffer.from(`\\set f_system ${db.system}\n`), bytes]),
  );
  const cases = [...observed.stdout.matchAll(/^T038\|([a-z0-9_-]+)\|(pass)\r?$/gm)].map(
    ([, name, result]) => ({ name, result }),
  );
  receipt.signingSchema = {
    path,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    ...observed,
    cases,
  };
  assert.equal(observed.exit, 0, observed.stderr);
  assert.ok(observed.stdout.split(/\r?\n/).includes('T038_COMPLETE'));
  assert.equal(cases.length, 24, 'Expected every T038 signing schema observation');
  assert.equal(new Set(cases.map(({ name }) => name)).size, cases.length);
}

function runPrescriptionLifecycleSchema(db, admittedBytes) {
  const path = 'infra/db/tests/feature-012-prescription-lifecycle-schema.sql';
  const bytes = admittedBytes ?? readFileSync(safeSource(root, path));
  const observed = observedSql(db, bytes);
  const cases = [...observed.stdout.matchAll(/^T040\|([a-z0-9_-]+)\|(pass|fail)\r?$/gm)].map(
    ([, name, result]) => ({ name, result }),
  );
  receipt.prescriptionLifecycleSchema = {
    path,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    ...observed,
    cases,
  };
  assert.equal(observed.exit, 0, observed.stderr);
  assert.ok(observed.stdout.split(/\r?\n/).includes('T040_SCHEMA_COMPLETE'));
  assert.equal(cases.length, 6, 'Expected every T040 schema observation');
  assert.equal(new Set(cases.map(({ name }) => name)).size, cases.length);
  assert.deepEqual(
    cases.filter(({ result }) => result !== 'pass'),
    [],
  );
}

function runReviewerAuthorizationBoundary(db) {
  const path = 'infra/db/tests/feature-012-reviewer-authorization.sql';
  const bytes = readFileSync(safeSource(root, path));
  const observed = observedSql(db, bytes);
  const cases = [...observed.stdout.matchAll(/^T034\|([a-z0-9_-]+)\|(pass|fail)\r?$/gm)].map(
    ([, name, result]) => ({ name, result }),
  );
  receipt.reviewerAuthorizationBoundary = {
    path,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    ...observed,
    cases,
  };
  assert.equal(observed.exit, 0, observed.stderr);
  assert.ok(observed.stdout.split(/\r?\n/).includes('T034_BOUNDARY_COMPLETE'));
  assert.equal(cases.length, 23, 'Expected every T034 boundary observation');
  assert.equal(new Set(cases.map(({ name }) => name)).size, cases.length);
  assert.deepEqual(
    cases.filter(({ result }) => result !== 'pass'),
    [],
  );
}

async function runReviewerAuthorityNative(db, auth, probe, fixtures) {
  await runPrescribingSchema(db, false, true, [auth, probe]);
  const path = 'infra/db/tests/feature-012-reviewer-native.sql';
  const bytes = readFileSync(safeSource(root, path));
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  const inputs = fixtures.slice(0, 2).flatMap((fixture, index) => {
    const instance = sql(
      db,
      `SELECT instance_id FROM auth.users WHERE id = '${fixture.subject}';`,
    ).trim();
    assert.match(instance, uuid);
    assert.ok(Number.isSafeInteger(fixture.jwtExpiresAt));
    assert.ok(Number.isSafeInteger(fixture.totpAt));
    return Object.entries({ ...fixture, instance }).map(
      ([key, value]) => `\\set native${index}_${key} '${value}'\n`,
    );
  });
  const observed = observedSql(db, Buffer.concat([Buffer.from(inputs.join('')), bytes]));
  const cases = [...observed.stdout.matchAll(/^T034_NATIVE\|([a-z0-9_-]+)\|(pass|fail)\r?$/gm)].map(
    ([, name, result]) => ({ name, result }),
  );
  const terminalReadback = [
    ...observed.stdout.matchAll(/^T035_TERMINAL\|([a-z0-9_-]+)\|(pass|fail)\r?$/gm),
  ].map(([, name, result]) => ({ name, result }));
  receipt.reviewerAuthorityNative = {
    path,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    ...observed,
    cases,
    terminalReadback,
  };
  assert.equal(observed.exit, 0, observed.stderr);
  assert.ok(observed.stdout.split(/\r?\n/).includes('T034_NATIVE_COMPLETE'));
  assert.equal(cases.length, 15, 'Expected every T034 native fixture observation');
  assert.equal(new Set(cases.map(({ name }) => name)).size, cases.length);
  assert.deepEqual(
    cases.filter(({ result }) => result !== 'pass'),
    [],
  );
  assert.equal(terminalReadback.length, 7, 'Expected every T035 terminal readback observation');
  assert.equal(new Set(terminalReadback.map(({ name }) => name)).size, terminalReadback.length);
  assert.deepEqual(
    terminalReadback.filter(({ result }) => result !== 'pass'),
    [],
  );
}

async function runReviewClaimRace(db, proof) {
  const uuid = '([a-f0-9-]{36})';
  const fixture = new RegExp('^T032_RACE\\|' + Array(5).fill(uuid).join('\\|') + '\\r?$', 'm');
  const ids = proof.assertions.stdout.match(fixture);
  assert.ok(ids, 'Missing isolated T032 claim fixture');
  const [, request, lane, person, account, designation] = ids;
  const args = observeSqlCommand(db);
  const holder = spawn(hostExecutable('docker', settings.options.env), args, {
    ...settings.options,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const closed = once(holder, 'close');
  let stdout = '';
  let stderr = '';
  holder.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
  const ready = new Promise((resolve) => {
    holder.stdout.setEncoding('utf8').on('data', (chunk) => {
      stdout += chunk;
      if (stdout.includes('REVIEW_CLAIM_HELD')) resolve();
    });
  });
  const cas = `
    UPDATE clinical.override_requests SET version=2, updated_at=clock_timestamp()
    WHERE id='${request}' AND version=1 AND state='live' RETURNING id`;
  try {
    holder.stdin.write(String.raw`
      BEGIN;
      SET LOCAL idle_in_transaction_session_timeout = '15s';
      SELECT 'holder_pid', pg_backend_pid();
      ${cas};
      INSERT INTO clinical.override_review_assignments (
        lane_id,assignee_person_id,assignee_user_id,designation_id,designation_version,
        roster_revision,claimed_at,expires_at)
      VALUES ('${lane}','${person}','${account}','${designation}',1,1,
              statement_timestamp(),statement_timestamp()+interval '5 minutes')
      RETURNING id AS assignment \gset
      UPDATE clinical.override_review_lanes
      SET current_assignment_id=:'assignment', assignment_version=2
      WHERE id='${lane}' AND assignment_version=1;
      \echo REVIEW_CLAIM_HELD
    `);
    assert.equal(await Promise.race([ready, closed]), undefined, stderr);
    const contender = observedSql(
      db,
      String.raw`
      \set VERBOSITY verbose
      BEGIN;
      SET LOCAL lock_timeout = '350ms';
      SELECT 'contender_pid', pg_backend_pid();
      ${cas};
      COMMIT;`,
    );
    const holderPid = stdout.match(/^holder_pid\|(\d+)\r?$/m)?.[1];
    const contenderPid = contender.stdout.match(/^contender_pid\|(\d+)\r?$/m)?.[1];
    assert.ok(holderPid && contenderPid && holderPid !== contenderPid);
    assert.equal(contender.exit, 3);
    assert.match(contender.stderr, /\b55P03\b/);
    holder.stdin.end('COMMIT;\n');
    const [holderExit] = await closed;
    receipt.commands.push({ args, exit: holderExit });
    assert.equal(holderExit, 0, stderr);
    const stale = observedSql(
      db,
      `WITH changed AS (${cas}) SELECT 'claim_writes',count(*) FROM changed;`,
    );
    assert.equal(stale.exit, 0, stale.stderr);
    assert.match(stale.stdout, /^claim_writes\|0\r?$/m);
    const final = observedSql(
      db,
      `
      SELECT 'one_holder', count(*)=1 AND bool_and(
        assignment.released_at IS NULL AND assignment.invalidated_at IS NULL
        AND assignment.id=lane.current_assignment_id AND lane.assignment_version=2 AND request.version=2
      )
      FROM clinical.override_review_assignments assignment
      JOIN clinical.override_review_lanes lane ON lane.id=assignment.lane_id
      JOIN clinical.override_requests request ON request.id=lane.request_id
      WHERE lane.id='${lane}';`,
    );
    assert.equal(final.exit, 0, final.stderr);
    assert.match(final.stdout, /^one_holder\|t\r?$/m);
    proof.race = { holderPid, contenderPid, holderExit, contender, stale, final };
  } finally {
    if (!holder.stdin.destroyed && !holder.stdin.writableEnded) holder.stdin.end('ROLLBACK;\n');
    await closed;
  }
}

function runFoundationRls(db) {
  stage = 'T020 foundation RLS against installed non-owner roles';
  const path = 'infra/db/tests/feature-012-foundation-rls.sql';
  const bytes = readFileSync(safeSource(root, path));
  const result = observedSql(db, bytes);
  const cases = [...result.stdout.matchAll(/^T020[|]([a-z0-9_-]+)[|](pass|fail)\r?$/gm)].map(
    (match) => ({ name: match[1], result: match[2] }),
  );
  receipt.foundationRls = {
    path,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    ...result,
    cases,
  };
  assert.equal(result.exit, 0, 'Foundation RLS SQL did not complete');
  assert.ok(result.stdout.split(/\r?\n/).includes('T020_COMPLETE'), 'Incomplete RLS transcript');
  assert.equal(cases.length, 55, 'Expected every contracted T020 observation');
  assert.equal(cases.length, new Set(cases.map(({ name }) => name)).size, 'Duplicate case IDs');
  const failed = cases.filter((observed) => observed.result === 'fail');
  assert.equal(
    failed.length,
    0,
    'Foundation RLS denials failed: ' + failed.map(({ name }) => name).join(', '),
  );
}

async function admit() {
  const argumentsList = process.argv.slice(2);
  const nativeBaseline =
    argumentsList.length === 1 && argumentsList[0] === '--native-authority-baseline';
  const nativeRefresh = argumentsList.length === 1 && argumentsList[0] === '--native-refresh';
  const nativeDeadlines = argumentsList.length === 1 && argumentsList[0] === '--native-deadlines';
  const nativeLogoutFirst =
    argumentsList.length === 1 && argumentsList[0] === '--native-logout-first';
  const nativeRetainedGuard =
    argumentsList.length === 1 && argumentsList[0] === '--native-retained-guard';
  const nativeMutation =
    argumentsList.length === 1 &&
    new Map([
      ['--native-ban', 'ban'],
      ['--native-downgrade', 'downgrade'],
      ['--native-recovery', 'recovery'],
    ]).get(argumentsList[0]);
  const atomicity = argumentsList.length === 1 && argumentsList[0] === '--atomicity';
  const onlyArgument = argumentsList.length === 1 ? argumentsList[0] : undefined;
  const roster = onlyArgument === '--roster';
  const prescribingDraftCases = onlyArgument === '--prescribing-draft-cases';
  const reviewerCurrentness = new Map([
    ['--reviewer-currentness', 'N'],
    ['--review-warning-monitoring', 'W-M'],
    ['--review-warning-no-monitoring', 'W-NA'],
    ['--signing-service', 'W-NA'],
    ['--signing-normal-service', 'N'],
    ['--signing-revoked-reviewer', 'N'],
    [twoFacilitySigningMode, 'N'],
    [lifecycleRouteMode, 'N'],
    [lifecycleRaceMode, 'W-NA'],
  ]).get(onlyArgument);
  const reviewerRouteCases = onlyArgument === '--review-route-cases';
  const clinicNative = onlyArgument === '--clinic-native-auth';
  const prescribingRoutes =
    clinicNative ||
    prescribingDraftCases ||
    reviewerCurrentness ||
    reviewerRouteCases ||
    onlyArgument === '--prescribing-routes';
  const prescribingSchema =
    onlyArgument === '--prescribing-schema' || onlyArgument === '--prescribing-schema-upgrade';
  const reviewSchema =
    onlyArgument === '--review-schema' || onlyArgument === '--review-schema-upgrade';
  const reviewerAuthorityNative = onlyArgument === '--reviewer-authority-native';
  const foundationRls = onlyArgument === '--foundation-rls';
  const foundationCheckpoint = onlyArgument === '--foundation-checkpoint';
  const coordinator = foundationRls || foundationCheckpoint || onlyArgument === '--coordinator';
  const writerCatalog = onlyArgument === '--participating-writer-catalog';
  const predecessorSql = new Map([
    [
      '--predecessor-writer-behaviors',
      {
        status: 'PASS_T012_PREDECESSOR_WRITER_BEHAVIORS',
        paths: [
          'infra/db/tests/clinic-scheduling-schema.sql',
          'infra/db/tests/facility-onboarding-rls.sql',
          'infra/db/tests/feature-012-predecessor-family.sql',
          'infra/db/tests/feature-012-predecessor-recovery.sql',
          'infra/db/tests/feature-012-predecessor-governance.sql',
        ],
      },
    ],
    [
      '--predecessor-workforce-predicate',
      {
        status: 'PASS_T012_PREDECESSOR_WORKFORCE_PREDICATE',
        paths: ['infra/db/tests/feature-012-predecessor-workforce.sql'],
      },
    ],
    [
      '--predecessor-purpose-projection',
      {
        status: 'PASS_T012_PREDECESSOR_PURPOSE_PROJECTION',
        paths: ['infra/db/tests/feature-012-predecessor-purpose.sql'],
      },
    ],
    [
      '--predecessor-scheduling-writers',
      {
        status: 'PASS_T012_PREDECESSOR_SCHEDULING_WRITERS',
        paths: ['infra/db/tests/feature-012-predecessor-scheduling.sql'],
      },
    ],
    [
      '--predecessor-family-continuity',
      {
        status: 'PASS_T012_PREDECESSOR_FAMILY_CONTINUITY',
        paths: ['infra/db/tests/family-care-rls.sql', 'infra/db/tests/identity-continuity-rls.sql'],
      },
    ],
  ]).get(onlyArgument);
  const predecessorAllergy = new Map([
    ['--predecessor-allergy-refutation', 'refutation'],
    ['--predecessor-allergy-writers', 'writers'],
    ['--predecessor-care-predicates', 'care-predicates'],
  ]).get(onlyArgument);
  const authenticatedWriter = onlyArgument === '--participating-authenticated-core-api-writer';
  const publication = new Map([
    ['--predecessor-publication-api', 'lifecycle'],
    ['--predecessor-publication-clock', 'clock'],
    ['--evidence-content-writers', 'installed'],
    ['--evidence-content-clock', 'installed-clock'],
  ]).get(onlyArgument);
  const predecessorNative = new Map([
    ['--predecessor-native-repositories', 'repositories'],
    ['--predecessor-native-scheduling', 'scheduling'],
    ['--predecessor-native-recovery-api', 'recovery-api'],
    ['--predecessor-native-recovery-mail-api', 'recovery-mail-api'],
    ['--predecessor-native-recovery-intake', 'recovery-intake'],
    ['--predecessor-native-recovery-worker', 'recovery-worker'],
    ['--predecessor-native-participant-api', 'participant-api'],
    ['--predecessor-native-appointment-link-api', 'appointment-link-api'],
    ['--predecessor-native-allergy-verification-api', 'allergy-verification-api'],
    ['--predecessor-native-allergy-clinician-api', 'allergy-clinician-api'],
    ['--predecessor-native-booking-api', 'booking-api'],
    ['--predecessor-native-absence-api', 'absence-api'],
    ['--predecessor-native-facility-evidence-loss', 'facility-evidence-loss'],
    ['--predecessor-guardianship-api', 'guardianship-api'],
    ['--predecessor-licence-scope-api', 'licence-scope-api'],
    ['--predecessor-membership-scope-api', 'membership-scope-api'],
    ['--predecessor-membership-owner-clinician-api', 'membership-owner-clinician-api'],
    ['--predecessor-membership-invite-api', 'membership-invite-api'],
    ['--f003-workforce-correction-candidate', 'f003-workforce-correction-candidate'],
    ['--predecessor-facility-scope-api', 'facility-scope-api'],
    ['--predecessor-professional-review-api', 'professional-review-api'],
    ['--predecessor-professional-omitted-specialty-api', 'professional-omitted-specialty-api'],
  ]).get(onlyArgument);
  const applicationWriter =
    prescribingRoutes ||
    publication ||
    predecessorNative ||
    authenticatedWriter ||
    onlyArgument === '--participating-core-api-writer';
  const installedF011 = ['--evidence-allergy-create', '--evidence-allergy-verify'].includes(
    onlyArgument,
  );
  const focusedWriters = new Map([
    ['--evidence-allergy-create', 'allergy'],
    ['--evidence-allergy-verify', 'allergyVerification'],
    ['--participating-family-writers', 'familyAndConsent'],
    ['--participating-family-grant', 'familyGrant'],
    ['--participating-allergy-writer', 'allergy'],
    ['--participating-allergy-verification', 'allergyVerification'],
    ['--participating-encounter-participant', 'encounterParticipant'],
    ['--participating-encounter-completion', 'encounterCompletion'],
    ['--participating-appointment-cancellation', 'appointmentCancellation'],
    ['--participating-queue-call', 'queueCall'],
    ['--participating-encounter-create', 'encounterCreate'],
    ['--participating-workforce-termination', 'workforceTermination'],
    ['--participating-recovery-restriction', 'recoveryRestriction'],
  ]).get(onlyArgument);
  const participatingWriters =
    Boolean(focusedWriters) || onlyArgument === '--participating-writers';
  const redOnly = argumentsList.length === 1 && argumentsList[0] === '--source-fence-red';
  const upgrade = argumentsList.length === 1 && argumentsList[0] === '--source-fence-upgrade';
  const sqlOnly =
    prescribingSchema ||
    reviewSchema ||
    isolatedSchemaTask ||
    atomicity ||
    writerCatalog ||
    Boolean(predecessorSql) ||
    predecessorAllergy ||
    participatingWriters ||
    redOnly ||
    upgrade ||
    (argumentsList.length === 1 && argumentsList[0] === '--source-fence');
  assert.deepEqual(
    roster ||
      coordinator ||
      sqlOnly ||
      nativeBaseline ||
      nativeRefresh ||
      nativeDeadlines ||
      nativeLogoutFirst ||
      nativeRetainedGuard ||
      reviewerAuthorityNative ||
      applicationWriter ||
      nativeMutation
      ? []
      : argumentsList,
    [],
    'This command accepts no external resource arguments',
  );
  assert.equal(process.version, 'v' + readFileSync(resolve(root, '.node-version'), 'utf8').trim());
  receipt.base = git(root, ['rev-parse', 'HEAD']).toString().trim();
  if (onlyArgument === twoFacilitySigningMode) requireTwoFacilityApproval();
  if (emergencyPhase) {
    stage = 'T046 exact synthetic schema execution admission';
    t046Inputs = readT046EmergencyAdmission(root, receipt.base);
    receipt.t046Admission = {
      sha256: t046Inputs.approvalSha256,
      assertionsSha256: t046Inputs.assertionsSha256,
      fixture: t046Inputs.fixture,
    };
  } else if (projectionPhase) {
    stage = 'T055 exact synthetic schema execution admission';
    t055Inputs = readT055ProjectionAdmission(root, receipt.base);
    receipt.t055Admission = {
      sha256: t055Inputs.approvalSha256,
      assertionsSha256: t055Inputs.assertionsSha256,
      structuralFixtureHashes: t055FixtureDigests(t055Inputs),
    };
  }
  if (isolatedSchemaTask) {
    stage = `${isolatedSchemaTask} private receipt storage admission`;
    mkdirSync(resolve(root, '.tmp'), { recursive: true, mode: 0o700 });
    isolatedSchemaPrivateReceipt = isolatedSchemaPrivatePath(isolatedSchemaTask);
  }
  settings = localDocker();
  const inputs = dependencyInputs(root).hash;
  if (predecessorNative === 'f003-workforce-correction-candidate') {
    assert.equal(
      git(root, ['status', '--porcelain=v1']).toString(),
      '',
      'Clean candidate required',
    );
    receipt.scope = 'Disposable F003 #642 candidate test only. No compatibility activation.';
  }
  receipt.context = settings.prefix[1];
  receipt.engineId = docker(['info', '--format', '{{.ID}}']).trim();
  receipt.images = {
    postgres: pinnedImage(dbImage),
    ...(sqlOnly || roster ? {} : { auth: pinnedImage(authImage) }),
    ...(sqlOnly ? {} : { probe: pinnedImage('shifaa/verify:' + inputs, inputs) }),
    ...(clinicNative || ['recovery-api', 'recovery-mail-api'].includes(predecessorNative)
      ? { kong: pinnedImage(kongImage) }
      : {}),
    ...(predecessorNative === 'recovery-mail-api' ? { mailpit: pinnedImage(mailpitImage) } : {}),
  };
  receipt.dependencyInputs = inputs;
  receipt.noneNetworkId = inspect('network', 'none').Id;
  assert.match(receipt.noneNetworkId, fullId);
  before = inventory();
  stage = 'network and resource creation';
  networkId = docker([
    'network',
    'create',
    '--internal',
    '--driver',
    'bridge',
    '--label',
    label + '=' + run,
    networkName,
  ]).trim();
  assert.match(networkId, fullId);
  assert.ok(before.containers.every((c) => !c.networks.includes(networkId)));
  receipt.networkId = networkId;
  checkNetwork();
  if (roster) {
    stage = 'T015 roster in the disposable PostgreSQL and application-probe topology';
    try {
      const db = startDatabase('db', networkId);
      receipt.databaseSystems = { source: db.system };
      const probe = create('probe', receipt.images.probe, {
        env: {
          F012_ROSTER_PROBE: '1',
          F012_ROSTER_OWNER: dbPassword,
          F012_ROSTER_API: coreApiPassword,
          F012_ROSTER_DEPLOYMENT: writerFixtureDeployment,
          F012_ROSTER_EPOCH: writerFixtureEpoch,
        },
        tmpfs: { '/tmp': 'rw,nosuid,nodev,size=48m' },
        flags: ['--read-only', '--cap-drop=ALL', '--user=1000:1000', '--entrypoint=node'],
        command: ['-e', 'setTimeout(() => {}, 180000)'],
      });
      await runRoster(db, probe);
    } finally {
      teardown();
      assert.deepEqual(inventory(), before);
      receipt.preservation = {
        containers: before.containers.length,
        volumes: before.volumes.length,
        matches: true,
      };
    }
    receipt.status = 'PASS_T015_ROSTER';
    return;
  }
  if (sqlOnly) {
    stage = predecessorAllergy
      ? 'isolated PostgreSQL predecessor allergy writers'
      : predecessorSql
        ? 'isolated PostgreSQL predecessor writer behaviors'
        : atomicity
          ? 'isolated structural atomicity SQL'
          : 'isolated PostgreSQL source fence';
    try {
      const source = startDatabase(
        predecessorSql || predecessorAllergy
          ? 'predecessor-writers'
          : atomicity
            ? 'atomicity'
            : emergencyPhase
              ? 'emergency-schema'
              : projectionPhase
                ? 'projections-schema'
                : 'source-fence',
        'none',
      );
      receipt.databaseSystems = atomicity
        ? { atomicity: source.system }
        : { source: source.system };
      if (before.containers.length) {
        trial(
          'actual retained container denied',
          () => checkContainer({ ...source, id: before.containers[0].id }),
          /Retained container denied/,
        );
      }
      if (emergencyPhase) {
        runT046EmergencySchema(source, emergencyPhase, t046Inputs);
      } else if (projectionPhase) {
        runT055ProjectionSchema(source, projectionPhase, t055Inputs);
      } else if (prescribingSchema || reviewSchema) {
        stage = `${reviewSchema ? 'T032' : 'T023'} schema and non-owner controls in the disposable PostgreSQL database`;
        await runPrescribingSchema(source, onlyArgument.endsWith('-upgrade'), reviewSchema);
      } else if (atomicity) {
        runAtomicity(source);
      } else if (predecessorAllergy) {
        runPredecessorAllergyWriters(source, predecessorAllergy);
      } else if (predecessorSql) {
        runPredecessorSqlFixtures(source, predecessorSql.paths);
      } else if (writerCatalog) {
        stage = 'T012 read-only catalog on the disposable migrated database';
        runWriterCatalog(source);
      } else {
        sourceFence(source, redOnly, upgrade || participatingWriters);
        if (!redOnly && !focusedWriters) {
          await sourceFenceLockConflict(source);
          sourceFenceRawBypass(source);
          sourceFenceDurability(source);
          sourceFencePrivilegeNegatives(source);
          sourceFenceScopeNegatives(source);
          sourceFenceRlsNegatives(source);
        }
        if (participatingWriters) {
          stage = 'T012 participating writers against the disposable migrated database';
          await runOnboardingWriterOrder(source, focusedWriters, installedF011);
        }
      }
    } finally {
      teardown();
      assert.deepEqual(inventory(), before);
      if (isolatedSchemaTask) {
        assert.deepEqual(
          list(['network', 'ls', '--filter', 'label=' + label + '=' + run, '-q']),
          [],
          `${isolatedSchemaTask} disposable networks remain after teardown`,
        );
      }
      receipt.preservation = {
        containers: before.containers.length,
        volumes: before.volumes.length,
        matches: true,
      };
    }
    if (predecessorSql) {
      receipt.status = predecessorSql.status;
      return;
    }
    if (predecessorAllergy) {
      receipt.status = {
        refutation: 'PASS_T012_PREDECESSOR_ALLERGY_REFUTATION',
        writers: 'PASS_T012_PREDECESSOR_ALLERGY_WRITERS',
        'care-predicates': 'PASS_T012_PREDECESSOR_CARE_PREDICATES',
      }[predecessorAllergy];
      return;
    }
    if (emergencyPhase) {
      receipt.status = 'PASS_T046_EMERGENCY_SCHEMA';
      return;
    }
    if (projectionPhase) {
      receipt.status = 'PASS_T055_PROJECTIONS_SCHEMA';
      return;
    }
    if (prescribingSchema) {
      receipt.status = 'PASS_T023_PRESCRIBING_SCHEMA';
      return;
    }
    if (reviewSchema) {
      receipt.status = 'PASS_T032_REVIEW_SCHEMA';
      return;
    }
    if (installedF011) {
      receipt.status = 'PASS_T025_INSTALLED_ALLERGY_WRITER';
      return;
    }
    receipt.status = atomicity
      ? 'EXECUTED_ATOMICITY_SQL'
      : writerCatalog
        ? 'PASS_T012_WRITER_CATALOG'
        : focusedWriters
          ? 'PASS_T012_FOCUSED_WRITER_SQL'
          : participatingWriters
            ? 'PASS_T012_ONBOARDING_WRITER_SQL'
            : redOnly
              ? 'EXPECTED_RED_SOURCE_FENCE'
              : 'PASS_SOURCE_FENCE_SQL';
    return;
  }
  try {
    await runNativeAdmission({
      coordinator,
      foundationRls,
      foundationCheckpoint,
      nativeBaseline,
      nativeRefresh,
      nativeDeadlines,
      nativeLogoutFirst,
      nativeRetainedGuard,
      nativeMutation,
      applicationWriter,
      authenticatedWriter,
      publication,
      prescribingRoutes,
      prescribingDraftCases,
      reviewerCurrentness,
      reviewerRouteCases,
      reviewerAuthorityNative,
      clinicNative,
      predecessorNative,
    });
  } finally {
    teardown();
    assert.deepEqual(inventory(), before);
    receipt.preservation = {
      containers: before.containers.length,
      volumes: before.volumes.length,
      matches: true,
    };
  }
  receipt.status = nativeBaseline ? 'PASS_NATIVE_LOCK_PRIMITIVES' : 'PASS_HARNESS_PROBE';
  if (nativeRefresh) receipt.status = 'PASS_NATIVE_REFRESH_ORDERING';
  if (nativeDeadlines) receipt.status = 'PASS_NATIVE_DEADLINE_PRIMITIVES';
  if (nativeLogoutFirst) receipt.status = 'PASS_NATIVE_LOGOUT_FIRST';
  if (nativeRetainedGuard) receipt.status = 'PASS_NATIVE_GUARD_CONTEXT';
  if (coordinator) receipt.status = 'PASS_T017_COORDINATOR';
  if (foundationRls) receipt.status = 'PASS_T020_FOUNDATION_RLS';
  if (foundationCheckpoint) receipt.status = 'PASS_T021_FOUNDATION_CHECKPOINT';
  if (nativeMutation) receipt.status = 'PASS_NATIVE_MUTATION_ORDERING';
  if (applicationWriter) receipt.status = 'PASS_T012_CORE_API_WRITER';
  if (prescribingRoutes) receipt.status = 'PASS_T027_INSTALLED_PRESCRIBING_ROUTE_PROBE';
  if (prescribingDraftCases) receipt.status = 'PASS_T027_INSTALLED_T022_DRAFT_CASES';
  if (reviewerAuthorityNative) receipt.status = 'PASS_T034_NATIVE_AUTHORITY_DENIALS';
  if (reviewerCurrentness) {
    receipt.status =
      reviewerCurrentness === 'N'
        ? 'PASS_T034_INSTALLED_REVIEWER_CURRENTNESS'
        : 'PASS_T035_INSTALLED_WARNING_EFFECTS';
  }
  if (reviewerRouteCases) receipt.status = 'PASS_T036_INSTALLED_REVIEW_ROUTE_CASES';
  if (signingModes.has(onlyArgument)) receipt.status = 'PASS_T039_INSTALLED_SIGNING_SERVICE';
  if (onlyArgument === lifecycleRouteMode)
    receipt.status = 'PASS_T040_INSTALLED_PRESCRIPTION_ROUTES';
  if (onlyArgument === lifecycleRaceMode) receipt.status = 'PASS_T040_INSTALLED_PRESCRIPTION_RACE';
  if (onlyArgument === twoFacilitySigningMode) receipt.status = 'PASS_T037_TWO_FACILITY_SIGNING';
  if (clinicNative) receipt.status = 'PASS_T028_INSTALLED_CLINIC_NATIVE_AUTH';
  if (authenticatedWriter) receipt.status = 'PASS_T012_AUTHENTICATED_CORE_API_WRITER';
  if (publication) {
    receipt.status =
      publication === 'installed'
        ? 'PASS_T025_INSTALLED_CONTENT_WRITERS'
        : publication === 'installed-clock'
          ? 'PASS_T025_INSTALLED_CONTENT_CLOCK'
          : publication === 'clock'
            ? 'PASS_T012_PREDECESSOR_PUBLICATION_CLOCK'
            : 'PASS_T012_PREDECESSOR_PUBLICATION_API';
  }
  if (predecessorNative)
    receipt.status =
      'PASS_T012_PREDECESSOR_NATIVE_' + predecessorNative.replace('-', '_').toUpperCase();
  if (predecessorNative === 'f003-workforce-correction-candidate')
    receipt.status = 'PASS_F003_WORKFORCE_CANDIDATE_POSITIVE_AND_REPLAY';
}

async function runNativeAdmission({
  coordinator,
  foundationRls,
  foundationCheckpoint,
  nativeBaseline,
  nativeRefresh,
  nativeDeadlines,
  nativeLogoutFirst,
  nativeRetainedGuard,
  nativeMutation,
  applicationWriter,
  authenticatedWriter,
  publication,
  prescribingRoutes,
  prescribingDraftCases,
  reviewerCurrentness,
  reviewerRouteCases,
  reviewerAuthorityNative,
  clinicNative,
  predecessorNative,
}) {
  const db = startDatabase('db', networkId);
  receipt.databaseSystems = { source: db.system };
  const restore =
    nativeBaseline ||
    nativeRefresh ||
    nativeDeadlines ||
    nativeLogoutFirst ||
    nativeRetainedGuard ||
    nativeMutation ||
    applicationWriter ||
    reviewerAuthorityNative ||
    reviewerCurrentness ||
    reviewerRouteCases ||
    coordinator
      ? null
      : startDatabase('restore', 'none');
  if (restore) {
    receipt.databaseSystems.restore = restore.system;
    trial('mismatched container binding denied', () => checkContainer({ ...db, id: restore.id }), {
      name: 'AssertionError',
    });
    trial('unknown resource ID denied', () => checkContainer({ ...db, id: db.name }), {
      name: 'AssertionError',
    });
  }
  if (before.containers.length) {
    trial(
      'actual retained container denied',
      () => checkContainer({ ...db, id: before.containers[0].id }),
      /Retained container denied/,
    );
  }
  stage = 'bootstrap and native API admission';
  sql(db, "alter role supabase_auth_admin password '" + authPassword + "';\n" + probeSchema());
  const readSessionPolicy =
    nativeRefresh ||
    nativeDeadlines ||
    nativeLogoutFirst ||
    nativeRetainedGuard ||
    nativeMutation ||
    applicationWriter ||
    coordinator;
  const signingKey =
    authenticatedWriter || publication || prescribingRoutes || predecessorNative || coordinator
      ? {
          ...generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({
            format: 'jwk',
          }),
          alg: 'ES256',
          kid: randomUUID(),
          use: 'sig',
          key_ops: ['sign', 'verify'],
        }
      : undefined;
  const mail = predecessorNative === 'recovery-mail-api' ? startRecoveryMail() : undefined;
  const useRecoveryGateway = clinicNative || Boolean(mail) || predecessorNative === 'recovery-api';
  const recoveryAnonKey = useRecoveryGateway ? disposableNativeToken('anon') : null;
  const auth = startAuth(
    readSessionPolicy,
    signingKey,
    useRecoveryGateway ? recoveryGateway + '/auth/v1' : undefined,
    Boolean(mail),
  );
  if (readSessionPolicy) observeNativePolicy(auth);
  const gateway = useRecoveryGateway
    ? startRecoveryGateway(recoveryAnonKey, clinicNative)
    : undefined;
  const probe = create('probe', receipt.images.probe, {
    env: {
      F012_PROBE_PASSWORD: apiPassword,
      ...(existsSync(resolve(root, 'experiments/f012-t013-recovery/build-online-writer-sql.mjs'))
        ? {
            F012_WRITER_DEPLOYMENT_ID: writerFixtureDeployment,
            F012_WRITER_ADMISSION_EPOCH: writerFixtureEpoch,
          }
        : {}),
      ...(predecessorNative === 'recovery-worker' ? { F012_WORKER_PASSWORD: workerPassword } : {}),
      ...(applicationWriter ? { F012_CORE_API_PASSWORD: coreApiPassword } : {}),
      ...(prescribingRoutes
        ? {
            F012_US1_INSTALLED_PROBE: '1',
            F012_WRITER_DEPLOYMENT_ID: writerFixtureDeployment,
            F012_WRITER_ADMISSION_EPOCH: writerFixtureEpoch,
          }
        : {}),
      ...(reviewerCurrentness || reviewerRouteCases
        ? { F012_T034_INSTALLED: '1', F012_US1_OWNER_PASSWORD: dbPassword }
        : {}),
      ...(reviewerRouteCases || process.argv[2] === twoFacilitySigningMode
        ? { F012_T036_ROUTE_CASES: '1' }
        : {}),
      ...(process.argv[2] === twoFacilitySigningMode ? { F012_T044_TWO_FACILITY: '1' } : {}),
      ...(prescribingDraftCases
        ? { F012_US1_DRAFT_CASES: '1', F012_US1_OWNER_PASSWORD: dbPassword }
        : {}),
      ...(clinicNative
        ? { F012_US1_CLINIC_NATIVE: '1', F012_CORE_API_PASSWORD: coreApiPassword }
        : {}),
      ...(publication === 'installed' || publication === 'installed-clock'
        ? { F012_T025_CONTENT_WRITERS: '1' }
        : {}),
      ...(coordinator
        ? {
            F012_COORDINATOR_OWNER: dbPassword,
            F012_CORE_API_PASSWORD: coreApiPassword,
            F012_COORDINATOR_DEPLOYMENT: writerFixtureDeployment,
            F012_COORDINATOR_EPOCH: writerFixtureEpoch,
            F012_COORDINATOR_SIGNER: signingKey.kid,
          }
        : {}),
      ...(useRecoveryGateway ? { F012_RECOVERY_ANON_KEY: recoveryAnonKey } : {}),
      ...(mail ? { F012_RECOVERY_MAIL: 'true' } : {}),
      ...(nativeMutation === 'ban' || nativeMutation === 'recovery'
        ? { F012_NATIVE_ADMIN_TOKEN: disposableNativeToken('service_role') }
        : {}),
    },
    tmpfs: { '/tmp': 'rw,nosuid,nodev,size=48m' },
    flags: [
      '--read-only',
      '--cap-drop=ALL',
      '--user=1000:1000',
      '--entrypoint=node',
      ...(mail ? ['--network-alias', 'probe'] : []),
    ],
    command: [
      '-e',
      clinicNative
        ? 'setTimeout(() => {}, 720000)'
        : reviewerRouteCases
          ? 'setTimeout(() => {}, 660000)'
          : publication === 'installed-clock' || prescribingDraftCases || reviewerCurrentness
            ? 'setTimeout(() => {}, 300000)'
            : 'setTimeout(() => {}, 180000)',
    ],
  });
  if (mail) {
    const aliases = checkContainer(probe).NetworkSettings.Networks[networkName].Aliases;
    assert.ok(aliases.includes('probe'), 'Auth recovery template host alias is unavailable');
    receipt.recoveryTemplateTransport = { privateProbeAlias: true };
  }
  const source = readFileSync(safeSource(root, 'tools/feature-012-harness-probe.cjs'));
  if (gateway) {
    stage = 'disposable Auth gateway readiness';
    readyRecoveryGateway(gateway, probe);
  }
  receipt.probeSha256 = createHash('sha256').update(source).digest('hex');
  const nativeClinicalFixture =
    prescribingRoutes || publication || predecessorNative || coordinator || reviewerAuthorityNative;
  const phase = reviewerAuthorityNative
    ? 'reviewer-authority-fixtures'
    : nativeClinicalFixture
      ? 'clinical-fixtures'
      : 'fixtures';
  const fixtures = JSON.parse(exec(probe, ['node', '-', phase], { input: source }));
  bindFixtures(db, fixtures, nativeClinicalFixture ? 4 : 2);
  receipt.syntheticSessions = fixtures;
  if (reviewerAuthorityNative) {
    stage = 'T034 current reviewer authority on disposable PostgreSQL and native Auth';
    await runReviewerAuthorityNative(db, auth, probe, fixtures);
    return;
  }
  if (prescribingRoutes) {
    stage = lifecycleModes.has(process.argv[2])
      ? 'T040 installed prescription routes on admitted PostgreSQL and native Auth'
      : reviewerCurrentness
        ? 'T034 installed S4 on admitted PostgreSQL and native Auth'
        : 'T027 App routes on admitted PostgreSQL and native Auth';
    await runPrescribingRoutes(
      db,
      auth,
      probe,
      fixtures,
      prescribingDraftCases,
      gateway,
      reviewerCurrentness,
      reviewerRouteCases,
    );
    return;
  }
  if (coordinator) {
    stage = 'T017 installed coordinator in the disposable PostgreSQL and Auth topology';
    runCoordinator(db, auth, probe, fixtures, foundationCheckpoint, signingKey?.kid);
    if (foundationRls) runFoundationRls(db);
    return;
  }
  if (nativeRetainedGuard) {
    stage = 'T011 installed NAC-1 context and privileges';
    await nativeRetainedGuardTrials(db, auth, probe, source, fixtures);
    return;
  }
  if (publication) {
    stage = 'F011 publication in the disposable Core API and Auth topology';
    await publicationWriter(db, auth, probe, fixtures, signingKey.kid, publication);
    return;
  }
  if (predecessorNative) {
    stage = 'predecessor Core API and repository fixtures with native Auth';
    runPredecessorNative(db, auth, probe, fixtures, predecessorNative, gateway, mail);
    return;
  }
  if (applicationWriter) {
    stage = 'T012 combined Core API and native Auth writer attribution';
    runWriterCatalog(db, [auth, probe]);
    sql(db, `ALTER ROLE shifaa_api PASSWORD '${coreApiPassword}';`);
    coreApiWriter(db, probe, fixtures[0], signingKey?.kid);
    return;
  }
  if (nativeMutation) {
    stage = 'T010 pinned native ' + nativeMutation + ' ordering';
    await nativeMutationTrials(db, probe, source, fixtures, nativeMutation);
    return;
  }
  if (nativeRefresh) {
    stage = 'T010 pinned native refresh ordering';
    await nativeRefreshTrials(db, probe, source, fixtures);
    return;
  }
  if (nativeDeadlines) {
    stage = 'T010 session expiry boundary and post-wait clock';
    await nativeDeadlineTrials(db, fixtures[0]);
    return;
  }
  if (nativeLogoutFirst) {
    stage = 'T010 pinned native logout-first ordering';
    await nativeLogoutFirstTrial(db, probe, source, fixtures[0]);
    return;
  }
  receipt.probe = JSON.parse(exec(probe, ['node', '-', 'probe'], { input: source }));
  if (nativeBaseline) {
    stage = 'T010 native row lock primitives';
    await nativeAuthorityBaseline(db, probe, source, fixtures);
  } else {
    stage = 'separate restore';
    verifyRestore(db, restore);
  }
}

function bindFixtures(db, fixtures, count) {
  assert.equal(fixtures.length, count);
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
  for (const field of ['subject', 'person', 'session']) {
    assert.ok(fixtures.every((entry) => uuid.test(entry[field])));
    assert.equal(new Set(fixtures.map((entry) => entry[field])).size, count);
  }
  for (const { subject, person, session } of fixtures) {
    const match = sql(
      db,
      "select count(*) from auth.sessions where id='" +
        session +
        "' and user_id='" +
        subject +
        "';\n",
    ).trim();
    assert.equal(match, '1', 'Native session fixture does not match PostgreSQL');
    sql(
      db,
      "insert into f012_admission.person(subject,person) values ('" +
        subject +
        "','" +
        person +
        "');\n",
    );
  }
}

try {
  await admit();
} catch (error) {
  receipt.status = 'BLOCKED';
  receipt.stage = stage;
  receipt.reason = error.message.split('\n')[0].slice(0, 180);
  process.exitCode = 2;
}
if (isolatedSchemaTask) {
  let privateReceiptSha256;
  if (isolatedSchemaPrivateReceipt) {
    try {
      assert.equal(isolatedSchemaPrivateReceipt, isolatedSchemaPrivatePath(isolatedSchemaTask));
      const raw = JSON.stringify(receipt, null, 2) + '\n';
      writeFileSync(isolatedSchemaPrivateReceipt, raw, { flag: 'wx', mode: 0o600 });
      privateReceiptSha256 = createHash('sha256').update(raw).digest('hex');
    } catch {
      receipt.status = 'BLOCKED';
      receipt.stage = `${isolatedSchemaTask} private receipt retention`;
      process.exitCode = 2;
    }
  }
  const summary = emergencyPhase
    ? t046SchemaSummary(emergencyPhase, privateReceiptSha256)
    : t055SchemaSummary(projectionPhase, privateReceiptSha256);
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(JSON.stringify(receipt, null, 2));
}
