import type { TransactionSql } from 'postgres';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { verifyNativeAuthorityContext } from '../../modules/feature-012/native-authority.js';
import { PostgresIdentityContinuityService } from './identity-continuity-service.js';
import { PostgresIdentityRepository } from './identity-repository.js';

const { begin } = vi.hoisted(() => ({
  begin: vi.fn<(work: (tx: TransactionSql) => Promise<unknown>) => Promise<unknown>>(),
}));

vi.mock('postgres', () => ({ default: () => ({ begin }) }));

const profile = 'subject_projection_read';
const subjects = {
  subjectId: '74120000-0000-4000-8000-000000000010',
  sessionId: '74120000-0000-4000-8000-000000000011',
};

async function setup() {
  const repository = new PostgresIdentityRepository('database-free-transaction-fixture');
  const service = new PostgresIdentityContinuityService(repository, new Uint8Array(32), 'ci');
  const context = await verifyNativeAuthorityContext(
    { verifyAccessToken: async () => ({ ...subjects, aal: 1, amr: [], expiresAt: 2_000_000_000 }) },
    'synthetic-token',
    {
      deploymentId: '74120000-0000-4000-8000-000000000022',
      admissionEpoch: '74120000-0000-4000-8000-000000000023',
      instanceId: '74120000-0000-4000-8000-000000000024',
      personId: '74120000-0000-4000-8000-000000000021',
      action: 'getPrescription',
      facilityId: null,
      purpose: 'synthetic.feature012',
      caseId: null,
    },
    profile,
  );
  const query = vi.fn(async () => []);
  const tx = query as unknown as TransactionSql;
  begin.mockImplementation((work) => work(tx));
  return { repository, service, context, tx, query };
}

describe('F012 repository transaction lifecycle', () => {
  beforeEach(() => {
    begin.mockReset();
  });

  it('rejects a detached handle before opening a transaction or issuing SQL', async () => {
    const { service, context, tx, query } = await setup();

    await expect(service.retain(tx, context, profile)).rejects.toThrow(
      'Native authority requires the active repository transaction.',
    );
    expect(begin).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  it('rejects guarded work without an open repository transaction', async () => {
    const { service, query } = await setup();
    const work = vi.fn(async () => undefined);

    await expect(service.withNativeAuthorityTransaction(work)).rejects.toThrow(
      'Native authority requires the active repository transaction.',
    );
    expect(begin).not.toHaveBeenCalled();
    expect(work).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  it('rejects starting guarded work from an inherited closed repository scope', async () => {
    const { repository, service, query } = await setup();
    const release = Promise.withResolvers<void>();
    const work = vi.fn(async () => undefined);
    const deferred = await repository.withRawTransaction(async () => ({
      result: release.promise.then(() => service.withNativeAuthorityTransaction(work)),
    }));
    const rejected = expect(deferred.result).rejects.toThrow(
      'Native authority requires the active repository transaction.',
    );

    release.resolve();
    await rejected;
    expect(begin).toHaveBeenCalledTimes(1);
    expect(work).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  it('rejects retention after the owning transaction settles even if its guard callback is pending', async () => {
    const { repository, service, context, query } = await setup();
    const release = Promise.withResolvers<void>();
    const deferred = await repository.withRawTransaction(async () => ({
      result: service.withNativeAuthorityTransaction(async (tx) => {
        await release.promise;
        await service.retain(tx, context, profile);
      }),
    }));
    const rejected = expect(deferred.result).rejects.toThrow(
      'Native authority requires the active repository transaction.',
    );

    release.resolve();
    await rejected;
    expect(begin).toHaveBeenCalledTimes(1);
    expect(query).not.toHaveBeenCalled();
  });

  it('runs both retention queries on the handle supplied by the active repository', async () => {
    const { repository, service, context, query } = await setup();

    await repository.withRawTransaction((outer) =>
      service.withNativeAuthorityTransaction(async (tx) => {
        expect(tx).toBe(outer);
        await service.retain(tx, context, profile);
      }),
    );

    expect(begin).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it.each(['success', 'failure'] as const)(
    'rejects inherited scope after the repository callback ends in %s',
    async (outcome) => {
      const { repository, service, context, query } = await setup();
      const release = Promise.withResolvers<void>();
      const continued = Promise.withResolvers<unknown>();
      const callbackFailure = new Error('fixture callback failed');

      const work = repository.withRawTransaction(() =>
        service.withNativeAuthorityTransaction(async (tx) => {
          void release.promise.then(() => {
            continued.resolve(service.retain(tx, context, profile));
          });
          if (outcome === 'failure') throw callbackFailure;
        }),
      );

      if (outcome === 'failure') await expect(work).rejects.toBe(callbackFailure);
      else await work;
      const detached = expect(continued.promise).rejects.toThrow(
        'Native authority requires the active repository transaction.',
      );
      release.resolve();
      await detached;
      expect(begin).toHaveBeenCalledTimes(1);
      expect(query).not.toHaveBeenCalled();
    },
  );
});
