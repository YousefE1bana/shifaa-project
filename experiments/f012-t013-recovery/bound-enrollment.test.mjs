import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commitEnrollment, prepareEnrollment } from './bound-enrollment.ts';

function fixture() {
  const enrollmentId = 'synthetic-factor';
  const binding = 'sealed-original-binding';
  const result = { status: 'verified' };
  const simulated = { marker: { enrollmentId, expiresAtMs: 4000 }, now: 1000, current: true };
  let nativeCalls = 0;
  const effects = [];
  const port = {
    load: async () => simulated.marker,
    save: async (marker) => {
      simulated.marker = marker;
    },
    now: () => simulated.now,
    deny: (reason) => {
      throw Error(reason);
    },
    verify: async () => {
      nativeCalls += 1;
      return {
        subjectId: 'synthetic-subject',
        sessionId: 'synthetic-session',
        personId: 'synthetic-person',
        restriction: 'mfa_enrollment_only',
        tokenExpiresAt: 5,
        result,
      };
    },
    current: async () => simulated.current,
    apply: async (prepared) => {
      effects.push(prepared.sessionId);
      simulated.marker = undefined;
    },
  };
  return {
    binding,
    simulated,
    port,
    effects,
    result,
    prepare: (key = binding) => prepareEnrollment(port, enrollmentId, key),
    nativeCalls: () => nativeCalls,
  };
}

test('sealed enrollment preparation resumes the original key without another native verification', async () => {
  const f = fixture();
  const prepared = await f.prepare();
  // Simulate a failed receipt checkpoint after the marker commit.
  assert.deepEqual(await f.prepare(), prepared);
  await assert.rejects(f.prepare('different-binding'), /changed/);
  assert.equal(f.nativeCalls(), 1);
  assert.deepEqual(await commitEnrollment(f.port, prepared, f.binding), f.result);
  assert.deepEqual(f.effects, ['synthetic-session']);
  await assert.rejects(commitEnrollment(f.port, prepared, f.binding), /unavailable/);
  assert.equal(f.nativeCalls(), 1);
});

test('a changed marker or revoked session prevents all local enrollment effects', async () => {
  const f = fixture();
  const prepared = await f.prepare();
  await assert.rejects(commitEnrollment(f.port, prepared, 'other-request'), /changed/);
  f.simulated.current = false;
  await assert.rejects(commitEnrollment(f.port, prepared, f.binding), /session/);
  f.simulated.current = true;
  f.simulated.marker = { ...f.simulated.marker, expiresAtMs: 4500 };
  await assert.rejects(commitEnrollment(f.port, prepared, f.binding), /changed/);
  assert.deepEqual(f.effects, []);
});

test('authoritative time is rechecked after the currentness wait at exact enrollment expiry', async () => {
  const f = fixture();
  const prepared = await f.prepare();
  const port = {
    ...f.port,
    current: async () => {
      f.simulated.now = prepared.markerExpiresAtMs;
      return true;
    },
  };
  await assert.rejects(commitEnrollment(port, prepared, f.binding), /expired/);
  assert.deepEqual(f.effects, []);
});

test('failed guarded completion can retry from the original marker and does not rerun native work', async () => {
  const f = fixture();
  const prepared = await f.prepare();
  await assert.rejects(
    commitEnrollment(
      {
        ...f.port,
        apply: async () => {
          throw Error('outbox write failed');
        },
      },
      prepared,
      f.binding,
    ),
    /outbox write failed/,
  );
  assert.deepEqual(await commitEnrollment(f.port, prepared, f.binding), f.result);
  assert.equal(f.nativeCalls(), 1);
});
