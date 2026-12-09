import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { buildApp } from '../services/api/src/app.ts';
import { loadConfig } from '../services/api/src/config.ts';
import { encodeFeature012Canonical } from '../packages/core/src/feature-012/index.ts';

assert.equal(import.meta.dirname, '/tmp/f012-core-api/tools');
assert.equal(process.env.F012_US1_INSTALLED_PROBE, '1');
const password = process.env.F012_CORE_API_PASSWORD;
assert.match(password, /^[a-f0-9]{64}$/);
const [fixture, unrelated] = JSON.parse(readFileSync('/tmp/f012-admission-fixtures.json', 'utf8'));
const instanceId = process.argv[2];
assert.match(instanceId, /^[a-f0-9-]{36}$/);
const issuer = 'http://auth:9999';
const config = loadConfig({
  NODE_ENV: 'test',
  SHIFAA_SYNTHETIC_MODE: 'true',
  REPOSITORY_ADAPTER: 'postgres',
  AUTH_ADAPTER: 'supabase',
  SUPABASE_URL: issuer,
  SUPABASE_JWT_ISSUER: issuer,
  SUPABASE_JWKS_URL: issuer + '/.well-known/jwks.json',
  SUPABASE_ANON_KEY: 'unused-disposable-anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'unused-disposable-service-role-placeholder',
  DATABASE_URL: 'postgresql://shifaa_api:' + password + '@db:5432/postgres',
  F012_WRITER_DEPLOYMENT_ID: process.env.F012_WRITER_DEPLOYMENT_ID,
  F012_WRITER_ADMISSION_EPOCH: process.env.F012_WRITER_ADMISSION_EPOCH,
  F012_US1_SYNTHETIC_ENABLED: 'true',
  F012_US1_AUTH_INSTANCE_ID: instanceId,
  F012_US1_PAYLOAD_KEY: randomBytes(32).toString('base64'),
});
const fixturePath = new URL(
  '../specs/012-prescription-safety-governed-overrides/readiness/engineering-fixtures.candidate.json',
  import.meta.url,
);
const [{ item, caseId }] = JSON.parse(readFileSync(fixturePath, 'utf8')).cases;
const draft = {
  items: [
    {
      item,
      caseId,
      inputSha256: createHash('sha256').update(encodeFeature012Canonical(item)).digest('hex'),
    },
  ],
  substitutionAllowed: false,
  expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
};
const { app } = await buildApp({ config });
const calls = [];
const diagnostics = [];
app.addHook('onError', (_request, _reply, error, done) => {
  diagnostics.push({
    name: error.name,
    code: error.code,
    message: error.message,
    constraint: error.constraint_name,
    context: error.where,
  });
  done();
});
async function invoke(
  action,
  url,
  payload,
  {
    status,
    method = 'POST',
    version,
    key = randomUUID(),
    token = fixture.token,
    language = 'en-EG',
    purpose = 'care',
    problem,
  },
) {
  const response = await app.inject({
    method,
    url,
    payload,
    headers: {
      authorization: 'Bearer ' + token,
      'accept-language': language,
      'x-purpose': purpose,
      'idempotency-key': key,
      ...(version && { 'if-match': version }),
    },
  });
  const body = response.json();
  const requestId = response.headers['x-request-id'];
  calls.push({
    action,
    status: response.statusCode,
    problem: response.statusCode >= 400 ? body.code : undefined,
    version: body.prescription?.version ?? body.prescriptionVersion,
    assessment: body.safetyResult?.overallAssessment ?? body.overallAssessment,
    etag: response.headers.etag,
    requestId,
  });
  assert.equal(response.statusCode, status, action);
  assert.equal(response.headers['cache-control'], 'private, no-store', action);
  if (problem) {
    assert.match(response.headers['content-type'], /^application\/problem\+json/);
    assert.equal(response.headers['content-language'], language);
    assert.equal(body.code, problem);
    assert.equal(body.request_id, requestId);
    assert.equal(body.safetyResult, undefined);
    assert.equal(body.prescription, undefined);
  } else {
    assert.equal(
      body.safetyResult?.overallAssessment ?? body.overallAssessment,
      'not_fully_checked',
    );
  }
  return { response, body };
}

let failure;
let prescription;
try {
  const encounter = '/v1/encounters/f0110000-0000-4000-8400-000000000001/prescriptions';
  const key = randomUUID();
  const created = await invoke('create', encounter, draft, { status: 201, key });
  prescription = created.body.prescription.prescriptionRef;
  const url = '/v1/prescriptions/' + prescription;
  const correction = { ...draft, substitutionAllowed: true };
  const updated = await invoke('update', url, correction, {
    status: 200,
    method: 'PATCH',
    version: created.response.headers.etag,
  });
  const version = updated.response.headers.etag;
  await invoke('check', url + '/safety-checks', {}, { status: 200, version });
  const replayed = await invoke('original-key', encounter, draft, { status: 201, key });
  assert.equal(replayed.response.body, created.response.body);
  assert.equal(replayed.response.headers['x-request-id'], created.response.headers['x-request-id']);
  assert.equal(replayed.response.headers.etag, created.response.headers.etag);

  await invoke('changed-body', encounter, correction, {
    status: 409,
    key,
    problem: 'idempotency-key-reused',
  });
  await invoke('stale-version', url, correction, {
    status: 409,
    method: 'PATCH',
    version: created.response.headers.etag,
    problem: 'version-conflict',
  });
  await invoke('foreign-actor', encounter, draft, {
    status: 403,
    key,
    token: unrelated.token,
    problem: 'forbidden',
    language: 'ar-EG',
  });
  await invoke('wrong-purpose', encounter, draft, {
    status: 403,
    purpose: 'review',
    problem: 'purpose-required',
  });
  await invoke(
    'extra-body-field',
    url + '/safety-checks',
    { unapproved: true },
    {
      status: 400,
      version,
      problem: 'validation-failed',
    },
  );
  await invoke(
    'unbound-mechanism',
    url + '/safety-checks',
    { mechanismScenarioRef: randomUUID() },
    {
      status: 503,
      version,
      problem: 'vendor-unavailable',
    },
  );
} catch (error) {
  failure = { name: error.name, message: error.message };
} finally {
  await app.close();
}

console.log(JSON.stringify({ calls, diagnostics, failure, prescription }));
