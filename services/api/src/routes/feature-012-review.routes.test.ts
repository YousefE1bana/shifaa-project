import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { verifyNativeAuthorityContext } from '../modules/feature-012/native-authority.js';
import type { createReviewService } from '../modules/feature-012/reviews.js';
import { ApiPolicyError } from '../modules/identity-onboarding/errors.js';
import { registerFeature012ReviewRoutes } from './feature-012.js';

const requestId = '11111111-1111-4111-8111-111111111111';
const overrideId = '22222222-2222-4222-8222-222222222222';
const issueId = '33333333-3333-4333-8333-333333333333';
const idempotencyKey = 'review-request-key-0001';

const auth = {
  verifyAccessToken: async () => ({
    subjectId: '44444444-4444-4444-8444-444444444444',
    sessionId: '55555555-5555-4555-8555-555555555555',
    aal: 2 as const,
    amr: [],
    expiresAt: Date.now() + 60_000,
  }),
};

const binding = {
  deploymentId: '66666666-6666-4666-8666-666666666666',
  admissionEpoch: '77777777-7777-4777-8777-777777777777',
  instanceId: '88888888-8888-4888-8888-888888888888',
  personId: '99999999-9999-4999-8999-999999999999',
  facilityId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  purpose: 'care',
  caseId: null,
};

function headers(extra: Record<string, string> = {}) {
  return {
    authorization: 'Bearer synthetic-token',
    'x-purpose': 'care',
    'accept-language': 'ar-EG',
    'x-request-id': requestId,
    ...extra,
  };
}

function receipt() {
  return {
    targetId: overrideId,
    targetVersion: 2,
    status: 200,
    requestId,
    language: 'ar-EG' as const,
    etag: '"2"',
    body: new TextEncoder().encode('{}'),
    evidenceDigest: 'a'.repeat(64),
  };
}

interface ReviewServiceStub {
  acknowledgeWarning: ReturnType<typeof vi.fn>;
  requestContraindicatedOverride: ReturnType<typeof vi.fn>;
  transitionOverrideReviewAssignment: ReturnType<typeof vi.fn>;
  decideOverride: ReturnType<typeof vi.fn>;
  getOverrideReviewCases: ReturnType<typeof vi.fn>;
}

describe('F012 review route composition', () => {
  let app: FastifyInstance;
  let service: ReviewServiceStub;

  beforeEach(async () => {
    service = {
      acknowledgeWarning: vi.fn(async () => ({ ...receipt(), status: 201, etag: undefined })),
      requestContraindicatedOverride: vi.fn(async () => ({
        ...receipt(),
        status: 201,
        etag: undefined,
      })),
      transitionOverrideReviewAssignment: vi.fn(async () => receipt()),
      decideOverride: vi.fn(async () => receipt()),
      getOverrideReviewCases: vi.fn(async () => ({
        data: [],
        meta: { requestId, rosterRevision: 1 },
      })),
    };
    app = Fastify({
      logger: false,
      genReqId: (request) => String(request.headers['x-request-id'] ?? 'synthetic-request'),
    });
    await registerFeature012ReviewRoutes(app, {
      service: service as unknown as ReturnType<typeof createReviewService>,
      resolveNative: async (_token, action, resourceId) =>
        verifyNativeAuthorityContext(
          auth,
          'synthetic-token',
          { ...binding, action, caseId: resourceId },
          'workforce_sensitive',
        ),
    });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  it('rejects discovery mixed with detail selectors', async () => {
    const response = await app.inject({
      method: 'GET',
      url: `/v1/override-review-cases?view=discover&lane=pharmacist&scope=eligible&overrideId=${overrideId}`,
      headers: headers(),
    });
    expect(response.statusCode).toBe(400);
    expect(response.headers['content-type']).toContain('application/problem+json');
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.json()).toMatchObject({ code: 'validation-failed', request_id: requestId });
    expect(service.getOverrideReviewCases).not.toHaveBeenCalled();
  });

  it('rejects duplicated or unknown query selectors', async () => {
    for (const query of [
      'view=discover&view=detail&lane=pharmacist',
      'view=discover&lane=pharmacist&scope=eligible&unexpected=1',
    ]) {
      const response = await app.inject({
        method: 'GET',
        url: `/v1/override-review-cases?${query}`,
        headers: headers(),
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('validation-failed');
    }
  });

  it('requires bearer authentication and a current care purpose', async () => {
    const unauthenticated = await app.inject({
      method: 'GET',
      url: '/v1/override-review-cases?view=discover&lane=pharmacist&scope=eligible',
    });
    expect(unauthenticated.statusCode).toBe(401);

    const wrongPurpose = await app.inject({
      method: 'GET',
      url: '/v1/override-review-cases?view=discover&lane=pharmacist&scope=eligible',
      headers: { ...headers(), 'x-purpose': 'research' },
    });
    expect(wrongPurpose.statusCode).toBe(403);
    expect(wrongPurpose.json().code).toBe('purpose-required');
  });

  it('forwards a validated discovery query and returns only the page envelope', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/v1/override-review-cases?view=discover&lane=pharmacist&scope=eligible&limit=10',
      headers: headers({ 'accept-language': 'en-EG' }),
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.headers['content-language']).toBe('en-EG');
    expect(response.headers['x-request-id']).toBe(requestId);
    expect(response.json()).toEqual({ data: [], meta: { requestId, rosterRevision: 1 } });
    expect(service.getOverrideReviewCases).toHaveBeenCalledWith(
      expect.objectContaining({ requestId }),
      { view: 'discover', lane: 'pharmacist', scope: 'eligible', limit: 10 },
    );
  });

  it('requires an idempotency key on warning acknowledgements', async () => {
    const response = await app.inject({
      method: 'POST',
      url: `/v1/detected-issues/${issueId}/acknowledgements`,
      headers: headers(),
      payload: { structure: 'synthetic' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('validation-failed');
    expect(service.acknowledgeWarning).not.toHaveBeenCalled();
  });

  it('requires If-Match on assignment transitions and decisions', async () => {
    for (const path of [
      `/v1/override-requests/${overrideId}/assignment-transitions`,
      `/v1/override-requests/${overrideId}/decisions`,
    ]) {
      const response = await app.inject({
        method: 'POST',
        url: path,
        headers: headers({ 'idempotency-key': idempotencyKey }),
        payload: { decision: 'approve' },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('validation-failed');
    }
    expect(service.decideOverride).not.toHaveBeenCalled();
    expect(service.transitionOverrideReviewAssignment).not.toHaveBeenCalled();
  });

  it('passes the exact If-Match to a decision and preserves receipt headers', async () => {
    const response = await app.inject({
      method: 'POST',
      url: `/v1/override-requests/${overrideId}/decisions`,
      headers: headers({ 'idempotency-key': idempotencyKey, 'if-match': '"1"' }),
      payload: {
        lane: 'pharmacist',
        decision: 'approve',
        comment: 'Synthetic independent approval for route composition.',
        signatureDigest: 'a'.repeat(64),
        requestVersion: 1,
        assignmentVersion: 1,
        rosterRevision: 1,
        evidenceRevision: 'b'.repeat(64),
        simulationConfirmation: true,
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.headers['content-language']).toBe('ar-EG');
    expect(response.headers['x-request-id']).toBe(requestId);
    expect(response.headers.etag).toBe('"2"');
    expect(service.decideOverride).toHaveBeenCalledWith(
      expect.objectContaining({ resourceId: overrideId, key: idempotencyKey, language: 'ar-EG' }),
      expect.anything(),
      '"1"',
    );
  });

  it('returns privacy-preserving problems without case payloads', async () => {
    service.getOverrideReviewCases.mockRejectedValueOnce(
      new ApiPolicyError('version-conflict', 409, 'Refresh the current review before continuing.'),
    );
    const response = await app.inject({
      method: 'GET',
      url: '/v1/override-review-cases?view=discover&lane=pharmacist&scope=eligible',
      headers: headers(),
    });
    const problem = response.json();
    expect(response.statusCode).toBe(409);
    expect(problem.code).toBe('version-conflict');
    expect(problem).not.toHaveProperty('case');
    expect(problem).not.toHaveProperty('rationale');
  });
});
