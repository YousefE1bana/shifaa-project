import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

type NativeFixture = { token: string; factor?: string; factorSecret?: string };

export async function refreshReviewFixtureSession(refreshToken: string) {
  assert.equal(process.env['F012_T036_ROUTE_CASES'], '1');
  assert.equal(process.cwd(), '/tmp/f012-core-api');
  // The admitted stack uses GoTrue directly without the Supabase gateway.
  const response = await fetch('http://auth:9999/token?grant_type=refresh_token', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ refresh_token: refreshToken }),
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Disposable native refresh failed: ' + response.status);
  }
  const session = (await response.json()) as { access_token?: string; refresh_token?: string };
  assert.ok(session.access_token && session.refresh_token);
  return { accessToken: session.access_token, refreshToken: session.refresh_token };
}

export async function reverifyReviewFixtureFactor(fixture: NativeFixture) {
  assert.equal(process.env['F012_T036_ROUTE_CASES'], '1');
  assert.equal(process.cwd(), '/tmp/f012-core-api');
  assert.ok(fixture.factor && fixture.factorSecret, 'Missing admitted native fixture factor');
  const { totp } = createRequire(import.meta.url)(
    '../../../../tools/feature-012-harness-probe.cjs',
  ) as { totp(secret: string): string };
  const endpoint = 'http://auth:9999/factors/' + fixture.factor;
  const headers = {
    authorization: 'Bearer ' + fixture.token,
    'content-type': 'application/json',
  };
  const challenge = await fetch(endpoint + '/challenge', {
    method: 'POST',
    headers,
    body: '{}',
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!challenge.ok) {
    await challenge.body?.cancel();
    throw new Error('Disposable native factor challenge failed: ' + challenge.status);
  }
  const { id } = (await challenge.json()) as { id: string };
  const verification = await fetch(endpoint + '/verify', {
    method: 'POST',
    headers,
    body: JSON.stringify({ challenge_id: id, code: totp(fixture.factorSecret) }),
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!verification.ok) {
    await verification.body?.cancel();
    throw new Error('Disposable native factor verification failed: ' + verification.status);
  }
  const { access_token: accessToken, refresh_token: refreshToken } =
    (await verification.json()) as {
      access_token?: string;
      refresh_token?: string;
    };
  assert.ok(
    accessToken && refreshToken,
    'Disposable native factor verification returned no session',
  );
  return { accessToken, refreshToken };
}
