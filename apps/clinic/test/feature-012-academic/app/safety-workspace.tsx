'use client';

import { feature012Copy, type Locale } from '@shifaa/i18n';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { copy, type Copy } from './copy';
import { ExamplePanel } from './example-panel';
import { type SafetyExample, type WarningExample } from './examples';
import styles from './workspace.module.css';

const warningFields = ['structuredReason', 'justification', 'monitoringPlan'] as const;

function WarningPractice({ example, words }: { example: WarningExample; words: Copy }) {
  const [confirmed, setConfirmed] = useState<string[]>([]);
  const [acknowledged, setAcknowledged] = useState(false);
  const [changed, setChanged] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const status = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (acknowledged || changed) status.current?.focus();
  }, [acknowledged, changed]);

  const required = warningFields.filter((field) => example.fields[field] !== undefined);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (changed) return;
    const complete = required.every((field) => confirmed.includes(field));
    setInvalid(!complete);
    if (complete) setAcknowledged(true);
    else event.currentTarget.querySelector<HTMLInputElement>('input:invalid')?.focus();
  }

  return (
    <div className={styles.stack}>
      <ExamplePanel
        title={words.warningContexts[example.id]}
        detail={words.warningDetail}
        reference={example.caseId}
      />
      {!changed && !acknowledged && (
        <form className={styles.stack} noValidate onSubmit={submit}>
          <fieldset
            className={styles.choices}
            aria-describedby={invalid ? 'warning-error' : undefined}
          >
            <legend>{words.warningFieldsTitle}</legend>
            {required.map((field) => (
              <label className={styles.choice} key={field}>
                <input
                  type="checkbox"
                  required
                  checked={confirmed.includes(field)}
                  onChange={(event) => {
                    setConfirmed(
                      event.target.checked
                        ? [...confirmed, field]
                        : confirmed.filter((name) => name !== field),
                    );
                    setInvalid(false);
                  }}
                />
                <span>
                  {words.warningFields[field]}{' '}
                  <bdi className={styles.code}>{example.fields[field]}</bdi>
                </span>
              </label>
            ))}
            {invalid && (
              <p id="warning-error" className={styles.error} role="alert">
                {words.warningRequired}
              </p>
            )}
          </fieldset>
          <div className={styles.actions}>
            <button type="submit">{words.acknowledge}</button>
          </div>
        </form>
      )}
      <div className={styles.actions}>
        <button
          type="button"
          disabled={changed}
          onClick={() => {
            setChanged(true);
            setInvalid(false);
          }}
        >
          {words.changeWarningEvidence}
        </button>
      </div>
      <div aria-live="polite" tabIndex={-1} ref={status}>
        {changed ? (
          <ExamplePanel
            title={words.warningEvidenceChanged}
            detail={acknowledged ? words.historicalAcknowledgement : words.warningEvidenceDetail}
            reference={example.changeCaseId}
          />
        ) : (
          acknowledged && <p>{words.acknowledged}</p>
        )}
      </div>
    </div>
  );
}

function exampleLabel(example: SafetyExample, locale: Locale) {
  const words = copy[locale];
  if (example.kind === 'warning') return words.warningContexts[example.id];
  if (example.kind === 'producer') return words.producerCheck;
  return (
    words.sources[example.source] + ' · ' + feature012Copy[locale].sources[example.state].label
  );
}

export function SafetyWorkspace({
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
              {exampleLabel(example, locale)}
            </option>
          ))}
        </select>
      </div>
      {selection.kind === 'warning' ? (
        <WarningPractice key={selection.id} example={selection} words={words} />
      ) : selection.kind === 'producer' ? (
        <div aria-live="polite">
          <ExamplePanel
            title={words.producerCheck}
            detail={words.producerCheckDetail}
            reference={selection.id}
          />
        </div>
      ) : (
        <div className={styles.stack}>
          <div aria-live="polite" data-assessment={selection.assessment}>
            <ExamplePanel
              title={exampleLabel(selection, locale)}
              detail={feature.sources[selection.state].detail}
            />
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
        </div>
      )}
    </section>
  );
}
