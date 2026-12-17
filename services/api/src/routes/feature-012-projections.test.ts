import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import type { Feature012UpdatePrescriptionDraft } from '@shifaa/contracts/feature-012';
import Fastify, { type FastifyInstance } from 'fastify';
import { describe, it } from 'vitest';

import {
  projectionUnavailable,
  type PostSignProjectionBody,
  type PostSignProjectionMutation,
} from '../modules/feature-012/projections.js';
import type { PrescribingScope } from '../modules/feature-012/prescriptions.js';
import { ApiPolicyError } from '../modules/identity-onboarding/errors.js';
import {
  registerFeature012PrescribingRoutes,
  type Feature012PrescribingRoutes,
} from './feature-012.js';

const resource = '80570000-0000-4000-8000-000000000001';
const revision = '80570000-0000-4000-8000-000000000002';
const releaseRef = '80570000-0000-4000-8000-000000000003';
const tag = '"ppc:' + resource + ':' + revision + ':1"';
const path = '/v1/prescriptions/' + resource;
const binding = {
  policyVersion: 'F012-VP-2/0.2.0',
  audience: 'subject',
  confirmation: true,
  expectedSignedRevisionRef: revision,
  expectedPrescriptionVersion: 4,
  expectedProjectionControlVersion: 1,
} as const;
const release = {
  ...binding,
  action: 'release_patient_projection',
  targets: { prescription: true },
} as const satisfies PostSignProjectionBody;
const withdraw = {
  ...binding,
  action: 'withdraw_patient_projection',
  releaseRefs: [releaseRef],
  reasonCategory: 'privacy_restriction',
} satisfies PostSignProjectionBody;

const headers = {
  authorization: ['Bearer', randomUUID()].join(' '),
  'x-purpose': 'care',
  'idempotency-key': 'synthetic-original-request-key',
  'accept-language': 'en-EG',
};

async function withApp(
  run: (app: FastifyInstance, observed: string[]) => Promise<void>,
  admitted = true,
  unavailable = false,
): Promise<void> {
  const app = Fastify();
  const observed: string[] = [];
  const draft: Feature012PrescribingRoutes['service']['updatePrescription'] = async (
    _request,
    body,
    match,
  ) => {
    assert.equal(match, '"4"');
    assert.ok(body.items.length > 0);
    observed.push('draft');
    throw new ApiPolicyError('version-conflict', 409, 'Draft dispatch probe.');
  };
  const postSignProjection: PostSignProjectionMutation = async (_request, command) => {
    assert.equal(command.ifMatch, tag);
    observed.push(command.body.action);
    if (unavailable) projectionUnavailable();
    throw new ApiPolicyError('access-denied', 403, 'Metadata dispatch probe.');
  };
  try {
    await registerFeature012PrescribingRoutes(app, {
      service: { updatePrescription: draft } as Feature012PrescribingRoutes['service'],
      ...(admitted ? { postSignProjection } : {}),
      async resolveScope(_token, action, id) {
        assert.equal(action, 'updatePrescription');
        assert.equal(id, resource);
        observed.push('scope');
        // Sentinel: this unit test never passes a response into the real
        // bound native service or claims a successful metadata mutation.
        return {} as PrescribingScope;
      },
    });
    await run(app, observed);
  } finally {
    await app.close();
  }
}

function send(app: FastifyInstance, body: object, match: string) {
  return app.inject({
    method: 'PATCH',
    url: path,
    payload: body,
    headers: { ...headers, 'if-match': match },
  });
}

describe('T057 PATCH dispatch (offline ports; no native authority)', () => {
  for (const body of [release, withdraw]) {
    it('selects only the exact closed ' + body.action + ' port', () =>
      withApp(async (app, observed) => {
        const reply = await send(app, body, tag);
        assert.equal(reply.statusCode, 403);
        assert.equal(reply.headers['cache-control'], 'private, no-store');
        assert.deepEqual(observed, ['scope', body.action]);
      }),
    );
  }

  it('keeps guarded repository unavailability neutral after dispatch', () =>
    withApp(
      async (app, observed) => {
        const reply = await send(app, release, tag);
        assert.equal(reply.statusCode, 503);
        assert.equal(reply.headers['cache-control'], 'private, no-store');
        assert.deepEqual(observed, ['scope', release.action]);
        assert.doesNotMatch(reply.body, /generation|could not|P0557/i);
      },
      true,
      true,
    ));

  // Use the repository's synthetic shape only. The stub never treats its
  // digest as actual evidence or submits it to a guarded service.
  const fixture = JSON.parse(
    readFileSync(
      new URL(
        '../../../../specs/012-prescription-safety-governed-overrides/readiness/engineering-fixtures.candidate.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ) as { cases: Omit<Feature012UpdatePrescriptionDraft['items'][number], 'inputSha256'>[] };
  const item = fixture.cases[0];
  assert.ok(item);
  const oldDraft: Feature012UpdatePrescriptionDraft = {
    items: [{ caseId: item.caseId, item: item.item, inputSha256: '1'.repeat(64) }],
    substitutionAllowed: false,
    expiresAt: '2026-11-12T10:00:00Z',
  };

  it('keeps the numeric draft dispatch unchanged', () =>
    withApp(async (app, observed) => {
      const reply = await send(app, oldDraft, '"4"');
      assert.equal(reply.statusCode, 409);
      assert.deepEqual(observed, ['scope', 'draft']);
    }));

  for (const [name, body, match] of [
    ['metadata with numeric tag', release, '"4"'],
    ['draft with metadata tag', oldDraft, tag],
    ['weak metadata tag', release, 'W/' + tag],
    ['multi-valued metadata tag', release, tag + ', "4"'],
    [
      'metadata tag mismatched with body CAS',
      { ...release, expectedProjectionControlVersion: 2 },
      tag,
    ],
    ['mixed draft and release', { ...oldDraft, ...release }, tag],
    [
      'metadata body with extra actor authority field',
      { ...release, actorPersonId: resource },
      tag,
    ],
    ['release and withdrawal mixed', { ...release, releaseRefs: [releaseRef] }, tag],
  ] as const) {
    it('rejects ' + name + ' before either port or scope lookup', () =>
      withApp(async (app, observed) => {
        const reply = await send(app, body, match);
        assert.equal(reply.statusCode, 400);
        assert.deepEqual(observed, []);
      }),
    );
  }

  it('returns unavailable before scope if the metadata writer has no verified admission', () =>
    withApp(async (app, observed) => {
      const reply = await send(app, release, tag);
      assert.equal(reply.statusCode, 503);
      assert.equal(reply.headers['cache-control'], 'private, no-store');
      assert.deepEqual(observed, []);
      const draftReply = await send(app, oldDraft, '"4"');
      assert.equal(draftReply.statusCode, 409);
      assert.deepEqual(observed, ['scope', 'draft']);
    }, false));
});
