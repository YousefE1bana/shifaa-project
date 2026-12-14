import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

type NativeFixture = { token: string; factor?: string; factorSecret?: string };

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
