import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { buildApp } from '../services/api/src/app.ts';
import { loadConfig } from '../services/api/src/config.ts';
import { SupabaseAuthIssuer } from '../services/api/src/adapters/supabase-auth.ts';

assert.equal(import.meta.dirname, '/tmp/f012-core-api/tools');
assert.equal(process.env.F012_US1_CLINIC_NATIVE, '1');
const [prescriber, other, missing, unverified] = JSON.parse(
  readFileSync('/tmp/f012-admission-fixtures.json', 'utf8'),
);
const origin = 'http://kong:8000';
const issuer = origin + '/auth/v1';
const authOptions = {
  url: origin,
  issuer,
  jwksUrl: issuer + '/.well-known/jwks.json',
  audience: 'authenticated',
  anonKey: process.env.F012_RECOVERY_ANON_KEY,
};
const config = loadConfig({
  NODE_ENV: 'test',
  SHIFAA_SYNTHETIC_MODE: 'true',
  REPOSITORY_ADAPTER: 'postgres',
  AUTH_ADAPTER: 'supabase',
  SUPABASE_URL: origin,
  SUPABASE_JWT_ISSUER: issuer,
  SUPABASE_JWKS_URL: authOptions.jwksUrl,
  SUPABASE_ANON_KEY: authOptions.anonKey,
  SUPABASE_SERVICE_ROLE_KEY: 'unused-disposable-service-role-placeholder',
  DATABASE_URL:
    'postgresql://shifaa_api:' + process.env.F012_CORE_API_PASSWORD + '@db:5432/postgres',
  F012_WRITER_DEPLOYMENT_ID: process.env.F012_WRITER_DEPLOYMENT_ID,
  F012_WRITER_ADMISSION_EPOCH: process.env.F012_WRITER_ADMISSION_EPOCH,
  F012_US1_SYNTHETIC_ENABLED: 'true',
  F012_US1_AUTH_INSTANCE_ID: process.argv[2],
  F012_US1_PAYLOAD_KEY: randomBytes(32).toString('base64'),
  F012_US1_TOTP_FACTOR_BINDINGS: [
    [prescriber.subject, prescriber.factor],
    [other.subject, other.factor],
    [missing.subject, other.factor],
    [unverified.subject, unverified.factor],
  ]
    .map((entry) => entry.join(':'))
    .join(','),
  CORS_ALLOWED_ORIGINS: 'http://127.0.0.1:18129',
});
const auth = new SupabaseAuthIssuer(authOptions);
const { app } = await buildApp({ config });
const people = { prescriber, other, missing, unverified };

function code(person) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...person.factorSecret.replace(/=+$/, '')]
    .map((digit) => alphabet.indexOf(digit).toString(2).padStart(5, '0'))
    .join('');
  const key = Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const digest = createHmac('sha1', key).update(counter).digest();
  return String(
    (digest.readUInt32BE(digest[digest.length - 1] & 15) & 0x7fffffff) % 1000000,
  ).padStart(6, '0');
}

function requireProof(condition, observation) {
  assert.ok(condition, 'clinic-proof:' + observation);
}

const encounter = '/v1/encounters/f0110000-0000-4000-8400-000000000001/prescriptions';
let originalAuthorizedRequest;
let committedCorrection;
let lastSession;
const calls = [];

async function invoke(input) {
  if (input.op === 'credential') {
    const { email, password } = people[input.person];
    return { email, password };
  }
  if (input.op === 'code') {
    const valid = code(people[input.person]);
    if (!input.wrong) return valid;
    return valid === '000000' ? '111111' : '000000';
  }
  if (input.op === 'aal1') {
    assert.ok(originalAuthorizedRequest);
    const session = await auth.signInWithPassword(prescriber.email, prescriber.password);
    assert.equal(session.assurance, 'aal1');
    return denial('aal1', session.accessToken);
  }
  if (input.op === 'remainingFreshTime') {
    const claims = await auth.verifyAccessToken(lastSession);
    const factor = claims.amr.find(({ method }) => method === 'totp');
    return Math.max(0, (factor.timestamp + 302) * 1000 - Date.now());
  }
  if (input.op === 'latestSyntheticSession') {
    const claims = await auth.verifyAccessToken(lastSession);
    assert.equal(claims.subjectId, prescriber.subject);
    return claims.sessionId;
  }
  if (['revoked', 'aged', 'foreign', 'expired'].includes(input.op)) {
    assert.ok(lastSession);
    return denial(input.op, lastSession);
  }
  if (input.op === 'observations') return calls;
  assert.equal(input.op, 'api');
  const request = input.request;
  assert.match(request.url, /^\/v1\/(?:auth|encounters|prescriptions)\//);
  const response = await app.inject(request);
  const body = response.json();
  const observation = { url: request.url, status: response.statusCode };
  if (request.url === '/v1/auth/otp/verify' && response.statusCode === 200) {
    const claims = await auth.verifyAccessToken(body.access_token);
    requireProof(claims?.aal === 2 && body.aal === 2, 'native-aal-two');
    requireProof(request.headers.origin === config.corsOrigins[0], 'browser-origin');
    requireProof(request.headers['sec-fetch-site'] === 'same-origin', 'browser-fetch-site');
    requireProof(body.refresh_token === undefined, 'browser-cookie-carrier');
    const totp = claims.amr.find(({ method }) => method === 'totp');
    const age = Math.floor(Date.now() / 1000) - totp?.timestamp;
    requireProof(Number.isInteger(age) && age >= 0 && age <= 300, 'native-totp-freshness');
    observation.proof = { aal: claims.aal, totp: true, fresh: true };
    lastSession = body.access_token;
  }
  if (request.url === encounter && response.statusCode === 201) {
    assert.equal(body.safetyResult.overallAssessment, 'not_fully_checked');
    originalAuthorizedRequest = request;
  }
  if (request.method === 'PATCH' && response.statusCode === 200) {
    const key = request.headers['idempotency-key'];
    const requestId = response.headers['x-request-id'];
    requireProof(key && requestId && body.prescription.version === 2, 'corrected-draft-version');
    if (committedCorrection) {
      requireProof(key === committedCorrection.key, 'original-correction-key');
      requireProof(requestId === committedCorrection.requestId, 'original-correction-request');
      requireProof(response.payload === committedCorrection.payload, 'original-correction-receipt');
      observation.name = 'original-correction-replayed';
    } else {
      committedCorrection = { key, requestId, payload: response.payload };
      observation.name = 'correction-committed';
    }
  }
  calls.push(observation);
  return { status: response.statusCode, headers: response.headers, body: response.payload };
}

async function denial(name, token) {
  const request = originalAuthorizedRequest;
  const response = await app.inject({
    ...request,
    headers: {
      ...request.headers,
      authorization: 'Bearer ' + token,
      'idempotency-key': randomUUID(),
    },
  });
  assert.ok(response.statusCode === 401 || response.statusCode === 403);
  assert.equal(response.json().prescription, undefined);
  const observation = { name, status: response.statusCode };
  calls.push(observation);
  return observation;
}

console.log(JSON.stringify({ ready: true }));
try {
  const lines = createInterface({ input: process.stdin });
  for await (const line of lines) {
    try {
      console.log(JSON.stringify({ result: await invoke(JSON.parse(line)) }));
    } catch (error) {
      const proof = /^clinic-proof:([a-z-]+)$/.exec(error?.message);
      console.log(JSON.stringify({ failed: proof?.[1] ?? 'unexpected' }));
    }
  }
} finally {
  await app.close();
}
