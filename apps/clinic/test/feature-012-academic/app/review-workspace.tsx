'use client';

import { useState } from 'react';
import { type Copy } from './copy';
import { ExamplePanel } from './example-panel';
import { reviewExamples } from './examples';
import styles from './workspace.module.css';

export function ReviewWorkspace({ words, pharmacy }: { words: Copy; pharmacy: boolean }) {
  const [selected, setSelected] = useState<(typeof reviewExamples)[number]>(reviewExamples[0]);
  const heading = pharmacy ? words.pharmacyReview : words.review;
  const id = pharmacy ? 'pharmacy-review' : 'clinic-review';
  const summary = words.reviewStates[selected.state];

  return (
    <section className={styles.card} aria-labelledby={id + '-heading'}>
      <h2 id={id + '-heading'}>{heading}</h2>
      <p>{pharmacy ? words.pharmacyLimit : words.reviewLimit}</p>
      <div className={styles.field}>
        <label htmlFor={id}>{words.reviewState}</label>
        <select
          id={id}
          value={selected.state}
          onChange={(event) => {
            const example = reviewExamples.find(({ state }) => state === event.target.value);
            if (example) setSelected(example);
          }}
        >
          {reviewExamples.map(({ state }) => (
            <option key={state} value={state}>
              {words.reviewStates[state].label}
            </option>
          ))}
        </select>
      </div>
      <div aria-live="polite">
        <ExamplePanel title={summary.label} detail={summary.detail} reference={selected.caseId}>
          {pharmacy && selected.state === 'assigned' && <p>{words.pharmacyAssigned}</p>}
        </ExamplePanel>
      </div>
    </section>
  );
}
