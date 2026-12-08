import { encodeFeature012Canonical } from './digests.js';
import type {
  PrescribingEvidence,
  PrescribingFixtureInput,
  PrescribingSourceProof,
  UnsignedPrescribingInput,
  UnsignedSafetyDecision,
} from './types.js';

const sourceKinds = ['allergy', 'medication', 'mechanism'] as const;

function currentBoundRead(source: PrescribingSourceProof): boolean {
  return (
    source.freshness === 'current' &&
    source.complete &&
    (source.state === 'present' || source.state === 'verified_empty')
  );
}

function hasCurrentMechanism(
  evidence: Extract<PrescribingEvidence, { status: 'produced' }>,
): boolean {
  const scenario = evidence.approvedScenario;
  if (
    !scenario?.current ||
    !scenario.approvalRef.trim() ||
    !/^[a-f0-9]{64}$/.test(scenario.manifestDigest) ||
    !evidence.sourceSetRevision?.trim()
  ) {
    return false;
  }

  const required = evidence.sources.filter((source) => source.required);
  if (!sourceKinds.every((kind) => required.some((source) => source.kind === kind))) return false;
  return required.every((source) => {
    if (!currentBoundRead(source)) return false;
    if (source.kind === 'mechanism') return source.state === 'present';
    return (
      (source.state === 'verified_empty') === scenario.declaredZeroHistory.includes(source.kind)
    );
  });
}

export function evaluateUnsignedSafety(evidence: PrescribingEvidence): UnsignedSafetyDecision {
  if (evidence.status === 'required_producer_failure') return { kind: 'required_producer_failure' };

  const coherentMechanism = hasCurrentMechanism(evidence);
  return {
    kind: 'produced',
    technicalLevel: coherentMechanism ? 'T2' : 'T1',
    mechanismOutcome: coherentMechanism ? 'mechanism_complete' : 'not_fully_checked',
    overallAssessment: 'not_fully_checked',
    sources: evidence.sources.map((source) => ({
      kind: source.kind,
      state: source.state,
      currentReadTier: currentBoundRead(source) ? 'T1' : 'T0',
    })),
  };
}

// Wire shape is checked by the generated contract. These value checks bind it
// to the caller's sealed fixture catalog without rewriting item IDs, substitution
// allowance or classification provenance.
export function matchesApprovedUnsignedInput(
  input: UnsignedPrescribingInput,
  approvedFixtures: ReadonlyMap<PrescribingFixtureInput['caseId'], PrescribingFixtureInput>,
): boolean {
  if (input.items.length === 0 || input.items.length > 100) return false;
  if (new Set(input.items.map(({ item }) => item.itemId)).size !== input.items.length) return false;

  return input.items.every((requested) => {
    const accepted = approvedFixtures.get(requested.caseId);
    return (
      accepted?.caseId === requested.caseId &&
      /^[a-f0-9]{64}$/.test(accepted.inputSha256) &&
      accepted.inputSha256 === requested.inputSha256 &&
      Buffer.from(encodeFeature012Canonical(accepted.item)).equals(
        encodeFeature012Canonical(requested.item),
      )
    );
  });
}
