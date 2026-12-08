import { readFileSync } from 'node:fs';
import type {
  Feature012PrescriptionMutation,
  Feature012SafetyResult,
} from '@shifaa/contracts/feature-012';
import { beforeEach, describe, expect, it } from 'vitest';

const { sourceRows } = JSON.parse(
  readFileSync(
    new URL(
      '../../../specs/012-prescription-safety-governed-overrides/test-preparation/us1.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  sourceRows: { id: string; source: string; state: string; assessment: string }[];
};

type Action = 'create' | 'update' | 'check';
type SourceRow = (typeof sourceRows)[number];
type ReplacementCase =
  | 'foreign_patient'
  | 'foreign_origin'
  | 'foreign_predecessor'
  | 'stale_predecessor'
  | 'substituted_prescriber'
  | 'missing_correction_permission'
  | 'authorized';

type DraftState = {
  version: number;
  digest: string;
  status: string;
  replacementIntent?: { predecessorPrescriptionRef: string; expectedPredecessorVersion: number };
  supersedesPrescriptionRef?: string;
};

type DraftScenario = {
  // T026/T027 bind these calls to admitted fixture setup, generated routes, and independent DB readback.
  setEvidence(row: SourceRow | 't1' | 'approved_t2' | 'stale_t2'): Promise<string>;
  failRequiredResultProducer(): Promise<void>;
  prepareReplacement(
    testCase: ReplacementCase,
  ): Promise<{ predecessorPrescriptionRef: string; expectedPredecessorVersion: number }>;
  invoke(action: Action): Promise<Response>;
  savedDraft(): Promise<DraftState | null>;
  predecessor(): Promise<DraftState>;
  protectedEffects(): Promise<{
    revisions: number;
    checks: number;
    snapshots: number;
    audit: number;
    outbox: number;
    receipts: number;
    idempotency: number;
  }>;
};

const actions = ['create', 'update', 'check'] as const;

function bindAdmittedDraftScenario(): DraftScenario {
  throw new Error('T026/T027 must bind the admitted draft route fixture');
}

// T026/T027 own the installed scenario bindings. Keep these assertions visible as skipped
// until the real route and database fixture are available in the admitted harness.
describe.skip('installed US1 draft and safety contracts (requires T026/T027)', () => {
  let scenario: DraftScenario;
  beforeEach(() => {
    scenario = bindAdmittedDraftScenario();
  });

  async function safetyResult(response: Response, action: Action): Promise<Feature012SafetyResult> {
    expect(response.status).toBe(action === 'create' ? 201 : 200);
    const body: unknown = await response.json();
    if (action === 'check') return body as Feature012SafetyResult;
    const { prescription, safetyResult } = body as Feature012PrescriptionMutation;
    expect(prescription.version).toBe(safetyResult.prescriptionVersion);
    expect(prescription.status).toMatch(/^(draft|safety_review)$/);
    return safetyResult;
  }

  async function prepareSavedDraft(action: Action) {
    if (action !== 'create') {
      expect((await scenario.invoke('create')).status).toBe(201);
    }
    return scenario.savedDraft();
  }

  it.each(sourceRows)(
    '$id produces truthful incomplete results across create, update and check',
    async (row) => {
      const sourceId = await scenario.setEvidence(row);
      const sourceState = row.state === 'verified-empty' ? 'verified_empty' : row.state;
      for (const action of actions) {
        const prior = await scenario.savedDraft();
        const result = await safetyResult(await scenario.invoke(action), action);
        expect(result).toMatchObject({
          overallAssessment: row.assessment,
          mechanismOutcome: 'not_fully_checked',
          sources: expect.arrayContaining([
            expect.objectContaining({ sourceId, sourceState, overallAssessment: row.assessment }),
          ]),
        });
        const saved = await scenario.savedDraft();
        expect(saved?.version).toBe((prior?.version ?? 0) + (action === 'check' ? 0 : 1));
        expect(result.prescriptionVersion).toBe(saved?.version);
        expect(saved?.status).toMatch(/^(draft|safety_review)$/);
      }
    },
  );

  it.each(actions)(
    '%s rolls back if the required safety result cannot be produced',
    async (action) => {
      const saved = await prepareSavedDraft(action);
      const before = await scenario.protectedEffects();
      await scenario.failRequiredResultProducer();
      const response = await scenario.invoke(action);
      expect(response.status).toBe(503);
      expect(response.headers.get('content-type')).toContain('application/problem+json');
      expect(await response.json()).not.toHaveProperty('safetyResult');
      expect(await scenario.savedDraft()).toEqual(saved);
      expect(await scenario.protectedEffects()).toEqual(before);
    },
  );

  it.each([
    ['t1', 'not_fully_checked'],
    ['approved_t2', 'mechanism_complete'],
    ['stale_t2', 'not_fully_checked'],
  ] as const)('preserves truthful assessment for %s', async (fixture, mechanismOutcome) => {
    await scenario.setEvidence(fixture);
    const result = await safetyResult(await scenario.invoke('create'), 'create');
    expect(result).toMatchObject({ overallAssessment: 'not_fully_checked', mechanismOutcome });
    expect((await scenario.savedDraft())?.status).toMatch(/^(draft|safety_review)$/);
  });

  it.each([
    'foreign_patient',
    'foreign_origin',
    'foreign_predecessor',
    'stale_predecessor',
    'substituted_prescriber',
    'missing_correction_permission',
  ] as const)('rejects %s replacement intent without effects', async (testCase) => {
    await scenario.prepareReplacement(testCase);
    const predecessor = await scenario.predecessor();
    const before = await scenario.protectedEffects();
    const response = await scenario.invoke('create');
    expect(testCase === 'stale_predecessor' ? [409] : [403, 404]).toContain(response.status);
    expect(response.headers.get('content-type')).toContain('application/problem+json');
    expect(await response.json()).not.toHaveProperty('safetyResult');
    expect(await scenario.savedDraft()).toBeNull();
    expect(await scenario.predecessor()).toEqual(predecessor);
    expect(await scenario.protectedEffects()).toEqual(before);
  });

  it('creates authorized intent without changing the predecessor', async () => {
    const replacementIntent = await scenario.prepareReplacement('authorized');
    const predecessor = await scenario.predecessor();
    const before = await scenario.protectedEffects();
    expect((await scenario.invoke('create')).status).toBe(201);
    expect(await scenario.predecessor()).toEqual(predecessor);
    const created = await scenario.savedDraft();
    expect(created).toMatchObject({ version: 1, replacementIntent });
    expect(created?.status).toMatch(/^(draft|safety_review)$/);
    expect(created?.supersedesPrescriptionRef).toBeUndefined();
    const after = await scenario.protectedEffects();
    expect(after.revisions).toBe(before.revisions + 1);
    expect(after.checks).toBe(before.checks + 1);
  });
});
