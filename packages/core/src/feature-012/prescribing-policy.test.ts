import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  encodeFeature012Canonical,
  evaluateUnsignedSafety,
  matchesApprovedUnsignedInput,
  type PrescribingEvidence,
  type PrescribingFixtureInput,
  type PrescribingSourceProof,
} from './index.js';

const catalog = JSON.parse(
  readFileSync(
    new URL(
      '../../../../specs/012-prescription-safety-governed-overrides/test-preparation/us1.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  sourceRows: {
    id: string;
    source: 'allergy' | 'medication' | 'content';
    state: 'verified-empty' | 'missing' | 'stale' | 'partial' | 'unavailable';
    currentReadTier: 'T0' | 'T1';
    assessment: 'not_fully_checked';
  }[];
};

const sources: readonly PrescribingSourceProof[] = [
  { kind: 'allergy', state: 'present', required: true, freshness: 'current', complete: true },
  { kind: 'medication', state: 'present', required: true, freshness: 'current', complete: true },
  { kind: 'mechanism', state: 'present', required: true, freshness: 'current', complete: true },
];

const sourceSetRevision = 'synthetic-source-set-revision';

const approvedScenario = {
  context: 'W-M',
  approvalRef: 'synthetic-test-approval',
  manifestDigest: 'a'.repeat(64),
  current: true,
  declaredZeroHistory: [],
} as const;

describe('US1 evidence and unsigned action policy', () => {
  it('covers exactly the fifteen catalog rows', () => {
    expect(catalog.sourceRows.map(({ id }) => id)).toEqual([
      'A0',
      'A1',
      'A2',
      'A3',
      'A4',
      'M0',
      'M1',
      'M2',
      'M3',
      'M4',
      'C0',
      'C1',
      'C2',
      'C3',
      'C4',
    ]);
  });

  it.each(catalog.sourceRows)('$id $source $state preserves the evidence limitation', (row) => {
    const kind = row.source === 'content' ? 'mechanism' : row.source;
    const state = row.state === 'verified-empty' ? 'verified_empty' : row.state;
    const evidence: PrescribingEvidence = {
      status: 'produced',
      sources: sources.map((source) =>
        source.kind === kind
          ? {
              ...source,
              state,
              complete: state === 'verified_empty',
              freshness:
                state === 'stale' ? 'stale' : state === 'verified_empty' ? 'current' : 'unknown',
            }
          : source,
      ),
    };
    expect(evaluateUnsignedSafety(evidence)).toMatchObject({
      kind: 'produced',
      overallAssessment: row.assessment,
      mechanismOutcome: 'not_fully_checked',
      technicalLevel: 'T1',
      sources: expect.arrayContaining([{ kind, state, currentReadTier: row.currentReadTier }]),
    });
    expect(
      evaluateUnsignedSafety({ ...evidence, sourceSetRevision, approvedScenario }),
    ).toMatchObject({
      kind: 'produced',
      mechanismOutcome: 'not_fully_checked',
    });
  });

  it('requires a separate current, approved mechanism envelope for T2', () => {
    expect(evaluateUnsignedSafety({ status: 'produced', sources })).toMatchObject({
      technicalLevel: 'T1',
      mechanismOutcome: 'not_fully_checked',
    });
    expect(
      evaluateUnsignedSafety({ status: 'produced', sources, sourceSetRevision, approvedScenario }),
    ).toMatchObject({
      technicalLevel: 'T2',
      mechanismOutcome: 'mechanism_complete',
      overallAssessment: 'not_fully_checked',
    });
    expect(
      evaluateUnsignedSafety({
        status: 'produced',
        sources,
        sourceSetRevision,
        approvedScenario: { ...approvedScenario, current: false },
      }),
    ).toMatchObject({ technicalLevel: 'T1', mechanismOutcome: 'not_fully_checked' });
  });

  it('keeps an otherwise approved scenario incomplete without an initialized source set revision', () => {
    expect(evaluateUnsignedSafety({ status: 'produced', sources, approvedScenario })).toMatchObject(
      {
        technicalLevel: 'T1',
        mechanismOutcome: 'not_fully_checked',
      },
    );
  });

  it('requires explicitly declared zero synthetic history at T2', () => {
    const emptyAllergy = sources.map((source) =>
      source.kind === 'allergy' ? { ...source, state: 'verified_empty' as const } : source,
    );
    expect(
      evaluateUnsignedSafety({
        status: 'produced',
        sources: emptyAllergy,
        sourceSetRevision,
        approvedScenario,
      }),
    ).toMatchObject({ technicalLevel: 'T1' });
    expect(
      evaluateUnsignedSafety({
        status: 'produced',
        sources: emptyAllergy,
        sourceSetRevision,
        approvedScenario: { ...approvedScenario, declaredZeroHistory: ['allergy'] },
      }),
    ).toMatchObject({ technicalLevel: 'T2', overallAssessment: 'not_fully_checked' });
    expect(
      evaluateUnsignedSafety({
        status: 'produced',
        sources,
        sourceSetRevision,
        approvedScenario: { ...approvedScenario, declaredZeroHistory: ['allergy'] },
      }),
    ).toMatchObject({ technicalLevel: 'T1' });
  });

  it('does not upgrade absent, unknown, or unproven required evidence', () => {
    expect(
      evaluateUnsignedSafety({
        status: 'produced',
        sources: sources.slice(0, 2),
        sourceSetRevision,
        approvedScenario,
      }),
    ).toMatchObject({ technicalLevel: 'T1' });
    for (const member of [
      { freshness: 'unknown' as const, complete: true },
      { freshness: 'current' as const, complete: false },
    ]) {
      const incomplete = sources.map((source) =>
        source.kind === 'allergy' ? { ...source, ...member } : source,
      );
      expect(
        evaluateUnsignedSafety({
          status: 'produced',
          sources: incomplete,
          sourceSetRevision,
          approvedScenario,
        }),
      ).toMatchObject({ technicalLevel: 'T1', mechanismOutcome: 'not_fully_checked' });
    }
  });

  it('distinguishes failure to produce a result from a produced incomplete result', () => {
    expect(evaluateUnsignedSafety({ status: 'required_producer_failure' })).toEqual({
      kind: 'required_producer_failure',
    });
    expect(evaluateUnsignedSafety({ status: 'produced', sources: [] })).toMatchObject({
      kind: 'produced',
      mechanismOutcome: 'not_fully_checked',
      overallAssessment: 'not_fully_checked',
    });
  });
});

// Item values come from the sealed synthetic carriers. The test catalog uses
// canonical item digests only to exercise matching, with no runtime activation.
const { cases: exactItemCases } = JSON.parse(
  readFileSync(
    new URL(
      '../../../../specs/012-prescription-safety-governed-overrides/readiness/engineering-fixtures.candidate.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { cases: Omit<PrescribingFixtureInput, 'inputSha256'>[] };

const carriers = exactItemCases.map(({ caseId, item }) => ({
  caseId,
  item,
  inputSha256: createHash('sha256').update(encodeFeature012Canonical(item)).digest('hex'),
}));
const fixtureCatalog = new Map(carriers.map((fixture) => [fixture.caseId, fixture]));

describe('unsigned prescribing carriers', () => {
  it.each(carriers)(
    'accepts the exact $caseId carrier without interpreting its classification',
    (fixture) => {
      const input = Object.freeze({
        items: Object.freeze([fixture]),
        expiresAt: '2027-01-15T00:00:00Z',
        substitutionAllowed: false,
      });
      const original = structuredClone(input);
      expect(matchesApprovedUnsignedInput(input, fixtureCatalog)).toBe(true);
      expect(
        matchesApprovedUnsignedInput({ ...input, substitutionAllowed: true }, fixtureCatalog),
      ).toBe(true);
      expect(input).toEqual(original);
      expect(evaluateUnsignedSafety({ status: 'produced', sources })).toMatchObject({
        overallAssessment: 'not_fully_checked',
        mechanismOutcome: 'not_fully_checked',
      });
    },
  );

  it('rejects renamed item identity, changed evidence, and duplicate or absent items', () => {
    const fixture = carriers[0]!;
    const input = {
      items: [fixture],
      expiresAt: '2027-01-15T00:00:00Z',
      substitutionAllowed: true,
    };
    const altered = [
      { ...fixture, item: { ...fixture.item, itemId: '00000000-0000-4000-8000-000000000099' } },
      { ...fixture, item: { ...fixture.item, classificationEvidence: null } },
      { ...fixture, inputSha256: '0'.repeat(64) },
    ];
    for (const item of altered) {
      expect(matchesApprovedUnsignedInput({ ...input, items: [item] }, fixtureCatalog)).toBe(false);
    }
    expect(matchesApprovedUnsignedInput({ ...input, items: [] }, fixtureCatalog)).toBe(false);
    expect(
      matchesApprovedUnsignedInput({ ...input, items: [fixture, fixture] }, fixtureCatalog),
    ).toBe(false);
  });
});
