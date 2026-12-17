// F012 C2 / VP-2: decisions over trusted snapshots already bound by the
// server. Never build these snapshots from client claims or request bodies.
// Native verification, retained locks, idempotency, RLS and writes stay outside
// core. An allowed decision is not a receipt, sign, release or clinical claim.

export const PROJECTION_POLICY_VERSION = 'F012-VP-2/0.2.0';
const MAX_VERSION = 2_147_483_647;
const MAX_ITEMS = 100;
const FRESH_TOTP_SECONDS = 300;
const RELEASE = 'prescription.patient_projection.release';
const WITHDRAW = 'prescription.patient_projection.withdraw';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

type Permission = typeof RELEASE | typeof WITHDRAW;
type ProjectionOperation = 'signPrescription' | 'updatePrescription';
type SubjectOperation = 'getPrescription' | 'listPatientMedications';
type SignedStatus = 'signed' | 'cancelled' | 'superseded' | 'expired';
type WithdrawalReason =
  | 'patient_request'
  | 'correction'
  | 'privacy_restriction'
  | 'synthetic_policy';
type TargetKey = Readonly<{ kind: 'P' | 'M'; ref: string }>;
type Person = Readonly<{ personId: string; accountId: string }>;
type Lifetime = Readonly<{ validFromMs: number; validUntilMs: number; revoked: boolean }>;
type Refusal = {
  kind: 'invalid_input' | 'unauthenticated' | 'denied' | 'unavailable' | 'conflict';
};
type ReadDecision<T> = Refusal | { kind: 'visible'; value: T };

export type ProjectionBinding = Readonly<{
  deploymentId: string;
  prescriptionRef: string;
  signedRevisionRef: string;
  subjectPersonId: string;
  facilityId: string;
}>;

export type ProjectionSubject = Readonly<{
  isolatedSynthetic: true;
  deploymentId: string;
  admissionEpoch: string;
  patient: Person & Readonly<{ active: boolean }>;
}>;

type NativeBinding = Person &
  Readonly<{
    profile: 'workforce_sensitive' | 'subject_projection_read';
    role: string;
    deploymentId: string;
    admissionEpoch: string;
    sessionId: string;
    expiresAtSeconds: number;
    aal: 1 | 2;
    operation: ProjectionOperation | SubjectOperation;
    purpose: string;
    facilityId: string | null;
    caseRef: string | null;
  }>;

type NativeContext =
  | Readonly<{ kind: 'unavailable' | 'invalid' }>
  | (NativeBinding & Readonly<{ kind: 'current' }>);

export type ProjectionWorkforce = Readonly<{
  native: NativeContext;
  /** Qualifying F007 TOTP event retained by NAC-1, never a supplied factor claim. */
  qualifyingTotpAtSeconds: number | null;
  care:
    | Readonly<{ kind: 'denied' | 'unavailable' }>
    | Readonly<{ kind: 'current'; binding: ProjectionBinding; prescriber: Person }>;
}>;

export type ProjectionSubjectReader = Readonly<{
  native: NativeContext;
  /** Server-approved current self-read purpose for this action. No purpose grants access alone. */
  authorizedPurpose: string | null;
}>;

export type ProjectionPolicy = Lifetime &
  Readonly<{
    deploymentId: string;
    admissionEpoch: string;
    version: string;
    revision: number;
  }>;

export type ProjectionGrant = Lifetime &
  Readonly<{
    binding: ProjectionBinding;
    admissionEpoch: string;
    audience: 'subject';
    policyVersion: string;
    policyRevision: number;
    ref: string;
    revision: number;
    prescriber: Person;
    permission: Permission;
    /** P is this prescription. M is this exact signed item, not any future statement. */
    target: Readonly<{ kind: 'P' } | { kind: 'M'; signedItemRef: string }>;
  }>;

export type ProjectionStatement = Readonly<{
  binding: ProjectionBinding;
  ref: string;
  signedItemRef: string;
  signCommitRef: string;
  sourceId: 'F012-sign';
  status: 'prescribed';
}>;

export type ProjectionRelease = Readonly<{
  binding: ProjectionBinding;
  admissionEpoch: string;
  audience: 'subject';
  ref: string;
  target: TargetKey;
  signCommitRef: string;
  prescriber: Person;
  policyVersion: string;
  policyRevision: number;
  grantRef: string;
  grantRevision: number;
  issuedAtMs: number;
  resultingControlVersion: number;
}>;

export type ProjectionWithdrawal = Readonly<{
  binding: ProjectionBinding;
  releaseRef: string;
  resultingControlVersion: number;
}>;

export type ProjectionSnapshot = Readonly<{
  binding: ProjectionBinding;
  subject: ProjectionSubject;
  originalPrescriber: Person;
  status: SignedStatus | 'draft' | 'safety_review' | 'signature_pending';
  prescriptionVersion: number;
  expiresAtMs: number;
  sign?: Readonly<{
    binding: ProjectionBinding;
    ref: string;
    signedAtMs: number;
    prescriber: Person;
    state: 'committed' | 'same_sign_transaction';
    signedItemRefs: readonly string[];
  }>;
  control?: Readonly<{ binding: ProjectionBinding; version: number }>;
  policy?: ProjectionPolicy;
  grants: readonly ProjectionGrant[];
  /** Absent means the authoritative P3 producer is unavailable, not that it is empty. */
  statements?: readonly ProjectionStatement[];
  /** Adapter-proven complete immutable selections through this head, including pre-restore withdrawals. */
  history?: Readonly<{
    releases: readonly ProjectionRelease[];
    withdrawals: readonly ProjectionWithdrawal[];
  }>;
}>;

type Intent = Readonly<{ policyVersion: string; audience: string; confirmation: boolean }>;

export type SignProjectionIntent = Intent & Readonly<{ projections: readonly ('P' | 'M')[] }>;

export type ProjectionMutation = Intent &
  Readonly<{
    ifMatch: string;
    expectedPrescriptionVersion: number;
    expectedSignedRevisionRef: string;
    expectedProjectionControlVersion: number;
  }> &
  Readonly<
    | {
        action: 'release_patient_projection';
        targets: Readonly<{ prescription?: true; medicationStatementRefs?: readonly string[] }>;
      }
    | {
        action: 'withdraw_patient_projection';
        releaseRefs: readonly string[];
        reasonCategory: WithdrawalReason;
      }
  >;

type AllowedTarget = TargetKey &
  Readonly<{ grantRef: string; grantRevision: number; releaseRef?: string }>;

type Effect = {
  kind: 'allowed';
  priorControlVersion: number;
  nextControlVersion: number;
  policyRevision: number;
  targets: readonly AllowedTarget[];
};

function isRef(ref: string): boolean {
  return typeof ref === 'string' && uuid.test(ref);
}

function validVersion(version: number): boolean {
  return Number.isInteger(version) && version > 0 && version <= MAX_VERSION;
}

// All domain times are Unix milliseconds. Signed token and TOTP claims are
// Unix whole seconds, using the existing NAC-1 inclusive five-minute window.
function validTime(ms: number): boolean {
  // Patient timestamps must remain four-digit-year date-times on the wire.
  return Number.isSafeInteger(ms) && ms >= 0 && ms <= 253_402_300_799_999;
}

function samePerson(a: Person, b: Person): boolean {
  return a.personId === b.personId && a.accountId === b.accountId;
}

function sameBinding(a: ProjectionBinding, b: ProjectionBinding): boolean {
  return (
    a.deploymentId === b.deploymentId &&
    a.prescriptionRef === b.prescriptionRef &&
    a.signedRevisionRef === b.signedRevisionRef &&
    a.subjectPersonId === b.subjectPersonId &&
    a.facilityId === b.facilityId
  );
}

function validSubject(subject: ProjectionSubject): boolean {
  return (
    subject.isolatedSynthetic === true &&
    subject.patient.active === true &&
    isRef(subject.deploymentId) &&
    isRef(subject.admissionEpoch) &&
    isRef(subject.patient.personId) &&
    isRef(subject.patient.accountId)
  );
}

function boundSubject(s: ProjectionSnapshot): boolean {
  return (
    validSubject(s.subject) &&
    s.binding.deploymentId === s.subject.deploymentId &&
    s.binding.subjectPersonId === s.subject.patient.personId
  );
}

function checkNative(
  native: NativeContext,
  now: number,
): Refusal | (NativeBinding & Readonly<{ kind: 'current' }>) {
  if (!validTime(now) || native.kind === 'unavailable') return { kind: 'unavailable' };
  if (
    native.kind !== 'current' ||
    !isRef(native.sessionId) ||
    !isRef(native.personId) ||
    !isRef(native.accountId) ||
    !Number.isSafeInteger(native.expiresAtSeconds) ||
    native.expiresAtSeconds <= Math.floor(now / 1000) ||
    (native.aal !== 1 && native.aal !== 2)
  ) {
    return { kind: 'unauthenticated' };
  }
  return native;
}

function checkWorkforce(
  s: ProjectionSnapshot,
  actor: ProjectionWorkforce,
  operation: ProjectionOperation | 'getPrescription',
  now: number,
): Refusal | undefined {
  const native = checkNative(actor.native, now);
  if (native.kind !== 'current') return native;
  const seconds = Math.floor(now / 1000);
  const totp = actor.qualifyingTotpAtSeconds;
  if (
    native.profile !== 'workforce_sensitive' ||
    native.role !== 'CLN' ||
    native.aal !== 2 ||
    native.operation !== operation ||
    native.purpose !== 'care' ||
    native.facilityId !== s.binding.facilityId ||
    native.caseRef !== s.binding.prescriptionRef ||
    native.deploymentId !== s.binding.deploymentId ||
    native.admissionEpoch !== s.subject.admissionEpoch ||
    !samePerson(native, s.originalPrescriber) ||
    !boundSubject(s) ||
    totp === null ||
    !Number.isSafeInteger(totp) ||
    totp < 0 ||
    totp > seconds ||
    totp < seconds - FRESH_TOTP_SECONDS
  ) {
    return { kind: 'denied' };
  }
  if (actor.care.kind === 'unavailable') return { kind: 'unavailable' };
  return actor.care.kind === 'current' &&
    sameBinding(actor.care.binding, s.binding) &&
    samePerson(actor.care.prescriber, native)
    ? undefined
    : { kind: 'denied' };
}

function checkReader(
  subject: ProjectionSubject,
  reader: ProjectionSubjectReader,
  operation: SubjectOperation,
  now: number,
  prescriptionRef?: string,
): Refusal | undefined {
  const native = checkNative(reader.native, now);
  if (native.kind !== 'current') return native;
  if (
    !validSubject(subject) ||
    native.profile !== 'subject_projection_read' ||
    native.role !== 'PAT' ||
    native.operation !== operation ||
    native.deploymentId !== subject.deploymentId ||
    native.admissionEpoch !== subject.admissionEpoch ||
    !samePerson(native, subject.patient) ||
    !reader.authorizedPurpose ||
    native.purpose !== reader.authorizedPurpose ||
    (operation === 'getPrescription' && native.caseRef !== prescriptionRef)
  ) {
    return { kind: 'denied' };
  }
  return undefined;
}

function signedStatus(status: ProjectionSnapshot['status']): status is SignedStatus {
  return (
    status === 'signed' || status === 'cancelled' || status === 'superseded' || status === 'expired'
  );
}

function refsValid(refs: readonly string[], max: number): boolean {
  return (
    refs.length >= 1 &&
    refs.length <= max &&
    new Set(refs).size === refs.length &&
    Array.from(refs).every(isRef)
  );
}

type SignedSnapshot = ProjectionSnapshot &
  Readonly<Required<Pick<ProjectionSnapshot, 'control' | 'sign'>> & { status: SignedStatus }>;

function signedControl(
  s: ProjectionSnapshot,
  now: number,
  phase: 'committed' | 'same_sign_transaction',
): s is SignedSnapshot {
  return (
    signedStatus(s.status) &&
    isRef(s.binding.prescriptionRef) &&
    isRef(s.binding.signedRevisionRef) &&
    isRef(s.binding.facilityId) &&
    isRef(s.originalPrescriber.personId) &&
    isRef(s.originalPrescriber.accountId) &&
    validVersion(s.prescriptionVersion) &&
    validTime(s.expiresAtMs) &&
    s.sign !== undefined &&
    s.sign.state === phase &&
    samePerson(s.sign.prescriber, s.originalPrescriber) &&
    isRef(s.sign.ref) &&
    validTime(s.sign.signedAtMs) &&
    s.sign.signedAtMs <= now &&
    s.sign.signedAtMs < s.expiresAtMs &&
    refsValid(s.sign.signedItemRefs, MAX_ITEMS) &&
    sameBinding(s.sign.binding, s.binding) &&
    s.control !== undefined &&
    validVersion(s.control.version) &&
    sameBinding(s.control.binding, s.binding)
  );
}

function active(period: Lifetime, now: number): boolean {
  return (
    period.revoked === false &&
    validTime(period.validFromMs) &&
    validTime(period.validUntilMs) &&
    period.validFromMs <= now &&
    now < period.validUntilMs
  );
}

function currentPolicy(s: ProjectionSnapshot, now: number): ProjectionPolicy | undefined {
  const p = s.policy;
  if (
    p?.version === PROJECTION_POLICY_VERSION &&
    validVersion(p.revision) &&
    p.deploymentId === s.binding.deploymentId &&
    p.admissionEpoch === s.subject.admissionEpoch &&
    active(p, now)
  ) {
    return p;
  }
  return undefined;
}

type ExactTarget = Readonly<
  { kind: 'P'; ref: string } | { kind: 'M'; ref: string; signedItemRef: string }
>;

function exactTarget(s: ProjectionSnapshot, target: TargetKey): ExactTarget | undefined {
  if (target.kind === 'P') {
    return target.ref === s.binding.prescriptionRef ? { kind: 'P', ref: target.ref } : undefined;
  }
  const rows = s.statements;
  if (target.kind !== 'M' || !isRef(target.ref) || !rows || rows.length > MAX_ITEMS)
    return undefined;
  const matches = rows.filter(({ ref }) => ref === target.ref);
  const row = matches.length === 1 ? matches[0] : undefined;
  if (
    row &&
    s.sign &&
    row.sourceId === 'F012-sign' &&
    row.status === 'prescribed' &&
    row.signCommitRef === s.sign.ref &&
    sameBinding(row.binding, s.binding) &&
    s.sign.signedItemRefs.includes(row.signedItemRef) &&
    rows.filter(({ signedItemRef }) => signedItemRef === row.signedItemRef).length === 1
  ) {
    return { kind: 'M', ref: row.ref, signedItemRef: row.signedItemRef };
  }
  return undefined;
}

function currentGrant(
  s: ProjectionSnapshot,
  target: ExactTarget,
  permission: Permission,
  p: ProjectionPolicy,
  now: number,
): ProjectionGrant | undefined {
  const grants = s.grants.filter(
    (g) =>
      g.audience === 'subject' &&
      g.admissionEpoch === p.admissionEpoch &&
      g.policyVersion === p.version &&
      g.policyRevision === p.revision &&
      sameBinding(g.binding, s.binding) &&
      samePerson(g.prescriber, s.originalPrescriber) &&
      g.permission === permission &&
      g.target.kind === target.kind &&
      (g.target.kind !== 'M' ||
        (target.kind === 'M' && g.target.signedItemRef === target.signedItemRef)) &&
      isRef(g.ref) &&
      validVersion(g.revision) &&
      active(g, now),
  );
  return grants.length === 1 ? grants[0] : undefined;
}

type State =
  | Readonly<{ state: 'unreleased' }>
  | Readonly<{ state: 'released' | 'withdrawn'; release: ProjectionRelease }>;

type CheckedProjectionHistory = Readonly<{
  byRef: ReadonlyMap<string, ProjectionRelease>;
  byTarget: ReadonlyMap<string, ProjectionRelease>;
  withdrawn: ReadonlySet<string>;
}>;

function targetKey(target: TargetKey): string {
  // One validated control/revision/subject. Epoch intentionally does not
  // identify a target: restore must retain its terminal withdrawal.
  return target.kind + ':' + target.ref;
}

function validHistoricalRelease(
  s: SignedSnapshot,
  release: ProjectionRelease,
  now: number,
): boolean {
  return (
    isRef(release.ref) &&
    isRef(release.target.ref) &&
    (release.target.kind === 'M' ||
      (release.target.kind === 'P' && release.target.ref === s.binding.prescriptionRef)) &&
    isRef(release.grantRef) &&
    isRef(release.admissionEpoch) &&
    validVersion(release.grantRevision) &&
    validVersion(release.policyRevision) &&
    release.audience === 'subject' &&
    release.policyVersion === PROJECTION_POLICY_VERSION &&
    sameBinding(release.binding, s.binding) &&
    samePerson(release.prescriber, s.originalPrescriber) &&
    release.signCommitRef === s.sign.ref &&
    validTime(release.issuedAtMs) &&
    release.issuedAtMs >= s.sign.signedAtMs &&
    release.issuedAtMs < s.expiresAtMs &&
    release.issuedAtMs <= now &&
    validVersion(release.resultingControlVersion) &&
    release.resultingControlVersion > 1 &&
    release.resultingControlVersion <= s.control.version
  );
}

function checkedHistory(s: SignedSnapshot, now: number): CheckedProjectionHistory | undefined {
  const { history, control } = s;
  if (
    !history ||
    history.releases.length > s.sign.signedItemRefs.length + 1 ||
    history.withdrawals.length > history.releases.length
  )
    return undefined;

  const byRef = new Map<string, ProjectionRelease>();
  const byTarget = new Map<string, ProjectionRelease>();
  const withdrawn = new Set<string>();
  const releaseSteps = new Set<number>();
  const withdrawalSteps = new Set<number>();
  for (const release of history.releases) {
    if (!validHistoricalRelease(s, release, now)) return undefined;
    const key = targetKey(release.target);
    if (byRef.has(release.ref) || byTarget.has(key)) return undefined;
    byRef.set(release.ref, release);
    byTarget.set(key, release);
    releaseSteps.add(release.resultingControlVersion);
  }

  for (const withdrawal of history.withdrawals) {
    const release = byRef.get(withdrawal.releaseRef);
    const step = withdrawal.resultingControlVersion;
    if (
      !release ||
      withdrawn.has(release.ref) ||
      !sameBinding(withdrawal.binding, s.binding) ||
      !validVersion(step) ||
      step <= release.resultingControlVersion ||
      step > control.version ||
      releaseSteps.has(step)
    )
      return undefined;
    withdrawn.add(release.ref);
    withdrawalSteps.add(step);
  }

  // T055: every step after initialization appends a nonempty all-release or
  // all-withdraw selection. The two sets are disjoint and bounded by [2, head],
  // so their total cardinality proves there is no missing CAS step, even for
  // a huge head. The adapter still must prove all siblings of each selection.
  if (releaseSteps.size + withdrawalSteps.size !== control.version - 1) return undefined;
  return { byRef, byTarget, withdrawn };
}

function historyState(history: CheckedProjectionHistory, target: ExactTarget): State {
  const release = history.byTarget.get(targetKey(target));
  if (!release) return { state: 'unreleased' };
  return { state: history.withdrawn.has(release.ref) ? 'withdrawn' : 'released', release };
}

function intentRefusal(intent: Intent): Refusal | undefined {
  if (intent.audience !== 'subject' || intent.confirmation !== true)
    return { kind: 'invalid_input' };
  return intent.policyVersion === PROJECTION_POLICY_VERSION ? undefined : { kind: 'invalid_input' };
}

function etag(prescriptionRef: string, revision: string, version: number): string {
  return '"ppc:' + prescriptionRef + ':' + revision + ':' + version + '"';
}

function eligibleEffect(
  s: SignedSnapshot,
  selected: readonly { target: TargetKey; releaseRef?: string }[],
  permission: Permission,
  policy: ProjectionPolicy,
  history: CheckedProjectionHistory,
  now: number,
): Effect | Refusal {
  const targets: AllowedTarget[] = [];
  let hasConflict = false;
  for (const selection of selected) {
    if (selection.target.kind === 'M' && s.statements === undefined) return { kind: 'unavailable' };
    const target = exactTarget(s, selection.target);
    if (!target) return { kind: 'denied' };
    const grant = currentGrant(s, target, permission, policy, now);
    if (!grant) return { kind: 'denied' };
    const state = historyState(history, target);
    if (permission === RELEASE) {
      if (state.state !== 'unreleased') hasConflict = true;
    } else {
      if (state.state === 'unreleased' || state.release.ref !== selection.releaseRef) {
        return { kind: 'denied' };
      }
      if (state.state === 'withdrawn') hasConflict = true;
      if (state.release.grantRef === grant.ref) return { kind: 'denied' };
    }
    targets.push({
      kind: target.kind,
      ref: target.ref,
      grantRef: grant.ref,
      grantRevision: grant.revision,
      ...(selection.releaseRef !== undefined ? { releaseRef: selection.releaseRef } : {}),
    });
  }
  if (hasConflict || s.control.version >= MAX_VERSION) return { kind: 'conflict' };
  // Fixed kind/ref ordering for downstream effect composition. No original
  // input objects or authority snapshots travel with the result.
  targets.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
    return a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0;
  });
  return {
    kind: 'allowed',
    priorControlVersion: s.control.version,
    nextControlVersion: s.control.version + 1,
    policyRevision: policy.revision,
    targets,
  };
}

const withdrawalReasons: readonly WithdrawalReason[] = [
  'patient_request',
  'correction',
  'privacy_restriction',
  'synthetic_policy',
];

function selectedTargets(
  s: SignedSnapshot,
  command: ProjectionMutation,
  history: CheckedProjectionHistory | undefined,
): readonly { target: TargetKey; releaseRef?: string }[] | Refusal {
  if (command.action === 'release_patient_projection') {
    const p = command.targets.prescription;
    const m = command.targets.medicationStatementRefs;
    if (
      (p !== undefined && p !== true) ||
      (m !== undefined && !refsValid(m, MAX_ITEMS)) ||
      (p !== true && m === undefined)
    )
      return { kind: 'invalid_input' };
    return [
      ...(p ? [{ target: { kind: 'P', ref: s.binding.prescriptionRef } } as const] : []),
      ...(m ?? []).map((ref) => ({ target: { kind: 'M', ref } }) as const),
    ];
  }
  if (
    command.action !== 'withdraw_patient_projection' ||
    !withdrawalReasons.includes(command.reasonCategory) ||
    !refsValid(command.releaseRefs, MAX_ITEMS + 1)
  ) {
    return { kind: 'invalid_input' };
  }
  if (!history) return { kind: 'unavailable' };
  const targets: { target: TargetKey; releaseRef: string }[] = [];
  for (const ref of command.releaseRefs) {
    const release = history.byRef.get(ref);
    if (!release) return { kind: 'denied' };
    targets.push({ target: release.target, releaseRef: ref });
  }
  return targets;
}

/** Pure metadata decision; T057 still owns wire shape, retained locks and receipts. */
export function evaluateProjectionMutation(
  now: number,
  s: ProjectionSnapshot,
  actor: ProjectionWorkforce,
  command: ProjectionMutation,
): Effect | Refusal {
  const refusal = intentRefusal(command) ?? checkWorkforce(s, actor, 'updatePrescription', now);
  if (refusal) return refusal;
  if (
    !isRef(command.expectedSignedRevisionRef) ||
    !validVersion(command.expectedPrescriptionVersion) ||
    !validVersion(command.expectedProjectionControlVersion) ||
    command.ifMatch !==
      etag(
        s.binding.prescriptionRef,
        command.expectedSignedRevisionRef,
        command.expectedProjectionControlVersion,
      )
  ) {
    return { kind: 'invalid_input' };
  }

  const policy = currentPolicy(s, now);
  if (!policy) return { kind: 'denied' };
  if (!signedStatus(s.status)) return { kind: 'conflict' };
  if (!signedControl(s, now, 'committed')) return { kind: 'denied' };
  const history = checkedHistory(s, now);
  const selected = selectedTargets(s, command, history);
  if ('kind' in selected) return selected;
  if (!history) return { kind: 'unavailable' };
  const permission = command.action === 'release_patient_projection' ? RELEASE : WITHDRAW;
  const effect = eligibleEffect(s, selected, permission, policy, history, now);
  if (effect.kind !== 'allowed') return effect;
  if (
    command.expectedSignedRevisionRef !== s.binding.signedRevisionRef ||
    command.expectedPrescriptionVersion !== s.prescriptionVersion ||
    command.expectedProjectionControlVersion !== s.control.version ||
    (permission === RELEASE && (s.status !== 'signed' || now >= s.expiresAtMs))
  ) {
    return { kind: 'conflict' };
  }
  return effect;
}

/** Decides only the selected metadata effect inside an independently authorized sign. */
export function evaluateSignProjectionRelease(
  now: number,
  s: ProjectionSnapshot,
  actor: ProjectionWorkforce,
  intent?: SignProjectionIntent,
): Effect | Refusal | { kind: 'no_release' } {
  if (intent === undefined) return { kind: 'no_release' };
  const refusal = intentRefusal(intent) ?? checkWorkforce(s, actor, 'signPrescription', now);
  if (refusal) return refusal;
  const kinds = intent.projections;
  if (
    !kinds.length ||
    kinds.length > 2 ||
    new Set(kinds).size !== kinds.length ||
    Array.from(kinds).some((value) => value !== 'P' && value !== 'M')
  ) {
    return { kind: 'invalid_input' };
  }

  const policy = currentPolicy(s, now);
  if (!policy) return { kind: 'denied' };
  if (
    !signedControl(s, now, 'same_sign_transaction') ||
    s.control.version !== 1 ||
    s.status !== 'signed' ||
    now >= s.expiresAtMs
  ) {
    return { kind: 'conflict' };
  }
  const history = checkedHistory(s, now);
  if (!history) return { kind: 'unavailable' };

  const selected: { target: TargetKey }[] = [];
  if (kinds.includes('P')) selected.push({ target: { kind: 'P', ref: s.binding.prescriptionRef } });
  if (kinds.includes('M')) {
    const rows = s.statements;
    if (!rows || rows.length !== s.sign.signedItemRefs.length) return { kind: 'unavailable' };
    const seen = new Set<string>();
    for (const row of rows) {
      const key = { kind: 'M', ref: row.ref } as const;
      const target = exactTarget(s, key);
      if (target?.kind !== 'M' || seen.has(target.signedItemRef)) return { kind: 'unavailable' };
      seen.add(target.signedItemRef);
      selected.push({ target: key });
    }
  }
  return eligibleEffect(s, selected, RELEASE, policy, history, now);
}

type TargetControl =
  | Readonly<{ state: 'unreleased' }>
  | Readonly<{ state: 'released' | 'withdrawn'; releaseRef: string }>;

export type EligibleProjectionControl = Readonly<{
  signedRevisionRef: string;
  version: number;
  etag: string;
  // Internal minimized shape; the wire currently requires prescription. If
  // this field is absent, T059 must omit the entire wire control, never
  // pretend that an unauthorized P target is unreleased.
  prescription?: TargetControl;
  medications: readonly Readonly<{ statementRef: string; control: TargetControl }>[];
}>;

export function projectProjectionControl(
  now: number,
  s: ProjectionSnapshot,
  actor: ProjectionWorkforce,
): ReadDecision<EligibleProjectionControl> {
  const refusal = checkWorkforce(s, actor, 'getPrescription', now);
  if (refusal) return refusal;
  const policy = currentPolicy(s, now);
  if (!policy || !signedControl(s, now, 'committed')) return { kind: 'denied' };
  if (!s.statements || s.statements.length > MAX_ITEMS) return { kind: 'unavailable' };
  const targets: TargetKey[] = [
    { kind: 'P', ref: s.binding.prescriptionRef },
    ...s.statements.map(({ ref }) => ({ kind: 'M' as const, ref })),
  ];
  let prescription: TargetControl | undefined;
  let history: CheckedProjectionHistory | undefined;
  const medications: { statementRef: string; control: TargetControl }[] = [];
  for (const key of targets) {
    const target = exactTarget(s, key);
    if (
      !target ||
      (!currentGrant(s, target, RELEASE, policy, now) &&
        !currentGrant(s, target, WITHDRAW, policy, now))
    )
      continue;
    history ??= checkedHistory(s, now);
    if (!history) return { kind: 'unavailable' };
    const state = historyState(history, target);
    const control: TargetControl =
      state.state === 'unreleased'
        ? { state: 'unreleased' }
        : { state: state.state, releaseRef: state.release.ref };
    if (target.kind === 'P') prescription = control;
    else medications.push({ statementRef: target.ref, control });
  }
  if (!prescription && medications.length === 0) return { kind: 'denied' };
  return {
    kind: 'visible',
    value: {
      signedRevisionRef: s.binding.signedRevisionRef,
      version: s.control.version,
      etag: etag(s.binding.prescriptionRef, s.binding.signedRevisionRef, s.control.version),
      ...(prescription ? { prescription } : {}),
      medications,
    },
  };
}

function checkSubjectRelease(
  s: SignedSnapshot,
  target: ExactTarget,
  now: number,
): Refusal | undefined {
  const policy = currentPolicy(s, now);
  if (!policy) return { kind: 'denied' };
  const history = checkedHistory(s, now);
  if (!history) return { kind: 'unavailable' };
  const state = historyState(history, target);
  if (state.state !== 'released') return { kind: 'denied' };
  const grant = currentGrant(s, target, RELEASE, policy, now);
  const release = state.release;
  return release.admissionEpoch === policy.admissionEpoch &&
    release.policyVersion === policy.version &&
    release.policyRevision === policy.revision &&
    !!grant &&
    grant.ref === release.grantRef &&
    grant.revision === release.grantRevision &&
    grant.validFromMs <= release.issuedAtMs &&
    policy.validFromMs <= release.issuedAtMs
    ? undefined
    : { kind: 'denied' };
}

type SourceState = 'present' | 'verified_empty' | 'missing' | 'unavailable' | 'stale' | 'partial';
type Freshness = 'current' | 'stale' | 'unknown';
type Completeness = 'complete_within_declared_scope' | 'partial' | 'unknown';
type MissingScope = 'dispensing_records' | 'other_medication_history';

export type ProjectionSourceObservation = Readonly<{
  state: SourceState;
  freshness: Freshness;
  completeness: Completeness;
  capturedAtMs: number;
  sourceUpdatedAtMs?: number;
  /** Provide only the producer's non-sensitive public version, not a protected ref or path. */
  publicVersion?: string;
  missingScope?: readonly MissingScope[];
}>;

const publicSourceScopes = {
  prescription: 'released_prescription',
  prescribed_statement: 'released_prescribed_statements',
  dispensing_history: 'dispensing_records',
} as const;

type PublicSource = keyof typeof publicSourceScopes;

function stamped(ms: number): string {
  return new Date(ms).toISOString();
}

function sourceProjection<S extends PublicSource>(
  sourceId: S,
  observation: ProjectionSourceObservation,
  now: number,
) {
  if (
    !validTime(observation.capturedAtMs) ||
    observation.capturedAtMs > now ||
    !(
      ['present', 'verified_empty', 'missing', 'unavailable', 'stale', 'partial'] as const
    ).includes(observation.state) ||
    !(['current', 'stale', 'unknown'] as const).includes(observation.freshness) ||
    !(['complete_within_declared_scope', 'partial', 'unknown'] as const).includes(
      observation.completeness,
    )
  ) {
    return undefined;
  }
  const sourceUpdatedAtMs = observation.sourceUpdatedAtMs;
  const version = observation.publicVersion;
  const missingScope = [
    ...new Set(
      (observation.missingScope ?? []).filter(
        (scope) => scope === 'dispensing_records' || scope === 'other_medication_history',
      ),
    ),
  ];
  return {
    sourceId,
    knownScope: publicSourceScopes[sourceId],
    sourceState: observation.state,
    freshness: observation.freshness,
    completeness: observation.completeness,
    capturedAt: stamped(observation.capturedAtMs),
    overallAssessment: 'not_fully_checked' as const,
    ...(sourceUpdatedAtMs !== undefined &&
    validTime(sourceUpdatedAtMs) &&
    sourceUpdatedAtMs <= observation.capturedAtMs
      ? { sourceUpdatedAt: stamped(sourceUpdatedAtMs) }
      : {}),
    ...(version !== undefined && /^[A-Za-z0-9._:-]{1,200}$/.test(version)
      ? { sourceRevision: version }
      : {}),
    ...(missingScope.length ? { missingScope } : {}),
  };
}

function recordSource<S extends 'prescription' | 'prescribed_statement'>(
  sourceId: S,
  observation: ProjectionSourceObservation,
  now: number,
) {
  return observation.state === 'present' ||
    observation.state === 'stale' ||
    observation.state === 'partial'
    ? sourceProjection(sourceId, observation, now)
    : undefined;
}

type Coding = Readonly<{ system: string; code: string; version: string; display?: string }>;
type Quantity = Readonly<{ value: string; unitCode: string }>;
type ItemFacts = Readonly<{
  itemRef: string;
  productCoding: Coding;
  ingredientCoding?: Coding;
  strength?: Quantity;
  formCoding?: Coding;
  routeCoding?: Coding;
  dose?: Quantity;
  frequency?: Quantity;
  duration?: Quantity;
  quantity?: Quantity;
}>;

export type ProjectionPrescriptionFacts = Readonly<{
  binding: ProjectionBinding;
  items: readonly ItemFacts[];
  source: ProjectionSourceObservation;
}>;

export type ProjectionMedicationFacts = Readonly<{
  binding: ProjectionBinding;
  statementRef: string;
  signedItemRef: string;
  productCoding: Coding;
  startsAtMs?: number;
  endsAtMs?: number;
  source: ProjectionSourceObservation;
}>;

function copyCoding(coding: Coding): Coding {
  return {
    system: coding.system,
    code: coding.code,
    version: coding.version,
    ...(coding.display !== undefined ? { display: coding.display } : {}),
  };
}

function copyQuantity(quantity: Quantity): Quantity {
  return { value: quantity.value, unitCode: quantity.unitCode };
}

function minimizedItem(item: ItemFacts): ItemFacts {
  return {
    itemRef: item.itemRef,
    productCoding: copyCoding(item.productCoding),
    ...(item.ingredientCoding !== undefined
      ? { ingredientCoding: copyCoding(item.ingredientCoding) }
      : {}),
    ...(item.strength !== undefined ? { strength: copyQuantity(item.strength) } : {}),
    ...(item.formCoding !== undefined ? { formCoding: copyCoding(item.formCoding) } : {}),
    ...(item.routeCoding !== undefined ? { routeCoding: copyCoding(item.routeCoding) } : {}),
    ...(item.dose !== undefined ? { dose: copyQuantity(item.dose) } : {}),
    ...(item.frequency !== undefined ? { frequency: copyQuantity(item.frequency) } : {}),
    ...(item.duration !== undefined ? { duration: copyQuantity(item.duration) } : {}),
    ...(item.quantity !== undefined ? { quantity: copyQuantity(item.quantity) } : {}),
  };
}

function subjectPrescriptionFacts(
  now: number,
  s: ProjectionSnapshot,
  facts: ProjectionPrescriptionFacts,
) {
  if (!signedControl(s, now, 'committed') || !sameBinding(facts.binding, s.binding)) {
    return { kind: 'denied' } as const;
  }
  const release = checkSubjectRelease(s, { kind: 'P', ref: s.binding.prescriptionRef }, now);
  if (release) return release;
  const refs = facts.items.map(({ itemRef }) => itemRef);
  const source = recordSource('prescription', facts.source, now);
  if (
    !source ||
    !refsValid(refs, MAX_ITEMS) ||
    refs.length !== s.sign.signedItemRefs.length ||
    !refs.every((id) => s.sign.signedItemRefs.includes(id))
  ) {
    return { kind: 'unavailable' } as const;
  }
  // A known elapsed expiry makes the subject view historical even before a
  // lifecycle writer materializes the status. Neither this view nor a P
  // cancellation changes the independently sourced M statement.
  const status = s.status === 'signed' && now >= s.expiresAtMs ? 'expired' : s.status;
  return {
    kind: 'visible',
    value: {
      prescriptionRef: s.binding.prescriptionRef,
      version: s.prescriptionVersion,
      status,
      signedAt: stamped(s.sign.signedAtMs),
      expiresAt: stamped(s.expiresAtMs),
      ...(source.sourceUpdatedAt !== undefined ? { sourceUpdatedAt: source.sourceUpdatedAt } : {}),
      items: facts.items.map(minimizedItem),
      source,
    },
  } as const;
}

export function projectSubjectPrescription(
  now: number,
  s: ProjectionSnapshot,
  reader: ProjectionSubjectReader,
  facts: ProjectionPrescriptionFacts,
) {
  const refusal = checkReader(s.subject, reader, 'getPrescription', now, s.binding.prescriptionRef);
  if (refusal) return refusal;
  if (!boundSubject(s)) return { kind: 'denied' } as const;
  return subjectPrescriptionFacts(now, s, facts);
}

export function projectSubjectMedication(
  now: number,
  s: ProjectionSnapshot,
  reader: ProjectionSubjectReader,
  facts: ProjectionMedicationFacts,
  linkedPrescription?: ProjectionPrescriptionFacts,
) {
  const refusal = checkReader(s.subject, reader, 'listPatientMedications', now);
  if (refusal) return refusal;
  if (
    !boundSubject(s) ||
    !signedControl(s, now, 'committed') ||
    !sameBinding(facts.binding, s.binding)
  )
    return { kind: 'denied' } as const;
  if (!s.statements) return { kind: 'unavailable' } as const;
  const target = exactTarget(s, { kind: 'M', ref: facts.statementRef });
  if (target?.kind !== 'M' || target.signedItemRef !== facts.signedItemRef) {
    return { kind: 'denied' } as const;
  }
  const release = checkSubjectRelease(s, target, now);
  if (release) return release;
  const source = recordSource('prescribed_statement', facts.source, now);
  if (!source) return { kind: 'unavailable' } as const;
  const p = linkedPrescription && subjectPrescriptionFacts(now, s, linkedPrescription);
  const linked =
    p?.kind === 'visible' && p.value.items.some(({ itemRef }) => itemRef === target.signedItemRef);
  return {
    kind: 'visible',
    value: {
      statementRef: target.ref,
      status: 'prescribed',
      productCoding: copyCoding(facts.productCoding),
      ...(facts.startsAtMs !== undefined && validTime(facts.startsAtMs)
        ? { startsAt: stamped(facts.startsAtMs) }
        : {}),
      ...(facts.endsAtMs !== undefined && validTime(facts.endsAtMs)
        ? { endsAt: stamped(facts.endsAtMs) }
        : {}),
      ...(linked ? { prescriptionItemRef: target.signedItemRef } : {}),
      source,
    },
  } as const;
}

export type ProjectionMedicationCoverage = Readonly<{
  /** Result of the admitted aggregate reader, not an individual page or a count of hidden rows. */
  subjectPersonId: string;
  deploymentId: string;
  admissionEpoch: string;
  scope: 'released_prescribed_statements';
  authority: 'current' | 'denied' | 'unavailable';
  /** Requires proved source completeness and intact histories, not just a full page. */
  completeAuthorizedSet: boolean;
  authorizedRowCount: number;
  observation: ProjectionSourceObservation;
  /** F014 is not admitted in C2. Reflect only the actual absent/unavailable source. */
  dispensing?: ProjectionSourceObservation & Readonly<{ state: 'missing' | 'unavailable' }>;
}>;

/** Summarize a checked collection, never turn denied rows or a partial page into verified-empty. */
export function projectSubjectMedicationCoverage(
  now: number,
  subject: ProjectionSubject,
  reader: ProjectionSubjectReader,
  coverage: ProjectionMedicationCoverage,
) {
  const refusal = checkReader(subject, reader, 'listPatientMedications', now);
  if (refusal) return refusal;
  if (
    coverage.subjectPersonId !== subject.patient.personId ||
    coverage.deploymentId !== subject.deploymentId ||
    coverage.admissionEpoch !== subject.admissionEpoch ||
    coverage.scope !== 'released_prescribed_statements' ||
    coverage.authority === 'denied'
  ) {
    return { kind: 'denied' } as const;
  }
  if (
    coverage.authority !== 'current' ||
    !Number.isSafeInteger(coverage.authorizedRowCount) ||
    coverage.authorizedRowCount < 0
  )
    return { kind: 'unavailable' } as const;

  const observation = coverage.observation;
  if (
    observation.state === 'verified_empty' &&
    !(
      coverage.completeAuthorizedSet === true &&
      coverage.authorizedRowCount === 0 &&
      observation.freshness === 'current' &&
      observation.completeness === 'complete_within_declared_scope'
    )
  )
    return { kind: 'unavailable' } as const;

  const prescribed = sourceProjection('prescribed_statement', observation, now);
  if (!prescribed) return { kind: 'unavailable' } as const;
  if (!coverage.dispensing) return { kind: 'visible', value: [prescribed] } as const;
  if (coverage.dispensing.state !== 'missing' && coverage.dispensing.state !== 'unavailable') {
    return { kind: 'unavailable' } as const;
  }
  const dispensing = sourceProjection('dispensing_history', coverage.dispensing, now);
  return dispensing
    ? ({ kind: 'visible', value: [prescribed, dispensing] } as const)
    : ({ kind: 'unavailable' } as const);
}
