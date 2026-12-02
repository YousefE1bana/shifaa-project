'use client';

import { color, minimumTargetSize, radius, spacing } from '@shifaa/design-system/tokens';
import { directionFor, feature012Copy, type Locale } from '@shifaa/i18n';
import { type CSSProperties, type FormEvent, useEffect, useRef, useState } from 'react';
import { copy } from './copy';
import { type DraftFields, type FixtureOption, saveDraft, type SavedDraft } from './draft';
import { type ReviewState, reviewExamples, type SafetyExample } from './examples';
import styles from './workspace.module.css';

const theme = {
  ...Object.fromEntries(Object.entries(color).map(([key, value]) => ['--' + key, value])),
  ...Object.fromEntries(
    Object.entries(spacing).map(([key, value]) => ['--space-' + key, value + 'px']),
  ),
  '--shifaa-focus-color': color.focus,
  '--control-radius': radius.control + 'px',
  '--card-radius': radius.card + 'px',
  '--target': minimumTargetSize + 'px',
} as CSSProperties;

const emptyFields = { caseId: '', substitution: '' };
type Copy = (typeof copy)[Locale];
type DraftFeedback = 'saved' | 'corrected' | 'correctionCancelled';
const copyForState = (example: SafetyExample, locale: Locale) =>
  example.kind === 'warning'
    ? copy[locale].warning
    : copy[locale].sources[example.source] +
      ' · ' +
      feature012Copy[locale].sources[example.state].label;

function DraftWorkspace({ fixtures, words }: { fixtures: FixtureOption[]; words: Copy }) {
  const [fields, setFields] = useState<DraftFields>(emptyFields);
  const [draft, setDraft] = useState<SavedDraft | null>(null);
  const [editing, setEditing] = useState(true);
  const [invalid, setInvalid] = useState<keyof DraftFields | null>(null);
  const [feedback, setFeedback] = useState<DraftFeedback | null>(null);
  const medicine = useRef<HTMLSelectElement>(null);
  const substitution = useRef<HTMLSelectElement>(null);
  const correction = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);

  useEffect(() => {
    if (!restoreFocus.current) return;
    (editing ? medicine.current : correction.current)?.focus();
    restoreFocus.current = false;
  }, [editing]);

  function changeField(field: keyof DraftFields, value: string) {
    setFields({ ...fields, [field]: value });
    if (invalid === field) setInvalid(null);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = saveDraft(fields, fixtures, draft);
    if (!result.ok) {
      setInvalid(result.field);
      (result.field === 'caseId' ? medicine.current : substitution.current)?.focus();
      return;
    }
    setFeedback(draft ? 'corrected' : 'saved');
    setDraft(result.draft);
    restoreFocus.current = true;
    setEditing(false);
  }

  return (
    <section className={styles.card} aria-labelledby="draft-heading">
      <h2 id="draft-heading">{words.draft}</h2>
      <p role="status" className={styles.status}>
        {feedback && words[feedback]}
      </p>
      {editing ? (
        <form noValidate onSubmit={submit} className={styles.stack}>
          <div className={styles.field}>
            <label htmlFor="fixture">{words.medicine}</label>
            <select
              id="fixture"
              ref={medicine}
              required
              value={fields.caseId}
              aria-invalid={invalid === 'caseId'}
              aria-describedby={invalid === 'caseId' ? 'fixture-error' : undefined}
              onChange={(event) => changeField('caseId', event.target.value)}
            >
              <option value="">{words.choose}</option>
              {fixtures.map(({ id, productCode }) => (
                <option key={id} value={id} dir="ltr">
                  {productCode}
                </option>
              ))}
            </select>
            {invalid === 'caseId' && (
              <p id="fixture-error" className={styles.error} role="alert">
                {words.chooseMedicine}
              </p>
            )}
          </div>
          <div className={styles.field}>
            <label htmlFor="substitution">{words.substitution}</label>
            <select
              id="substitution"
              ref={substitution}
              required
              value={fields.substitution}
              aria-invalid={invalid === 'substitution'}
              aria-describedby={invalid === 'substitution' ? 'substitution-error' : undefined}
              onChange={(event) => changeField('substitution', event.target.value)}
            >
              <option value="">{words.choose}</option>
              <option value="yes">{words.yes}</option>
              <option value="no">{words.no}</option>
            </select>
            {invalid === 'substitution' && (
              <p id="substitution-error" className={styles.error} role="alert">
                {words.chooseSubstitution}
              </p>
            )}
          </div>
          <div className={styles.actions}>
            <button type="submit" className={styles.primary}>
              {draft ? words.saveCorrection : words.save}
            </button>
            {draft && (
              <button
                type="button"
                onClick={() => {
                  setFields({
                    caseId: draft.fixture.id,
                    substitution: draft.substitutionAllowed ? 'yes' : 'no',
                  });
                  setInvalid(null);
                  setFeedback('correctionCancelled');
                  restoreFocus.current = true;
                  setEditing(false);
                }}
              >
                {words.cancel}
              </button>
            )}
          </div>
        </form>
      ) : (
        draft && (
          <div className={styles.stack}>
            <dl className={styles.summary}>
              <div>
                <dt>{words.revision}</dt>
                <dd>{draft.revision}</dd>
              </div>
              <div>
                <dt>{words.medicine}</dt>
                <dd>
                  <bdi>{draft.fixture.productCode}</bdi>
                </dd>
              </div>
              <div>
                <dt>{words.substitution}</dt>
                <dd>{draft.substitutionAllowed ? words.yes : words.no}</dd>
              </div>
            </dl>
            <div className={styles.actions}>
              <button
                ref={correction}
                type="button"
                onClick={() => {
                  setFeedback(null);
                  restoreFocus.current = true;
                  setEditing(true);
                }}
              >
                {words.correct}
              </button>
            </div>
          </div>
        )
      )}
    </section>
  );
}

function SafetyWorkspace({
  examples,
  locale,
}: {
  examples: [SafetyExample, ...SafetyExample[]];
  locale: Locale;
}) {
  const words = copy[locale];
  const feature = feature012Copy[locale];
  const [selection, setSelection] = useState(examples[0]);
  const [refreshCount, setRefreshCount] = useState(0);

  return (
    <section className={styles.card} aria-labelledby="safety-heading">
      <h2 id="safety-heading">{words.safety}</h2>
      <p className={styles.assessment}>{feature.safety.assessment}</p>
      <div className={styles.field}>
        <label htmlFor="safety-example">{words.safetyExample}</label>
        <select
          id="safety-example"
          value={selection.id}
          onChange={(event) => {
            const selected = examples.find(({ id }) => id === event.target.value);
            if (selected) setSelection(selected);
            setRefreshCount(0);
          }}
        >
          {examples.map((example) => (
            <option key={example.id} value={example.id}>
              {copyForState(example, locale)}
            </option>
          ))}
        </select>
      </div>
      <div className={styles.example} data-assessment={selection.assessment} aria-live="polite">
        <h3 className={selection.kind === 'warning' ? styles.warning : undefined}>
          {copyForState(selection, locale)}
        </h3>
        <p>
          {selection.kind === 'warning'
            ? words.warningDetail
            : feature.sources[selection.state].detail}
        </p>
      </div>
      <div className={styles.actions}>
        <button type="button" onClick={() => setRefreshCount(refreshCount + 1)}>
          {words.refresh}
        </button>
        <p role="status" className={styles.status}>
          {refreshCount > 0 && (
            <>
              {words.refreshed} <span className={styles.visuallyHidden}>{refreshCount}</span>
            </>
          )}
        </p>
      </div>
    </section>
  );
}

function ReviewWorkspace({ words }: { words: Copy }) {
  const [state, setState] = useState<ReviewState>('discovery');
  const selected = reviewExamples.find((example) => example.state === state) ?? reviewExamples[0];

  return (
    <section className={styles.card} aria-labelledby="review-heading">
      <h2 id="review-heading">{words.review}</h2>
      <p>{words.reviewLimit}</p>
      <div className={styles.field}>
        <label htmlFor="review-example">{words.reviewState}</label>
        <select
          id="review-example"
          value={state}
          onChange={(event) => {
            const example = reviewExamples.find(({ state }) => state === event.target.value);
            if (example) setState(example.state);
          }}
        >
          {reviewExamples.map(({ state }) => (
            <option key={state} value={state}>
              {words.reviewStates[state].label}
            </option>
          ))}
        </select>
      </div>
      <div className={styles.example} aria-live="polite">
        <h3>{words.reviewStates[state].label}</h3>
        <p>{words.reviewStates[state].detail}</p>
        <bdi>{selected.caseId}</bdi>
      </div>
    </section>
  );
}

export function Workspace({
  fixtures,
  examples,
}: {
  fixtures: FixtureOption[];
  examples: SafetyExample[];
}) {
  const [locale, setLocale] = useState<Locale>('ar-EG');
  const words = copy[locale];
  const [initialExample, ...remainingExamples] = examples;

  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = directionFor(locale);
  }, [locale]);

  return (
    <main className={styles.workspace} style={theme} lang={locale} dir={directionFor(locale)}>
      <div className={styles.content}>
        <header className={styles.header}>
          <div>
            <h1>{words.title}</h1>
            <p>{words.limit}</p>
          </div>
          {locale === 'ar-EG' ? (
            <button type="button" lang="en" dir="ltr" onClick={() => setLocale('en-EG')}>
              English
            </button>
          ) : (
            <button type="button" lang="ar" dir="rtl" onClick={() => setLocale('ar-EG')}>
              العربية
            </button>
          )}
        </header>
        <div className={styles.grid}>
          <DraftWorkspace fixtures={fixtures} words={words} />
          {initialExample && (
            <SafetyWorkspace examples={[initialExample, ...remainingExamples]} locale={locale} />
          )}
          <ReviewWorkspace words={words} />
        </div>
      </div>
    </main>
  );
}
