import { describe, expect, it } from 'vitest';
import { evaluateUnsignedSafety } from '@shifaa/core/feature-012';
import { Feature012DependencyChanged } from './coordinator.js';
import {
  capturePrescribingEvidence,
  prescribingSources,
  revalidatePrescribingEvidence,
  type PrescribingProducerRead,
  type PrescribingSource,
} from './evidence.js';

const subject = {
  patientId: '30000000-0000-4000-8000-000000000001',
  managedPatientId: '30000000-0000-4000-8000-000000000005',
  deploymentId: '30000000-0000-4000-8000-000000000002',
  admissionEpoch: '30000000-0000-4000-8000-000000000003',
};
const actionAt = '2026-05-01T10:00:00.000Z';
const afterWait = '2026-05-01T10:00:01.000Z';
const fingerprint = 'a'.repeat(64);
const revision = { items: [], substitutionAllowed: false, expiresAt: '2026-05-01T11:00:00.000Z' };
const generations = prescribingSources(subject).map((source) => ({
  source,
  generation: 2n,
}));
const member = {
  id: 'synthetic-source',
  revisionId: '30000000-0000-4000-8000-000000000004',
  version: '1',
  digest: fingerprint,
  sourceUpdatedAt: actionAt,
};

type Declaration = Extract<PrescribingProducerRead, { kind: 'authoritative' }>['declaration'];

function declared(source: PrescribingSource, override: Partial<Declaration> = {}): Declaration {
  return {
    source,
    deploymentId: subject.deploymentId,
    admissionEpoch: subject.admissionEpoch,
    contractVersion: '1',
    generation: '2',
    projection: 'synthetic_scoped_projection',
    sourceRevision: '2',
    sourceUpdatedAt: actionAt,
    eligibilityDigest: fingerprint,
    state: 'verified_empty',
    freshness: 'current',
    completeness: 'complete_within_declared_scope',
    declaredCount: 0,
    endReached: true,
    members: [],
    ...override,
  };
}

function captureArgs(
  overridingAllergy?: (source: PrescribingSource, at: string) => PrescribingProducerRead,
  at = actionAt,
  retained = generations,
) {
  return [
    {},
    {
      async read(
        _tx: object,
        _subject: typeof subject,
        source: PrescribingSource,
        evaluatedAt: string,
      ) {
        if (source.producer === 'f011_allergy' && overridingAllergy)
          return overridingAllergy(source, evaluatedAt);
        if (source.producer === 'f012_prescribed_statements') {
          return {
            kind: 'authoritative' as const,
            declaration: declared(source, {
              state: 'missing',
              completeness: 'unknown',
              freshness: 'unknown',
              sourceUpdatedAt: null,
            }),
          };
        }
        return { kind: 'authoritative' as const, declaration: declared(source) };
      },
    },
    subject,
    retained,
    revision,
    at,
  ] as const;
}

function readWith(...options: Parameters<typeof captureArgs>) {
  return capturePrescribingEvidence(...captureArgs(...options));
}

describe('F012 authoritative evidence declaration', () => {
  it('binds the allergy and prescription producers to their respective patient identifiers', async () => {
    const capture = await readWith();
    expect(capture.declarations.map(({ source }) => source)).toEqual([
      { producer: 'f011_allergy', scope: subject.managedPatientId },
      { producer: 'f011_content_status', scope: 'deployment' },
      { producer: 'f012_prescribed_statements', scope: subject.patientId },
    ]);
    await expect(
      readWith(
        undefined,
        actionAt,
        generations.map((entry) =>
          entry.source.producer === 'f011_allergy'
            ? { ...entry, source: { ...entry.source, scope: subject.patientId } }
            : entry,
        ),
      ),
    ).rejects.toMatchObject({ status: 503 });
  });

  it('preserves a complete empty set without asserting an unknown source time is current', async () => {
    const capture = await readWith((source) => ({
      kind: 'authoritative',
      declaration: declared(source, { sourceUpdatedAt: null, freshness: 'unknown' }),
    }));
    expect(evaluateUnsignedSafety(capture.policyEvidence)).toMatchObject({
      technicalLevel: 'T1',
      sources: [
        { kind: 'allergy', state: 'verified_empty', currentReadTier: 'T0' },
        { kind: 'mechanism', state: 'verified_empty', currentReadTier: 'T1' },
        { kind: 'medication', state: 'missing', currentReadTier: 'T0' },
      ],
    });
  });

  it('distinguishes scoped zero membership from missing medication evidence', async () => {
    const capture = await readWith();
    expect(evaluateUnsignedSafety(capture.policyEvidence)).toMatchObject({
      kind: 'produced',
      technicalLevel: 'T1',
      overallAssessment: 'not_fully_checked',
      sources: [
        { kind: 'allergy', state: 'verified_empty', currentReadTier: 'T1' },
        { kind: 'mechanism', state: 'verified_empty', currentReadTier: 'T1' },
        { kind: 'medication', state: 'missing', currentReadTier: 'T0' },
      ],
    });
  });

  it.each<Partial<Declaration>>([
    { declaredCount: 1 },
    { endReached: false },
    { admissionEpoch: '30000000-0000-4000-8000-000000000008' },
    { generation: '1' },
    { state: 'verified_empty', declaredCount: 1, members: [member] },
    { sourceUpdatedAt: null },
    { state: 'present', declaredCount: 2, members: [member, member] },
    { source: { producer: 'f011_allergy', scope: 'different-patient' } },
  ])('rejects invalid producer evidence %j', async (override) => {
    const capture = readWith((source) => ({
      kind: 'authoritative',
      declaration: declared(source, override),
    }));
    await expect(capture).rejects.toMatchObject({ status: 503 });
  });

  it('rejects an absent retained generation before producing evidence', async () => {
    await expect(readWith(undefined, actionAt, generations.slice(1))).rejects.toMatchObject({
      status: 503,
    });
  });

  it.each([
    { kind: 'denied', status: 403 },
    { kind: 'unavailable', status: 503 },
  ] as const)(
    'rejects a $kind producer without a successful incomplete result',
    async ({ kind, status }) => {
      await expect(readWith(() => ({ kind }))).rejects.toMatchObject({ status });
    },
  );

  it('detects an empty-to-first membership change in a fresh capture', async () => {
    const stored = await readWith();
    const currentArgs = captureArgs((source) => ({
      kind: 'authoritative',
      declaration: declared(source, { state: 'present', declaredCount: 1, members: [member] }),
    }));
    await expect(revalidatePrescribingEvidence(stored, ...currentArgs)).rejects.toBeInstanceOf(
      Feature012DependencyChanged,
    );
    expect(stored.declarations[0]?.members).toEqual([]);
  });

  it('detects renewed eligibility loss at the fresh action time with the same generation', async () => {
    const stored = await readWith();
    const currentArgs = captureArgs(
      (source, at) => ({
        kind: 'authoritative',
        declaration: declared(
          source,
          at === afterWait ? { eligibilityDigest: 'b'.repeat(64) } : {},
        ),
      }),
      afterWait,
    );
    const current = await capturePrescribingEvidence(...currentArgs);
    expect(current.sourceSetRevision).toBe(stored.sourceSetRevision);
    await expect(revalidatePrescribingEvidence(stored, ...currentArgs)).rejects.toBeInstanceOf(
      Feature012DependencyChanged,
    );
  });

  it('keeps provenance time outside the digest of unchanged authoritative evidence', async () => {
    const stored = await readWith();
    const current = await readWith(undefined, afterWait);
    expect(current.capturedAt).toBe(afterWait);
    await expect(
      revalidatePrescribingEvidence(stored, ...captureArgs(undefined, afterWait)),
    ).resolves.toBeUndefined();
  });
});
