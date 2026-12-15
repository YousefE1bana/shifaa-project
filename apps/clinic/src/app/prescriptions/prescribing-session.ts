import { Feature012ApiError, type Feature012Client } from '@shifaa/api-client/feature-012';
import {
  checkFeature012WireSchema,
  feature012Schemas,
  type Feature012NormalOverrideRequest,
  type Feature012PrescriptionCareRead,
} from '@shifaa/contracts/feature-012';

export type DraftInput = Parameters<Feature012Client['createPrescription']>[1];
type CheckInput = Parameters<Feature012Client['runPrescriptionSafety']>[1];
type CancelInput = Parameters<Feature012Client['cancelPrescription']>[1];
type Cancellation = Awaited<ReturnType<Feature012Client['cancelPrescription']>>;
type SignInput = Parameters<Feature012Client['signPrescription']>[1];
type Signature = Awaited<ReturnType<Feature012Client['signPrescription']>>;
type AcknowledgeInput = Parameters<Feature012Client['acknowledgeWarning']>[1];
type Acknowledgement = Awaited<ReturnType<Feature012Client['acknowledgeWarning']>>;
type Override = Awaited<ReturnType<Feature012Client['requestContraindicatedOverride']>>;
export type Mutation = Awaited<ReturnType<Feature012Client['createPrescription']>>;
export type Saved = Mutation['prescription'];
export type Safety = Mutation['safetyResult'];
type Original = { key: string; resource: string };
export type Request =
  | (Original & { kind: 'create'; body: DraftInput })
  | (Original & { kind: 'update'; body: DraftInput; version: number })
  | (Original & { kind: 'check'; body: CheckInput; version: number })
  | (Original & { kind: 'cancel'; body: CancelInput; version: number })
  | (Original & { kind: 'sign'; body: SignInput; version: number })
  | (Original & { kind: 'acknowledge'; body: AcknowledgeInput })
  | (Original & { kind: 'override'; body: Feature012NormalOverrideRequest });

export type Block =
  | 'offline'
  | 'conflict'
  | 'uncertain'
  | 'producer_failure'
  | 'denied'
  | 'step_up'
  | 'recoverable_error'
  | 'refresh';

export function classifyFailure(error: unknown): Block {
  if (!(error instanceof Feature012ApiError)) return 'uncertain';
  const value = error.problem;
  const problem = typeof value === 'object' && value !== null ? value : {};
  const code = 'code' in problem ? problem.code : undefined;
  const detail = 'detail' in problem ? problem.detail : undefined;
  if (code === 'mfa-required') return 'step_up';
  if ([401, 403, 404].includes(error.status)) return 'denied';
  if (code === 'version-conflict' || code === 'state-transition-invalid') return 'conflict';
  if (code === 'idempotency-in-progress' || code === 'idempotency-key-reused') return 'uncertain';
  if (error.status === 503 && code === 'vendor-unavailable') {
    // The route uses a shared problem code for unavailable state and uncertain commit.
    if (
      detail === 'The required current state is unavailable.' ||
      detail === 'الحالة الحالية المطلوبة غير متاحة.'
    )
      return 'producer_failure';
  }
  return (code === 'validation-failed' && [400, 422].includes(error.status)) ||
    (code === 'rate-limited' && error.status === 429)
    ? 'recoverable_error'
    : 'uncertain';
}

export function sessionSubject(accessToken: string): string | undefined {
  const [, payload] = accessToken.split('.');
  if (!payload) return undefined;
  try {
    // This equality check guards account substitution. The API establishes authority.
    const claims: unknown = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
    if (
      typeof claims === 'object' &&
      claims !== null &&
      'sub' in claims &&
      typeof claims.sub === 'string' &&
      claims.sub
    )
      return claims.sub;
  } catch {
    return undefined;
  }
  return undefined;
}

export async function sendOriginal(
  client: Feature012Client,
  request: Request,
): Promise<Mutation | Safety | Cancellation | Signature | Acknowledgement | Override> {
  const options = { idempotencyKey: request.key };
  if (request.kind === 'cancel') {
    const result = await client.cancelPrescription(request.resource, request.body, {
      ...options,
      version: request.version,
    });
    if (
      !checkFeature012WireSchema(feature012Schemas.CancelResult, result) ||
      result.prescription.prescriptionRef !== request.resource ||
      result.prescription.status !== 'cancelled' ||
      result.prescription.version !== request.version + 1 ||
      result.receipt.resourceVersion !== result.prescription.version
    ) {
      throw new Error('Unexpected cancellation response');
    }
    return result;
  }
  if (request.kind === 'check') {
    const result = await client.runPrescriptionSafety(request.resource, request.body, {
      ...options,
      version: request.version,
    });
    if (!checkFeature012WireSchema(feature012Schemas.SafetyResult, result)) {
      throw new Error('Unexpected safety response');
    }
    return result;
  }
  if (request.kind === 'sign') {
    const result = await client.signPrescription(request.resource, request.body, {
      ...options,
      version: request.version,
    });
    if (
      !checkFeature012WireSchema(feature012Schemas.SignResult, result) ||
      result.prescription.prescriptionRef !== request.resource ||
      result.prescription.status !== 'signed' ||
      result.prescription.version !== request.version + 1 ||
      result.receipt.resourceVersion !== result.prescription.version
    )
      throw new Error('Unexpected signing response');
    return result;
  }
  if (request.kind === 'acknowledge') {
    const result = await client.acknowledgeWarning(request.resource, request.body, options);
    if (
      !checkFeature012WireSchema(feature012Schemas.Acknowledgement, result) ||
      result.issueRef !== request.resource ||
      result.evidenceRevision !== request.body.evidenceRevision
    )
      throw new Error('Unexpected acknowledgement response');
    return result;
  }
  if (request.kind === 'override') {
    const result = await client.requestContraindicatedOverride(
      request.resource,
      request.body,
      options,
    );
    if (
      !checkFeature012WireSchema(feature012Schemas.OverrideResult, result) ||
      result.pathway !== 'normal' ||
      result.evidenceRevision !== request.body.evidenceRevision ||
      Date.parse(result.expiresAt) !== Date.parse(request.body.expiresAt)
    )
      throw new Error('Unexpected review request response');
    return result;
  }
  const result =
    request.kind === 'create'
      ? await client.createPrescription(request.resource, request.body, options)
      : await client.updatePrescription(request.resource, request.body, {
          ...options,
          ifMatch: '"' + request.version + '"',
        });
  if (
    !checkFeature012WireSchema(feature012Schemas.PrescriptionMutation, result) ||
    !('prescription' in result)
  ) {
    throw new Error('Unexpected draft response');
  }
  return result;
}

export async function readCurrentCare(
  client: Feature012Client,
  prescriptionRef: string,
): Promise<Feature012PrescriptionCareRead> {
  const current = await client.getPrescription(prescriptionRef);
  if (
    !('issues' in current) ||
    !checkFeature012WireSchema(feature012Schemas.PrescriptionCareRead, current) ||
    current.prescriptionRef !== prescriptionRef
  )
    throw new Error('Unexpected care prescription response');
  return current;
}

export function signingEvidence(current: Feature012PrescriptionCareRead) {
  const actions = current.prescriberActions ?? [];
  const evidence = actions[0]?.evidenceRevision;
  if (!evidence || new Set(actions.map((action) => action.context)).size !== 1) return;
  const expected = current.issues?.filter(
    (issue) =>
      issue.category !== 'informational' && ['open', 'acknowledged'].includes(issue.status),
  );
  if (
    actions.length === expected?.length &&
    actions.every(
      (action) =>
        action.evidenceRevision === evidence &&
        current.items.some((item) => item.itemRef === action.itemRef) &&
        expected?.some(
          (issue) => issue.issueRef === action.issueRef && issue.evidenceRevision === evidence,
        ) &&
        (action.state === 'acknowledged' ||
          (action.state === 'approval_recorded' &&
            action.context === 'N' &&
            actions.length === 1 &&
            action.requestExpiresAt !== undefined &&
            Date.parse(action.requestExpiresAt) > Date.now())),
    )
  )
    return evidence;
}

export function requiresCurrentEvidence(result: Safety) {
  return result.sources.some(
    (source) =>
      source.sourceState === 'stale' ||
      source.sourceState === 'unavailable' ||
      source.freshness === 'stale',
  );
}

export function sameDraft(left: DraftInput, right: DraftInput): boolean {
  return (
    left.substitutionAllowed === right.substitutionAllowed &&
    left.expiresAt === right.expiresAt &&
    left.items.length === right.items.length &&
    left.items.every((item, index) => item.inputSha256 === right.items[index]?.inputSha256)
  );
}
