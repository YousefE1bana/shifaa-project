import type {
  Feature012PrescriberSafetyAction,
  Feature012PrescriptionCareRead,
} from '@shifaa/contracts/feature-012';
import type { FormEvent } from 'react';
import { prescribingCopy, type Locale } from './prescribing-copy';
import { signingEvidence, type Request } from './prescribing-session';
import styles from './prescriptions.module.css';

type Copy = (typeof prescribingCopy)[Locale];

function IssueForm({
  action,
  c,
  locale,
  disabled,
  run,
}: {
  action: Feature012PrescriberSafetyAction;
  c: Copy;
  locale: Locale;
  disabled: boolean;
  run: (request: Request) => void;
}) {
  const normal = action.context === 'N';
  const requiredMonitoring = action.context === 'W-M' || normal;
  if (action.state !== (normal ? 'review_required' : 'warning_required')) return null;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    const values = new FormData(event.currentTarget);
    const field = (name: string) => String(values.get(name) ?? '').trim();
    const justification = field('justification');
    const monitoring = field('monitoring');
    const reason = field('reason');
    const duration = Number(field('duration'));
    if (!justification || !reason || (requiredMonitoring && !monitoring)) return;
    const original = { resource: action.issueRef, key: crypto.randomUUID() };
    if (action.context === 'N') {
      if (![5, 10, 15, 20].includes(duration)) return;
      run({
        ...original,
        kind: 'override',
        body: {
          context: 'N',
          emergency: false,
          evidenceRevision: action.evidenceRevision,
          rationale: justification,
          alternativesConsidered: [reason],
          monitoringPlan: monitoring,
          expiresAt: new Date(Date.now() + duration * 60_000).toISOString(),
          ...(action.replacementRequestRef && {
            predecessorRequestRef: action.replacementRequestRef,
          }),
        },
      });
      return;
    }
    const warning = {
      evidenceRevision: action.evidenceRevision,
      structuredReason: reason,
      justification,
    };
    run({
      ...original,
      kind: 'acknowledge',
      body:
        action.context === 'W-M'
          ? { ...warning, context: 'W-M', monitoringPlan: monitoring }
          : { ...warning, context: 'W-NA', ...(monitoring && { monitoringPlan: monitoring }) },
    });
  }

  return (
    <form onSubmit={submit}>
      <fieldset className={styles.editor} disabled={disabled}>
        <legend>
          {normal
            ? c.requestReview
            : action.context === 'W-M'
              ? c.monitoringRequired
              : c.monitoringOptional}
        </legend>
        <label className={styles.field}>
          {normal ? c.alternatives : c.structuredReason}
          <input
            className={styles.control}
            name="reason"
            required
            maxLength={normal ? 4000 : 200}
          />
        </label>
        <label className={styles.field}>
          {c.justification}
          <textarea className={styles.control} name="justification" required maxLength={4000} />
        </label>
        <label className={styles.field}>
          {c.monitoringPlan}
          <textarea
            className={styles.control}
            name="monitoring"
            required={requiredMonitoring}
            maxLength={4000}
          />
        </label>
        {normal && (
          <label className={styles.field}>
            {c.reviewDuration}
            <select className={styles.control} name="duration" required defaultValue="">
              <option value="">{c.chooseDuration}</option>
              {[5, 10, 15, 20].map((minutes) => (
                <option key={minutes} value={minutes}>
                  {new Intl.NumberFormat(locale).format(minutes)}
                </option>
              ))}
            </select>
          </label>
        )}
        <button className={styles.primary}>
          {normal
            ? action.replacementRequestRef
              ? c.requestSuccessor
              : c.requestReview
            : c.acknowledge}
        </button>
      </fieldset>
    </form>
  );
}

export function PrescriberSafetyControls({
  current,
  locale,
  disabled,
  receipt,
  refresh,
  run,
}: {
  current: Feature012PrescriptionCareRead | null;
  locale: Locale;
  disabled: boolean;
  receipt: { receiptId: string; committedAt: string } | null;
  refresh: () => void;
  run: (request: Request) => void;
}) {
  const c = prescribingCopy[locale];
  const evidence = current && signingEvidence(current);
  const actions = current?.prescriberActions ?? [];
  function sign(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || !current || !evidence) return;
    const values = new FormData(event.currentTarget);
    if (!values.has('signature') || !values.has('simulation')) return;
    run({
      kind: 'sign',
      resource: current.prescriptionRef,
      key: crypto.randomUUID(),
      version: current.version,
      body: {
        evidenceRevision: evidence,
        signatureConfirmation: true,
        simulationConfirmation: true,
      },
    });
  }

  return (
    <>
      <section className={styles.card} aria-labelledby="rx-current-review">
        <h2 id="rx-current-review">{c.reviewTitle}</h2>
        <button type="button" className={styles.control} disabled={disabled} onClick={refresh}>
          {c.refreshReview}
        </button>
        {receipt && (
          <div role="status">
            <p>{c.reviewUpdated}</p>
            <p>
              {c.receipt} <bdi dir="ltr">{receipt.receiptId}</bdi>
            </p>
            <p>
              {c.committed}{' '}
              <time dateTime={receipt.committedAt}>
                {new Date(receipt.committedAt).toLocaleString(locale)}
              </time>
            </p>
          </div>
        )}
        {actions.length === 0 && <p>{c.reviewUnavailable}</p>}
        {actions.map((action) => {
          const item = current?.items.find((entry) => entry.itemRef === action.itemRef);
          const issue = current?.issues.find((entry) => entry.issueRef === action.issueRef);
          if (!item || !issue || action.evidenceRevision !== issue.evidenceRevision) return null;
          return (
            <article
              key={action.issueRef + action.evidenceRevision + action.state}
              className={action.context === 'N' ? styles.hardStop : styles.safetyAlert}
              aria-labelledby={'rx-issue-' + action.issueRef}
            >
              <h3 id={'rx-issue-' + action.issueRef}>{c[issue.category]}</h3>
              <dl className={styles.evidenceFields}>
                <div>
                  <dt>{c.affectedItem}</dt>
                  <dd>
                    <bdi>{item.productCoding.display ?? item.productCoding.code}</bdi>
                  </dd>
                </div>
                <div>
                  <dt>{c.conflictDetails}</dt>
                  <dd>{c.syntheticFactsUnavailable}</dd>
                </div>
                <div>
                  <dt>{c.consequenceDetails}</dt>
                  <dd>{c.syntheticFactsUnavailable}</dd>
                </div>
                <div>
                  <dt>{c.sourceVersion}</dt>
                  <dd>
                    <bdi dir="ltr">{issue.sourceVersion}</bdi>
                  </dd>
                </div>
                <div>
                  <dt>{c.evidence}</dt>
                  <dd>
                    <bdi dir="ltr">{action.evidenceRevision}</bdi>
                  </dd>
                </div>
              </dl>
              <p>
                <strong>{c.workflowConsequence}</strong>{' '}
                {action.context === 'N' ? c.normalConsequence : c.warningConsequence}
              </p>
              <p>{c.reviewState[action.state]}</p>
              {action.requestExpiresAt && (
                <p>
                  {c.reviewExpires}{' '}
                  <time dateTime={action.requestExpiresAt}>
                    {new Date(action.requestExpiresAt).toLocaleString(locale)}
                  </time>
                </p>
              )}
              <IssueForm action={action} c={c} locale={locale} disabled={disabled} run={run} />
            </article>
          );
        })}
      </section>
      {evidence && (
        <section className={styles.card} aria-labelledby="rx-sign">
          <h2 id="rx-sign">{c.signTitle}</h2>
          <form key={evidence} onSubmit={sign}>
            <p>
              {c.version} <bdi dir="ltr">{current?.version}</bdi>
            </p>
            <fieldset className={styles.editor} disabled={disabled}>
              <legend>{c.signTitle}</legend>
              <label className={styles.choice}>
                <input type="checkbox" name="signature" required />
                {c.signConfirmation}
              </label>
              <label className={styles.choice}>
                <input type="checkbox" name="simulation" required />
                {c.simulationConfirmation}
              </label>
              <button className={styles.primary}>{c.sign}</button>
            </fieldset>
          </form>
        </section>
      )}
    </>
  );
}
