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
const [fixture] = JSON.parse(readFileSync('/tmp/f012-admission-fixtures.json', 'utf8'));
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
async function invoke(url, payload, status, method = 'POST', version) {
  const response = await app.inject({
    method,
    url,
    payload,
    headers: {
      authorization: 'Bearer ' + fixture.token,
      'accept-language': 'en-EG',
      'x-purpose': 'care',
      'idempotency-key': randomUUID(),
      ...(version && { 'if-match': version }),
    },
  });
  const body = response.json();
  calls.push({
    action: method === 'PATCH' ? 'update' : status === 201 ? 'create' : 'check',
    status: response.statusCode,
    problem: response.statusCode >= 400 ? body.code : undefined,
    version: body.prescription?.version ?? body.prescriptionVersion,
    assessment: body.safetyResult?.overallAssessment ?? body.overallAssessment,
    etag: response.headers.etag,
  });
  assert.equal(response.statusCode, status);
  assert.equal(body.safetyResult?.overallAssessment ?? body.overallAssessment, 'not_fully_checked');
  return { response, body };
}

let failure;
try {
  const created = await invoke(
    '/v1/encounters/f0110000-0000-4000-8400-000000000001/prescriptions',
    draft,
    201,
  );
  const url = '/v1/prescriptions/' + created.body.prescription.prescriptionRef;
  const updated = await invoke(
    url,
    { ...draft, substitutionAllowed: true },
    200,
    'PATCH',
    created.response.headers.etag,
  );
  await invoke(url + '/safety-checks', {}, 200, 'POST', updated.response.headers.etag);
} catch (error) {
  failure = { name: error.name, message: error.message };
} finally {
  await app.close();
}
console.log(JSON.stringify({ calls, diagnostics, failure }));
