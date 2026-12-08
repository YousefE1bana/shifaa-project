import type { Feature012CanonicalValue, Feature012ClinicalEvidence } from './digests.js';

type Source = Feature012ClinicalEvidence['requiredSources'][number];

export type PrescribingSourceProof = Readonly<{
  kind: Source['sourceKind'];
  state: Source['sourceState'];
  freshness: Source['freshness'];
  complete: boolean;
  required: boolean;
}>;

type HistoryKind = Exclude<PrescribingSourceProof['kind'], 'mechanism'>;

// Trusted producer input. The caller resolves approval, exact manifest bytes,
// scope, eligibility and currentness under its retained transaction.
export type ApprovedSyntheticMechanism = Readonly<{
  context: 'W-M' | 'W-NA' | 'N' | 'E';
  approvalRef: string;
  manifestDigest: string;
  current: boolean;
  declaredZeroHistory: readonly HistoryKind[];
}>;

export type PrescribingEvidence =
  | { readonly status: 'required_producer_failure' }
  | {
      readonly status: 'produced';
      readonly sources: readonly PrescribingSourceProof[];
      readonly sourceSetRevision?: string;
      readonly approvedScenario?: ApprovedSyntheticMechanism;
    };

export type UnsignedSafetyDecision =
  | { readonly kind: 'required_producer_failure' }
  | {
      readonly kind: 'produced';
      readonly technicalLevel: 'T1' | 'T2';
      readonly mechanismOutcome: 'not_fully_checked' | 'mechanism_complete';
      readonly overallAssessment: 'not_fully_checked';
      readonly sources: readonly {
        kind: PrescribingSourceProof['kind'];
        state: PrescribingSourceProof['state'];
        currentReadTier: 'T0' | 'T1';
      }[];
    };

export type PrescribingFixtureInput = Readonly<{
  caseId: 'SYNTHETIC_CASE_0001' | 'SYNTHETIC_CASE_0002' | 'SYNTHETIC_CASE_0003';
  inputSha256: string;
  item: Readonly<Record<string, Feature012CanonicalValue>> & { readonly itemId: string };
}>;

export type UnsignedPrescribingInput = Readonly<{
  items: readonly PrescribingFixtureInput[];
  substitutionAllowed: boolean;
  expiresAt: string;
}>;
