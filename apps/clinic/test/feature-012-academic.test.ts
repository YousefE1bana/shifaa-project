import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type FixtureOption, saveDraft } from './feature-012-academic/app/draft.ts';

const fixtures = [
  { id: 'SYNTHETIC_CASE_0001', productCode: 'SYNTHETIC_PRODUCT_0001' },
  { id: 'SYNTHETIC_CASE_0002', productCode: 'SYNTHETIC_PRODUCT_0002' },
] as const satisfies readonly FixtureOption[];

test('requires an admitted fixture and an explicit choice before a local save', () => {
  assert.deepEqual(saveDraft({ caseId: '', substitution: 'yes' }, fixtures, null), {
    ok: false,
    field: 'caseId',
  });
  assert.deepEqual(saveDraft({ caseId: 'other', substitution: 'yes' }, fixtures, null), {
    ok: false,
    field: 'caseId',
  });
  assert.deepEqual(saveDraft({ caseId: fixtures[0].id, substitution: '' }, fixtures, null), {
    ok: false,
    field: 'substitution',
  });
});

test('a valid correction advances the local revision and retains the previous snapshot', () => {
  const original = saveDraft({ caseId: fixtures[0].id, substitution: 'yes' }, fixtures, null);
  assert.ok(original.ok);
  const correction = saveDraft(
    { caseId: fixtures[1].id, substitution: 'no' },
    fixtures,
    original.draft,
  );

  assert.deepEqual(correction, {
    ok: true,
    draft: { fixture: fixtures[1], substitutionAllowed: false, revision: 2 },
  });
  assert.deepEqual(original.draft, {
    fixture: fixtures[0],
    substitutionAllowed: true,
    revision: 1,
  });
});
