'use client';

import { type FormEvent, useEffect, useRef, useState } from 'react';
import { type Copy } from './copy';
import {
  type DraftError,
  type DraftFields,
  type FixtureOption,
  type SavedDraft,
  compareDraftRevisions,
  draftSelectionFrom,
  fieldsFrom,
  saveDraft,
} from './draft';
import { draftCases } from './examples';
import { ExamplePanel } from './example-panel';
import styles from './workspace.module.css';

const emptyFields: DraftFields = { caseIds: [], substitution: '' };
type CorrectionSnapshot = { fields: DraftFields; base: number };

function MedicationCodes({ items }: { items: SavedDraft['items'] }) {
  return (
    <ul className={styles.codes}>
      {items.map(({ id, productCode }) => (
        <li key={id}>
          <bdi>{productCode}</bdi>
        </li>
      ))}
    </ul>
  );
}

function substitutionLabel(allowed: boolean | null, words: Copy) {
  if (allowed === null) return words.substitutionNotSelected;
  return allowed ? words.yes : words.no;
}

function DraftSummary({
  items,
  substitutionAllowed,
  revision,
  words,
  revisionLabel = words.revision,
}: {
  items: SavedDraft['items'];
  substitutionAllowed: boolean | null;
  revision: number;
  words: Copy;
  revisionLabel?: string;
}) {
  return (
    <dl className={styles.summary}>
      <div>
        <dt>{revisionLabel}</dt>
        <dd>
          <bdi>{revision}</bdi>
        </dd>
      </div>
      <div>
        <dt>{words.items}</dt>
        <dd>
          {items.length > 0 ? <MedicationCodes items={items} /> : words.noMedicationsSelected}
        </dd>
      </div>
      <div>
        <dt>{words.substitution}</dt>
        <dd>{substitutionLabel(substitutionAllowed, words)}</dd>
      </div>
    </dl>
  );
}

function UnsavedCorrectionSummary({
  fields,
  fixtures,
  base,
  words,
}: CorrectionSnapshot & { fixtures: FixtureOption[]; words: Copy }) {
  return (
    <DraftSummary
      {...draftSelectionFrom(fields, fixtures)}
      revision={base}
      words={words}
      revisionLabel={words.editingRevision}
    />
  );
}

function CorrectionPreview({
  fields,
  fixtures,
  current,
  words,
}: {
  fields: DraftFields;
  fixtures: readonly FixtureOption[];
  current: SavedDraft;
  words: Copy;
}) {
  const proposed = draftSelectionFrom(fields, fixtures);
  const { added, removed, unchanged, substitutionChanged } = compareDraftRevisions(
    current,
    proposed,
  );
  const noChanges = added.length === 0 && removed.length === 0 && !substitutionChanged;
  const medicationGroups = [
    { label: words.addedMedications, items: added, marker: '+' },
    { label: words.removedMedications, items: removed, marker: '−' },
    { label: words.unchangedMedications, items: unchanged, marker: '=' },
  ];

  return (
    <section
      className={`${styles.stack} ${styles.example}`}
      aria-labelledby="correction-preview-heading"
    >
      <h3 id="correction-preview-heading">{words.correctionPreview}</h3>
      <p className={styles.status} id="correction-preview-status">
        {words.unsavedPreview}
      </p>
      <div className={styles.stack} aria-live="polite">
        <div className={styles.previewValues}>
          <div>
            <h4>
              {words.savedRevision} <bdi>{current.revision}</bdi>
            </h4>
            <dl className={styles.summary}>
              <dt>{words.savedSubstitution}</dt>
              <dd>{substitutionLabel(current.substitutionAllowed, words)}</dd>
            </dl>
          </div>
          <div>
            <h4>{words.proposedCorrection}</h4>
            <dl className={styles.summary}>
              <dt>{words.proposedSubstitution}</dt>
              <dd>{substitutionLabel(proposed.substitutionAllowed, words)}</dd>
            </dl>
            {proposed.items.length === 0 && <p>{words.noMedicationsSelected}</p>}
          </div>
        </div>
        {noChanges && <p>{words.noRevisionChanges}</p>}
        {substitutionChanged && <p>{words.changedSubstitution}</p>}
        <dl className={styles.summary}>
          {medicationGroups
            .filter(({ items }) => items.length > 0)
            .map(({ label, items, marker }) => (
              <div key={marker}>
                <dt>
                  <span aria-hidden="true">{marker}</span> {label}
                </dt>
                <dd>
                  <MedicationCodes items={items} />
                </dd>
              </div>
            ))}
        </dl>
      </div>
    </section>
  );
}

function StaleCorrection({
  fields,
  fixtures,
  base,
  current,
  words,
}: CorrectionSnapshot & { fixtures: FixtureOption[]; current: SavedDraft; words: Copy }) {
  return (
    <section className={styles.stack} aria-labelledby="stale-correction-heading">
      <h3 id="stale-correction-heading">{words.staleCorrectionComparison}</h3>
      <section aria-labelledby="unsaved-correction-heading">
        <h4 id="unsaved-correction-heading">{words.unsavedCorrection}</h4>
        <UnsavedCorrectionSummary fields={fields} base={base} fixtures={fixtures} words={words} />
      </section>
      <section aria-labelledby="current-saved-draft-heading">
        <h4 id="current-saved-draft-heading">{words.currentSavedDraft}</h4>
        <DraftSummary {...current} words={words} />
      </section>
    </section>
  );
}

function RevisionChanges({
  previous,
  current,
  words,
}: {
  previous: SavedDraft;
  current: SavedDraft;
  words: Copy;
}) {
  const { added, removed, substitutionChanged } = compareDraftRevisions(previous, current);

  return (
    <section className={styles.stack} aria-labelledby="revision-changes-heading">
      <h4 id="revision-changes-heading">{words.compareRevision}</h4>
      {added.length || removed.length || substitutionChanged ? (
        <dl className={styles.summary}>
          {added.length > 0 && (
            <div>
              <dt>{words.addedMedications}</dt>
              <dd>
                <MedicationCodes items={added} />
              </dd>
            </div>
          )}
          {removed.length > 0 && (
            <div>
              <dt>{words.removedMedications}</dt>
              <dd>
                <MedicationCodes items={removed} />
              </dd>
            </div>
          )}
          {substitutionChanged && (
            <>
              <div>
                <dt>{words.previousSubstitution}</dt>
                <dd>{previous.substitutionAllowed ? words.yes : words.no}</dd>
              </div>
              <div>
                <dt>{words.currentSubstitution}</dt>
                <dd>{current.substitutionAllowed ? words.yes : words.no}</dd>
              </div>
            </>
          )}
        </dl>
      ) : (
        <p>{words.noRevisionChanges}</p>
      )}
    </section>
  );
}

export function DraftWorkspace({ fixtures, words }: { fixtures: FixtureOption[]; words: Copy }) {
  const [fields, setFields] = useState(emptyFields);
  const [history, setHistory] = useState<SavedDraft[]>([]);
  const [editing, setEditing] = useState(true);
  const [base, setBase] = useState(0);
  const [previousEdit, setPreviousEdit] = useState<CorrectionSnapshot | null>(null);
  const [selectedRevision, setSelectedRevision] = useState<number | null>(null);
  const [producerUnavailable, setProducerUnavailable] = useState(false);
  const [error, setError] = useState<DraftError | null>(null);
  const [feedback, setFeedback] = useState<
    | 'saved'
    | 'corrected'
    | 'correctionCancelled'
    | 'reloaded'
    | 'restarted'
    | 'sampleAdvanced'
    | null
  >(null);

  const medicine = useRef<HTMLInputElement>(null);
  const substitution = useRef<HTMLSelectElement>(null);
  const correction = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const current = history[0] ?? null;
  const selected = history.find(({ revision }) => revision === selectedRevision) ?? current;
  const isStale = Boolean(current && current.revision !== base);

  useEffect(() => {
    if (!restoreFocus.current) return;
    (editing ? medicine.current : correction.current)?.focus();
    restoreFocus.current = false;
  }, [editing]);

  function finishEdit(message: 'saved' | 'corrected' | 'correctionCancelled' | 'reloaded') {
    setError(null);
    setFeedback(message);
    setProducerUnavailable(false);
    setPreviousEdit(null);
    setSelectedRevision(null);
    restoreFocus.current = true;
    setEditing(false);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const outcome = saveDraft(fields, fixtures, current, {
      expectedRevision: base,
      producerUnavailable,
    });
    if (!outcome.ok) {
      setFeedback(null);
      setError(outcome.error);
      if (outcome.error === 'items') medicine.current?.focus();
      if (outcome.error === 'substitution') substitution.current?.focus();
      return;
    }
    setHistory([outcome.draft, ...history]);
    finishEdit(current ? 'corrected' : 'saved');
  }

  function startCorrection() {
    if (!current) return;
    setFields(fieldsFrom(current));
    setBase(current.revision);
    setFeedback(null);
    restoreFocus.current = true;
    setEditing(true);
  }

  function showNewerFixture() {
    if (!current || isStale) return;
    const snapshot = {
      ...current,
      revision: current.revision + 1,
      substitutionAllowed: !current.substitutionAllowed,
    };
    setHistory([snapshot, ...history]);
    setError(null);
    setFeedback('sampleAdvanced');
  }

  function restartCorrection() {
    if (!current || !isStale) return;
    setPreviousEdit({ fields, base });
    setFields(fieldsFrom(current));
    setBase(current.revision);
    setSelectedRevision(null);
    setProducerUnavailable(false);
    setError(null);
    setFeedback('restarted');
    medicine.current?.focus();
  }

  function toggleItem(id: string, checked: boolean) {
    setFields({
      ...fields,
      caseIds: checked ? [...fields.caseIds, id] : fields.caseIds.filter((item) => item !== id),
    });
    if (error === 'items') setError(null);
  }

  return (
    <section className={styles.card} aria-labelledby="draft-heading">
      <h2 id="draft-heading">{words.draft}</h2>
      <p role="status" className={styles.status}>
        {feedback && words[feedback]}
      </p>
      {editing ? (
        <form noValidate onSubmit={submit} className={styles.stack}>
          {current && (
            <p>
              {words.editingRevision} <bdi>{base}</bdi> · {words.currentRevision}{' '}
              <bdi>{current.revision}</bdi>
            </p>
          )}
          <fieldset
            className={styles.choices}
            aria-describedby={error === 'items' ? 'fixture-error' : undefined}
          >
            <legend>{words.items}</legend>
            {fixtures.map(({ id, productCode }, index) => (
              <label key={id} className={styles.choice}>
                <input
                  type="checkbox"
                  ref={index === 0 ? medicine : undefined}
                  checked={fields.caseIds.includes(id)}
                  aria-invalid={error === 'items'}
                  onChange={(event) => toggleItem(id, event.target.checked)}
                />
                <bdi>{productCode}</bdi>
              </label>
            ))}
            {error === 'items' && (
              <p id="fixture-error" className={styles.error} role="alert">
                {words.chooseMedicine}
              </p>
            )}
          </fieldset>
          <div className={styles.field}>
            <label htmlFor="substitution">{words.substitution}</label>
            <select
              id="substitution"
              ref={substitution}
              required
              value={fields.substitution}
              aria-invalid={error === 'substitution'}
              aria-describedby={error === 'substitution' ? 'substitution-error' : undefined}
              onChange={(event) => {
                setFields({ ...fields, substitution: event.target.value });
                if (error === 'substitution') setError(null);
              }}
            >
              <option value="">{words.choose}</option>
              <option value="yes">{words.yes}</option>
              <option value="no">{words.no}</option>
            </select>
            {error === 'substitution' && (
              <p id="substitution-error" className={styles.error} role="alert">
                {words.chooseSubstitution}
              </p>
            )}
          </div>
          <label className={styles.choice}>
            <input
              type="checkbox"
              checked={producerUnavailable}
              onChange={(event) => setProducerUnavailable(event.target.checked)}
            />
            {words.producerOnSave}
          </label>
          {error === 'producer_failure' && (
            <ExamplePanel
              title={current ? words.producerUpdate : words.producerCreate}
              detail={current ? words.producerUpdateDetail : words.producerCreateDetail}
              reference={current ? draftCases.updateFailure : draftCases.createFailure}
              alert
            />
          )}
          {error === 'conflict' && (
            <ExamplePanel
              title={words.draftConflict}
              detail={words.draftConflictDetail}
              reference={draftCases.conflict}
              alert
            />
          )}
          {current && !isStale && (
            <CorrectionPreview
              fields={fields}
              fixtures={fixtures}
              current={current}
              words={words}
            />
          )}
          {isStale && (
            <p className={styles.error} id="stale-preview-status">
              {words.stalePreview}
            </p>
          )}
          <div className={styles.actions}>
            <button
              type="submit"
              className={styles.primary}
              aria-describedby={
                isStale ? 'stale-preview-status' : current ? 'correction-preview-status' : undefined
              }
            >
              {current ? words.saveCorrection : words.save}
            </button>
            {isStale && (
              <button type="button" onClick={restartCorrection}>
                {words.restartCorrection}
              </button>
            )}
            {current && (
              <button
                type="button"
                onClick={() => finishEdit(isStale ? 'reloaded' : 'correctionCancelled')}
              >
                {isStale ? words.reloadDraft : words.cancel}
              </button>
            )}
            {current && !isStale && (
              <button type="button" onClick={showNewerFixture}>
                {words.newerFixture}
              </button>
            )}
          </div>
          {current && isStale && (
            <StaleCorrection
              fields={fields}
              fixtures={fixtures}
              base={base}
              current={current}
              words={words}
            />
          )}
          {previousEdit && !isStale && (
            <section className={styles.stack} aria-labelledby="previous-edit-heading">
              <h3 id="previous-edit-heading">{words.previousEdit}</h3>
              <UnsavedCorrectionSummary {...previousEdit} fixtures={fixtures} words={words} />
            </section>
          )}
        </form>
      ) : (
        current && (
          <div className={styles.stack}>
            <DraftSummary {...current} words={words} />
            <div className={styles.actions}>
              <button ref={correction} type="button" onClick={startCorrection}>
                {words.correct}
              </button>
            </div>
          </div>
        )
      )}
      {current && selected && history.length > 1 && (
        <section className={styles.stack} aria-labelledby="history-heading">
          <h3 id="history-heading">{words.history}</h3>
          <div className={styles.field}>
            <label htmlFor="draft-history">{words.inspectRevision}</label>
            <select
              id="draft-history"
              value={selected.revision}
              onChange={(event) => setSelectedRevision(Number(event.target.value))}
            >
              {history.map(({ revision }) => (
                <option key={revision} value={revision}>
                  {revision} · {revision === current.revision ? words.current : words.historical}
                </option>
              ))}
            </select>
          </div>
          <div aria-live="polite">
            <DraftSummary {...selected} words={words} />
            {selected.revision !== current.revision && (
              <RevisionChanges previous={selected} current={current} words={words} />
            )}
          </div>
        </section>
      )}
    </section>
  );
}
