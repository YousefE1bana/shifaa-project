import type { Feature012Client } from '@shifaa/api-client/feature-012';
import type { feature012Copy } from '@shifaa/i18n';

type Assessment = Awaited<
  ReturnType<Feature012Client['runPrescriptionSafety']>
>['overallAssessment'];
type SourceState = Exclude<keyof (typeof feature012Copy)['ar-EG']['sources'], 'present'>;
type Source = 'allergy' | 'medication' | 'content';

export type SafetyExample =
  | { kind: 'source'; id: string; source: Source; state: SourceState; assessment: Assessment }
  | { kind: 'warning'; id: 'normal-warning-required'; assessment: Assessment };

export const reviewExamples = [
  { state: 'discovery', caseId: 'normal-discovery-minimum' },
  { state: 'held', caseId: 'normal-held-conflict-rejection' },
  { state: 'conflict', caseId: 'normal-held-conflict-rejection' },
  { state: 'rejected', caseId: 'normal-held-conflict-rejection' },
] as const;

export type ReviewState = (typeof reviewExamples)[number]['state'];
