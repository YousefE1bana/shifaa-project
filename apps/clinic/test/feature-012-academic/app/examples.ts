import type { Feature012Client } from '@shifaa/api-client/feature-012';
import type { feature012Copy } from '@shifaa/i18n';

type Assessment = Awaited<
  ReturnType<Feature012Client['runPrescriptionSafety']>
>['overallAssessment'];
type SourceState = Exclude<keyof (typeof feature012Copy)['ar-EG']['sources'], 'present'>;
type Source = 'allergy' | 'medication' | 'content';
type Acknowledge = Parameters<Feature012Client['acknowledgeWarning']>[1];

export const draftCases = {
  conflict: 'stale-version',
  createFailure: 'producer-create-failure',
  updateFailure: 'producer-update-failure',
  checkFailure: 'producer-check-failure',
} as const;

export const warningCase = 'normal-warning-required';
export const warningSourceChangeCase = 'normal-warning-source-change';
export type WarningContext = 'W-M' | 'W-NA';

export type WarningExample = {
  kind: 'warning';
  id: WarningContext;
  caseId: typeof warningCase;
  changeCaseId: typeof warningSourceChangeCase;
  fields: Pick<Acknowledge, 'structuredReason' | 'justification' | 'monitoringPlan'>;
  assessment: Assessment;
};

export type SafetyExample =
  | { kind: 'source'; id: string; source: Source; state: SourceState; assessment: Assessment }
  | WarningExample
  | { kind: 'producer'; id: typeof draftCases.checkFailure };

export const reviewExamples = [
  { state: 'discovery', caseId: 'normal-discovery-minimum' },
  { state: 'assigned', caseId: 'normal-claim-and-separate-sign' },
  { state: 'held', caseId: 'normal-held-conflict-rejection' },
  { state: 'conflict', caseId: 'normal-held-conflict-rejection' },
  { state: 'approved', caseId: 'normal-claim-and-separate-sign' },
  { state: 'rejected', caseId: 'normal-held-conflict-rejection' },
  { state: 'expired', caseId: 'normal-lease-boundary' },
] as const;
