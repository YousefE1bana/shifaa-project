import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type {
  Feature012PrescriptionMutation,
  Feature012SafetyResult,
} from '@shifaa/contracts/feature-012';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bindAdmittedDraftScenario } from './support/feature-012-draft-scenario.js';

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
export type SourceRow = (typeof sourceRows)[number];
export type ReplacementCase =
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

export type DraftScenario = {
  close(): Promise<void>;
  setEvidence(row: SourceRow | 't1' | 'approved_t2' | 'stale_t2'): Promise<string>;
  failRequiredResultProducer(): Promise<void>;
  prepareReplacement(
    testCase: ReplacementCase,
  ): Promise<{ predecessorPrescriptionRef: string; expectedPredecessorVersion: number }>;
  invoke(action: Action, key?: string): Promise<Response>;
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

describe.skipIf(process.env['F012_US1_DRAFT_CASES'] !== '1')(
  'installed US1 draft and safety contracts',
  () => {
    let scenario: DraftScenario | undefined;
    beforeEach(async () => {
      scenario = await bindAdmittedDraftScenario();
    });
    afterEach(async () => {
      await scenario?.close();
      scenario = undefined;
    });

    function currentScenario(): DraftScenario {
      if (!scenario) throw new Error('The admitted draft scenario did not initialize');
      return scenario;
    }

    async function safetyResult(
      response: Response,
      action: Action,
    ): Promise<Feature012SafetyResult> {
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
        expect((await currentScenario().invoke('create')).status).toBe(201);
      }
      return currentScenario().savedDraft();
    }

    it.each(sourceRows)(
      '$id produces truthful incomplete results across create, update and check',
      async (row) => {
        const sourceId = await currentScenario().setEvidence(row);
        const sourceState = row.state === 'verified-empty' ? 'verified_empty' : row.state;
        for (const action of actions) {
          const prior = await currentScenario().savedDraft();
          const result = await safetyResult(await currentScenario().invoke(action), action);
          expect(result).toMatchObject({
            overallAssessment: row.assessment,
            mechanismOutcome: 'not_fully_checked',
            sources: expect.arrayContaining([
              expect.objectContaining({ sourceId, sourceState, overallAssessment: row.assessment }),
            ]),
          });
          const saved = await currentScenario().savedDraft();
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
        const before = await currentScenario().protectedEffects();
        await currentScenario().failRequiredResultProducer();
        const response = await currentScenario().invoke(action);
        expect(response.status).toBe(503);
        expect(response.headers.get('content-type')).toContain('application/problem+json');
        expect(await response.json()).not.toHaveProperty('safetyResult');
        expect(await currentScenario().savedDraft()).toEqual(saved);
        expect(await currentScenario().protectedEffects()).toEqual(before);
      },
    );

    it.each([
      ['t1', 'not_fully_checked'],
      ['approved_t2', 'mechanism_complete'],
      ['stale_t2', 'not_fully_checked'],
    ] as const)('preserves truthful assessment for %s', async (fixture, mechanismOutcome) => {
      await currentScenario().setEvidence(fixture);
      const result = await safetyResult(await currentScenario().invoke('create'), 'create');
      expect(result).toMatchObject({ overallAssessment: 'not_fully_checked', mechanismOutcome });
      expect((await currentScenario().savedDraft())?.status).toMatch(/^(draft|safety_review)$/);
    });

    it.each([
      'foreign_patient',
      'foreign_origin',
      'foreign_predecessor',
      'stale_predecessor',
      'substituted_prescriber',
      'missing_correction_permission',
    ] as const)('rejects %s replacement intent without effects', async (testCase) => {
      await currentScenario().prepareReplacement(testCase);
      const predecessor = await currentScenario().predecessor();
      const before = await currentScenario().protectedEffects();
      const response = await currentScenario().invoke('create');
      expect(testCase === 'stale_predecessor' ? [409] : [403, 404]).toContain(response.status);
      expect(response.headers.get('content-type')).toContain('application/problem+json');
      expect(await response.json()).not.toHaveProperty('safetyResult');
      expect(await currentScenario().savedDraft()).toBeNull();
      expect(await currentScenario().predecessor()).toEqual(predecessor);
      expect(await currentScenario().protectedEffects()).toEqual(before);
    });

    it('withholds an existing receipt after its source evidence is lost', async () => {
      const current = currentScenario();
      const key = randomUUID();
      expect((await current.invoke('create', key)).status).toBe(201);
      const saved = await current.savedDraft();
      const effects = await current.protectedEffects();
      const missing = sourceRows.find(({ id }) => id === 'A1');
      expect(missing).toBeDefined();
      await current.setEvidence(missing!);
      const response = await current.invoke('create', key);
      expect(response.status).toBe(403);
      const problem = await response.json();
      expect(problem).toHaveProperty('code', 'forbidden');
      expect(problem).not.toHaveProperty('safetyResult');
      expect(await current.savedDraft()).toEqual(saved);
      expect(await current.protectedEffects()).toEqual(effects);
    });

    it('creates authorized intent without changing the predecessor', async () => {
      const replacementIntent = await currentScenario().prepareReplacement('authorized');
      const predecessor = await currentScenario().predecessor();
      const before = await currentScenario().protectedEffects();
      expect((await currentScenario().invoke('create')).status).toBe(201);
      expect(await currentScenario().predecessor()).toEqual(predecessor);
      const created = await currentScenario().savedDraft();
      expect(created).toMatchObject({ version: 1, replacementIntent });
      expect(created?.status).toMatch(/^(draft|safety_review)$/);
      expect(created?.supersedesPrescriptionRef).toBeUndefined();
      const after = await currentScenario().protectedEffects();
      expect(after.revisions).toBe(before.revisions + 1);
      expect(after.checks).toBe(before.checks + 1);
    });
  },
);
