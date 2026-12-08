// Runs only inside the owned F012 probe after the harness admits its database.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { linkProbeWorkspaces } from './feature-012-probe-workspaces.mjs';

const root = resolve(import.meta.dirname, '..');
assert.equal(root, '/tmp/f012-core-api');
const [subject, signingProfile, deploymentId, admissionEpoch, ...workspaces] =
  process.argv.slice(2);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
assert.match(subject, uuid);
const authenticated = signingProfile !== 'local-fixture';
if (authenticated) assert.match(signingProfile, uuid);
const password = process.env.F012_CORE_API_PASSWORD;
assert.ok(password && /^[a-f0-9]{64}$/.test(password), 'Generated Core API password required');

linkProbeWorkspaces(root, workspaces);

const { buildApp } = await import(pathToFileURL(join(root, 'services/api/src/app.ts')));
const { loadConfig } = await import(pathToFileURL(join(root, 'services/api/src/config.ts')));
const { PostgresIdentityRepository } = await import(
  pathToFileURL(join(root, 'services/api/src/adapters/postgres/identity-repository.ts'))
);
const issuer = 'http://auth:9999';
const config = loadConfig({
  NODE_ENV: 'test',
  SHIFAA_SYNTHETIC_MODE: 'true',
  AUTH_ADAPTER: authenticated ? 'supabase' : 'local',
  REPOSITORY_ADAPTER: 'postgres',
  DATABASE_URL: `postgresql://shifaa_api:${password}@db:5432/postgres`,
  ...(deploymentId || admissionEpoch
    ? { F012_WRITER_DEPLOYMENT_ID: deploymentId, F012_WRITER_ADMISSION_EPOCH: admissionEpoch }
    : {}),
  ...(authenticated
    ? {
        SUPABASE_URL: issuer,
        SUPABASE_ANON_KEY: 'unused-disposable-anon-key',
        SUPABASE_SERVICE_ROLE_KEY: 'unused-disposable-service-key',
        SUPABASE_JWKS_URL: issuer + '/.well-known/jwks.json',
        SUPABASE_JWT_ISSUER: issuer,
      }
    : {}),
});
const { app, repository, service } = await buildApp({ config });
try {
  assert.ok(repository instanceof PostgresIdentityRepository);
  const { address } = await lookup('db', { family: 4 });
  const writeRegistration = async (tx) => {
    const [binding] = await tx`select session_user as "sessionRole",
      current_user as "effectiveRole", current_database() as database,
      host(inet_server_addr()) as "serverAddress", inet_server_port() as "serverPort",
      pg_backend_pid() as backend, pg_current_xact_id()::text as transaction`;
    const challengeId = randomUUID();
    const requestId = randomUUID();
    const result = await service.completeRegistration(
      { handle: `t012-${subject}@example.invalid`, locale: 'en-EG', requestId },
      { subjectId: subject, challengeId },
    );
    assert.equal(result.challenge_id, challengeId);
    const [after] =
      await tx`select pg_backend_pid() as backend, pg_current_xact_id()::text as transaction`;
    assert.deepEqual(after, { backend: binding.backend, transaction: binding.transaction });
    return { ...binding, requestId };
  };
  const { evidence, ordering } = deploymentId
    ? await exerciseBoundOnboarding(writeRegistration)
    : { evidence: await repository.withRawTransaction(writeRegistration) };
  const routeEvidence = authenticated ? await exerciseAuthenticatedConsent() : undefined;
  console.log(
    JSON.stringify({
      ...evidence,
      configuredAddress: address,
      ordering,
      authenticated: routeEvidence,
    }),
  );
} finally {
  await app.close();
}

async function exerciseBoundOnboarding(writeRegistration) {
  async function observeWait(holder) {
    const deadline = performance.now() + 2_000;
    while (performance.now() < deadline) {
      const [wait] = await repository.withRawTransaction(
        (tx) => tx`
        select pid, wait_event_type as "waitType" from pg_stat_activity
        where ${holder} = any(pg_blocking_pids(pid)) and wait_event_type = 'Lock'`,
      );
      if (wait) return wait;
      await delay(20);
    }
    assert.fail('Expected an independent Core API admission wait');
  }

  async function checkOrder(writerFirst) {
    const ready = Promise.withResolvers();
    const release = Promise.withResolvers();
    const rollback = new Error('T021 verify rollback of the writer-first registration');
    let rolledBack;
    const holder = repository
      .withAuthorityWriterTransaction(async (tx) => {
        if (writerFirst) rolledBack = await writeRegistration(tx);
        const [session] = await tx`select pg_backend_pid() as pid`;
        ready.resolve(session.pid);
        await release.promise;
        if (writerFirst) throw rollback;
      })
      .catch((error) => {
        if (error !== rollback) throw error;
      });
    let waiting;
    try {
      const holderPid = await Promise.race([ready.promise, holder.then(() => null)]);
      assert.ok(holderPid);
      waiting = repository.withAuthorityWriterTransaction((tx) => {
        if (!writerFirst) return writeRegistration(tx);
        return tx`select pg_backend_pid() as pid`;
      });
      void waiting.catch(() => {});
      const wait = await observeWait(holderPid);
      assert.notEqual(wait.pid, holderPid);
      release.resolve();
      await holder;
      const finished = await waiting;
      assert.equal(wait.pid, writerFirst ? finished[0].pid : finished.backend);
      return { holderPid, wait, evidence: writerFirst ? undefined : finished, rolledBack };
    } finally {
      release.resolve();
      await Promise.allSettled([holder, waiting]);
    }
  }

  const writerFirst = await checkOrder(true);
  const admissionFirst = await checkOrder(false);
  return {
    evidence: admissionFirst.evidence,
    ordering: {
      writerFirst: { holderPid: writerFirst.holderPid, wait: writerFirst.wait },
      admissionFirst: { holderPid: admissionFirst.holderPid, wait: admissionFirst.wait },
      rolledBackRequestId: writerFirst.rolledBack.requestId,
    },
  };
}

async function exerciseAuthenticatedConsent() {
  const fixtures = JSON.parse(readFileSync('/tmp/f012-admission-fixtures.json', 'utf8'));
  const fixture = fixtures.find((entry) => entry.subject === subject);
  assert.ok(fixture?.token && uuid.test(fixture.session), 'Expected run-owned GoTrue session');
  const [encodedHeader] = fixture.token.split('.');
  const { alg, kid } = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString());
  assert.equal(alg, 'ES256');
  assert.equal(kid, signingProfile);

  const notice = await app.inject({
    method: 'GET',
    url: '/v1/privacy/notices/current',
    headers: { 'accept-language': 'en-EG' },
  });
  assert.equal(notice.statusCode, 200);
  const { purposes, version } = notice.json();
  const purpose = purposes.find((entry) => entry.purpose_code === 'care_updates');
  assert.ok(purpose, 'Expected the migrated care updates purpose');

  const requestId = randomUUID();
  const route = {
    method: 'POST',
    url: '/v1/privacy/consents',
    headers: { 'idempotency-key': randomUUID(), 'x-request-id': requestId },
    payload: {
      purpose_code: purpose.purpose_code,
      purpose_version: purpose.version,
      decision: 'granted',
      notice_version: version,
    },
  };
  const denied = await app.inject(route);
  assert.equal(denied.statusCode, 401);
  const authorization = `Bearer ${fixture.token}`;
  const authorized = await app.inject({
    ...route,
    headers: { ...route.headers, authorization },
  });
  assert.equal(authorized.statusCode, 201, 'Native session consent write');
  const { id: consent, version: grantedVersion, decision } = authorized.json();
  assert.match(consent, uuid);
  assert.equal(decision, 'granted');
  assert.equal(grantedVersion, 1);

  const withdrawalRequestId = randomUUID();
  const withdrawal = await app.inject({
    method: 'POST',
    url: `/v1/privacy/consents/${consent}/withdraw`,
    headers: {
      authorization,
      'if-match': '"1"',
      'idempotency-key': randomUUID(),
      'x-request-id': withdrawalRequestId,
    },
  });
  assert.equal(withdrawal.statusCode, 200, 'Native session consent withdrawal');
  const withdrawn = withdrawal.json();
  assert.match(withdrawn.id, uuid);
  assert.notEqual(withdrawn.id, consent);
  assert.equal(withdrawn.supersedes_id, consent);
  assert.equal(withdrawn.version, 2);
  assert.equal(withdrawn.decision, 'withdrawn');
  return {
    issuer,
    algorithm: alg,
    keyId: kid,
    session: fixture.session,
    requestId,
    consent,
    withdrawal: withdrawn.id,
    withdrawalRequestId,
    deniedStatus: denied.statusCode,
    authorizedStatus: authorized.statusCode,
    withdrawalStatus: withdrawal.statusCode,
  };
}
