import { randomUUID } from 'node:crypto';
import type { Feature012DiscoverQuery } from '@shifaa/contracts/feature-012';
import type { TransactionSql } from 'postgres';
import { expect, it } from 'vitest';
import { createLocalFeature012PayloadProtection } from '../../modules/feature-012/protection.js';
import { verifyNativeAuthorityContext } from '../../modules/feature-012/native-authority.js';
import { discoverNormalReviews } from './feature-012-review-discovery.js';

it('binds a review cursor to the verified identity, facility, filters and roster revision', async () => {
  const subjectId = randomUUID();
  const sessionId = randomUUID();
  const generated = {
    deploymentId: randomUUID(),
    admissionEpoch: randomUUID(),
    instanceId: randomUUID(),
    personId: randomUUID(),
    facilityId: randomUUID(),
    action: 'getOverrideReviewCases',
    purpose: 'care',
    caseId: null,
  } as const;
  const now = Math.floor(Date.now() / 1000);
  async function native(binding = generated, subject = subjectId, session = sessionId) {
    return verifyNativeAuthorityContext(
      {
        verifyAccessToken: async () => ({
          subjectId: subject,
          sessionId: session,
          aal: 2,
          expiresAt: now + 60,
          amr: [{ method: 'totp', timestamp: now }],
        }),
      },
      'synthetic-review-token',
      binding,
      'workforce_sensitive',
    );
  }
  const context = await native();
  const firstQuery = { view: 'discover', scope: 'eligible', lane: 'pharmacist', limit: 1 } as const;
  const protection = createLocalFeature012PayloadProtection(
    'review-cursor-test',
    new Uint8Array(32),
  );
  const requestId = randomUUID();
  const createdAt = '2026-11-15T05:00:00.123456Z';
  const overrideId = randomUUID();
  const firstPage = (async () => [
    {
      status: 'valid',
      roster_revision: 3,
      cases: [],
      next_created_at: createdAt,
      next_override_id: overrideId,
    },
  ]) as unknown as TransactionSql;
  const first = await discoverNormalReviews(
    firstPage,
    protection,
    { context, requestId },
    firstQuery,
  );
  const cursor = first.meta.nextCursor;
  expect(cursor).toEqual(expect.any(String));
  const nextQuery = { ...firstQuery, cursor: cursor! };
  const nextPage = (async (_strings: TemplateStringsArray, ...values: unknown[]) => {
    expect(values.slice(-3)).toEqual([createdAt, overrideId, 3]);
    return [
      {
        status: 'valid',
        roster_revision: 3,
        cases: [],
        next_created_at: null,
        next_override_id: null,
      },
    ];
  }) as unknown as TransactionSql;
  await expect(
    discoverNormalReviews(nextPage, protection, { context, requestId }, nextQuery),
  ).resolves.toEqual({ data: [], meta: { requestId, rosterRevision: 3 } });

  const transferred: [typeof context, Feature012DiscoverQuery][] = [
    [await native({ ...generated, personId: randomUUID() }, randomUUID()), nextQuery],
    [await native(generated, subjectId, randomUUID()), nextQuery],
    [await native({ ...generated, facilityId: randomUUID() }), nextQuery],
    [context, { ...nextQuery, scope: 'own' }],
    [context, { ...nextQuery, limit: 2 }],
  ];
  const unexpectedRead = (async () => {
    throw new Error('Transferred cursor reached the database');
  }) as unknown as TransactionSql;
  for (const [viewer, query] of transferred) {
    await expect(
      discoverNormalReviews(unexpectedRead, protection, { context: viewer, requestId }, query),
    ).rejects.toMatchObject({ status: 400, code: 'validation-failed' });
  }
  await expect(
    discoverNormalReviews(
      unexpectedRead,
      protection,
      { context, requestId },
      { ...nextQuery, lane: 'second_physician' },
    ),
  ).rejects.toMatchObject({ status: 403 });

  const changedRoster = (async (_strings: TemplateStringsArray, ...values: unknown[]) => {
    expect(values.at(-1)).toBe(3);
    return [{ status: 'conflict' }];
  }) as unknown as TransactionSql;
  await expect(
    discoverNormalReviews(changedRoster, protection, { context, requestId }, nextQuery),
  ).rejects.toMatchObject({ status: 409, code: 'version-conflict' });
});
