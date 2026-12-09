import type { TransactionSql } from 'postgres';
import { describe, expect, it, vi } from 'vitest';
import { postgresPrescribingEvidence } from './feature-012-evidence.js';

const subject = {
  deploymentId: '30000000-0000-4000-8000-000000000001',
  admissionEpoch: '30000000-0000-4000-8000-000000000002',
  patientId: '30000000-0000-4000-8000-000000000003',
  managedPatientId: '30000000-0000-4000-8000-000000000004',
};
const encounterId = '30000000-0000-4000-8000-000000000005';
const source = { producer: 'f011_allergy', scope: subject.managedPatientId } as const;

const member = (key: number) => ({
  id: '40000000-0000-4000-8000-' + String(key).padStart(12, '0'),
  revisionId: '50000000-0000-4000-8000-' + String(key).padStart(12, '0'),
  version: '1',
  state: 'active',
  updatedAt: '2026-05-01T10:00:00.000000Z',
});
const scanned = (offset: number, length: number) => ({
  state: 'scanned',
  members: Array.from({ length }, (_, index) => member(offset + index + 1)),
});
type Page = ReturnType<typeof scanned> | { state: 'unavailable' };

function read(getPage: (index: number) => Page) {
  const cursors: unknown[] = [];
  const query = vi.fn(async (parts: TemplateStringsArray, ...values: unknown[]) => {
    const statement = parts.join('?');
    if (statement.includes('platform.context_action()')) return [{ authorized: true }];
    if (statement.includes('clinical.f012_read_generation_v1')) return [{ generation: '7' }];
    expect(statement).toContain('clinical.f012_f011_evidence_batch_v1');
    expect(values.slice(0, -1)).toEqual([
      subject.deploymentId,
      subject.admissionEpoch,
      encounterId,
      subject.patientId,
      subject.managedPatientId,
      source.producer,
    ]);
    cursors.push(values.at(-1));
    return [{ batch: getPage(cursors.length - 1) }];
  });

  return {
    cursors,
    result: postgresPrescribingEvidence({ encounterId }).read(
      query as unknown as TransactionSql,
      subject,
      source,
      '2026-05-01T11:00:00.000000Z',
    ),
  };
}

describe('F012 producer-internal PostgreSQL evidence pages', () => {
  it('requires an end page after an exact full page', async () => {
    const { cursors, result } = read((index) => scanned(200 * index, index === 0 ? 200 : 0));
    await expect(result).resolves.toMatchObject({
      kind: 'authoritative',
      declaration: {
        state: 'present',
        endReached: true,
        generation: '7',
        declaredCount: 200,
      },
    });
    expect(cursors).toEqual([null, member(200).id]);
  });

  it('rejects a source that becomes unavailable after returning members', async () => {
    const { result } = read((index) => (index === 0 ? scanned(0, 200) : { state: 'unavailable' }));
    await expect(result).resolves.toEqual({ kind: 'unavailable' });
  });

  it('rejects a producer that returns a previous page again', async () => {
    const { result } = read(() => scanned(0, 200));
    await expect(result).resolves.toEqual({ kind: 'unavailable' });
  });

  it('rejects a source over the bounded member limit without emitting a partial declaration', async () => {
    const { cursors, result } = read((index) => scanned(200 * index, 200));
    await expect(result).resolves.toEqual({ kind: 'unavailable' });
    expect(cursors).toHaveLength(51);
    expect(cursors.at(-1)).toBe(member(10_000).id);
  });
});
