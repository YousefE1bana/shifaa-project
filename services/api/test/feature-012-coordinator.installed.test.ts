import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import postgres, { type TransactionSql } from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createPostgresFeature012Coordinator } from '../src/adapters/postgres/feature-012-receipts.js';
import { readCurrentReviewerDesignation } from '../src/adapters/postgres/feature-012-roster.js';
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
      max: 2,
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

  function context(
    fixture: Fixture,
    action = 'syntheticMutation',
    personId = fixture.person,
    epoch = admissionEpoch,
  ) {
    return verifyNativeAuthorityContext(
      auth,
      fixture.token,
      {
        personId,
        deploymentId,
        admissionEpoch: epoch,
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

  if (process.env['F012_RUN_FOUNDATION_CHECKPOINT'] === '1') {
    async function blockedSession(blocker: number, waiter?: number) {
      const deadline = performance.now() + 1_500;
      while (performance.now() < deadline) {
        const [observed] = await owner<{ pid: number; xid: string; wait: string }[]>`
          select pid, backend_xid::text as xid, wait_event_type as wait
          from pg_stat_activity
          where ${blocker} = any(pg_blocking_pids(pid))
            and (${waiter ?? null}::int is null or pid = ${waiter ?? null}::int)
            and wait_event_type = 'Lock'`;
        if (observed) return observed;
        await delay(20);
      }
      throw new Error('Expected PostgreSQL lock wait was not observed');
    }

    it('denies a verified native actor configured for an unadmitted epoch', async () => {
      const test = await attempt();
      const stale = await context(participants[0]!, undefined, undefined, randomUUID());
      await expect(coordinator.execute({ ...test.mutation, context: stale })).rejects.toMatchObject(
        { status: 403 },
      );
      expect(test.trail).toEqual([]);
      expect(await test.inspect()).toEqual(none);
    });

    it('denies an unadmitted source without creating effects or a receipt', async () => {
      const test = await attempt();
      const before = await generation();
      await expect(
        coordinator.execute({
          ...test.mutation,
          sources: [
            ...test.mutation.sources,
            { producer: 'f012_projection_policy', scope: 'deployment' },
          ],
        }),
      ).rejects.toMatchObject({ status: 403 });
      expect(test.trail).toEqual([]);
      expect(await test.inspect()).toEqual(none);
      expect(await generation()).toBe(before);
    });

    it('retries the original key in a fresh transaction after an actual inverse native lock deadlock', async () => {
      const fixture = participants[0]!;
      const test = await attempt(fixture);
      const before = await generation();
      const ready = Promise.withResolvers<number>();
      const continueWriter = Promise.withResolvers<void>();
      const nativeWriter = owner.begin(async (tx) => {
        await tx`set local statement_timeout = '4500ms'`;
        await tx`set local deadlock_timeout = '4s'`;
        await tx`select id from auth.sessions where id = ${fixture.session}::uuid for update`;
        const [row] = await tx<{ pid: number }[]>`select pg_backend_pid() as pid`;
        ready.resolve(row!.pid);
        await continueWriter.promise;
        await tx`select id from auth.users where id = ${fixture.subject}::uuid for update`;
      });

      const transact = repository.withRawTransaction.bind(repository);
      let abort = '';
      const first = vi
        .spyOn(repository, 'withRawTransaction')
        .mockImplementationOnce(async (work) => {
          try {
            return await transact(work);
          } catch (error) {
            if (error instanceof postgres.PostgresError) abort = error.code;
            expect(await test.inspect()).toEqual(none);
            expect(await generation()).toBe(before);
            throw error;
          }
        });

      let retry: ReturnType<Coordinator['execute']> | undefined;
      try {
        const holder = await Promise.race([ready.promise, nativeWriter.then(() => 0)]);
        expect(holder).toBeGreaterThan(0);
        retry = coordinator.execute(test.mutation);
        void retry.catch(() => {});
        const wait = await blockedSession(holder);
        expect(wait.pid).not.toBe(holder);
        continueWriter.resolve();
        await nativeWriter;
        const committedReceipt = await retry;
        expect(abort).toBe('40P01');
        expect(wait.xid).toMatch(/^\d+$/);
        expect(new Set(test.transactions).size).toBe(1);
        const finalXid = test.transactions[0]!.split('/')[1];
        expect(finalXid).not.toBe(wait.xid);
        expect(await coordinator.reconcile(test.mutation)).toEqual(committedReceipt);
        expect(await test.inspect()).toEqual(committed);
        expect(await generation()).toBe(before + 1n);
        console.info(
          'T021_FOUNDATION_TRACE ' +
            JSON.stringify({ case: 'native-deadlock', holder, wait, abort, finalXid }),
        );
      } finally {
        continueWriter.resolve();
        await Promise.allSettled([nativeWriter, retry]);
        first.mockRestore();
      }
    }, 12_000);

    it('serializes a guarded designation effect with offline revocation and denies later replay', async () => {
      const fixture = participants[0]!;
      const attending = participants[1]!;
      const versionId = randomUUID();
      const designationId = randomUUID();
      const test = await attempt(fixture);
      const readRosterGeneration = async (tx: TransactionSql) => {
        const [row] = await tx<{ generation: string }[]>`
          select platform.f012_roster_writer_v1(${deploymentId}::uuid, ${admissionEpoch}::uuid)::text as generation`;
        if (!row) throw new Error('Missing retained roster generation');
        return row.generation;
      };
      await owner.begin(async (tx) => {
        const prior = await readRosterGeneration(tx);
        await tx`insert into identity.facilities
          (id, facility_type, name_ar, name_en, facility_status, governorate_code, city, district, address_line, created_by_person_id)
          values (${facilityId}::uuid, 'clinic', 'عيادة اختبار', 'Synthetic foundation clinic', 'active',
                  'C', 'Cairo', 'Test', 'Synthetic address', ${fixture.person}::uuid)`;
        await tx`update identity.people set profile_status = 'active' where id = ${fixture.person}::uuid`;
        await tx`insert into clinical.f012_reviewer_roster_versions
          (id, deployment_id, admission_epoch, revision, manifest_digest, approved_by_ref)
          values (${versionId}::uuid, ${deploymentId}::uuid, ${admissionEpoch}::uuid, 2, repeat('a',64), ${attending.person}::uuid)`;
        await tx`insert into clinical.f012_reviewer_designations
          (id, roster_version_id, person_id, user_id, facility_id, lane, designation_version, valid_from, valid_until)
          values (${designationId}::uuid, ${versionId}::uuid, ${fixture.person}::uuid, ${fixture.subject}::uuid,
                  ${facilityId}::uuid, 'second_physician', 1,
                  statement_timestamp() - interval '1 day', statement_timestamp() + interval '1 day')`;
        await tx`select platform.f012_roster_writer_v1(${deploymentId}::uuid, ${admissionEpoch}::uuid, ${prior}::bigint)`;
      });

      const effectReady = Promise.withResolvers<number>();
      const finishEffect = Promise.withResolvers<void>();
      let revision: number | undefined;
      const requireCurrent: Operation['requireCurrent'] = async (tx, phase, at, replay) => {
        await test.mutation.requireCurrent(tx, phase, at, replay);
        const designation = await readCurrentReviewerDesignation(tx, {
          deploymentId,
          admissionEpoch,
          personId: fixture.person,
          userId: fixture.subject,
          facilityId,
          lane: 'second_physician',
          attendingPersonId: attending.person,
          otherReviewerPersonId: null,
          actionAt: at,
        });
        if (!designation)
          throw new ApiPolicyError('access-denied', 403, 'Current authority is required.');
        revision = designation.rosterRevision;
        if (phase === 'effect') {
          const [row] = await tx<{ pid: number }[]>`select pg_backend_pid() as pid`;
          effectReady.resolve(row!.pid);
          await finishEffect.promise;
        }
      };
      const mutation: Mutation = {
        ...test.mutation,
        requireCurrent,
        async apply(tx, at, advance) {
          const effect = await test.mutation.apply(tx, at, advance);
          if (revision !== 2) throw new Error('Unexpected current roster revision');
          return { ...effect, rosterRevision: revision };
        },
      };

      const pending = coordinator.execute(mutation);
      let revocation: Promise<unknown> | undefined;
      try {
        const holder = await Promise.race([effectReady.promise, pending.then(() => 0)]);
        expect(holder).toBeGreaterThan(0);
        const writerReady = Promise.withResolvers<number>();
        revocation = owner.begin(async (tx) => {
          await tx`set local statement_timeout = '4s'`;
          const [row] = await tx<{ pid: number }[]>`select pg_backend_pid() as pid`;
          writerReady.resolve(row!.pid);
          const prior = await readRosterGeneration(tx);
          await tx`update clinical.f012_reviewer_designations
            set revoked_at = clock_timestamp(), revocation_ref = ${attending.person}::uuid,
                revocation_manifest_digest = repeat('b', 64)
            where id = ${designationId}::uuid`;
          const [advanced] = await tx<{ generation: string }[]>`
            select platform.f012_roster_writer_v1(${deploymentId}::uuid, ${admissionEpoch}::uuid, ${prior}::bigint)::text as generation`;
          expect(advanced?.generation).toBe((BigInt(prior) + 1n).toString());
        });
        const writer = await Promise.race([writerReady.promise, revocation.then(() => 0)]);
        const wait = await blockedSession(holder, writer);
        expect(wait.pid).not.toBe(holder);
        finishEffect.resolve();
        const receipt = await pending;
        await revocation;
        expect(receipt.binding.rosterRevision).toBe(2);
        await expect(coordinator.reconcile(mutation)).rejects.toMatchObject({ status: 403 });
        const fresh = await attempt(fixture);
        await expect(
          coordinator.execute({ ...fresh.mutation, requireCurrent }),
        ).rejects.toMatchObject({ status: 403 });
        expect(await fresh.inspect()).toEqual(none);
        expect(await test.inspect()).toEqual(committed);
        expect(test.trail.filter((phase) => phase === 'apply')).toHaveLength(1);
        console.info(
          'T021_FOUNDATION_TRACE ' +
            JSON.stringify({ case: 'roster-revocation', holder, wait, replayDenied: true }),
        );
      } finally {
        finishEffect.resolve();
        await Promise.allSettled([pending, revocation]);
      }
    }, 12_000);
  }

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
