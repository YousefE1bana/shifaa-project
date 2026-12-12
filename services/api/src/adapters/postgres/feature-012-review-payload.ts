import type {
  Feature012AcknowledgeRequest,
  Feature012DecisionRequest,
  Feature012NormalOverrideRequest,
} from '@shifaa/contracts/feature-012';
import { encodeFeature012Canonical, type Feature012CanonicalValue } from '@shifaa/core/feature-012';
import type { Feature012PayloadProtection } from '../../modules/feature-012/protection.js';
import type { ReviewEffect } from '../../modules/feature-012/reviews.js';
import { ApiPolicyError } from '../../modules/identity-onboarding/errors.js';

type ReviewField =
  | 'acknowledgement_justification'
  | 'acknowledgement_monitoring'
  | 'override_rationale'
  | 'override_alternatives'
  | 'override_monitoring'
  | 'review_decision_comment';

type ReviewPayloadEnvelope = Readonly<{
  contractId: string;
  keyRef: string;
  nonce: string;
  ciphertext: string;
  authTag: string;
}>;

type NormalOverrideText = Pick<
  Feature012NormalOverrideRequest,
  'rationale' | 'alternativesConsidered' | 'monitoringPlan'
>;

function payloadUnavailable(): never {
  throw new ApiPolicyError(
    'vendor-unavailable',
    503,
    'The protected review payload is unavailable.',
  );
}

function immutableBinding(resourceId: string, field: ReviewField) {
  return {
    resourceId,
    field,
    resourceVersion: 1,
    retentionClass: 'PRESCRIPTION_DISPENSE',
  } as const;
}

function seal(
  protection: Feature012PayloadProtection,
  resourceId: string,
  field: ReviewField,
  value: Feature012CanonicalValue,
): ReviewPayloadEnvelope {
  const bytes = encodeFeature012Canonical(value);
  try {
    const envelope = protection.seal(immutableBinding(resourceId, field), bytes);
    return {
      contractId: envelope.contractId,
      keyRef: envelope.keyRef,
      nonce: Buffer.from(envelope.nonce).toString('base64'),
      ciphertext: Buffer.from(envelope.ciphertext).toString('base64'),
      authTag: Buffer.from(envelope.authTag).toString('base64'),
    };
  } catch {
    return payloadUnavailable();
  } finally {
    bytes.fill(0);
  }
}

function open(
  protection: Feature012PayloadProtection,
  resourceId: string,
  field: ReviewField,
  envelope: ReviewPayloadEnvelope,
): unknown {
  let bytes: Uint8Array | undefined;
  try {
    bytes = protection.open(immutableBinding(resourceId, field), {
      contractId: envelope.contractId,
      keyRef: envelope.keyRef,
      nonce: Buffer.from(envelope.nonce, 'base64'),
      ciphertext: Buffer.from(envelope.ciphertext, 'base64'),
      authTag: Buffer.from(envelope.authTag, 'base64'),
    });
    return JSON.parse(
      Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8'),
    );
  } catch {
    return payloadUnavailable();
  } finally {
    bytes?.fill(0);
  }
}

export function sealNormalOverridePayload(
  protection: Feature012PayloadProtection,
  id: string,
  { rationale, alternativesConsidered, monitoringPlan }: NormalOverrideText,
) {
  return {
    rationale: seal(protection, id, 'override_rationale', rationale),
    alternatives: seal(protection, id, 'override_alternatives', alternativesConsidered),
    monitoring: seal(protection, id, 'override_monitoring', monitoringPlan),
  };
}

export function openNormalOverridePayload(
  protection: Feature012PayloadProtection,
  id: string,
  payload: ReturnType<typeof sealNormalOverridePayload>,
): NormalOverrideText {
  const rationale = open(protection, id, 'override_rationale', payload.rationale);
  const alternatives: unknown = open(protection, id, 'override_alternatives', payload.alternatives);
  const monitoringPlan = open(protection, id, 'override_monitoring', payload.monitoring);
  if (
    typeof rationale !== 'string' ||
    typeof monitoringPlan !== 'string' ||
    !Array.isArray(alternatives) ||
    alternatives.length === 0 ||
    !alternatives.every((value): value is string => typeof value === 'string')
  ) {
    return payloadUnavailable();
  }
  return { rationale, alternativesConsidered: alternatives, monitoringPlan };
}

export function sealWarningPayload(
  protection: Feature012PayloadProtection,
  id: string,
  { justification, monitoringPlan }: Feature012AcknowledgeRequest,
) {
  return {
    justification: seal(protection, id, 'acknowledgement_justification', justification),
    ...(monitoringPlan !== undefined && {
      monitoring: seal(protection, id, 'acknowledgement_monitoring', monitoringPlan),
    }),
  };
}

export function sealReviewDecisionPayload(
  protection: Feature012PayloadProtection,
  id: string,
  { comment, signatureDigest }: Pick<Feature012DecisionRequest, 'comment' | 'signatureDigest'>,
) {
  return seal(protection, id, 'review_decision_comment', { comment, signatureDigest });
}

export function sealReviewEffectPayload(
  protection: Feature012PayloadProtection,
  effect: ReviewEffect,
) {
  switch (effect.action) {
    case 'acknowledgeWarning':
      return sealWarningPayload(protection, effect.ref, effect.body);
    case 'requestContraindicatedOverride':
      return sealNormalOverridePayload(protection, effect.ref, effect.body);
    case 'decideOverride':
      return { comment: sealReviewDecisionPayload(protection, effect.ref, effect.body) };
    case 'transitionOverrideReviewAssignment':
      return null;
  }
}
