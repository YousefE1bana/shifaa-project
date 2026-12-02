import type { Feature012Client } from '@shifaa/api-client/feature-012';

type CreateDraft = Parameters<Feature012Client['createPrescription']>[1];

export type FixtureCaseId = CreateDraft['items'][number]['caseId'];
export type FixtureOption = { id: FixtureCaseId; productCode: string };
export type DraftFields = { caseId: string; substitution: string };
export type SavedDraft = Pick<CreateDraft, 'substitutionAllowed'> & {
  fixture: FixtureOption;
  revision: number;
};

export function saveDraft(
  fields: DraftFields,
  fixtures: readonly FixtureOption[],
  previous: SavedDraft | null,
): { ok: true; draft: SavedDraft } | { ok: false; field: keyof DraftFields } {
  const fixture = fixtures.find(({ id }) => id === fields.caseId);
  if (!fixture) return { ok: false, field: 'caseId' };
  if (fields.substitution !== 'yes' && fields.substitution !== 'no') {
    return { ok: false, field: 'substitution' };
  }

  return {
    ok: true,
    draft: {
      fixture,
      substitutionAllowed: fields.substitution === 'yes',
      revision: (previous?.revision ?? 0) + 1,
    },
  };
}
