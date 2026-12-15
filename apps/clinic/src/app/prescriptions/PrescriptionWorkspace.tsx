'use client';

import { IdentityOnboardingClient } from '@shifaa/api-client';

import { createFeature012Client } from '@shifaa/api-client/feature-012';
import { IdentityContinuityClient } from '@shifaa/api-client/identity-continuity';
import type { Feature012PrescriptionCareRead } from '@shifaa/contracts/feature-012';
import { useSecurityConnection } from '@shifaa/design-system/security/reconciliation';
import { color } from '@shifaa/design-system/tokens';
import { feature012Copy } from '@shifaa/i18n';
import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { useFeature010DocumentLocale } from '../../components/feature-010/useFeature010DocumentLocale';
import { PrescriberSafetyControls } from './PrescriberSafetyControls';
import { prescribingCopy, type Locale } from './prescribing-copy';
import {
  classifyFailure,
  requiresCurrentEvidence,
  readCurrentCare,
  sameDraft,
  sessionSubject,
  sendOriginal,
  signingEvidence,
  type Block,
  type DraftInput,
  type Request,
  type Safety,
  type Saved,
} from './prescribing-session';
import styles from './prescriptions.module.css';

type Copy = (typeof prescribingCopy)[Locale];
type Props = { encounterId?: string; initialLocale: Locale; items: DraftInput['items'] };

function endNativeSession(baseUrl: string, locale: Locale, accessToken: string) {
  return new IdentityContinuityClient({
    baseUrl,
    acceptLanguage: locale,
    accessToken: () => accessToken,
  }).logout({ allSessions: false }, crypto.randomUUID());
}

const palette = {
  '--rx-light-canvas': color.canvas,
  '--rx-light-surface': color.surface,
  '--rx-light-subtle': color.surfaceSubtle,
  '--rx-light-ink': color.ink,
  '--rx-light-muted': color.mutedInk,
  '--rx-light-border': color.border,
  '--rx-light-brand': color.brand,
  '--rx-light-inverse': color.inverse,
  '--rx-light-warning': color.warning,
  '--rx-light-danger': color.danger,
  '--rx-light-focus': color.focus,
} as CSSProperties;

function Time({ value, locale }: { value: string; locale: Locale }) {
  return (
    <time dateTime={value}>
      {new Intl.DateTimeFormat(locale, {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Africa/Cairo',
      }).format(new Date(value))}
    </time>
  );
}

function SafetyPanel({
  locale,
  result,
  historical,
  blocked,
}: {
  locale: Locale;
  result: Safety | null;
  historical: boolean;
  blocked: boolean;
}) {
  const c = prescribingCopy[locale];
  const copy = feature012Copy[locale];
  return (
    <section className={styles.card} aria-labelledby="rx-safety">
      <h2 id="rx-safety">{c.safety}</h2>
      {result ? (
        <>
          <h3>{historical ? c.historical : c.result}</h3>
          <p>{result.mechanismOutcome === 'mechanism_complete' ? c.complete : c.incomplete}</p>
          <dl className={styles.evidenceFields}>
            <div>
              <dt>{c.version}</dt>
              <dd>{result.prescriptionVersion}</dd>
            </div>
            <div>
              <dt>{c.committed}</dt>
              <dd>
                <Time value={result.receipt.committedAt} locale={locale} />
              </dd>
            </div>
            <div>
              <dt>{c.evidence}</dt>
              <dd>
                <bdi dir="ltr">{result.evidenceRevision}</bdi>
              </dd>
            </div>
            <div>
              <dt>{c.receipt}</dt>
              <dd>
                <bdi dir="ltr">{result.receipt.receiptId}</bdi>
              </dd>
            </div>
          </dl>
          <ul className={styles.sources}>
            {result.sources.map((source) => {
              const state = copy.sources[source.sourceState];
              return (
                <li key={source.sourceId}>
                  <h3>{state.label}</h3>
                  <p>{state.detail}</p>
                  <dl className={styles.evidenceFields}>
                    <div>
                      <dt>{c.source}</dt>
                      <dd>
                        <bdi>{source.sourceId}</bdi>
                      </dd>
                    </div>
                    <div>
                      <dt>{c.sourceVersion}</dt>
                      <dd>
                        <bdi dir="ltr">{source.sourceRevision ?? c.unknown}</bdi>
                      </dd>
                    </div>
                    <div>
                      <dt>{c.scope}</dt>
                      <dd>
                        <bdi>{source.knownScope}</bdi>
                      </dd>
                    </div>
                    <div>
                      <dt>{c.recorded}</dt>
                      <dd>
                        <Time value={source.capturedAt} locale={locale} />
                      </dd>
                    </div>
                    <div>
                      <dt>{c.sourceTime}</dt>
                      <dd>
                        {source.sourceUpdatedAt ? (
                          <Time value={source.sourceUpdatedAt} locale={locale} />
                        ) : (
                          c.unknown
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt>{c.freshness}</dt>
                      <dd>
                        {source.freshness === 'unknown'
                          ? copy.freshnessUnknown.label
                          : c[source.freshness]}
                      </dd>
                    </div>
                  </dl>
                  <p>
                    <strong>{c.next}</strong> {state.next}
                  </p>
                </li>
              );
            })}
          </ul>
          <h3>{c.issues}</h3>
          {result.issues.length === 0 ? (
            <p>{c.noIssues}</p>
          ) : (
            <ul className={styles.sources}>
              {result.issues.map((issue) => (
                <li key={issue.issueRef}>
                  <h3>{c[issue.category]}</h3>
                  <p>
                    {c.issueStatus}: {c[issue.status]}
                  </p>
                  <p>
                    {c.sourceVersion}: <bdi dir="ltr">{issue.sourceVersion}</bdi>
                  </p>
                  <p>
                    {c.evidence}: <bdi dir="ltr">{issue.evidenceRevision}</bdi>
                  </p>
                  {(historical ||
                    issue.status === 'invalidated' ||
                    issue.status === 'resolved_as_history') && <p>{c.historyNonUse}</p>}
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <p>{c.noSafety}</p>
      )}
      {result && (
        <p>
          <strong>{c.next}</strong> {blocked ? c.blocked : c.review}
        </p>
      )}
    </section>
  );
}

function SignIn({
  baseUrl,
  locale,
  onVerified,
}: {
  baseUrl: string;
  locale: Locale;
  onVerified: (accessToken: string) => boolean | void;
}) {
  const c = prescribingCopy[locale];
  const [handle, setHandle] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [challenge, setChallenge] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const otp = useRef<HTMLInputElement>(null);
  const credential = useRef<HTMLInputElement>(null);
  const running = useRef(false);
  useEffect(() => {
    if (challenge) otp.current?.focus();
  }, [challenge]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(false);
    try {
      const auth = new IdentityOnboardingClient({ baseUrl, acceptLanguage: locale });
      if (!challenge) {
        const result = (await auth.login({ handle, password }, crypto.randomUUID())) as {
          kind?: string;
          challenge_id?: string;
        };
        if (result.kind !== 'challenge' || !result.challenge_id) throw new Error('MFA required');
        setChallenge(result.challenge_id);
      } else {
        const result = (await auth.verifyOtp(
          { challenge_id: challenge, code },
          crypto.randomUUID(),
        )) as { kind?: string; access_token?: string; aal?: number };
        if (result.kind !== 'session' || result.aal !== 2 || !result.access_token) {
          setChallenge('');
          throw new Error('AAL2 required');
        }
        if (onVerified(result.access_token) === false) {
          await endNativeSession(baseUrl, locale, result.access_token).catch(() => undefined);
          throw new Error('Session subject changed');
        }
      }
    } catch {
      setError(true);
      setChallenge('');
    } finally {
      setPassword('');
      setCode('');
      setBusy(false);
      running.current = false;
    }
  }
  useEffect(() => {
    if (error && !busy) credential.current?.focus();
  }, [busy, error]);
  return (
    <section className={styles.card + ' ' + styles.auth} aria-labelledby="rx-auth">
      <h2 id="rx-auth">{c.signIn}</h2>
      {error && <p role="alert">{c.authError}</p>}
      <form onSubmit={submit}>
        {challenge ? (
          <label className={styles.field}>
            {c.otp}
            <input
              ref={otp}
              className={styles.control}
              required
              pattern="[0-9]{6}"
              autoComplete="one-time-code"
              inputMode="numeric"
              value={code}
              onChange={(event) => setCode(event.target.value)}
            />
          </label>
        ) : (
          <>
            <label className={styles.field}>
              {c.handle}
              <input
                ref={credential}
                className={styles.control}
                required
                autoComplete="username"
                value={handle}
                onChange={(event) => setHandle(event.target.value)}
              />
            </label>
            <label className={styles.field}>
              {c.password}
              <input
                className={styles.control}
                required
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
          </>
        )}
        <button className={styles.primary} disabled={busy}>
          {busy ? c.working : challenge ? c.verify : c.continue}
        </button>
      </form>
    </section>
  );
}

function DraftWorkspace({
  baseUrl,
  encounterId,
  items,
  locale,
  token,
  onExit,
}: {
  baseUrl: string;
  encounterId: string;
  items: DraftInput['items'];
  locale: Locale;
  token: string;
  onExit: (revocationUnconfirmed: boolean) => void;
}) {
  const c = prescribingCopy[locale];
  const copy = feature012Copy[locale];
  const [selected, setSelected] = useState<string[]>([]);
  const [substitutionAllowed, setSubstitution] = useState(false);
  const [expiry, setExpiry] = useState('');
  const [saved, setSaved] = useState<{ draft: Saved; input: DraftInput } | null>(null);
  const [accessToken, setAccessToken] = useState(token);
  const [accessBlocked, setAccessBlocked] = useState<'denied' | 'step_up' | null>(null);
  const [safety, setSafety] = useState<Safety | null>(null);
  const [currentCare, setCurrentCare] = useState<Feature012PrescriptionCareRead | null>(null);
  const [reviewReceipt, setReviewReceipt] = useState<{
    receiptId: string;
    committedAt: string;
  } | null>(null);
  const [signatureReceipt, setSignatureReceipt] = useState<string | null>(null);
  const [cancellationReason, setCancellationReason] = useState('');
  const [cancelledReceipt, setCancelledReceipt] = useState<{
    cancellationRef: string;
    committedAt: string;
  } | null>(null);
  const [block, setBlock] = useState<Block | null>(null);
  const [original, setOriginal] = useState<Request | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcomeFocus, setOutcomeFocus] = useState(0);
  const running = useRef(false);
  const alert = useRef<HTMLElement>(null);
  const outcome = useRef<HTMLElement>(null);
  const { online, reconciliationRequired, markReconciled } = useSecurityConnection();
  useEffect(() => {
    if (!busy && outcomeFocus > 0) (alert.current ?? outcome.current)?.focus();
  }, [busy, outcomeFocus]);

  const protectOriginal = busy || block === 'uncertain';
  useEffect(() => {
    if (!protectOriginal) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = '';
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [protectOriginal]);

  const displayBlock = !online
    ? 'offline'
    : (accessBlocked ?? block ?? (reconciliationRequired ? 'refresh' : null));
  const failure = displayBlock && displayBlock !== 'refresh' ? copy.errors[displayBlock] : null;
  const lifecycleClosed = saved?.draft.status === 'cancelled';
  const draftClosed = lifecycleClosed || saved?.draft.status === 'signed';
  const lifecycleLocked = busy || Boolean(displayBlock) || lifecycleClosed;
  const editLocked = lifecycleLocked || draftClosed;
  const timestamp = Date.parse(expiry);
  const input: DraftInput = {
    items: items.filter((item) => selected.includes(item.caseId)),
    substitutionAllowed,
    expiresAt: Number.isNaN(timestamp) ? '' : new Date(timestamp).toISOString(),
  };
  const changed = !saved || !sameDraft(saved.input, input);
  const canSave = changed && input.items.length > 0 && timestamp > Date.now();

  const clientForSession = () =>
    createFeature012Client({
      baseUrl,
      accessToken: () => accessToken,
      purpose: 'care',
      acceptLanguage: locale,
    });

  async function refreshReview() {
    if (!saved || changed || editLocked || running.current || !navigator.onLine) return;
    running.current = true;
    setBusy(true);
    setCurrentCare(null);
    try {
      const current = await readCurrentCare(clientForSession(), saved.draft.prescriptionRef);
      if (
        current.version !== saved.draft.version ||
        !['draft', 'safety_review', 'signature_pending'].includes(current.status)
      ) {
        setBlock('conflict');
        return;
      }
      setCurrentCare(current);
    } catch (error) {
      const failure = classifyFailure(error);
      setBlock(failure === 'denied' || failure === 'step_up' ? failure : 'refresh');
      if (failure === 'denied' || failure === 'step_up') {
        setSaved(null);
        setSafety(null);
      }
    } finally {
      running.current = false;
      setBusy(false);
      setOutcomeFocus((value) => value + 1);
    }
  }

  async function run(request: Request, recovering = false) {
    if (running.current || accessBlocked || !navigator.onLine || !online) return;
    running.current = true;
    setBusy(true);
    setCurrentCare(null);
    setReviewReceipt(null);
    let sent = recovering;
    try {
      const client = clientForSession();
      const isReview = request.kind === 'acknowledge' || request.kind === 'override';
      if (!recovering && (isReview || request.kind === 'sign' || request.kind === 'cancel')) {
        if (!saved) return;
        const current = await readCurrentCare(client, saved.draft.prescriptionRef);
        if (
          current.version !== saved.draft.version ||
          !['draft', 'safety_review', 'signature_pending', 'signed'].includes(current.status) ||
          (current.status === 'signed' && request.kind !== 'cancel') ||
          (current.expiresAt !== undefined && Date.parse(current.expiresAt) <= Date.now())
        ) {
          setBlock('conflict');
          return;
        }
        if (isReview) {
          const action = current.prescriberActions?.find(
            (entry) => entry.issueRef === request.resource,
          );
          if (
            !action ||
            action.context !== request.body.context ||
            action.evidenceRevision !== request.body.evidenceRevision ||
            (request.kind === 'acknowledge'
              ? action.state !== 'warning_required'
              : action.state !== 'review_required' ||
                action.replacementRequestRef !== request.body.predecessorRequestRef)
          ) {
            setBlock('refresh');
            return;
          }
        }
        if (request.kind === 'sign' && signingEvidence(current) !== request.body.evidenceRevision) {
          setBlock('refresh');
          return;
        }
      }
      sent = true;
      const response = await sendOriginal(client, request);
      if (request.kind === 'cancel' || request.kind === 'sign') {
        if (!('prescription' in response) || 'safetyResult' in response || !saved)
          throw new Error('Unexpected prescription lifecycle response');
        setSaved({ ...saved, draft: response.prescription });
        if ('cancellationRef' in response) {
          setCancelledReceipt({
            cancellationRef: response.cancellationRef,
            committedAt: response.receipt.committedAt,
          });
          setCancellationReason('');
        } else {
          setSignatureReceipt(response.signatureReceiptRef);
        }
        setOriginal(null);
        setBlock(null);
        markReconciled();
        return;
      }
      if (isReview) {
        if (!('acknowledgementRef' in response) && !('overrideRef' in response))
          throw new Error('Unexpected review response');
        setReviewReceipt(response.receipt);
        setOriginal(null);
        setBlock(null);
        markReconciled();
        return;
      }
      if (
        'receipt' in response &&
        !('safetyResult' in response) &&
        !('prescriptionVersion' in response)
      )
        throw new Error('Unexpected draft response');
      if (request.kind === 'check') {
        if ('prescription' in response || response.prescriptionVersion !== request.version)
          throw new Error('Unexpected check response');
        setSafety(response);
      } else {
        if (
          !('prescription' in response) ||
          response.prescription.version !== response.safetyResult.prescriptionVersion ||
          response.prescription.status !== 'draft' ||
          (request.kind === 'update' &&
            (response.prescription.prescriptionRef !== request.resource ||
              response.prescription.version !== request.version + 1))
        )
          throw new Error('Unexpected draft response');
        setSaved({ draft: response.prescription, input: request.body });
        setSafety(response.safetyResult);
      }
      const result = 'safetyResult' in response ? response.safetyResult : response;
      setOriginal(null);
      setBlock(recovering || requiresCurrentEvidence(result) ? 'refresh' : null);
      markReconciled();
    } catch (error) {
      const failure = classifyFailure(error);
      if (recovering && (failure === 'denied' || failure === 'step_up')) {
        setAccessBlocked(failure);
      } else if (failure === 'denied' || failure === 'step_up') {
        setSaved(null);
        setSafety(null);
        setSelected([]);
        setExpiry('');
        setSubstitution(false);
        setCancellationReason('');
        setSignatureReceipt(null);
        setOriginal(null);
        setBlock(failure);
      } else if (!sent) {
        setBlock('refresh');
      } else if (recovering || failure === 'uncertain') {
        setOriginal(request);
        setBlock('uncertain');
      } else {
        setOriginal(failure === 'producer_failure' ? request : null);
        setBlock(failure === 'recoverable_error' ? null : failure);
        setValidationError(failure === 'recoverable_error');
      }
    } finally {
      running.current = false;
      setBusy(false);
      setOutcomeFocus((value) => value + 1);
    }
  }
  const [validationError, setValidationError] = useState(false);
  const bodyStable = !displayBlock || displayBlock === 'refresh';
  const check = () => {
    if (!saved || !bodyStable || draftClosed) return;
    setValidationError(false);
    void run({
      kind: 'check',
      body: {},
      key: crypto.randomUUID(),
      resource: saved.draft.prescriptionRef,
      version: saved.draft.version,
    });
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (editLocked || !canSave) return;
    setValidationError(false);
    const key = crypto.randomUUID();
    void run(
      saved
        ? {
            kind: 'update',
            body: input,
            key,
            resource: saved.draft.prescriptionRef,
            version: saved.draft.version,
          }
        : { kind: 'create', body: input, key, resource: encounterId },
    );
  };
  const actionEnabled = online && !busy;
  function cancel(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!saved || lifecycleLocked || changed || !cancellationReason.trim()) return;
    setValidationError(false);
    void run({
      kind: 'cancel',
      body: { reason: cancellationReason },
      key: crypto.randomUUID(),
      resource: saved.draft.prescriptionRef,
      version: saved.draft.version,
    });
  }
  async function exitWorkspace() {
    if (running.current || protectOriginal) return;
    running.current = true;
    setBusy(true);
    try {
      await endNativeSession(baseUrl, locale, accessToken);
      onExit(false);
    } catch {
      onExit(true);
    }
  }

  function resumeSameAccount(newToken: string) {
    const originalSubject = sessionSubject(token);
    if (!originalSubject || originalSubject !== sessionSubject(newToken)) return false;
    setAccessToken(newToken);
    setAccessBlocked(null);
    return true;
  }

  return (
    <>
      <div className={styles.actions}>
        {!protectOriginal && (
          <a className={styles.control} href={'/encounters/' + encounterId}>
            {c.back}
          </a>
        )}
        <button
          type="button"
          className={styles.control}
          disabled={protectOriginal}
          onClick={() => void exitWorkspace()}
        >
          {c.signOut}
        </button>
        {protectOriginal && <p className={styles.caption}>{c.endHint}</p>}
      </div>
      {busy && <p role="status">{c.working}</p>}
      {(failure || displayBlock === 'refresh' || validationError) && (
        <section className={styles.notice} aria-labelledby="rx-recovery" tabIndex={-1} ref={alert}>
          <h2 id="rx-recovery">
            {failure?.title ?? (validationError ? copy.errors.recoverable_error.title : c.recheck)}
          </h2>
          {failure && <p>{failure.detail}</p>}
          <p>
            {displayBlock === 'conflict'
              ? c.conflict
              : (failure?.next ??
                (validationError ? copy.errors.recoverable_error.next : c.blocked))}
          </p>
          {original && displayBlock === 'uncertain' && (
            <button
              type="button"
              className={styles.primary}
              disabled={!actionEnabled}
              onClick={() => void run(original, true)}
            >
              {copy.actions.reconcileOriginalKey}
            </button>
          )}
          {original && block === 'producer_failure' && displayBlock !== 'offline' && (
            <button
              type="button"
              className={styles.primary}
              disabled={!actionEnabled}
              onClick={() => void run(original)}
            >
              {c.tryOriginal}
            </button>
          )}
          {displayBlock === 'refresh' &&
            !draftClosed &&
            (saved ? (
              <button
                type="button"
                className={styles.primary}
                disabled={!actionEnabled}
                onClick={check}
              >
                {c.recheck}
              </button>
            ) : (
              <button
                type="button"
                className={styles.primary}
                disabled={!actionEnabled}
                onClick={markReconciled}
              >
                {c.resume}
              </button>
            ))}
        </section>
      )}
      {accessBlocked && online && (
        <SignIn baseUrl={baseUrl} locale={locale} onVerified={resumeSameAccount} />
      )}
      {!accessBlocked && block !== 'denied' && block !== 'step_up' && (
        <>
          <p className={styles.caption}>
            {c.encounter} <bdi dir="ltr">{encounterId}</bdi>
          </p>
          <div className={styles.assessment} data-assessment="not_fully_checked">
            <strong>{copy.safety.assessment}</strong>
            <span>{copy.safety.assessmentLimit}</span>
          </div>
          <div className={styles.grid}>
            <section
              className={styles.card}
              aria-labelledby="rx-draft"
              ref={cancelledReceipt || signatureReceipt ? undefined : outcome}
              tabIndex={-1}
            >
              <h2 id="rx-draft">{saved?.draft.status === 'signed' ? c.signed : c.draft}</h2>
              {saved ? (
                <>
                  <p>
                    {c.version} <strong>{saved.draft.version}</strong>
                  </p>
                  <p>
                    {c.savedItems}{' '}
                    {saved.draft.items.map((item, index) => (
                      <span key={item.itemRef}>
                        {index > 0 && ', '}
                        <bdi dir="ltr">{item.productCoding.code}</bdi>
                      </span>
                    ))}
                  </p>
                  <p className={styles.caption}>{changed ? c.changes : c.noChanges}</p>
                </>
              ) : (
                <p>{c.empty}</p>
              )}
              <form onSubmit={submit}>
                <fieldset className={styles.editor} disabled={editLocked}>
                  <legend>{c.items}</legend>
                  {items.map(({ caseId, item }) => (
                    <label key={caseId} className={styles.choice}>
                      <input
                        type="checkbox"
                        checked={selected.includes(caseId)}
                        onChange={(event) => {
                          const checked = event.target.checked;
                          setSelected((current) =>
                            checked ? [...current, caseId] : current.filter((id) => id !== caseId),
                          );
                        }}
                      />
                      <bdi dir="ltr">{item.productCoding.code}</bdi>
                    </label>
                  ))}
                  <label className={styles.choice}>
                    <input
                      type="checkbox"
                      checked={substitutionAllowed}
                      onChange={(event) => setSubstitution(event.target.checked)}
                    />
                    {c.substitution}
                  </label>
                  <label className={styles.field}>
                    {c.expiry}
                    <input
                      className={styles.control}
                      required
                      type="datetime-local"
                      aria-describedby="rx-expiry-hint"
                      value={expiry}
                      onChange={(event) => setExpiry(event.target.value)}
                    />
                  </label>
                  <p className={styles.caption} id="rx-expiry-hint">
                    {c.expiryHint}
                  </p>
                </fieldset>
                <div className={styles.actions}>
                  <button className={styles.primary} disabled={editLocked || !canSave}>
                    {saved ? c.correct : c.prepare}
                  </button>
                  {saved && (
                    <button
                      type="button"
                      className={styles.control}
                      disabled={editLocked || changed}
                      onClick={check}
                    >
                      {c.check}
                    </button>
                  )}
                </div>
              </form>
            </section>
            <SafetyPanel
              locale={locale}
              result={safety}
              historical={Boolean(displayBlock) || changed || draftClosed}
              blocked={Boolean(displayBlock) || draftClosed}
            />
            {saved && !draftClosed && (
              <PrescriberSafetyControls
                current={displayBlock || changed ? null : currentCare}
                locale={locale}
                disabled={editLocked || changed}
                receipt={displayBlock || changed ? null : reviewReceipt}
                refresh={() => void refreshReview()}
                run={(request) => void run(request)}
              />
            )}
            {signatureReceipt && !cancelledReceipt && (
              <section
                className={styles.card}
                aria-labelledby="rx-signed"
                tabIndex={-1}
                ref={outcome}
              >
                <h2 id="rx-signed">{c.signed}</h2>
                <p>
                  {c.receipt} <bdi dir="ltr">{signatureReceipt}</bdi>
                </p>
              </section>
            )}
            {saved && !lifecycleClosed && (
              <section className={styles.card} aria-labelledby="rx-cancel">
                <h2 id="rx-cancel">{c.cancelTitle}</h2>
                <form onSubmit={cancel}>
                  <label className={styles.field}>
                    {c.cancelReason}
                    <textarea
                      className={styles.control}
                      required
                      maxLength={4000}
                      value={cancellationReason}
                      disabled={lifecycleLocked || changed}
                      onChange={(event) => setCancellationReason(event.target.value)}
                    />
                  </label>
                  <button
                    type="submit"
                    className={styles.control}
                    disabled={lifecycleLocked || changed || !cancellationReason.trim()}
                  >
                    {c.cancelConfirm}
                  </button>
                </form>
              </section>
            )}
            {cancelledReceipt && (
              <section
                className={`${styles.card} ${styles.outcome}`}
                aria-labelledby="rx-cancelled"
                tabIndex={-1}
                ref={outcome}
              >
                <h2 id="rx-cancelled">{c.cancelled}</h2>
                <p>
                  <bdi dir="ltr">{cancelledReceipt.cancellationRef}</bdi>
                </p>
                <p>
                  <Time value={cancelledReceipt.committedAt} locale={locale} />
                </p>
                <p>{c.cancelledNext}</p>
              </section>
            )}
          </div>
        </>
      )}
    </>
  );
}

export default function PrescriptionWorkspace({ encounterId, initialLocale, items }: Props) {
  const [locale, setLocale] = useState(initialLocale);
  const [token, setToken] = useState('');
  const [revocationUnconfirmed, setRevocationUnconfirmed] = useState(false);
  const c: Copy = prescribingCopy[locale];
  const baseUrl = process.env['NEXT_PUBLIC_API_BASE_URL'];
  const ar = locale === 'ar-EG';
  useFeature010DocumentLocale(locale);
  return (
    <main className={styles.workspace} lang={locale} dir={ar ? 'rtl' : 'ltr'} style={palette}>
      <div className={styles.frame}>
        <header className={styles.header}>
          <div>
            <p className={styles.caption}>{c.synthetic}</p>
            <h1 className={styles.heading}>{c.title}</h1>
          </div>
          <button
            type="button"
            className={styles.control}
            lang={ar ? 'en' : 'ar'}
            onClick={() => setLocale(ar ? 'en-EG' : 'ar-EG')}
          >
            {ar ? 'English' : 'العربية'}
          </button>
        </header>
        {!encounterId ? (
          <p>{c.context}</p>
        ) : !baseUrl ? (
          <p role="status">{c.unavailable}</p>
        ) : token ? (
          <DraftWorkspace
            baseUrl={baseUrl}
            encounterId={encounterId}
            items={items}
            locale={locale}
            token={token}
            onExit={(unconfirmed) => {
              setRevocationUnconfirmed(unconfirmed);
              setToken('');
            }}
          />
        ) : (
          <>
            {revocationUnconfirmed && <p role="alert">{c.logoutUnconfirmed}</p>}
            <SignIn
              baseUrl={baseUrl}
              locale={locale}
              onVerified={(accessToken) => {
                setRevocationUnconfirmed(false);
                setToken(accessToken);
              }}
            />
          </>
        )}
      </div>
    </main>
  );
}
