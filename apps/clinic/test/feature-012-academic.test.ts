import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  compareDraftRevisions,
  fieldsFrom,
  type FixtureOption,
  saveDraft,
} from './feature-012-academic/app/draft.ts';

const fixtures = [
  { id: 'SYNTHETIC_CASE_0001', productCode: 'SYNTHETIC_PRODUCT_0001' },
  { id: 'SYNTHETIC_CASE_0002', productCode: 'SYNTHETIC_PRODUCT_0002' },
] as const satisfies readonly FixtureOption[];
const initialAttempt = { expectedRevision: 0, producerUnavailable: false };
const firstFields = { caseIds: [fixtures[0].id], substitution: 'yes' };

test('requires at least one unique admitted medication and an explicit choice', () => {
  for (const caseIds of [
    [],
    ['other'],
    [fixtures[0].id, fixtures[0].id],
    [fixtures[0].id, 'other'],
  ]) {
    assert.deepEqual(saveDraft({ ...firstFields, caseIds }, fixtures, null, initialAttempt), {
      ok: false,
      error: 'items',
    });
  }
  assert.deepEqual(
    saveDraft({ ...firstFields, substitution: '' }, fixtures, null, initialAttempt),
    {
      ok: false,
      error: 'substitution',
    },
  );
});

test('adding and removing medications in a correction preserves earlier versions', () => {
  const created = saveDraft(firstFields, fixtures, null, initialAttempt);
  assert.ok(created.ok);
  const added = saveDraft(
    { caseIds: fixtures.map(({ id }) => id), substitution: 'no' },
    fixtures,
    created.draft,
    { ...initialAttempt, expectedRevision: 1 },
  );
  assert.ok(added.ok);
  const removed = saveDraft(
    { caseIds: [fixtures[1].id], substitution: 'no' },
    fixtures,
    added.draft,
    { ...initialAttempt, expectedRevision: 2 },
  );

  assert.deepEqual(removed, {
    ok: true,
    draft: { items: [fixtures[1]], substitutionAllowed: false, revision: 3 },
  });
  assert.deepEqual(added.draft, { items: fixtures, substitutionAllowed: false, revision: 2 });
  assert.deepEqual(fieldsFrom(created.draft), firstFields);
});

test('revision comparison shows net additions, removals, and substitution changes', () => {
  const previous = { items: [fixtures[0]], substitutionAllowed: false, revision: 1 };
  const current = { items: [fixtures[1]], substitutionAllowed: true, revision: 3 };
  assert.deepEqual(compareDraftRevisions(previous, current), {
    added: [fixtures[1]],
    removed: [fixtures[0]],
    substitutionChanged: true,
  });
  assert.deepEqual(compareDraftRevisions(current, { ...current, revision: 4 }), {
    added: [],
    removed: [],
    substitutionChanged: false,
  });
});

test('producer failures and a stale editor cannot produce a saved revision', () => {
  const producerUnavailable = true;
  assert.deepEqual(
    saveDraft(firstFields, fixtures, null, { ...initialAttempt, producerUnavailable }),
    {
      ok: false,
      error: 'producer_failure',
    },
  );
  const current = saveDraft(firstFields, fixtures, null, initialAttempt);
  assert.ok(current.ok);
  assert.deepEqual(
    saveDraft(firstFields, fixtures, current.draft, { expectedRevision: 1, producerUnavailable }),
    {
      ok: false,
      error: 'producer_failure',
    },
  );
  assert.deepEqual(saveDraft(firstFields, fixtures, current.draft, initialAttempt), {
    ok: false,
    error: 'conflict',
  });
  assert.equal(current.draft.revision, 1);
});
