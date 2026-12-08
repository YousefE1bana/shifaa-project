import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import postgres, { type TransactionSql } from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createPostgresFeature012Coordinator } from '../src/adapters/postgres/feature-012-receipts.js';
import { PostgresIdempotencyStore } from '../src/adapters/postgres/idempotency-store.js';
import { PostgresIdentityContinuityService } from '../src/adapters/postgres/identity-continuity-service.js';
import { PostgresIdentityRepository } from '../src/adapters/postgres/identity-repository.js';
import { SupabaseAuthIssuer } from '../src/adapters/supabase-auth.js';
import {
  Feature012CommitUncertain,
  Feature012DependencyChanged,
  type Feature012Mutation,
} from '../src/modules/feature-012/coordinator.js';
import { verifyNativeAuthorityContext } from '../src/modules/feature-012/native-authority.js';
import { createLocalFeature012PayloadProtection } from '../src/modules/feature-012/protection.js';
import { ApiPolicyError } from '../src/modules/identity-onboarding/errors.js';
import { idempotencyScopeHash } from '../src/platform/idempotency.js';

type Coordinator = ReturnType<typeof createPostgresFeature012Coordinator>;
type Mutation = Parameters<Coordinator['execute']>[0];
type Fixture = {
  subject: string;
  session: string;
  token: string;
  person: string;
  instance: string;
};

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error('Missing admitted coordinator fixture configuration');
  return value;
}

describe.skipIf(!process.env['F012_COORDINATOR_SYSTEM'])('installed T017 coordinator', () => {
  const content = { producer: 'f011_content_status', scope: 'deployment' } as const;
  const roster = { producer: 'f012_reviewer_roster', scope: 'deployment' } as const;
  const route = '/synthetic/f012/coordinator/:resource';
  const facilityId = randomUUID();
  const caseId = randomUUID();
  const issuer = 'http://auth:9999';
  const body = new TextEncoder().encode('{"synthetic":"نتيجة"}');
  const protection = createLocalFeature012PayloadProtection(
    'synthetic-coordinator',
    randomBytes(32),
  );
  let owner: ReturnType<typeof postgres>;
  let repository: PostgresIdentityRepository;
  let coordinator: Coordinator;
  let auth: SupabaseAuthIssuer;
  let participants: Fixture[];
  let deploymentId: string;
  let admissionEpoch: string;

  beforeAll(async () => {
    const system = required('F012_COORDINATOR_SYSTEM');
    deploymentId = required('F012_COORDINATOR_DEPLOYMENT');
    admissionEpoch = required('F012_COORDINATOR_EPOCH');
    owner = postgres({
      host: 'db',
      database: 'postgres',
      username: 'supabase_admin',
      password: required('F012_COORDINATOR_OWNER'),
      max: 1,
      connect_timeout: 5,
    });
    const [database] = await owner<{ system: string }[]>`
      select system_identifier::text as system from pg_catalog.pg_control_system()`;
    expect(database?.system).toBe(system);
    repository = new PostgresIdentityRepository(
      'postgresql://shifaa_api:' + required('F012_CORE_API_PASSWORD') + '@db:5432/postgres',
    );
    coordinator = createPostgresFeature012Coordinator({
      repository,
      continuity: new PostgresIdentityContinuityService(repository, randomBytes(32), 'ci'),
      idempotency: new PostgresIdempotencyStore(repository, randomBytes(32)),
      protection,
      role: 'CLN',
    });
    auth = new SupabaseAuthIssuer({
      url: issuer,
      jwksUrl: issuer + '/.well-known/jwks.json',
      issuer,
      audience: 'authenticated',
      anonKey: 'unused-disposable-anon-key',
    });
    const fixtures = JSON.parse(
      readFileSync('/tmp/f012-admission-fixtures.json', 'utf8'),
    ) as Fixture[];
    participants = await Promise.all(
      fixtures.slice(0, 2).map(async (fixture) => {
        const header = JSON.parse(
          Buffer.from(fixture.token.split('.')[0]!, 'base64url').toString(),
        );
        if (header.alg !== 'ES256' || header.kid !== required('F012_COORDINATOR_SIGNER')) {
          throw new Error('Unexpected disposable issuer key');
        }
        const [binding] = await owner<{ person: string; instance: string }[]>`
        select people.id as person, users.instance_id as instance
        from identity.people as people
        join auth.users as users on users.id = people.user_id
        where users.id = ${fixture.subject}::uuid`;
        if (!binding) throw new Error('Synthetic account binding is missing');
        await owner`insert into f012_admission.coordinator_authority values
        (${binding.person}::uuid, ${facilityId}::uuid, true)`;
        return { ...fixture, ...binding };
      }),
    );
    const [role] = await repository.withRawTransaction(
      (tx) => tx`
      select session_user as "login", current_user as "role",
        r.rolsuper as superuser, r.rolbypassrls as bypass
      from pg_roles r where r.rolname = current_user`,
    );
    expect(role).toEqual({
      login: 'shifaa_api',
      role: 'shifaa_api',
      superuser: false,
      bypass: false,
    });
  }, 15_000);

  afterAll(async () => {
    await Promise.all([owner?.end(), repository?.close()]);
  });

  function context(fixture: Fixture, action = 'syntheticMutation', personId = fixture.person) {
    return verifyNativeAuthorityContext(
      auth,
      fixture.token,
      {
        personId,
        deploymentId,
        admissionEpoch,
        instanceId: fixture.instance,
        facilityId,
        caseId,
        action,
        purpose: 'synthetic.feature012',
      },
      'workforce_sensitive',
    );
  }

  async function attempt(fixture = participants[0]!) {
    const bound = await context(fixture);
    const targetId = randomUUID();
    const requestScope = randomUUID();
    const requestId = randomUUID();
    const key = randomUUID();
    const assignment = randomUUID();
    const trail: string[] = [];
    const transactions: string[] = [];
    const times: string[] = [];
    const observe = async (tx: TransactionSql, phase: string) => {
      const [row] = await tx<{ transaction: string }[]>`
        select pg_backend_pid()::text || '/' || pg_current_xact_id()::text as transaction`;
      if (!row) throw new Error('Missing transaction identity');
      trail.push(phase);
      transactions.push(row.transaction);
    };
    const retain = (
      tx: TransactionSql,
      phase: string,
      replay: { targetId: string } | undefined,
    ) => {
      if (replay) expect(replay.targetId).toBe(targetId);
      return observe(tx, replay ? 'replay-' + phase : phase);
    };
    const mutation: Mutation = {
      context: bound,
      request: {
        method: 'POST',
        route,
        resourceId: requestScope,
        key,
        action: bound.action,
        body: { test: 1 },
      },
      sources: [roster, content],
      async retainF011(tx, sources, replay) {
        expect(sources.map(({ source }) => source)).toEqual([content, roster]);
        await retain(tx, 'f011', replay);
      },
      retainAggregates: (tx, replay) => retain(tx, 'aggregates', replay),
      retainAuthority: (tx, replay) => retain(tx, 'authority', replay),
      retainProjection: (tx, replay) => retain(tx, 'projection', replay),
      async capture(tx, sources) {
        await observe(tx, 'capture');
        return sources.map(({ source }) => ({ source, memberCount: 0, complete: true }));
      },
      async requireCurrent(tx, phase, actionAt, replay) {
        if (phase === 'replay') expect(replay?.targetId).toBe(targetId);
        await observe(tx, phase);
        times.push(actionAt);
        const [row] = await tx<{ allowed: boolean }[]>`
          select allowed from f012_admission.coordinator_authority
          where person = ${bound.personId}::uuid and facility = ${bound.facilityId}::uuid`;
        if (!row?.allowed)
          throw new ApiPolicyError('access-denied', 403, 'Current authority is required.');
      },
      async authorizeReplay(tx, original) {
        await observe(tx, 'disclosure');
        expect(original).toMatchObject({
          targetId,
          targetVersion: 1,
          binding: {
            personId: bound.personId,
            facilityId,
            caseId,
            assignmentId: assignment,
            rosterRevision: 2,
          },
        });
      },
      async apply(tx, _at, advance) {
        await observe(tx, 'apply');
        await tx`insert into f012_admission.coordinator_effects values (${targetId}::uuid, ${bound.personId}::uuid)`;
        await advance(content);
        return {
          targetId,
          targetVersion: 1,
          status: 201,
          requestId,
          language: 'ar-EG',
          etag: '"1"',
          body,
          evidenceDigest: 'a'.repeat(64),
          assignmentId: assignment,
          rosterRevision: 2,
        };
      },
      async appendAudit(tx, effect) {
        await observe(tx, 'audit');
        await repository.appendAudit({
          actorPersonId: bound.personId,
          action: 'identity.profile.updated',
          resourceType: 'person',
          resourceId: bound.personId,
          requestId: effect.requestId,
          outcome: 'allowed',
        });
      },
      async appendOutbox(tx, effect) {
        await observe(tx, 'outbox');
        await repository.appendOutbox({
          eventType: 'identity.verification.changed',
          aggregateId: effect.targetId,
          payload: { version: '1' },
        });
      },
    };
    async function inspect() {
      const hashedKey = idempotencyScopeHash('f012-key', JSON.stringify([requestScope, key]));
      const [counts] = await owner`
        select (select count(*)::int from f012_admission.coordinator_effects where id = ${targetId}::uuid) as effect,
          (select count(*)::int from audit.events where request_id = ${requestId}::uuid) as audit,
          (select count(*)::int from platform.outbox_events where aggregate_id = ${targetId}::uuid) as outbox,
          (select count(*)::int from platform.idempotency_records where key_hash = ${hashedKey}) as idempotency,
          (select state from platform.idempotency_records where key_hash = ${hashedKey}) as state`;
      return counts;
    }
    return { mutation, trail, transactions, times, inspect, key, targetId, requestId };
  }

  async function generation() {
    const [read] = await owner<
      { generation: string }[]
    >`select generation::text from clinical.safety_source_generations
      where deployment_id = ${deploymentId}::uuid and admission_epoch = ${admissionEpoch}::uuid
        and producer_key = ${content.producer} and scope_key = ${content.scope}`;
    if (!read) throw new Error('Missing synthetic source generation');
    return BigInt(read.generation);
  }

  const none = { effect: 0, audit: 0, outbox: 0, idempotency: 0, state: null };
  const committed = { effect: 1, audit: 1, outbox: 1, idempotency: 1, state: 'completed' };
  type Operation = Feature012Mutation<TransactionSql, Mutation['sources'][number]>;

  it('commits ordered effects and a protected canonical tuple in one transaction', async () => {
    const test = await attempt();
    const prior = await generation();
    const receipt = await coordinator.execute(test.mutation);
    expect(receipt).toMatchObject({
      targetId: test.targetId,
      requestId: test.requestId,
      body,
      status: 201,
      language: 'ar-EG',
      etag: '"1"',
    });
    expect(test.trail).toEqual([
      'f011',
      'aggregates',
      'authority',
      'projection',
      'capture',
      'effect',
      'apply',
      'audit',
      'outbox',
      'receipt',
    ]);
    expect(new Set(test.transactions).size).toBe(1);
    expect(test.times).toHaveLength(2);
    expect(test.times[1]! > test.times[0]!).toBe(true);
    expect(await test.inspect()).toEqual(committed);
    expect(await generation()).toBe(prior + 1n);
    const [stored] = await owner<{ body: string; headers: unknown; expires: string }[]>`
        select response_body::text as body, response_headers as headers, expires_at::text as expires
      from platform.idempotency_records where resource_id = ${test.targetId}::uuid`;
    expect(stored?.body).toContain('F012_PAYLOAD_AES_256_GCM_V1');
    expect(stored?.body).not.toContain(test.requestId);
    expect(stored?.body).not.toContain(Buffer.from(body).toString('base64'));
    expect(stored).toMatchObject({ expires: 'infinity', headers: null });
  });

  it('rolls back all effects when PostgreSQL fails before commit', async () => {
    const test = await attempt();
    const prior = await generation();
    const requireCurrent: Operation['requireCurrent'] = async (tx, phase, at, replay) => {
      await test.mutation.requireCurrent(tx, phase, at, replay);
      if (phase === 'receipt') await tx`select 1 / 0`;
    };
    await expect(coordinator.execute({ ...test.mutation, requireCurrent })).rejects.toMatchObject({
      code: '22012',
    });
    expect(test.trail).toContain('outbox');
    expect(await test.inspect()).toEqual(none);
    expect(await generation()).toBe(prior);
  });

  it('preserves a commit after response loss and reconciles exactly the original request', async () => {
    const test = await attempt();
    const transact = repository.withRawTransaction.bind(repository);
    const lost = vi.spyOn(repository, 'withRawTransaction').mockImplementationOnce(async (work) => {
      await transact(work);
      throw new Error('Synthetic post-commit response loss');
    });
    try {
      await expect(coordinator.execute(test.mutation)).rejects.toBeInstanceOf(
        Feature012CommitUncertain,
      );
      expect(lost).toHaveBeenCalledTimes(1);
    } finally {
      lost.mockRestore();
    }
    expect(await test.inspect()).toEqual(committed);
    test.trail.length = 0;
    const recovered = await coordinator.reconcile(test.mutation);
    expect(recovered).toMatchObject({
      targetId: test.targetId,
      requestId: test.requestId,
      body,
      status: 201,
      language: 'ar-EG',
      etag: '"1"',
    });
    expect(test.trail).toEqual([
      'replay-f011',
      'replay-aggregates',
      'replay-authority',
      'replay-projection',
      'replay',
      'disclosure',
      'replay',
    ]);
    expect(await test.inspect()).toEqual(committed);
  });

  it('does not reserve or apply an operation while looking up a missing key', async () => {
    const test = await attempt();
    await expect(coordinator.reconcile(test.mutation)).rejects.toMatchObject({ status: 503 });
    expect(test.trail).not.toContain('apply');
    expect(await test.inspect()).toEqual(none);
  });

  it('rejects changed body, If-Match, and action for the original key', async () => {
    const test = await attempt();
    const { request } = test.mutation;
    await coordinator.execute(test.mutation);
    await expect(
      coordinator.reconcile({ ...test.mutation, request: { ...request, body: { test: 2 } } }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      coordinator.execute({ ...test.mutation, request: { ...request, ifMatch: '"2"' } }),
    ).rejects.toMatchObject({ status: 409 });
    const changed = await context(participants[0]!, 'otherSyntheticMutation');
    await expect(
      coordinator.reconcile({
        ...test.mutation,
        context: changed,
        request: { ...request, action: changed.action },
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(await test.inspect()).toEqual(committed);
  });

  it('requires current local authority before disclosure or a key conflict', async () => {
    const test = await attempt();
    const person = test.mutation.context.personId;
    await coordinator.execute(test.mutation);
    await owner`update f012_admission.coordinator_authority set allowed = false where person = ${person}::uuid`;
    try {
      test.trail.length = 0;
      await expect(coordinator.reconcile(test.mutation)).rejects.toMatchObject({ status: 403 });
      await expect(
        coordinator.reconcile({
          ...test.mutation,
          request: { ...test.mutation.request, body: { test: 2 } },
        }),
      ).rejects.toMatchObject({ status: 403 });
      expect(test.trail).not.toContain('disclosure');
      expect(await test.inspect()).toEqual(committed);
    } finally {
      await owner`update f012_admission.coordinator_authority set allowed = true where person = ${person}::uuid`;
    }
  });

  it('requires a matching native account and keeps the original record isolated', async () => {
    const test = await attempt();
    await coordinator.execute(test.mutation);
    const other = participants[1]!;
    const mismatched = await context(other, test.mutation.request.action, participants[0]!.person);
    await expect(
      coordinator.reconcile({ ...test.mutation, context: mismatched }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      coordinator.reconcile({ ...test.mutation, context: await context(other) }),
    ).rejects.toMatchObject({ status: 503 });
    expect(await test.inspect()).toEqual(committed);
  });

  it('rejects tampered protected receipt bytes and targets before retaining replay rows', async () => {
    const invalidEnvelope = await attempt();
    const invalidTarget = await attempt();
    await coordinator.execute(invalidEnvelope.mutation);
    await coordinator.execute(invalidTarget.mutation);
    await owner`update platform.idempotency_records
      set response_body = jsonb_set(response_body, '{authTag}', '"AAAAAAAAAAAAAAAAAAAAAA"')
      where resource_id = ${invalidEnvelope.targetId}::uuid`;
    await owner`update platform.idempotency_records
      set resource_id = ${randomUUID()}::uuid where resource_id = ${invalidTarget.targetId}::uuid`;
    for (const stored of [invalidEnvelope, invalidTarget]) {
      stored.trail.length = 0;
      await expect(coordinator.reconcile(stored.mutation)).rejects.toMatchObject({ status: 503 });
      expect(stored.trail).toEqual([]);
      expect(await stored.inspect()).toEqual(committed);
    }
  });

  it('rejects incomplete and oversized captures and leaves no effect', async () => {
    const test = await attempt();
    for (const capture of [
      async () => [{ source: content, complete: true, memberCount: 0 }],
      async () => [
        { source: content, complete: false, memberCount: 0 },
        { source: roster, complete: true, memberCount: 0 },
      ],
      async () => [
        { source: content, complete: true, memberCount: 10_001 },
        { source: roster, complete: true, memberCount: 0 },
      ],
    ]) {
      await expect(coordinator.execute({ ...test.mutation, capture })).rejects.toMatchObject({
        status: 503,
      });
      expect(await test.inspect()).toEqual(none);
    }
  });

  it('retries a changed lower-rank dependency in a fresh transaction', async () => {
    const test = await attempt();
    let attempts = 0;
    const retainF011: Operation['retainF011'] = async (tx, sources, replay) => {
      await test.mutation.retainF011(tx, sources, replay);
      if (++attempts === 1) throw new Feature012DependencyChanged();
    };
    await coordinator.execute({ ...test.mutation, retainF011 });
    expect(attempts).toBe(2);
    expect(new Set(test.transactions).size).toBe(2);
    expect(await test.inspect()).toEqual(committed);
  });

  it('retries only whole confirmed-aborted transactions and enforces the attempt bound', async () => {
    const test = await attempt();
    const prior = await generation();
    let attempts = 0;
    const requireCurrent: Operation['requireCurrent'] = async (tx, phase, at, replay) => {
      await test.mutation.requireCurrent(tx, phase, at, replay);
      if (phase === 'receipt') {
        attempts++;
        await tx`do $$ begin raise exception 'synthetic transient failure' using errcode = '40001'; end $$`;
      }
    };
    await expect(coordinator.execute({ ...test.mutation, requireCurrent })).rejects.toMatchObject({
      status: 503,
    });
    expect(attempts).toBe(3);
    expect(new Set(test.transactions).size).toBe(3);
    expect(await test.inspect()).toEqual(none);
    expect(await generation()).toBe(prior);
  });

  it('bounds admission wait against an independent locked connection', async () => {
    const test = await attempt();
    const released = Promise.withResolvers<void>();
    const ready = Promise.withResolvers<void>();
    const holder = owner.begin(async (tx) => {
      await tx`select 1 from platform.f012_source_admission where deployment_id = ${deploymentId}::uuid for update`;
      ready.resolve();
      await released.promise;
    });
    try {
      await Promise.race([ready.promise, holder]);
      await expect(coordinator.execute(test.mutation)).rejects.toMatchObject({ status: 503 });
      expect(test.trail).toEqual([]);
    } finally {
      released.resolve();
      await holder;
    }
    expect(await test.inspect()).toEqual(none);
  }, 10_000);

  it('commits only once for concurrent requests using the same key', async () => {
    const test = await attempt();
    const before = await generation();
    const [first, second] = await Promise.all([
      coordinator.execute(test.mutation),
      coordinator.execute(test.mutation),
    ]);
    expect(first).toEqual(second);
    expect(test.trail.filter((phase) => phase === 'apply')).toHaveLength(1);
    expect(test.trail.filter((phase) => phase === 'disclosure')).toHaveLength(1);
    expect(new Set(test.transactions).size).toBe(2);
    expect(await generation()).toBe(before + 1n);
    expect(await test.inspect()).toEqual(committed);
  });

  it('rolls back when the database transaction reaches the total action budget', async () => {
    const test = await attempt();
    const apply: Operation['apply'] = async (tx, at, advance) => {
      const effect = await test.mutation.apply(tx, at, advance);
      await tx`select pg_sleep(6)`;
      return effect;
    };
    const before = await generation();
    await expect(coordinator.execute({ ...test.mutation, apply })).rejects.toMatchObject({
      status: 503,
    });
    expect(test.trail.filter((phase) => phase === 'apply')).toHaveLength(1);
    expect(await generation()).toBe(before);
    expect(await test.inspect()).toEqual(none);
  }, 12_000);

  it('rejects entry inside another transaction so it cannot commit out of order', async () => {
    const test = await attempt();
    const expired = await repository.withRawTransaction(async () => {
      await expect(coordinator.execute(test.mutation)).rejects.toThrow('outermost transaction');
      return AsyncLocalStorage.snapshot();
    });
    await expired(() =>
      expect(coordinator.execute(test.mutation)).rejects.toThrow('active repository transaction'),
    );
    expect(test.trail).toEqual([]);
    expect(await test.inspect()).toEqual(none);
  });

  it('denies original-key reconciliation after native logout', async () => {
    const fixture = participants[1]!;
    const test = await attempt(fixture);
    await coordinator.execute(test.mutation);
    const response = await fetch(issuer + '/logout?scope=local', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + fixture.token },
      signal: AbortSignal.timeout(5_000),
    });
    expect(response.status).toBe(204);
    test.trail.length = 0;
    await expect(coordinator.reconcile(test.mutation)).rejects.toMatchObject({ status: 403 });
    expect(test.trail).toEqual([]);
    expect(await test.inspect()).toEqual(committed);
  });
});
