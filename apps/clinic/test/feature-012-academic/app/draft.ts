import type { Feature012Client } from '@shifaa/api-client/feature-012';

type CreateDraft = Parameters<Feature012Client['createPrescription']>[1];

export type FixtureCaseId = CreateDraft['items'][number]['caseId'];
export type FixtureOption = { id: FixtureCaseId; productCode: string };
export type DraftFields = { caseIds: string[]; substitution: string };
export type SavedDraft = Pick<CreateDraft, 'substitutionAllowed'> & {
  items: readonly FixtureOption[];
  revision: number;
};
type DraftSelection = Pick<SavedDraft, 'items'> & { substitutionAllowed: boolean | null };

export type DraftError = 'items' | 'substitution' | 'conflict' | 'producer_failure';
export type DraftAttempt = { expectedRevision: number; producerUnavailable: boolean };

export function draftSelectionFrom(
  fields: DraftFields,
  fixtures: readonly FixtureOption[],
): DraftSelection {
  const requested = new Set(fields.caseIds);
  const substitutionAllowed =
    fields.substitution === 'yes' ? true : fields.substitution === 'no' ? false : null;
  return { items: fixtures.filter(({ id }) => requested.has(id)), substitutionAllowed };
}

export function saveDraft(
  fields: DraftFields,
  fixtures: readonly FixtureOption[],
  current: SavedDraft | null,
  attempt: DraftAttempt,
): { ok: true; draft: SavedDraft } | { ok: false; error: DraftError } {
  const revision = current?.revision ?? 0;
  if (attempt.expectedRevision !== revision) return { ok: false, error: 'conflict' };
  const { items, substitutionAllowed } = draftSelectionFrom(fields, fixtures);
  if (!items.length || items.length !== fields.caseIds.length) return { ok: false, error: 'items' };
  if (substitutionAllowed === null) return { ok: false, error: 'substitution' };
  if (attempt.producerUnavailable) return { ok: false, error: 'producer_failure' };

  return {
    ok: true,
    draft: {
      items: items.map((item) => ({ ...item })),
      substitutionAllowed,
      revision: revision + 1,
    },
  };
}

export function fieldsFrom(draft: SavedDraft): DraftFields {
  return {
    caseIds: draft.items.map(({ id }) => id),
    substitution: draft.substitutionAllowed ? 'yes' : 'no',
  };
}

export function compareDraftRevisions(previous: SavedDraft, current: DraftSelection) {
  const previousIds = new Set(previous.items.map(({ id }) => id));
  const currentIds = new Set(current.items.map(({ id }) => id));

  return {
    added: current.items.filter(({ id }) => !previousIds.has(id)),
    removed: previous.items.filter(({ id }) => !currentIds.has(id)),
    unchanged: current.items.filter(({ id }) => previousIds.has(id)),
    substitutionChanged: previous.substitutionAllowed !== current.substitutionAllowed,
  };
}
