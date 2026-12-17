import {
  checkFeature012WireSchema,
  Feature012AcknowledgeRequestSchema,
  Feature012AssignmentRequestSchema,
  Feature012CancelRequestSchema,
  Feature012DecisionRequestSchema,
  Feature012OverrideRequestSchema,
  Feature012PrescriptionCareReadSchema,
  Feature012ReviewQuerySchema,
  Feature012SafetyCheckRequestSchema,
  Feature012SignRequestSchema,
  Feature012UpdatePrescriptionDraftSchema,
  Feature012CreatePrescriptionSchema,
  feature012Operations,
  type Feature012CancelRequest,
  type Feature012PrescriptionCareRead,
  type Feature012Problem,
  type Feature012SignRequest,
} from '@shifaa/contracts/feature-012';
import type { TSchema, Static } from '@sinclair/typebox';
import type { FastifyInstance } from 'fastify';

import {
  Feature012CommitUncertain,
  type Feature012Receipt,
} from '../modules/feature-012/coordinator.js';
import type {
  createPrescriptionService,
  PrescribingRequest,
  PrescribingScope,
} from '../modules/feature-012/prescriptions.js';
import type { ServerVerifiedNativeContext } from '../modules/feature-012/native-authority.js';
import {
  parseProjectionBody,
  projectionUnavailable,
  requireProjectionCommand,
  type PostSignProjectionMutation,
} from '../modules/feature-012/projections.js';
import type { createReviewService } from '../modules/feature-012/reviews.js';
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
  postSignProjection?: PostSignProjectionMutation;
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

const reviewProblemText = {
  forbidden: ['Current review authority is required.', 'يلزم توفر صلاحية المراجعة الحالية.'],
  'state-transition-invalid': [
    'This review action is unavailable.',
    'إجراء المراجعة هذا غير متاح.',
  ],
  'version-conflict': [
    'Refresh the current review before continuing.',
    'حدّث المراجعة الحالية قبل المتابعة.',
  ],
} as const;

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

function registerProblemHandler(
  scope: FastifyInstance,
  textByCode: Record<keyof typeof problemText, readonly [string, string]> = problemText,
): void {
  scope.setErrorHandler((error, request, reply) => {
    const { code, status } = problemFor(error);
    const language = request.headers['accept-language'] === 'en-EG' ? 'en-EG' : 'ar-EG';
    const text = textByCode[code][language === 'en-EG' ? 0 : 1];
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
  });
}

export async function registerFeature012PrescribingRoutes(
  app: FastifyInstance,
  { resolveScope, service, postSignProjection }: Feature012PrescribingRoutes,
): Promise<void> {
  await app.register(async (scope) => {
    registerProblemHandler(scope);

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
          const metadata =
            action === 'updatePrescription' ? parseProjectionBody(request.body) : undefined;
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
              : !metadata &&
                (typeof ifMatch !== 'string' ||
                  !/^"[1-9][0-9]*"$/.test(ifMatch) ||
                  Number(ifMatch.slice(1, -1)) > 2_147_483_647))
          )
            throw new ApiPolicyError('validation-failed', 400, 'Invalid prescription request.');

          // Classify the closed PATCH branch before scope resolution. Never
          // let failed metadata validation fall through to the draft writer.
          const target = metadata ? resourceId.toLowerCase() : resourceId;
          const projection = metadata
            ? requireProjectionCommand(target, metadata, ifMatch)
            : undefined;
          const applyProjection = projection
            ? (postSignProjection ?? projectionUnavailable())
            : undefined;
          const draft =
            action === 'updatePrescription' && !projection
              ? requireBody(Feature012UpdatePrescriptionDraftSchema, request.body)
              : undefined;
          const current = await resolveScope(token, action, target);
          const input: PrescribingRequest = {
            ...current,
            key,
            language,
            requestId: request.id,
            resourceId: target,
          };
          const receipt =
            applyProjection && projection
              ? await applyProjection(input, projection)
              : action === 'createPrescription'
                ? await service.createPrescription(
                    input,
                    requireBody(Feature012CreatePrescriptionSchema, request.body),
                  )
                : action === 'updatePrescription'
                  ? await service.updatePrescription(
                      input,
                      draft ?? projectionUnavailable(),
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

export const registeredFeature012LifecycleOperationIds = [
  'getPrescription',
  'signPrescription',
  'cancelPrescription',
] as const;

export type Feature012LifecycleAction = (typeof registeredFeature012LifecycleOperationIds)[number];

export interface Feature012LifecycleRoutes {
  resolveScope(
    token: string,
    action: Exclude<Feature012LifecycleAction, 'getPrescription'>,
    resourceId: string,
  ): Promise<PrescribingScope>;
  resolveReadContext(token: string, resourceId: string): Promise<ServerVerifiedNativeContext>;
  getPrescription(context: ServerVerifiedNativeContext): Promise<Feature012PrescriptionCareRead>;
  signPrescription(
    request: PrescribingRequest,
    body: Feature012SignRequest,
    ifMatch: string,
  ): Promise<Feature012Receipt>;
  cancelPrescription(
    request: PrescribingRequest,
    body: Feature012CancelRequest,
    ifMatch: string,
  ): Promise<Feature012Receipt>;
}

export async function registerFeature012LifecycleRoutes(
  app: FastifyInstance,
  runtime: Feature012LifecycleRoutes,
): Promise<void> {
  await app.register(async (scope) => {
    registerProblemHandler(scope, {
      ...problemText,
      'state-transition-invalid': [
        'This action is unavailable for the current prescription.',
        'هذا الإجراء غير متاح للوصفة الحالية.',
      ],
      'version-conflict': ['Refresh the current prescription.', 'حدّث الوصفة الحالية.'],
    });

    for (const action of registeredFeature012LifecycleOperationIds) {
      const operation = feature012Operations.find(({ operationId }) => operationId === action);
      const parameter = operation?.pathParameters[0]?.name;
      if (!operation || !parameter) throw new Error('Missing approved prescription operation');
      scope.route<{ Params: Record<string, string>; Querystring: Record<string, unknown> }>({
        method: operation.method,
        exposeHeadRoute: false,
        url: '/v1' + operation.path.replace(`{${parameter}}`, `:${parameter}`),
        async handler(request, reply) {
          const authorization = request.headers.authorization;
          const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : '';
          if (!token)
            throw new ApiPolicyError('authentication-required', 401, 'Sign in to continue.');
          if (request.headers['x-purpose'] !== 'care')
            throw new ApiPolicyError(
              'purpose-required',
              403,
              'A current care purpose is required.',
            );

          const resourceId = request.params[parameter]?.toLowerCase();
          const language = request.headers['accept-language'] ?? 'ar-EG';
          const suppliedRequestId = request.headers['x-request-id'];
          const key = request.headers['idempotency-key'];
          const ifMatch = request.headers['if-match'];
          if (
            !resourceId ||
            !uuid.test(resourceId) ||
            (language !== 'en-EG' && language !== 'ar-EG') ||
            (suppliedRequestId !== undefined &&
              (typeof suppliedRequestId !== 'string' || !uuid.test(suppliedRequestId))) ||
            Object.keys(request.query ?? {}).length !== 0
          )
            throw new ApiPolicyError('validation-failed', 400, 'Invalid prescription request.');

          if (action === 'getPrescription') {
            if (key !== undefined || ifMatch !== undefined || request.body !== undefined)
              throw new ApiPolicyError('validation-failed', 400, 'Invalid prescription request.');
            const context = await runtime.resolveReadContext(token, resourceId);
            const prescription = await runtime.getPrescription(context);
            if (!checkFeature012WireSchema(Feature012PrescriptionCareReadSchema, prescription)) {
              throw new ApiPolicyError('vendor-unavailable', 503, 'Prescription unavailable.');
            }
            return reply
              .status(operation.successStatus)
              .headers({
                'cache-control': 'private, no-store',
                'content-language': language,
                'x-request-id': request.id,
                etag: `"${prescription.version}"`,
              })
              .type('application/json')
              .send(prescription);
          }

          if (
            typeof key !== 'string' ||
            key.length < 16 ||
            key.length > 128 ||
            typeof ifMatch !== 'string' ||
            !/^"[1-9][0-9]*"$/.test(ifMatch) ||
            Number(ifMatch.slice(1, -1)) > 2_147_483_647
          )
            throw new ApiPolicyError('validation-failed', 400, 'Invalid prescription request.');
          const current = await runtime.resolveScope(token, action, resourceId);
          const input: PrescribingRequest = {
            ...current,
            key,
            language,
            requestId: request.id,
            resourceId,
          };
          const receipt =
            action === 'signPrescription'
              ? await runtime.signPrescription(
                  input,
                  requireBody(Feature012SignRequestSchema, request.body),
                  ifMatch,
                )
              : await runtime.cancelPrescription(
                  input,
                  requireBody(Feature012CancelRequestSchema, request.body),
                  ifMatch,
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
  resolveContext(
    token: string,
    action: Feature012ReviewAction,
    caseId: string | null,
  ): Promise<ServerVerifiedNativeContext>;
}

function reviewQuery(query: Record<string, unknown>) {
  const numericKeys = new Set(['limit', 'requestVersion', 'assignmentVersion']);
  const converted: Record<string, unknown> = Object.create(null);
  for (const [key, entry] of Object.entries(query)) {
    if (typeof entry !== 'string') {
      throw new ApiPolicyError('validation-failed', 400, 'Invalid review query.');
    }
    if (numericKeys.has(key)) {
      if (!/^[1-9][0-9]*$/.test(entry)) {
        throw new ApiPolicyError('validation-failed', 400, 'Invalid review query.');
      }
      converted[key] = Number(entry);
    } else {
      converted[key] = entry;
    }
  }
  return requireBody(Feature012ReviewQuerySchema, converted);
}

export async function registerFeature012ReviewRoutes(
  app: FastifyInstance,
  { service, resolveContext }: Feature012ReviewRoutes,
): Promise<void> {
  await app.register(async (scope) => {
    registerProblemHandler(scope, { ...problemText, ...reviewProblemText });
    for (const action of registeredFeature012ReviewOperationIds) {
      const operation = feature012Operations.find(({ operationId }) => operationId === action);
      if (!operation) throw new Error('Missing approved review operation');
      const parameter = operation.pathParameters[0]?.name;
      scope.route<{ Params: Record<string, string>; Querystring: Record<string, unknown> }>({
        method: operation.method,
        exposeHeadRoute: false,
        url:
          '/v1' +
          (parameter ? operation.path.replace(`{${parameter}}`, `:${parameter}`) : operation.path),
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
          const language = request.headers['accept-language'] ?? 'ar-EG';
          const suppliedRequestId = request.headers['x-request-id'];
          const resourceId = parameter ? request.params[parameter] : null;
          if (
            (parameter && (!resourceId || !uuid.test(resourceId))) ||
            (language !== 'en-EG' && language !== 'ar-EG') ||
            (suppliedRequestId !== undefined &&
              (typeof suppliedRequestId !== 'string' || !uuid.test(suppliedRequestId)))
          )
            throw new ApiPolicyError('validation-failed', 400, 'Invalid review request.');

          if (action === 'getOverrideReviewCases') {
            const query = reviewQuery(request.query ?? {});
            const context = await resolveContext(
              token,
              action,
              query.view === 'detail' ? query.overrideId : null,
            );
            const response = await service.getOverrideReviewCases(
              { context, requestId: request.id },
              query,
            );
            return reply
              .status(operation.successStatus)
              .headers({
                'cache-control': 'private, no-store',
                'content-language': language,
                'x-request-id': request.id,
              })
              .type('application/json')
              .send(response);
          }

          const key = request.headers['idempotency-key'];
          const ifMatch = request.headers['if-match'];
          const requiresMatch =
            action === 'decideOverride' || action === 'transitionOverrideReviewAssignment';
          if (
            !resourceId ||
            typeof key !== 'string' ||
            key.length < 16 ||
            key.length > 128 ||
            Object.keys(request.query ?? {}).length !== 0 ||
            (requiresMatch
              ? typeof ifMatch !== 'string' ||
                !/^"[1-9][0-9]*"$/.test(ifMatch) ||
                Number(ifMatch.slice(1, -1)) > 2_147_483_647
              : ifMatch !== undefined)
          )
            throw new ApiPolicyError('validation-failed', 400, 'Invalid review request.');
          const context = await resolveContext(token, action, resourceId);
          const input = { context, resourceId, key, language, requestId: request.id } as const;
          let receipt;
          switch (action) {
            case 'acknowledgeWarning':
              receipt = await service.acknowledgeWarning(
                input,
                requireBody(Feature012AcknowledgeRequestSchema, request.body),
              );
              break;
            case 'requestContraindicatedOverride': {
              const body = requireBody(Feature012OverrideRequestSchema, request.body);
              if (body.context === 'E') throw new ApiPolicyError('forbidden', 403, 'Unavailable.');
              receipt = await service.requestContraindicatedOverride(input, body);
              break;
            }
            case 'decideOverride':
              receipt = await service.decideOverride(
                input,
                requireBody(Feature012DecisionRequestSchema, request.body),
                ifMatch!,
              );
              break;
            case 'transitionOverrideReviewAssignment':
              receipt = await service.transitionOverrideReviewAssignment(
                input,
                requireBody(Feature012AssignmentRequestSchema, request.body),
                ifMatch!,
              );
              break;
          }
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
