import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, it } from 'vitest';
import postgres from '../services/api/node_modules/postgres/src/index.js';
import { defineFeature012RosterCases } from '../packages/test-kit/src/feature-012-roster.test.ts';
import { readCurrentReviewerDesignation } from '../services/api/src/adapters/postgres/feature-012-roster.ts';
import { retainSourceCapture } from '../services/api/src/adapters/postgres/feature-012-source-fence.ts';
import {
  digestFeature012Roster,
  provisionFeature012Roster,
  readFeature012Roster,
} from './provision-feature-012-roster.mjs';

const env = process.env;
assert.equal(env.F012_ROSTER_PROBE, '1');
const connection = { host: 'db', database: 'postgres', max: 1, connect_timeout: 5 };
const owner = postgres({
  ...connection,
  username: 'supabase_admin',
  password: env.F012_ROSTER_OWNER,
});
const api = postgres({ ...connection, username: 'shifaa_api', password: env.F012_ROSTER_API });
afterAll(async () => {
  await Promise.all([owner.end(), api.end()]);
});

const config = {
  mode: 'isolated-synthetic',
  sourceIdentity: 'synthetic-roster-approval',
  deploymentId: env.F012_ROSTER_DEPLOYMENT,
  admissionEpoch: env.F012_ROSTER_EPOCH,
};
const scope = { producer: 'f012_reviewer_roster', scope: 'deployment' };
const [{ system }] =
  await owner`select system_identifier::text as system from pg_catalog.pg_control_system()`;
assert.equal(system, env.F012_ROSTER_SYSTEM);
const [admitted] = await owner`
  select 1 from platform.f012_source_admission
  where deployment_id = ${config.deploymentId}::uuid and admission_epoch = ${config.admissionEpoch}::uuid
`;
assert.ok(admitted);

const actorPersonId = randomUUID();
const actorAccount = randomUUID();
await owner`
  insert into identity.people (id, user_id, profile_status)
  values (${actorPersonId}::uuid, ${actorAccount}::uuid, 'active')
`;
const session = {
  actorPersonId,
  pool: owner,
  authorize: async (_, deployment) => {
    assert.equal(deployment.deploymentId, config.deploymentId);
    assert.equal(deployment.admissionEpoch, config.admissionEpoch);
  },
};
const source = (trustedDigest) => ({
  approve: async (request) => ({
    ...request,
    sourceIdentity: config.sourceIdentity,
    approverPersonId: actorPersonId,
    digest: trustedDigest,
  }),
});
const apply = (manifest, options = { dryRun: false }) =>
  provisionFeature012Roster(
    config,
    source(digestFeature012Roster(config, manifest)),
    session,
    manifest,
    options,
  );
const generation = async () =>
  api.begin(async (tx) => {
    const capture = await retainSourceCapture(tx, config);
    return capture.generation(scope);
  });
let steps = 0;
let last;
defineFeature012RosterCases(async (input, actionAt) => {
  const offset = steps++ * 4;
  const ids = new Map();
  const id = (key) => {
    if (!ids.has(key)) ids.set(key, randomUUID());
    return ids.get(key);
  };
  const personId = id(input.person);
  const userId = id(input.user);
  const facilityId = id(input.facility);
  await owner`insert into identity.people (id, user_id, profile_status) values (${personId}::uuid, ${userId}::uuid, 'active')`;
  await owner`
    insert into identity.facilities
      (id, facility_type, name_ar, name_en, facility_status, governorate_code, city, district, address_line, created_by_person_id)
    values (${facilityId}::uuid, 'clinic', 'Synthetic', 'Synthetic', 'active', '01', 'Synthetic', 'Synthetic',
            'Synthetic', ${actorPersonId}::uuid)
  `;
  const initial = {
    personId,
    userId,
    facilityId,
    lane: input.lane,
    designationVersion: 1,
    validFrom: input.validFrom,
    validUntil: input.validUntil,
  };
  const payload = (revision) => ({
    kind: 'import',
    revision: revision + offset,
    designations: [initial],
  });
  const applyRevision = (revision) => apply(payload(revision));
  await applyRevision(input.rosterRevision);
  const actorScope = {
    ...config,
    personId,
    userId,
    facilityId,
    lane: input.lane,
    attendingPersonId: id(input.attendingPerson),
    otherReviewerPersonId: id(input.otherReviewerPerson),
    actionAt,
  };
  const read = async (candidate = actorScope) => {
    const inTransaction = () =>
      api.begin(async (tx) => {
        const capture = await retainSourceCapture(tx, candidate);
        await capture.generation(scope);
        await tx`select set_config('shifaa.person_id', ${personId}, true),
                    set_config('shifaa.principal', ${userId}, true),
                    set_config('shifaa.facility_id', ${facilityId}, true)`;
        return readCurrentReviewerDesignation(tx, candidate);
      });
    if (candidate.deploymentId === config.deploymentId) return inTransaction();
    await assert.rejects(inTransaction, { code: '42501' });
    return null;
  };
  last = { read, personId, userId, designation: initial };
  return {
    async hasDesignation(request) {
      const found = await read({
        ...actorScope,
        deploymentId:
          request.deployment === input.deployment ? config.deploymentId : id(request.deployment),
        personId: id(request.person),
        userId: id(request.user),
        facilityId: id(request.facility),
        lane: request.lane,
      });
      return found !== null;
    },
    async revokeDesignation(at) {
      assert.equal(at, actionAt);
      const { validFrom, validUntil, ...designation } = initial;
      const before = await generation();
      const revocation = { kind: 'revoke', revision: input.rosterRevision + offset, designation };
      await apply(revocation);
      assert.equal(await generation(), before + 1n);
      const roster = await readFeature012Roster(config, session);
      assert.equal(
        roster.manifestDigest,
        digestFeature012Roster(config, payload(input.rosterRevision)),
      );
      const [revoked] = roster.designations;
      assert.ok(revoked.revokedAt);
      assert.equal(revoked.revocationRef, actorPersonId);
      assert.equal(revoked.revocationManifestDigest, digestFeature012Roster(config, revocation));
      const [audit] = await owner`
        select count(*)::int as count from audit.events
        where action_code = 'f012_roster.revoke' and actor_person_id = ${actorPersonId}::uuid
          and resource_version = ${revocation.revision}
      `;
      assert.equal(audit.count, 1);
    },
    async approvedManifest(revision) {
      return {
        rosterRevision: revision,
        manifestDigest: digestFeature012Roster(config, payload(revision)),
        ownerApproved: true,
      };
    },
    async activateManifest(approval) {
      const before = await generation();
      await provisionFeature012Roster(
        config,
        source(approval.ownerApproved ? approval.manifestDigest : null),
        session,
        payload(approval.rosterRevision),
        { dryRun: false },
      );
      assert.equal(await generation(), before + 1n);
    },
    async activeRevision() {
      return (await readFeature012Roster(config, session)).revision - offset;
    },
  };
});

it('denies the roster binding after the original account is replaced on the existing person', async () => {
  assert.ok(await last.read());
  await owner`update identity.people set user_id = ${randomUUID()}::uuid where id = ${last.personId}::uuid`;
  assert.equal(await last.read(), null);
  await owner`update identity.people set user_id = ${last.userId}::uuid where id = ${last.personId}::uuid`;
  assert.ok(await last.read());
});

it('denies a manifest with an unrecognized facility or an invalid designation lane', async () => {
  const baseline = await readFeature012Roster(config, session);
  const before = await generation();
  const designation = {
    personId: last.personId,
    userId: last.userId,
    facilityId: randomUUID(),
    lane: 'pharmacist',
    designationVersion: 1,
    validFrom: '2030-04-05T07:00:00.000Z',
    validUntil: '2030-04-05T09:00:00.000Z',
  };
  const payload = { kind: 'import', revision: baseline.revision + 1, designations: [designation] };
  await assert.rejects(apply(payload), /roster operation denied/);
  await assert.rejects(
    async () => apply({ ...payload, designations: [{ ...designation, lane: 'attending' }] }),
    /roster operation denied/,
  );
  assert.equal((await readFeature012Roster(config, session)).revision, baseline.revision);
  assert.equal(await generation(), before);
});

it('dry-runs a trusted empty manifest and commits only when explicitly requested', async () => {
  const baseline = await readFeature012Roster(config, session);
  assert.equal(baseline.approvedByRef, actorPersonId);
  assert.deepEqual(baseline.designations, [
    {
      ...last.designation,
      revokedAt: null,
      revocationRef: null,
      revocationManifestDigest: null,
    },
  ]);
  const before = await generation();
  const empty = { kind: 'import', revision: baseline.revision + 1, designations: [] };
  const dry = await apply(empty, { dryRun: true });
  assert.deepEqual(dry, {
    dryRun: true,
    revision: empty.revision,
    digest: digestFeature012Roster(config, empty),
  });
  assert.equal((await readFeature012Roster(config, session)).revision, baseline.revision);
  assert.equal(await generation(), before);
  await apply(empty);
  const readback = await readFeature012Roster(config, session);
  assert.equal(readback.manifestDigest, dry.digest);
  assert.deepEqual(readback.designations, []);
  assert.equal(await generation(), before + 1n);
  assert.equal(await last.read(), null);
});

it('rolls back a version appended without the atomic generation advance', async () => {
  const baseline = await readFeature012Roster(config, session);
  const before = await generation();
  await assert.rejects(
    owner.begin(async (tx) => {
      await tx`select platform.f012_roster_writer_v1(${config.deploymentId}::uuid, ${config.admissionEpoch}::uuid)`;
      await tx`
      insert into clinical.f012_reviewer_roster_versions
        (deployment_id, admission_epoch, revision, manifest_digest, approved_by_ref)
      values (${config.deploymentId}::uuid, ${config.admissionEpoch}::uuid, ${baseline.revision + 1},
        ${'f'.repeat(64)}, ${actorPersonId}::uuid)
    `;
    }),
    { code: '23514' },
  );
  assert.equal((await readFeature012Roster(config, session)).revision, baseline.revision);
  assert.equal(await generation(), before);
});

it('retains a roster read before publishing the next generation on a separate session', async () => {
  const baseline = await readFeature012Roster(config, session);
  const before = await generation();
  const empty = { kind: 'import', revision: baseline.revision + 1, designations: [] };
  let writer;
  try {
    await api.begin(async (tx) => {
      const capture = await retainSourceCapture(tx, config);
      assert.equal(await capture.generation(scope), before);
      writer = apply(empty).then(
        (result) => ({ result }),
        (error) => ({ error }),
      );
      const deadline = Date.now() + 3000;
      let waiting = false;
      while (!waiting && Date.now() < deadline) {
        const [observed] = await tx`
          select exists (
            select from pg_catalog.pg_stat_activity a
            where pg_catalog.pg_backend_pid() = any(pg_catalog.pg_blocking_pids(a.pid))
          ) as waiting
        `;
        waiting = observed.waiting;
        if (!waiting) await delay(40);
      }
      assert.equal(waiting, true, 'offline roster writer waits for the retained reader');
      assert.equal(await capture.generation(scope), before);
    });
  } finally {
    const observed = await writer;
    if (observed?.error) throw observed.error;
  }
  assert.equal((await readFeature012Roster(config, session)).revision, empty.revision);
  assert.equal(await generation(), before + 1n);
});
