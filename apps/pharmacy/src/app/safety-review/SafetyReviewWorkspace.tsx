'use client';

import { IdentityOnboardingClient } from '@shifaa/api-client';
import { IdentityContinuityClient } from '@shifaa/api-client/identity-continuity';
import { Feature012ApiError, Feature012Client } from '@shifaa/api-client/feature-012';
import { checkFeature012WireSchema, feature012Schemas } from '@shifaa/contracts/feature-012';
import React, { useEffect, useRef, useState, type FormEvent } from 'react';

type Locale = 'ar-EG' | 'en-EG';
type Result = Awaited<ReturnType<Feature012Client['getOverrideReviewCases']>>;
type List = Extract<Result, { data: unknown }>;
type Case = List['data'][number];
type TransitionBody = Parameters<Feature012Client['transitionOverrideReviewAssignment']>[1];
type DecisionBody = Parameters<Feature012Client['decideOverride']>[1];
type PendingTransition = {
  subject: string;
  overrideRef: string;
  body: TransitionBody | DecisionBody;
  key: string;
  requestId: string;
};

function sessionSubject(token: string | undefined): string | undefined {
  const payload = token?.split('.')[1];
  if (!payload) return undefined;
  try {
    // Used only to keep the pending operation with the original account.
    const claims = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as {
      sub?: unknown;
    } | null;
    return typeof claims?.sub === 'string' ? claims.sub : undefined;
  } catch {
    return undefined;
  }
}

function isKnownRejection(error: unknown): boolean {
  if (!(error instanceof Feature012ApiError)) return false;
  const problem = error.problem;
  const code =
    typeof problem === 'object' && problem !== null && 'code' in problem ? problem.code : undefined;
  return (
    [400, 401, 403, 404, 422, 429].includes(error.status) ||
    (error.status === 409 && (code === 'version-conflict' || code === 'state-transition-invalid'))
  );
}

const copy = {
  'en-EG': {
    title: 'Safety Review',
    synthetic: 'Synthetic environment · Pharmacist review · No dispensing',
    signIn: 'Sign in',
    handle: 'Account',
    password: 'Password',
    code: 'Verification code',
    next: 'Continue',
    signOut: 'Sign out',
    authError: 'Sign-in failed. Start again.',
    configuration: 'Review service is unavailable.',
    eligible: 'Eligible cases',
    own: 'My assignments',
    refresh: 'Refresh',
    loading: 'Loading…',
    empty: 'No cases found.',
    error:
      'Access or current authority could not be verified, or the request failed. Refresh to try again.',
    uncertain:
      'The transition outcome is uncertain. Do not repeat it; reconciliation with the original request is required.',
    checkOriginal: 'Check original transition',
    originalAccount: 'Sign in with the account that started the transition.',
    facility: 'Originating facility',
    state: 'State',
    request: 'Request',
    expires: 'Expires',
    assignmentExpires: 'Assignment expires',
    claim: 'Claim',
    takeover: 'Take over invalid assignment',
    release: 'Release my assignment',
    detail: 'Open assigned detail',
    close: 'Close detail',
    assessment: 'Overall assessment: not fully checked',
    decision: 'Record an independent synthetic review decision',
    comment: 'Review rationale',
    confirm: 'I confirm this synthetic review decision.',
    approve: 'Approve review',
    reject: 'Reject review',
    receipt: 'Transition recorded. Refresh to see the current assignment.',
    more: 'More cases',
    offline: 'Offline. Actions are unavailable.',
    detailLabel: 'Authorized review detail',
    item: 'Implicated item',
    reason: 'Request rationale',
    alternatives: 'Alternatives considered',
    monitoring: 'Monitoring plan',
    sourceVersion: 'Evidence source version',
  },
  'ar-EG': {
    title: 'مراجعة السلامة',
    synthetic: 'بيئة محاكاة · مراجعة الصيدلي · لا يوجد صرف',
    signIn: 'تسجيل الدخول',
    handle: 'الحساب',
    password: 'كلمة المرور',
    code: 'رمز التحقق',
    next: 'متابعة',
    signOut: 'تسجيل الخروج',
    authError: 'تعذر تسجيل الدخول. ابدأ من جديد.',
    configuration: 'خدمة المراجعة غير متاحة.',
    eligible: 'الحالات المتاحة',
    own: 'الحالات المسندة إليّ',
    refresh: 'تحديث',
    loading: 'جارٍ التحميل…',
    empty: 'لا توجد حالات.',
    error: 'تعذر التحقق من الصلاحية الحالية أو فشل الطلب. حدّث للمحاولة مجدداً.',
    uncertain: 'نتيجة الإجراء غير مؤكدة. لا تكرره؛ يلزم تسوية الطلب الأصلي.',
    checkOriginal: 'التحقق من الإجراء الأصلي',
    originalAccount: 'سجّل الدخول بالحساب الذي بدأ الإجراء.',
    facility: 'المنشأة المنشئة',
    state: 'الحالة',
    request: 'الطلب',
    expires: 'انتهاء الطلب',
    assignmentExpires: 'انتهاء الإسناد',
    claim: 'استلام',
    takeover: 'استلام المهمة بعد بطلان الإسناد',
    release: 'ترك إسنادي',
    detail: 'فتح تفاصيل الحالة المسندة',
    close: 'إغلاق التفاصيل',
    assessment: 'التقييم العام: لم يُفحص بالكامل',
    decision: 'تسجيل قرار مراجعة اصطناعي مستقل',
    comment: 'مبررات المراجعة',
    confirm: 'أؤكد قرار المراجعة الاصطناعي هذا.',
    approve: 'الموافقة على المراجعة',
    reject: 'رفض المراجعة',
    receipt: 'تم تسجيل الإجراء. حدّث لعرض الإسناد الحالي.',
    more: 'المزيد من الحالات',
    offline: 'لا يوجد اتصال. الإجراءات غير متاحة.',
    detailLabel: 'تفاصيل المراجعة المصرح بها',
    item: 'بند الوصفة المعني',
    reason: 'مبررات الطلب',
    alternatives: 'البدائل التي تمت دراستها',
    monitoring: 'خطة المتابعة',
    sourceVersion: 'إصدار مصدر الأدلة',
  },
} as const;

export default function SafetyReviewWorkspace({ initialLocale }: { initialLocale: Locale }) {
  const [locale, setLocale] = useState(initialLocale);
  const c = copy[locale];
  const baseUrl = process.env['NEXT_PUBLIC_API_BASE_URL'];
  const [token, setToken] = useState<string>();
  const [handle, setHandle] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [challenge, setChallenge] = useState('');
  const [scope, setScope] = useState<'eligible' | 'own'>('eligible');
  const [list, setList] = useState<List>();
  const [detail, setDetail] = useState<Exclude<Result, { data: unknown }>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState<PendingTransition>();
  const [receipt, setReceipt] = useState('');
  const [now, setNow] = useState(Date.now());
  const [online, setOnline] = useState(true);
  const generation = useRef(0);
  const running = useRef(false);
  const detailTrigger = useRef<HTMLButtonElement | null>(null);
  const detailHeading = useRef<HTMLHeadingElement | null>(null);
  const refreshButton = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (detail) {
      detailHeading.current?.focus();
    } else if (detailTrigger.current && !busy) {
      const trigger = detailTrigger.current;
      detailTrigger.current = null;
      if (trigger.isConnected && !trigger.disabled) trigger.focus();
      else refreshButton.current?.focus();
    }
  }, [detail, busy]);
  useEffect(() => {
    const update = () => {
      setNow(Date.now());
      setOnline(navigator.onLine);
    };
    update();
    const timer = window.setInterval(update, 1000);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
      generation.current++;
    };
  }, []);
  function client() {
    if (!baseUrl || !token) throw new Error('No session');
    return new Feature012Client({
      baseUrl,
      accessToken: () => token,
      purpose: 'care',
      acceptLanguage: locale,
    });
  }
  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!baseUrl || running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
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
        if (result.kind !== 'session' || result.aal !== 2 || !result.access_token)
          throw new Error('AAL2 required');
        setToken(result.access_token);
        setChallenge('');
      }
    } catch {
      setChallenge('');
      setError(c.authError);
    } finally {
      setPassword('');
      setCode('');
      setBusy(false);
      running.current = false;
    }
  }
  async function signOut() {
    generation.current++;
    const old = token;
    setBusy(false);
    setToken(undefined);
    setList(undefined);
    setDetail(undefined);
    setReceipt('');
    setError('');
    if (baseUrl && old)
      await new IdentityContinuityClient({
        baseUrl,
        acceptLanguage: locale,
        accessToken: () => old,
      })
        .logout({ allSessions: false }, crypto.randomUUID())
        .catch(() => undefined);
  }
  async function discover(nextScope = scope, cursor?: string) {
    if (running.current || !online) return;
    running.current = true;
    const current = ++generation.current;
    setBusy(true);
    setError('');
    setDetail(undefined);
    if (!cursor) setList(undefined);
    try {
      const result = await client().getOverrideReviewCases({
        view: 'discover',
        lane: 'pharmacist',
        scope: nextScope,
        ...(cursor ? { cursor } : {}),
      });
      if (
        !('data' in result) ||
        !checkFeature012WireSchema(feature012Schemas.DiscoverResult, result) ||
        result.data.some((item) => item.lane !== 'pharmacist' || item.pathway !== 'normal')
      )
        throw new Error('Unexpected discovery response');
      if (current === generation.current)
        setList((previous) =>
          cursor && previous && previous.meta.rosterRevision === result.meta.rosterRevision
            ? { ...result, data: [...previous.data, ...result.data] }
            : result,
        );
    } catch {
      if (current === generation.current) {
        setList(undefined);
        setError(c.error);
      }
    } finally {
      if (current === generation.current) setBusy(false);
      running.current = false;
    }
  }
  function usable(item: Case) {
    return (
      online &&
      !busy &&
      !pending &&
      Number.isFinite(Date.parse(item.expiresAt)) &&
      Date.parse(item.expiresAt) > now &&
      (item.state !== 'held_own' ||
        (!!item.assignmentExpiresAt && Date.parse(item.assignmentExpiresAt) > now))
    );
  }
  async function transition(item: Case, action: TransitionBody['action']) {
    const subject = sessionSubject(token);
    if (
      !subject ||
      !list ||
      running.current ||
      !usable(item) ||
      !item.allowedActions.includes(action)
    )
      return;
    const original: PendingTransition = {
      subject,
      overrideRef: item.overrideRef,
      body: {
        action,
        lane: 'pharmacist',
        requestVersion: item.requestVersion,
        assignmentVersion: item.assignmentVersion,
        rosterRevision: list.meta.rosterRevision,
        evidenceRevision: item.evidenceRevision,
      },
      key: crypto.randomUUID(),
      requestId: crypto.randomUUID(),
    };
    await sendTransition(original, false);
  }

  async function sendTransition(original: PendingTransition, retry: boolean) {
    if (!online || running.current || sessionSubject(token) !== original.subject) return;
    running.current = true;
    const current = ++generation.current;
    setBusy(true);
    setPending(original);
    setError('');
    setReceipt('');
    setDetail(undefined);
    setList(undefined);
    try {
      const options = {
        version: original.body.requestVersion,
        idempotencyKey: original.key,
        requestId: original.requestId,
      };
      if ('decision' in original.body) {
        const result = await client().decideOverride(original.overrideRef, original.body, options);
        if (
          !checkFeature012WireSchema(feature012Schemas.DecisionResult, result) ||
          result.overrideRef !== original.overrideRef ||
          result.lane !== original.body.lane ||
          result.decision !== original.body.decision ||
          result.evidenceRevision !== original.body.evidenceRevision ||
          result.requestVersion !== original.body.requestVersion + 1 ||
          result.assignmentVersion !== original.body.assignmentVersion + 1 ||
          result.receipt.resourceVersion !== result.requestVersion
        )
          throw new Error('Unexpected decision receipt');
        setPending(undefined);
        if (current === generation.current)
          setReceipt(
            `${c[result.decision]} · ${c.receipt} ${result.decisionRef} · ${result.decidedAt}`,
          );
        return;
      }
      const result = await client().transitionOverrideReviewAssignment(
        original.overrideRef,
        original.body,
        options,
      );
      if (
        !checkFeature012WireSchema(feature012Schemas.AssignmentResult, result) ||
        result.transition !== original.body.action ||
        result.evidenceRevision !== original.body.evidenceRevision ||
        result.requestVersion !== original.body.requestVersion + 1 ||
        result.assignmentVersion !== original.body.assignmentVersion + 1 ||
        result.receipt.resourceVersion !== result.requestVersion
      )
        throw new Error('Unexpected assignment receipt');
      setPending(undefined);
      if (current === generation.current) {
        setReceipt(`${c.receipt} ${result.assignmentRef} · ${result.expiresAt}`);
      }
    } catch (failure) {
      const definite = !retry && isKnownRejection(failure);
      if (definite) setPending(undefined);
      if (current === generation.current) {
        setError(definite ? c.error : c.uncertain);
      }
    } finally {
      if (current === generation.current) setBusy(false);
      running.current = false;
    }
  }

  function submitDecision(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const subject = sessionSubject(token);
    if (!subject || !detail || !usable(detail.case) || detail.case.state !== 'held_own') return;
    const form = new FormData(event.currentTarget);
    const comment = form.get('comment');
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const decision = submitter instanceof HTMLButtonElement ? submitter.value : undefined;
    if (
      (decision !== 'approve' && decision !== 'reject') ||
      !detail.case.allowedActions.includes(decision) ||
      typeof comment !== 'string' ||
      !comment.trim() ||
      form.get('confirm') !== 'on'
    )
      return;
    void sendTransition(
      {
        subject,
        overrideRef: detail.case.overrideRef,
        key: crypto.randomUUID(),
        requestId: crypto.randomUUID(),
        body: {
          lane: 'pharmacist',
          decision,
          comment,
          simulationConfirmation: true,
          requestVersion: detail.case.requestVersion,
          assignmentVersion: detail.case.assignmentVersion,
          rosterRevision: detail.rosterRevision,
          evidenceRevision: detail.case.evidenceRevision,
        },
      },
      false,
    );
  }
  async function openDetail(item: Case, trigger: HTMLButtonElement) {
    if (
      running.current ||
      !usable(item) ||
      item.state !== 'held_own' ||
      !item.allowedActions.includes('detail')
    )
      return;
    running.current = true;
    detailTrigger.current = trigger;
    const current = ++generation.current;
    setBusy(true);
    setError('');
    setDetail(undefined);
    try {
      const result = await client().getOverrideReviewCases({
        view: 'detail',
        overrideId: item.overrideRef,
        lane: 'pharmacist',
        requestVersion: item.requestVersion,
        assignmentVersion: item.assignmentVersion,
        evidenceRevision: item.evidenceRevision,
      });
      if (
        'data' in result ||
        !checkFeature012WireSchema(feature012Schemas.DetailResult, result) ||
        result.case.overrideRef !== item.overrideRef ||
        result.case.originatingFacilityRef !== item.originatingFacilityRef ||
        result.case.lane !== 'pharmacist' ||
        result.case.pathway !== 'normal' ||
        result.case.state !== 'held_own' ||
        result.case.requestVersion !== item.requestVersion ||
        result.case.assignmentVersion !== item.assignmentVersion ||
        result.case.evidenceRevision !== item.evidenceRevision ||
        result.issue.evidenceRevision !== item.evidenceRevision ||
        result.case.expiresAt !== item.expiresAt ||
        result.case.assignmentExpiresAt !== item.assignmentExpiresAt
      )
        throw new Error('Unexpected assigned detail');
      if (
        current === generation.current &&
        navigator.onLine &&
        Date.parse(item.expiresAt) > Date.now() &&
        item.assignmentExpiresAt &&
        Date.parse(item.assignmentExpiresAt) > Date.now()
      )
        setDetail(result);
    } catch {
      if (current === generation.current) {
        setList(undefined);
        setError(c.error);
      }
    } finally {
      if (current === generation.current) setBusy(false);
      running.current = false;
    }
  }
  useEffect(() => {
    if (
      detail &&
      (!online ||
        !Number.isFinite(Date.parse(detail.case.expiresAt)) ||
        Date.parse(detail.case.expiresAt) <= now ||
        !detail.case.assignmentExpiresAt ||
        !Number.isFinite(Date.parse(detail.case.assignmentExpiresAt)) ||
        Date.parse(detail.case.assignmentExpiresAt) <= now)
    )
      setDetail(undefined);
  }, [detail, now, online]);
  return (
    <main lang={locale} dir={locale === 'ar-EG' ? 'rtl' : 'ltr'}>
      <h1>{c.title}</h1>
      <p>{c.synthetic}</p>
      {pending && !busy && (
        <section aria-label={c.checkOriginal}>
          <p>{c.uncertain}</p>
          {sessionSubject(token) === pending.subject ? (
            <button
              type="button"
              disabled={!online}
              onClick={() => void sendTransition(pending, true)}
            >
              {c.checkOriginal}
            </button>
          ) : (
            <p>{c.originalAccount}</p>
          )}
        </section>
      )}
      <button type="button" onClick={() => setLocale(locale === 'ar-EG' ? 'en-EG' : 'ar-EG')}>
        {locale === 'ar-EG' ? 'English' : 'العربية'}
      </button>
      {!baseUrl ? (
        <p role="alert">{c.configuration}</p>
      ) : !token ? (
        <form onSubmit={signIn}>
          <h2>{c.signIn}</h2>
          {challenge ? (
            <label>
              {c.code}
              <input
                required
                autoComplete="one-time-code"
                inputMode="numeric"
                pattern="[0-9]{6}"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </label>
          ) : (
            <>
              <label>
                {c.handle}
                <input
                  required
                  autoComplete="username"
                  value={handle}
                  onChange={(e) => setHandle(e.target.value)}
                />
              </label>
              <label>
                {c.password}
                <input
                  required
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </label>
            </>
          )}
          <button disabled={busy}>{c.next}</button>
        </form>
      ) : (
        <>
          <button type="button" onClick={signOut}>
            {c.signOut}
          </button>
          <nav aria-label={c.title}>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setScope('eligible');
                void discover('eligible');
              }}
            >
              {c.eligible}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setScope('own');
                void discover('own');
              }}
            >
              {c.own}
            </button>
            <button
              ref={refreshButton}
              type="button"
              disabled={busy || !online}
              onClick={() => void discover()}
            >
              {c.refresh}
            </button>
          </nav>
          {!online && <p role="status">{c.offline}</p>}
          {busy && <p role="status">{c.loading}</p>}
          {receipt && <p role="status">{receipt}</p>}
          {list && list.data.length === 0 && <p>{c.empty}</p>}
          {list?.data.map((item) => (
            <article key={item.overrideRef}>
              <h2>
                {c.request}: <bdi>{item.overrideRef}</bdi>
              </h2>
              <p>
                {c.facility}: <bdi>{item.originatingFacilityRef}</bdi>
              </p>
              <p>
                {c.state}: <bdi>{item.state}</bdi> · {item.pathway}
              </p>
              <p>
                {c.expires}: <bdi>{item.expiresAt}</bdi>
              </p>
              {item.assignmentExpiresAt && (
                <p>
                  {c.assignmentExpires}: <bdi>{item.assignmentExpiresAt}</bdi>
                </p>
              )}
              {item.allowedActions.includes('claim') && (
                <button disabled={!usable(item)} onClick={() => void transition(item, 'claim')}>
                  {c.claim}
                </button>
              )}
              {item.allowedActions.includes('takeover_invalid') && (
                <button
                  disabled={!usable(item)}
                  onClick={() => void transition(item, 'takeover_invalid')}
                >
                  {c.takeover}
                </button>
              )}
              {item.allowedActions.includes('release_own') && (
                <button
                  disabled={!usable(item) || item.state !== 'held_own'}
                  onClick={() => void transition(item, 'release_own')}
                >
                  {c.release}
                </button>
              )}
              {item.allowedActions.includes('detail') && (
                <button
                  disabled={!usable(item) || item.state !== 'held_own'}
                  onClick={(event) => void openDetail(item, event.currentTarget)}
                >
                  {c.detail}
                </button>
              )}
            </article>
          ))}
          {list?.meta.nextCursor && (
            <button
              disabled={busy || !online}
              onClick={() => void discover(scope, list.meta.nextCursor)}
            >
              {c.more}
            </button>
          )}
          {detail && (
            <section aria-label={c.detailLabel}>
              <h2 ref={detailHeading} tabIndex={-1}>
                {c.detailLabel}
              </h2>
              <p>{c.assessment}</p>
              <dl>
                <dt>{c.item}</dt>
                {detail.items.map(({ itemRef, productCoding }) => (
                  <dd key={itemRef}>
                    {productCoding.display ?? <bdi dir="ltr">{productCoding.code}</bdi>}
                  </dd>
                ))}
                <dt>{c.sourceVersion}</dt>
                <dd>
                  <bdi dir="ltr">{detail.issue.sourceVersion}</bdi>
                </dd>
                <dt>{c.reason}</dt>
                <dd>
                  <bdi>{detail.rationale}</bdi>
                </dd>
                <dt>{c.alternatives}</dt>
                <dd>
                  <ul>
                    {detail.alternativesConsidered.map((alternative, index) => (
                      <li key={index}>
                        <bdi>{alternative}</bdi>
                      </li>
                    ))}
                  </ul>
                </dd>
                <dt>{c.monitoring}</dt>
                <dd>
                  <bdi>{detail.monitoringPlan}</bdi>
                </dd>
              </dl>
              {detail.case.allowedActions.some(
                (action) => action === 'approve' || action === 'reject',
              ) && (
                <form onSubmit={submitDecision}>
                  <fieldset disabled={!usable(detail.case)}>
                    <legend>{c.decision}</legend>
                    <label>
                      {c.comment}
                      <textarea name="comment" required maxLength={4000} />
                    </label>
                    <label>
                      <input type="checkbox" name="confirm" required />
                      {c.confirm}
                    </label>
                    {(['approve', 'reject'] as const).map(
                      (decision) =>
                        detail.case.allowedActions.includes(decision) && (
                          <button key={decision} type="submit" value={decision}>
                            {c[decision]}
                          </button>
                        ),
                    )}
                  </fieldset>
                </form>
              )}
              <button onClick={() => setDetail(undefined)}>{c.close}</button>
            </section>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </main>
  );
}
