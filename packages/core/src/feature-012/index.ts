export {
  clinicalEvidenceDigest,
  encodeFeature012Canonical,
  relianceDigest,
  type Feature012CanonicalValue,
  type Feature012ClinicalEvidence,
  type Feature012ReviewReliance,
} from './digests.js';
export { evaluateUnsignedSafety, matchesApprovedUnsignedInput } from './prescribing-policy.js';
export type {
  ApprovedSyntheticMechanism,
  PrescribingEvidence,
  PrescribingFixtureInput,
  PrescribingSourceProof,
  UnsignedPrescribingInput,
  UnsignedSafetyDecision,
} from './types.js';
