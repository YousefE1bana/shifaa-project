import {
  checkFeature012WireSchema,
  Feature012AcknowledgeRequestSchema,
  Feature012AssignmentRequestSchema,
  Feature012DecisionRequestSchema,
  Feature012NormalOverrideRequestSchema,
  Feature012ReviewQuerySchema,
  Feature012SafetyCheckRequestSchema,
  Feature012UpdatePrescriptionDraftSchema,
  Feature012CreatePrescriptionSchema,
  feature012Operations,
  type Feature012Problem,
  type Feature012ReviewQuery,
} from '@shifaa/contracts/feature-012';
import type { TSchema, Static } from '@sinclair/typebox';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { Feature012CommitUncertain } from '../modules/feature-012/coordinator.js';
import type { ServerVerifiedNativeContext } from '../modules/feature-012/native-authority.js';
import type {
  createPrescriptionService,
  PrescribingRequest,
  PrescribingScope,
} from '../modules/feature-012/prescriptions.js';
import type { createReviewService, ReviewMutationRequest } from '../modules/feature-012/reviews.js';
import { ApiPolicyError } from '../modules/identity-onboarding/errors.js';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export const registeredFeature012OperationIds = [
  'createPrescription',
  'updatePrescription',
  'runPrescriptionSafety',
] as const;

export type Feature012PrescribingAction = (typeof registeredFeature012OperationIds)[number];

export interface Feature012PrescribingRoutes {
  service: ReturnType<typeof createPrescriptionService>;
  resolveScope(
    token: string,
    action: Feature012PrescribingAction,
    resourceId: string,
  ): Promise<PrescribingScope>;
}

type ProblemCode = Feature012Problem['code'];
const problemText = {
  'authentication-required': ['Sign in to continue.', 'سجّل الدخول للمتابعة.'],
  'mfa-required': ['Complete the required verification.', 'أكمل التحقق المطلوب.'],
  forbidden: ['Current prescribing authority is required.', 'يلزم توفر صلاحية وصف حالية.'],
  'purpose-required': ['A current care purpose is required.', 'يلزم تحديد غرض الرعاية الحالي.'],
  'not-found': ['The requested resource is unavailable.', 'المورد المطلوب غير متاح.'],
  'validation-failed': ['Review the request and try again.', 'راجع الطلب وحاول مجددًا.'],
  'state-transition-invalid': [
    'This action is unavailable for the current draft.',
    'هذا الإجراء غير متاح للمسودة الحالية.',
  ],
  'version-conflict': [
    'Refresh the current draft before continuing.',
    'حدّث المسودة الحالية قبل المتابعة.',
  ],
  'idempotency-key-reused': [
    'Use a new request key when the request changes.',
    'استخدم مفتاح طلب جديد عند تغيير الطلب.',
  ],
  'idempotency-in-progress': [
    'The original request is still being processed.',
    'الطلب الأصلي قيد المعالجة.',
  ],
  'rate-limited': ['Wait before trying again.', 'انتظر قبل المحاولة مجددًا.'],
  'vendor-unavailable': [
    'The required current state is unavailable.',
    'الحالة الحالية المطلوبة غير متاحة.',
  ],
} as const satisfies Partial<Record<ProblemCode, readonly [string, string]>>;

function requireBody<S extends TSchema>(schema: S, value: unknown): Static<S> {
  if (!checkFeature012WireSchema(schema, value)) {
    throw new ApiPolicyError('validation-failed', 400, 'Invalid prescription request.');
  }
  return value as Static<S>;
}

function problemFor(error: unknown): {
  code: keyof typeof problemText;
  status: number;
} {
  if (error instanceof ApiPolicyError) {
    if (
      error.status === 403 &&
      error.code !== 'purpose-required' &&
      error.code !== 'mfa-required'
    ) {
      return { code: 'forbidden', status: 403 };
    }
    if (Object.hasOwn(problemText, error.code)) {
      return { code: error.code as keyof typeof problemText, status: error.status };
    }
  }
  if (
    typeof error === 'object' &&
    error !== null &&
    'statusCode' in error &&
    typeof error.statusCode === 'number' &&
    error.statusCode >= 400 &&
    error.statusCode < 500
  ) {
    return { code: 'validation-failed', status: 400 };
  }
  return { code: 'vendor-unavailable', status: 503 };
}

function sendFeature012Problem(
  error: unknown,
  request: FastifyRequest,
  reply: FastifyReply,
): FastifyReply {
  const { code, status } = problemFor(error);
  const language = request.headers['accept-language'] === 'en-EG' ? 'en-EG' : 'ar-EG';
  const text = problemText[code][language === 'en-EG' ? 0 : 1];
  const detail =
    error instanceof Feature012CommitUncertain
      ? language === 'en-EG'
        ? 'Reconcile the original request using its original Idempotency-Key.'
        : 'تحقّق من نتيجة الطلب الأصلي باستخدام مفتاح الطلب نفسه.'
      : text;
  const problem: Feature012Problem = {
    type: `https://shifaa.test/problems/${code}`,
    title: text,
    status,
    detail,
    code,
    request_id: request.id,
    instance: request.routeOptions.url ?? '/',
    errors: [],
  };
  return reply
    .status(status)
    .headers({
      'cache-control': 'private, no-store',
      'content-language': language,
      'x-request-id': request.id,
    })
    .type('application/problem+json')
    .send(problem);
}

export async function registerFeature012PrescribingRoutes(
  app: FastifyInstance,
  { resolveScope, service }: Feature012PrescribingRoutes,
): Promise<void> {
  await app.register(async (scope) => {
    scope.setErrorHandler(sendFeature012Problem);

    for (const action of registeredFeature012OperationIds) {
      const operation = feature012Operations.find(({ operationId }) => operationId === action);
      const parameter = operation?.pathParameters[0]?.name;
      if (!operation || !parameter) throw new Error('Missing approved prescribing operation');
      scope.route<{ Params: Record<string, string>; Querystring: Record<string, unknown> }>({
        method: operation.method,
        url: '/v1' + operation.path.replace(`{${parameter}}`, `:${parameter}`),
        async handler(request, reply) {
          const authorization = request.headers.authorization;
          const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : '';
          if (!token)
            throw new ApiPolicyError('authentication-required', 401, 'Sign in to continue.');
          if (request.headers['x-purpose'] !== 'care') {
            throw new ApiPolicyError(
              'purpose-required',
              403,
              'A current care purpose is required.',
            );
          }

          const resourceId = request.params[parameter];
          const key = request.headers['idempotency-key'];
          const language = request.headers['accept-language'] ?? 'ar-EG';
          const suppliedRequestId = request.headers['x-request-id'];
          const ifMatch = request.headers['if-match'];
          if (
            !resourceId ||
            !uuid.test(resourceId) ||
            typeof key !== 'string' ||
            key.length < 16 ||
            key.length > 128 ||
            (language !== 'en-EG' && language !== 'ar-EG') ||
            (suppliedRequestId !== undefined &&
              (typeof suppliedRequestId !== 'string' || !uuid.test(suppliedRequestId))) ||
            Object.keys(request.query ?? {}).length !== 0 ||
            (action === 'createPrescription'
              ? ifMatch !== undefined
              : typeof ifMatch !== 'string' ||
                !/^"[1-9][0-9]*"$/.test(ifMatch) ||
                Number(ifMatch.slice(1, -1)) > 2_147_483_647)
          )
            throw new ApiPolicyError('validation-failed', 400, 'Invalid prescription request.');

          const current = await resolveScope(token, action, resourceId);
          const input: PrescribingRequest = {
            ...current,
            key,
            language,
            requestId: request.id,
            resourceId,
          };
          const receipt =
            action === 'createPrescription'
              ? await service.createPrescription(
                  input,
                  requireBody(Feature012CreatePrescriptionSchema, request.body),
                )
              : action === 'updatePrescription'
                ? await service.updatePrescription(
                    input,
                    requireBody(Feature012UpdatePrescriptionDraftSchema, request.body),
                    ifMatch!,
                  )
                : await service.runPrescriptionSafety(
                    input,
                    requireBody(Feature012SafetyCheckRequestSchema, request.body),
                    ifMatch!,
                  );

          return reply
            .status(receipt.status)
            .headers({
              'cache-control': 'private, no-store',
              'content-language': receipt.language,
              'x-request-id': receipt.requestId,
              ...(receipt.etag && { etag: receipt.etag }),
            })
            .type('application/json')
            .send(Buffer.from(receipt.body));
        },
      });
    }
  });
}

export const registeredFeature012ReviewOperationIds = [
  'acknowledgeWarning',
  'requestContraindicatedOverride',
  'decideOverride',
  'getOverrideReviewCases',
  'transitionOverrideReviewAssignment',
] as const;

export type Feature012ReviewAction = (typeof registeredFeature012ReviewOperationIds)[number];

export interface Feature012ReviewRoutes {
  service: ReturnType<typeof createReviewService>;
  resolveNative(
    token: string,
    action: Feature012ReviewAction,
    resourceId: string | null,
  ): Promise<ServerVerifiedNativeContext>;
}

type ReviewMutationAction = Exclude<Feature012ReviewAction, 'getOverrideReviewCases'>;

const reviewMutationOperations = [
  'acknowledgeWarning',
  'requestContraindicatedOverride',
  'transitionOverrideReviewAssignment',
  'decideOverride',
] as const satisfies readonly ReviewMutationAction[];

const reviewQueryFields = new Set([
  'view',
  'lane',
  'scope',
  'cursor',
  'limit',
  'overrideId',
  'requestVersion',
  'assignmentVersion',
  'evidenceRevision',
]);

const reviewNumericFields = new Set(['limit', 'requestVersion', 'assignmentVersion']);

function invalidReviewRequest(): never {
  throw new ApiPolicyError('validation-failed', 400, 'Invalid review request.');
}

function reviewQuery(raw: Record<string, unknown>): Feature012ReviewQuery {
  if (Object.keys(raw).some((name) => !reviewQueryFields.has(name))) invalidReviewRequest();
  const query: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(raw)) {
    if (typeof value !== 'string' || value.length === 0 || value.length > 4096) {
      invalidReviewRequest();
    }
    if (reviewNumericFields.has(name)) {
      if (!/^[1-9][0-9]*$/.test(value)) invalidReviewRequest();
      query[name] = Number(value);
    } else {
      query[name] = value;
    }
  }
  if (!checkFeature012WireSchema(Feature012ReviewQuerySchema, query)) invalidReviewRequest();
  return query as Feature012ReviewQuery;
}

function reviewRequestHeaders(request: FastifyRequest): {
  token: string;
  language: 'ar-EG' | 'en-EG';
} {
  const authorization = request.headers.authorization;
  const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : '';
  if (!token) throw new ApiPolicyError('authentication-required', 401, 'Sign in to continue.');
  if (request.headers['x-purpose'] !== 'care') {
    throw new ApiPolicyError('purpose-required', 403, 'A current care purpose is required.');
  }
  const language = request.headers['accept-language'] ?? 'ar-EG';
  if (language !== 'ar-EG' && language !== 'en-EG') invalidReviewRequest();
  const suppliedRequestId = request.headers['x-request-id'];
  if (
    suppliedRequestId !== undefined &&
    (typeof suppliedRequestId !== 'string' || !uuid.test(suppliedRequestId))
  )
    invalidReviewRequest();
  return { token, language };
}

export async function registerFeature012ReviewRoutes(
  app: FastifyInstance,
  { resolveNative, service }: Feature012ReviewRoutes,
): Promise<void> {
  await app.register(async (scope) => {
    scope.setErrorHandler(sendFeature012Problem);

    for (const action of reviewMutationOperations) {
      const operation = feature012Operations.find(({ operationId }) => operationId === action);
      const parameter = operation?.pathParameters[0]?.name;
      if (!operation || !parameter) throw new Error('Missing approved review operation');
      const requiresIfMatch =
        action !== 'acknowledgeWarning' && action !== 'requestContraindicatedOverride';
      scope.route<{ Params: Record<string, string>; Querystring: Record<string, unknown> }>({
        method: operation.method,
        url: '/v1' + operation.path.replace(`{${parameter}}`, `:${parameter}`),
        async handler(request, reply) {
          const { token, language } = reviewRequestHeaders(request);
          const resourceId = request.params[parameter];
          const key = request.headers['idempotency-key'];
          const ifMatch = request.headers['if-match'];
          if (
            !resourceId ||
            !uuid.test(resourceId) ||
            typeof key !== 'string' ||
            key.length < 16 ||
            key.length > 128 ||
            Object.keys(request.query ?? {}).length !== 0 ||
            (requiresIfMatch &&
              (typeof ifMatch !== 'string' ||
                !/^"[1-9][0-9]*"$/.test(ifMatch) ||
                Number(ifMatch.slice(1, -1)) > 2_147_483_647))
          )
            invalidReviewRequest();

          const context = await resolveNative(token, action, resourceId);
          const input: ReviewMutationRequest = {
            context,
            requestId: request.id,
            resourceId,
            key,
            language,
          };
          const receipt =
            action === 'acknowledgeWarning'
              ? await service.acknowledgeWarning(
                  input,
                  requireBody(Feature012AcknowledgeRequestSchema, request.body),
                )
              : action === 'requestContraindicatedOverride'
                ? await service.requestContraindicatedOverride(
                    input,
                    requireBody(Feature012NormalOverrideRequestSchema, request.body),
                  )
                : action === 'transitionOverrideReviewAssignment'
                  ? await service.transitionOverrideReviewAssignment(
                      input,
                      requireBody(Feature012AssignmentRequestSchema, request.body),
                      ifMatch!,
                    )
                  : await service.decideOverride(
                      input,
                      requireBody(Feature012DecisionRequestSchema, request.body),
                      ifMatch!,
                    );

          return reply
            .status(receipt.status)
            .headers({
              'cache-control': 'private, no-store',
              'content-language': receipt.language,
              'x-request-id': receipt.requestId,
              ...(receipt.etag && { etag: receipt.etag }),
            })
            .type('application/json')
            .send(Buffer.from(receipt.body));
        },
      });
    }

    scope.route<{ Querystring: Record<string, unknown> }>({
      method: 'GET',
      url: '/v1/override-review-cases',
      async handler(request, reply) {
        const { token, language } = reviewRequestHeaders(request);
        const query = reviewQuery(request.query ?? {});
        const context = await resolveNative(
          token,
          'getOverrideReviewCases',
          query.view === 'detail' ? query.overrideId : null,
        );
        const result = await service.getOverrideReviewCases(
          { context, requestId: request.id },
          query,
        );
        return reply
          .status(200)
          .headers({
            'cache-control': 'private, no-store',
            'content-language': language,
            'x-request-id': request.id,
          })
          .type('application/json')
          .send(result);
      },
    });
  });
}
