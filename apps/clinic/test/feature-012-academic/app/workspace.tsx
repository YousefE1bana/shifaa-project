'use client';

import { color, minimumTargetSize, radius, spacing } from '@shifaa/design-system/tokens';
import { directionFor, type Locale } from '@shifaa/i18n';
import { type CSSProperties, useEffect, useState } from 'react';
import { copy } from './copy';
import type { FixtureOption } from './draft';
import { DraftWorkspace } from './draft-workspace';
import type { SafetyExample } from './examples';
import { ReviewWorkspace } from './review-workspace';
import { SafetyWorkspace } from './safety-workspace';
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

export function Workspace({
  fixtures,
  examples,
}: {
  fixtures: FixtureOption[];
  examples: SafetyExample[];
}) {
  const [locale, setLocale] = useState<Locale>('ar-EG');
  const [view, setView] = useState<'clinic' | 'pharmacy'>('clinic');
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
        <nav className={styles.switcher} aria-label={words.chooseWorkspace}>
          <button type="button" aria-pressed={view === 'clinic'} onClick={() => setView('clinic')}>
            {words.clinic}
          </button>
          <button
            type="button"
            aria-pressed={view === 'pharmacy'}
            onClick={() => setView('pharmacy')}
          >
            {words.pharmacy}
          </button>
        </nav>
        <div hidden={view !== 'clinic'}>
          <div className={styles.grid}>
            <DraftWorkspace fixtures={fixtures} words={words} />
            {initialExample && (
              <SafetyWorkspace examples={[initialExample, ...remainingExamples]} locale={locale} />
            )}
            <ReviewWorkspace words={words} pharmacy={false} />
          </div>
        </div>
        <div hidden={view !== 'pharmacy'} className={styles.reviewer}>
          <ReviewWorkspace words={words} pharmacy />
        </div>
      </div>
    </main>
  );
}
