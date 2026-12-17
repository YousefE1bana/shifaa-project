import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import {
  evaluateProjectionMutation,
  evaluateSignProjectionRelease,
  projectProjectionControl,
  projectSubjectMedication,
  projectSubjectMedicationCoverage,
  projectSubjectPrescription,
  PROJECTION_POLICY_VERSION,
  type ProjectionBinding,
  type ProjectionGrant,
  type ProjectionMedicationCoverage,
  type ProjectionMedicationFacts,
  type ProjectionMutation,
  type ProjectionPrescriptionFacts,
  type ProjectionRelease,
  type ProjectionSnapshot,
  type ProjectionSubjectReader,
  type ProjectionWorkforce,
} from './projection-policy.js';

const now = Date.parse('2026-11-12T10:00:00Z');
const seconds = now / 1000;
const id = (n: number) => '80120000-0000-4000-8000-' + String(n).padStart(12, '0');
const binding: ProjectionBinding = {
  deploymentId: id(1),
  prescriptionRef: id(2),
  signedRevisionRef: id(3),
  subjectPersonId: id(4),
  facilityId: id(5),
};
const admissionEpoch = id(6);
const original = { personId: id(7), accountId: id(8) };
const subject = { personId: binding.subjectPersonId, accountId: id(9), active: true } as const;
const [item1, item2] = [id(10), id(11)] as const;
const [statement1, statement2] = [id(12), id(13)] as const;
const signCommitRef = id(14);

const intent = {
  policyVersion: PROJECTION_POLICY_VERSION,
  audience: 'subject',
  confirmation: true,
};
const life = { validFromMs: now - 60_000, validUntilMs: now + 60_000, revoked: false };
const releasePermission = 'prescription.patient_projection.release';
const withdrawPermission = 'prescription.patient_projection.withdraw';
const policy = {
  ...life,
  deploymentId: binding.deploymentId,
  admissionEpoch,
  version: PROJECTION_POLICY_VERSION,
  revision: 1,
};
function grant(
  ref: string,
  permission: ProjectionGrant['permission'],
  target: ProjectionGrant['target'],
) {
  return {
    ...life,
    binding,
    admissionEpoch,
    audience: 'subject',
    policyVersion: policy.version,
    policyRevision: policy.revision,
    ref,
    revision: 1,
    prescriber: original,
    permission,
    target,
  } as const satisfies ProjectionGrant;
}
const pGrant = grant(id(15), releasePermission, { kind: 'P' });
const m1Grant = grant(id(16), releasePermission, { kind: 'M', signedItemRef: item1 });
const m2Grant = grant(id(17), releasePermission, { kind: 'M', signedItemRef: item2 });
const pWithdraw = grant(id(18), withdrawPermission, { kind: 'P' });
const m1Withdraw = grant(id(19), withdrawPermission, { kind: 'M', signedItemRef: item1 });
const m2Withdraw = grant(id(20), withdrawPermission, { kind: 'M', signedItemRef: item2 });
const grants = [pGrant, m1Grant, m2Grant, pWithdraw, m1Withdraw, m2Withdraw];

const sign = {
  state: 'committed',
  binding,
  ref: signCommitRef,
  signedAtMs: now - 5_000,
  prescriber: original,
  signedItemRefs: [item1, item2],
} as const;
const statements = [
  { ref: statement1, signedItemRef: item1 },
  { ref: statement2, signedItemRef: item2 },
].map(
  (row) =>
    ({ ...row, binding, signCommitRef, sourceId: 'F012-sign', status: 'prescribed' }) as const,
);
const base = {
  binding,
  subject: {
    isolatedSynthetic: true,
    deploymentId: binding.deploymentId,
    admissionEpoch,
    patient: subject,
  },
  originalPrescriber: original,
  status: 'signed',
  prescriptionVersion: 4,
  expiresAtMs: now + 20_000,
  sign,
  control: { binding, version: 1 },
  policy,
  grants,
  statements,
  history: { releases: [], withdrawals: [] },
} as const satisfies ProjectionSnapshot;

type Native = Extract<ProjectionWorkforce['native'], { kind: 'current' }>;

function clinician(
  operation: Native['operation'] = 'updatePrescription',
  change: Partial<Native> = {},
): ProjectionWorkforce {
  return {
    native: {
      ...original,
      kind: 'current',
      profile: 'workforce_sensitive',
      role: 'CLN',
      deploymentId: binding.deploymentId,
      admissionEpoch,
      sessionId: id(21),
      expiresAtSeconds: seconds + 120,
      aal: 2,
      operation,
      purpose: 'care',
      facilityId: binding.facilityId,
      caseRef: binding.prescriptionRef,
      ...change,
    },
    qualifyingTotpAtSeconds: seconds - 60,
    care: { kind: 'current', binding, prescriber: original },
  };
}

function patient(
  operation: 'getPrescription' | 'listPatientMedications' = 'getPrescription',
  change: Partial<Native> = {},
): ProjectionSubjectReader {
  return {
    native: {
      personId: subject.personId,
      accountId: subject.accountId,
      kind: 'current',
      profile: 'subject_projection_read',
      role: 'PAT',
      deploymentId: binding.deploymentId,
      admissionEpoch,
      sessionId: id(22),
      expiresAtSeconds: seconds + 120,
      aal: 1,
      operation,
      purpose: 'synthetic.fixture.read',
      facilityId: null,
      caseRef: operation === 'getPrescription' ? binding.prescriptionRef : null,
      ...change,
    },
    authorizedPurpose: 'synthetic.fixture.read',
  };
}

const versionTag = (scope: ProjectionBinding, version: number) =>
  '"ppc:' + scope.prescriptionRef + ':' + scope.signedRevisionRef + ':' + version + '"';
type Release = Extract<ProjectionMutation, { action: 'release_patient_projection' }>;
type Withdraw = Extract<ProjectionMutation, { action: 'withdraw_patient_projection' }>;
function cas(s: ProjectionSnapshot) {
  const version = s.control?.version ?? 1;
  return {
    ...intent,
    ifMatch: versionTag(s.binding, version),
    expectedPrescriptionVersion: s.prescriptionVersion,
    expectedSignedRevisionRef: s.binding.signedRevisionRef,
    expectedProjectionControlVersion: version,
  };
}
function release(
  s: ProjectionSnapshot = base,
  targets: Release['targets'] = { prescription: true },
): Release {
  return { ...cas(s), action: 'release_patient_projection', targets };
}
function withdraw(s: ProjectionSnapshot, releaseRefs: Withdraw['releaseRefs']): Withdraw {
  return {
    ...cas(s),
    action: 'withdraw_patient_projection',
    releaseRefs,
    reasonCategory: 'privacy_restriction',
  };
}
function releaseEvent(
  ref: string,
  target: ProjectionRelease['target'],
  by: ProjectionGrant,
): ProjectionRelease {
  return {
    ref,
    target,
    binding,
    audience: 'subject',
    admissionEpoch,
    signCommitRef,
    prescriber: original,
    policyVersion: policy.version,
    policyRevision: policy.revision,
    grantRef: by.ref,
    grantRevision: by.revision,
    issuedAtMs: now - 1000,
    resultingControlVersion: 2,
  };
}
const pRelease = releaseEvent(id(23), { kind: 'P', ref: binding.prescriptionRef }, pGrant);
const mRelease = releaseEvent(id(24), { kind: 'M', ref: statement1 }, m1Grant);
function released(releases: readonly ProjectionRelease[]): ProjectionSnapshot {
  return { ...base, control: { binding, version: 2 }, history: { releases, withdrawals: [] } };
}
function withheld(): ProjectionSnapshot {
  return {
    ...released([pRelease, mRelease]),
    control: { binding, version: 3 },
    history: {
      releases: [pRelease, mRelease],
      withdrawals: [{ binding, releaseRef: pRelease.ref, resultingControlVersion: 3 }],
    },
  };
}

describe('C2 pure metadata decisions', () => {
  const selections: readonly [string, Release['targets'], readonly string[]][] = [
    ['P only', { prescription: true }, [binding.prescriptionRef]],
    ['M only', { medicationStatementRefs: [statement1] }, [statement1]],
    [
      'P and selected M',
      { prescription: true, medicationStatementRefs: [statement2] },
      [statement2, binding.prescriptionRef],
    ],
  ];
  for (const [name, input, refs] of selections) {
    it('authorizes exactly ' + name + ' with one metadata CAS', () => {
      const decision = evaluateProjectionMutation(now, base, clinician(), release(base, input));
      assert.equal(decision.kind, 'allowed');
      if (decision.kind !== 'allowed') return;
      assert.deepEqual(
        decision.targets.map(({ ref }) => ref),
        refs,
      );
      assert.equal(decision.priorControlVersion, 1);
      assert.equal(decision.nextControlVersion, 2);
      assert.equal(decision.policyRevision, 1);
      assert.equal(base.control.version, 1);
      assert.equal(base.prescriptionVersion, 4);
      assert.deepEqual(base.history.releases, []);
    });
  }

  const atSign: ProjectionSnapshot = { ...base, sign: { ...sign, state: 'same_sign_transaction' } };
  it('omitted sign-time selection has no metadata effect and cannot authorize a sign', () => {
    assert.deepEqual(evaluateSignProjectionRelease(now, base, clinician()), { kind: 'no_release' });
  });
  for (const [name, projections, targets] of [
    ['P only', ['P'], [binding.prescriptionRef]],
    ['M only', ['M'], [statement1, statement2]],
    ['both', ['P', 'M'], [statement1, statement2, binding.prescriptionRef]],
  ] as const) {
    it('at signing selects ' + name + ' without implicit cross-release', () => {
      const decision = evaluateSignProjectionRelease(now, atSign, clinician('signPrescription'), {
        ...intent,
        projections,
      });
      assert.equal(decision.kind, 'allowed');
      if (decision.kind !== 'allowed') return;
      assert.deepEqual(
        decision.targets.map(({ ref }) => ref),
        targets,
      );
      assert.equal(decision.nextControlVersion, 2);
    });
  }
  it('denies sign-time M unless every emitted item is proven and every selected target has its grant', () => {
    const c = clinician('signPrescription');
    const signBoth = { ...intent, projections: ['P', 'M'] } as const;
    assert.deepEqual(
      evaluateSignProjectionRelease(
        now,
        { ...atSign, statements: statements.slice(0, 1) },
        c,
        signBoth,
      ),
      { kind: 'unavailable' },
    );
    assert.deepEqual(
      evaluateSignProjectionRelease(now, { ...atSign, grants: [pGrant] }, c, signBoth),
      { kind: 'denied' },
    );
    const { statements: _notLoaded, ...withoutM } = atSign;
    assert.equal(
      evaluateSignProjectionRelease(now, withoutM, c, { ...intent, projections: ['P'] }).kind,
      'allowed',
    );
    assert.deepEqual(evaluateSignProjectionRelease(now, base, c, signBoth), { kind: 'conflict' });
  });

  const mutation = release();
  const mixed = release(base, { prescription: true, medicationStatementRefs: [statement1] });
  for (const [name, command, outcome] of [
    ['empty selection', { ...mutation, targets: {} }, 'invalid_input'],
    [
      'duplicate M',
      { ...mutation, targets: { medicationStatementRefs: [statement1, statement1] } },
      'invalid_input',
    ],
    [
      'foreign M in combined selection',
      { ...mixed, targets: { prescription: true, medicationStatementRefs: [id(90)] } },
      'denied',
    ],
    ['implicit audience', { ...mutation, audience: 'guardian' }, 'invalid_input'],
    ['unconfirmed', { ...mutation, confirmation: false }, 'invalid_input'],
    ['weak control token', { ...mutation, ifMatch: 'W/' + mutation.ifMatch }, 'invalid_input'],
    ['numeric clinical token', { ...mutation, ifMatch: '"4"' }, 'invalid_input'],
    [
      'stale control CAS',
      { ...mutation, ifMatch: versionTag(binding, 2), expectedProjectionControlVersion: 2 },
      'conflict',
    ],
    ['stale clinical version', { ...mutation, expectedPrescriptionVersion: 3 }, 'conflict'],
    [
      'stale signed revision',
      {
        ...mutation,
        ifMatch: versionTag({ ...binding, signedRevisionRef: id(91) }, 1),
        expectedSignedRevisionRef: id(91),
      },
      'conflict',
    ],
  ] as const satisfies readonly [string, ProjectionMutation, string][]) {
    it('rejects ' + name + ' without selecting any effect', () => {
      assert.deepEqual(evaluateProjectionMutation(now, base, clinician(), command), {
        kind: outcome,
      });
    });
  }

  const deniedActors: [
    string,
    ProjectionWorkforce,
    'denied' | 'unauthenticated' | 'unavailable',
  ][] = [
    ['other prescriber', clinician('updatePrescription', { personId: id(92) }), 'denied'],
    ['substituted account', clinician('updatePrescription', { accountId: id(93) }), 'denied'],
    ['wrong facility', clinician('updatePrescription', { facilityId: id(94) }), 'denied'],
    ['wrong scope', clinician('updatePrescription', { caseRef: id(95) }), 'denied'],
    ['wrong purpose', clinician('updatePrescription', { purpose: 'review' }), 'denied'],
    ['wrong native action', clinician('getPrescription'), 'denied'],
    [
      'subject profile downgrade',
      clinician('updatePrescription', { profile: 'subject_projection_read' }),
      'denied',
    ],
    ['AAL1 workforce', clinician('updatePrescription', { aal: 1 }), 'denied'],
    ['stale TOTP', { ...clinician(), qualifyingTotpAtSeconds: seconds - 301 }, 'denied'],
    ['future TOTP', { ...clinician(), qualifyingTotpAtSeconds: seconds + 1 }, 'denied'],
    ['missing TOTP', { ...clinician(), qualifyingTotpAtSeconds: null }, 'denied'],
    [
      'expired native token',
      clinician('updatePrescription', { expiresAtSeconds: seconds }),
      'unauthenticated',
    ],
    ['lost care', { ...clinician(), care: { kind: 'denied' } }, 'denied'],
    [
      'other case care',
      {
        ...clinician(),
        care: {
          kind: 'current',
          binding: { ...binding, subjectPersonId: id(96) },
          prescriber: original,
        },
      },
      'denied',
    ],
    ['unavailable care', { ...clinician(), care: { kind: 'unavailable' } }, 'unavailable'],
  ];
  for (const [name, actor, kind] of deniedActors) {
    it('does not substitute ' + name + ' for current original-person authority', () => {
      assert.deepEqual(evaluateProjectionMutation(now, base, actor, mutation), { kind });
    });
  }
  it('keeps the F007 inclusive whole-second boundary, independent of policy expiry', () => {
    assert.equal(
      evaluateProjectionMutation(
        now + 999,
        base,
        {
          ...clinician(),
          qualifyingTotpAtSeconds: seconds - 300,
        },
        mutation,
      ).kind,
      'allowed',
    );
    assert.deepEqual(
      evaluateProjectionMutation(
        now + 1000,
        base,
        {
          ...clinician(),
          qualifyingTotpAtSeconds: seconds - 300,
        },
        mutation,
      ),
      { kind: 'denied' },
    );
    assert.deepEqual(
      evaluateProjectionMutation(
        now,
        { ...base, policy: { ...policy, validUntilMs: now } },
        clinician(),
        mutation,
      ),
      { kind: 'denied' },
    );
  });

  it('requires separate grants and never partially returns a permitted P from a denied combined selection', () => {
    const pOnly = { ...base, grants: [pGrant] };
    assert.deepEqual(evaluateProjectionMutation(now, pOnly, clinician(), mixed), {
      kind: 'denied',
    });
    assert.equal(evaluateProjectionMutation(now, pOnly, clinician(), mutation).kind, 'allowed');
    assert.deepEqual(
      evaluateProjectionMutation(now, { ...base, grants: [pWithdraw] }, clinician(), mutation),
      { kind: 'denied' },
    );
    const prior = { ...released([pRelease]), grants: [pGrant] };
    assert.deepEqual(
      evaluateProjectionMutation(now, prior, clinician(), withdraw(prior, [pRelease.ref])),
      { kind: 'denied' },
    );
  });

  for (const status of ['cancelled', 'superseded', 'expired'] as const) {
    it('can withhold signed ' + status + ' history but cannot newly release it', () => {
      const historical = { ...released([pRelease]), status };
      assert.deepEqual(
        evaluateProjectionMutation(
          now,
          historical,
          clinician(),
          release(historical, { medicationStatementRefs: [statement1] }),
        ),
        { kind: 'conflict' },
      );
      const decision = evaluateProjectionMutation(
        now,
        historical,
        clinician(),
        withdraw(historical, [pRelease.ref]),
      );
      assert.equal(decision.kind, 'allowed');
      if (decision.kind !== 'allowed') return;
      assert.deepEqual(decision.targets, [
        {
          kind: 'P',
          ref: binding.prescriptionRef,
          grantRef: pWithdraw.ref,
          grantRevision: pWithdraw.revision,
          releaseRef: pRelease.ref,
        },
      ]);
    });
  }

  it('permits new release immediately before, not at, the observed clinical expiry', () => {
    const at = { ...base, expiresAtMs: now };
    assert.equal(evaluateProjectionMutation(now - 1, at, clinician(), release(at)).kind, 'allowed');
    assert.deepEqual(evaluateProjectionMutation(now, at, clinician(), release(at)), {
      kind: 'conflict',
    });
  });

  it('does not use restored issuer permission to issue the same target or repeatedly withdraw', () => {
    const state = { ...withheld(), grants: [pWithdraw, { ...pGrant, ref: id(33), revision: 2 }] };
    assert.deepEqual(evaluateProjectionMutation(now, state, clinician(), release(state)), {
      kind: 'conflict',
    });
    assert.deepEqual(
      evaluateProjectionMutation(now, state, clinician(), withdraw(state, [pRelease.ref])),
      { kind: 'conflict' },
    );
    assert.deepEqual(
      evaluateProjectionMutation(now, state, clinician(), withdraw(state, [id(99)])),
      { kind: 'denied' },
    );
  });
  it('separates a current withdrawal grant from the revoked releasing grant', () => {
    const s = { ...released([pRelease]), grants: [{ ...pGrant, revoked: true }, pWithdraw] };
    const result = evaluateProjectionMutation(now, s, clinician(), withdraw(s, [pRelease.ref]));
    assert.ok(result.kind === 'allowed');
    assert.equal(result.targets[0]?.grantRef, pWithdraw.ref);
  });

  it('does not turn restored history into a new release after a fresh admission epoch', () => {
    const restored = id(34);
    const revision = policy.revision + 1;
    const s = {
      ...withheld(),
      subject: { ...base.subject, admissionEpoch: restored },
      policy: { ...policy, admissionEpoch: restored, revision },
      grants: [{ ...pGrant, ref: id(35), admissionEpoch: restored, policyRevision: revision }],
    };
    const actor = clinician('updatePrescription', { admissionEpoch: restored });
    assert.deepEqual(evaluateProjectionMutation(now, s, actor, release(s)), { kind: 'conflict' });
  });
});

const source = {
  state: 'present',
  freshness: 'current',
  completeness: 'complete_within_declared_scope',
  capturedAtMs: now,
  publicVersion: 'signed-source-v4',
} as const;
const product = { system: 'synthetic', code: 'fixture-item-only', version: 'v1' };
const canary = 'PRIVATE-SYNTHETIC-T056-CANARY';
const rawSource = {
  ...source,
  path: canary,
  signer: canary,
  hiddenCount: 9,
  sourceRevision: canary,
};
const rawCoding = { ...product, indication: canary, signer: canary };
const rawQuantity = { value: '1', unitCode: 'fixture-unit', note: canary };
const facts = {
  binding,
  source: rawSource,
  signer: canary,
  successorRef: canary,
  projectionControl: canary,
  items: [
    { itemRef: item1, productCoding: rawCoding, strength: rawQuantity, indication: canary },
    { itemRef: item2, productCoding: product, alternatives: [canary] },
  ],
} as const;
const m: ProjectionMedicationFacts = {
  binding,
  source: rawSource,
  statementRef: statement1,
  signedItemRef: item1,
  productCoding: rawCoding,
};

describe('C2 exact subject projections and minimized history', () => {
  it('keeps independent P-only and M-only states and does not mistake signing for release', () => {
    const list = patient('listPatientMedications');
    assert.deepEqual(projectSubjectPrescription(now, base, patient(), facts), { kind: 'denied' });
    assert.deepEqual(projectSubjectMedication(now, base, list, m), { kind: 'denied' });
    const pOnly = released([pRelease]);
    assert.equal(projectSubjectPrescription(now, pOnly, patient(), facts).kind, 'visible');
    assert.deepEqual(projectSubjectMedication(now, pOnly, list, m, facts), { kind: 'denied' });
    const mOnly = released([mRelease]);
    assert.deepEqual(projectSubjectPrescription(now, mOnly, patient(), facts), { kind: 'denied' });
    const view = projectSubjectMedication(now, mOnly, list, m, facts);
    assert.equal(view.kind, 'visible');
    if (view.kind !== 'visible') return;
    assert.deepEqual(view.value, {
      statementRef: statement1,
      status: 'prescribed',
      productCoding: product,
      source: {
        sourceId: 'prescribed_statement',
        knownScope: 'released_prescribed_statements',
        sourceState: 'present',
        freshness: 'current',
        completeness: 'complete_within_declared_scope',
        capturedAt: new Date(now).toISOString(),
        sourceRevision: source.publicVersion,
        overallAssessment: 'not_fully_checked',
      },
    });
  });

  it('denies a source sign whose retained signer differs from the original account', () => {
    const s = {
      ...released([pRelease]),
      sign: { ...sign, prescriber: { ...original, accountId: id(36) } },
    };
    assert.deepEqual(projectSubjectPrescription(now, s, patient(), facts), { kind: 'denied' });
  });

  it('copies only actual P/Coding/Quantity/source allowlisted fields and dates', () => {
    const row = projectSubjectPrescription(now, released([pRelease]), patient(), facts);
    assert.equal(row.kind, 'visible');
    if (row.kind !== 'visible') return;
    assert.deepEqual(row.value, {
      prescriptionRef: binding.prescriptionRef,
      status: 'signed',
      version: base.prescriptionVersion,
      signedAt: new Date(sign.signedAtMs).toISOString(),
      expiresAt: new Date(base.expiresAtMs).toISOString(),
      items: [
        {
          itemRef: item1,
          productCoding: product,
          strength: { value: '1', unitCode: 'fixture-unit' },
        },
        { itemRef: item2, productCoding: product },
      ],
      source: {
        sourceId: 'prescription',
        knownScope: 'released_prescription',
        sourceState: 'present',
        freshness: 'current',
        completeness: 'complete_within_declared_scope',
        capturedAt: new Date(now).toISOString(),
        sourceRevision: source.publicVersion,
        overallAssessment: 'not_fully_checked',
      },
    });
    const wrongItem = { ...facts, items: [{ ...facts.items[0], itemRef: id(97) }, facts.items[1]] };
    assert.deepEqual(projectSubjectPrescription(now, released([pRelease]), patient(), wrongItem), {
      kind: 'unavailable',
    });
  });

  it('links M only to the same independently readable P item; withholding P does not rewrite M', () => {
    const list = patient('listPatientMedications');
    const both = released([pRelease, mRelease]);
    const related = projectSubjectMedication(now, both, list, m, facts);
    const foreign = projectSubjectMedication(now, both, list, m, {
      ...facts,
      binding: { ...binding, signedRevisionRef: id(98) },
    });
    const withdrawn = projectSubjectMedication(now, withheld(), list, m, facts);
    assert.equal(related.kind, 'visible');
    assert.equal(foreign.kind, 'visible');
    assert.equal(withdrawn.kind, 'visible');
    if (related.kind !== 'visible' || foreign.kind !== 'visible' || withdrawn.kind !== 'visible')
      return;
    assert.equal(related.value.prescriptionItemRef, item1);
    assert.equal(Object.hasOwn(foreign.value, 'prescriptionItemRef'), false);
    assert.deepEqual(withdrawn.value, foreign.value);
    assert.deepEqual(projectSubjectPrescription(now, withheld(), patient(), facts), {
      kind: 'denied',
    });
  });

  const deniedReaders: [string, ProjectionSubjectReader, 'denied' | 'unauthenticated'][] = [
    ['guardian', patient('getPrescription', { role: 'GUA' }), 'denied'],
    ['delegate', patient('getPrescription', { role: 'DEL' }), 'denied'],
    ['reviewer', patient('getPrescription', { role: 'PHA' }), 'denied'],
    [
      'workforce profile',
      patient('getPrescription', { profile: 'workforce_sensitive', aal: 2 }),
      'denied',
    ],
    ['other subject', patient('getPrescription', { personId: id(55) }), 'denied'],
    ['wrong account', patient('getPrescription', { accountId: id(56) }), 'denied'],
    ['wrong epoch', patient('getPrescription', { admissionEpoch: id(57) }), 'denied'],
    ['wrong purpose', patient('getPrescription', { purpose: 'review' }), 'denied'],
    ['wrong operation', patient('listPatientMedications'), 'denied'],
    ['other case', patient('getPrescription', { caseRef: id(58) }), 'denied'],
    ['revoked native session', { ...patient(), native: { kind: 'invalid' } }, 'unauthenticated'],
  ];
  for (const [name, reader, kind] of deniedReaders) {
    it('withholds released P from ' + name, () => {
      assert.deepEqual(projectSubjectPrescription(now, released([pRelease]), reader, facts), {
        kind,
      });
    });
  }

  for (const [label, alter] of [
    [
      'policy withdrawn',
      (s: ProjectionSnapshot) => ({ ...s, policy: { ...policy, revoked: true } }),
    ],
    [
      'patient inactive',
      (s: ProjectionSnapshot) => ({
        ...s,
        subject: { ...s.subject, patient: { ...subject, active: false } },
      }),
    ],
    [
      'issuing grant revoked',
      (s: ProjectionSnapshot) => ({
        ...s,
        grants: grants.map((g) => (g.ref === m1Grant.ref ? { ...g, revoked: true } : g)),
      }),
    ],
    [
      'different grant revision',
      (s: ProjectionSnapshot) => ({
        ...s,
        grants: grants.map((g) => (g.ref === m1Grant.ref ? { ...g, revision: g.revision + 1 } : g)),
      }),
    ],
    [
      'statement from another sign',
      (s: ProjectionSnapshot) => ({
        ...s,
        statements: statements.map((r) =>
          r.ref === statement1 ? { ...r, signCommitRef: id(95) } : r,
        ),
      }),
    ],
    [
      'withdrawn M',
      (s: ProjectionSnapshot) => ({
        ...s,
        control: { binding, version: 3 },
        history: {
          releases: [mRelease],
          withdrawals: [{ binding, releaseRef: mRelease.ref, resultingControlVersion: 3 }],
        },
      }),
    ],
  ] as const) {
    it('reauthorizes each M target against ' + label, () => {
      assert.deepEqual(
        projectSubjectMedication(
          now,
          alter(released([mRelease])),
          patient('listPatientMedications'),
          m,
        ),
        { kind: 'denied' },
      );
    });
  }

  it('shows actual historical prescription status without emitting another medication lifecycle state', () => {
    const r = released([pRelease, mRelease]);
    for (const status of ['cancelled', 'superseded', 'expired'] as const) {
      const historical = { ...r, status };
      const p = projectSubjectPrescription(now, historical, patient(), facts);
      const row = projectSubjectMedication(now, historical, patient('listPatientMedications'), m);
      assert.equal(p.kind === 'visible' ? p.value.status : p.kind, status);
      assert.equal(row.kind === 'visible' ? row.value.status : row.kind, 'prescribed');
    }
    const deadline = projectSubjectPrescription(now, { ...r, expiresAtMs: now }, patient(), facts);
    assert.equal(deadline.kind === 'visible' ? deadline.value.status : deadline.kind, 'expired');
  });

  it('exposes only current permitted C target states, never a fabricated P status with M-only grants', () => {
    const both = released([pRelease, mRelease]);
    const clinicianReader = clinician('getPrescription');
    const control = projectProjectionControl(now, both, clinicianReader);
    assert.equal(control.kind, 'visible');
    if (control.kind !== 'visible') return;
    assert.equal(control.value.etag, versionTag(binding, 2));
    assert.deepEqual(control.value.prescription, { state: 'released', releaseRef: pRelease.ref });
    assert.deepEqual(control.value.medications, [
      { statementRef: statement1, control: { state: 'released', releaseRef: mRelease.ref } },
      { statementRef: statement2, control: { state: 'unreleased' } },
    ]);
    const one = projectProjectionControl(now, { ...both, grants: [m1Withdraw] }, clinicianReader);
    assert.deepEqual(one, {
      kind: 'visible',
      value: {
        signedRevisionRef: binding.signedRevisionRef,
        version: 2,
        etag: versionTag(binding, 2),
        medications: [
          { statementRef: statement1, control: { state: 'released', releaseRef: mRelease.ref } },
        ],
      },
    });
    assert.deepEqual(projectProjectionControl(now, { ...both, grants: [] }, clinicianReader), {
      kind: 'denied',
    });
    assert.deepEqual(
      projectProjectionControl(now, both, clinician('getPrescription', { personId: id(90) })),
      { kind: 'denied' },
    );
  });
});

describe('C2 control history integrity', () => {
  const c = clinician('getPrescription');
  const snapshot = (
    version: number,
    history: NonNullable<ProjectionSnapshot['history']>,
  ): ProjectionSnapshot => ({ ...base, control: { binding, version }, history });
  const at = (releaseRef: string, resultingControlVersion: number) => ({
    binding,
    releaseRef,
    resultingControlVersion,
  });

  for (const [description, state] of [
    ['advanced head with no effects', snapshot(2, { releases: [], withdrawals: [] })],
    [
      'missing intermediate step',
      snapshot(4, {
        releases: [pRelease, { ...mRelease, resultingControlVersion: 4 }],
        withdrawals: [],
      }),
    ],
    [
      'withdrawal without recorded release',
      snapshot(3, {
        releases: [pRelease, mRelease],
        withdrawals: [at(id(45), 3)],
      }),
    ],
    [
      'same release withdrawn twice',
      snapshot(4, {
        releases: [pRelease, mRelease],
        withdrawals: [at(pRelease.ref, 3), at(pRelease.ref, 4)],
      }),
    ],
    [
      'mixed effect kinds in one step',
      snapshot(3, {
        releases: [pRelease, { ...mRelease, resultingControlVersion: 3 }],
        withdrawals: [at(pRelease.ref, 3)],
      }),
    ],
    [
      'same target in two release steps',
      snapshot(3, {
        releases: [pRelease, { ...pRelease, ref: id(46), resultingControlVersion: 3 }],
        withdrawals: [],
      }),
    ],
  ] as const) {
    it('fails closed on ' + description, () => {
      const selection = release(state, { medicationStatementRefs: [statement2] });
      assert.deepEqual(evaluateProjectionMutation(now, state, clinician(), selection), {
        kind: 'unavailable',
      });
      assert.deepEqual(projectProjectionControl(now, state, c), { kind: 'unavailable' });
    });
  }

  it('preserves a complete chain with several exact targets in each step', () => {
    const state = snapshot(3, {
      releases: [pRelease, mRelease],
      withdrawals: [at(pRelease.ref, 3), at(mRelease.ref, 3)],
    });
    const effect = evaluateProjectionMutation(
      now,
      state,
      clinician(),
      release(state, { medicationStatementRefs: [statement2] }),
    );
    assert.ok(effect.kind === 'allowed');
    assert.equal(effect.nextControlVersion, 4);
    assert.deepEqual(
      effect.targets.map(({ ref }) => ref),
      [statement2],
    );
    const control = projectProjectionControl(now, state, c);
    assert.ok(control.kind === 'visible');
    assert.deepEqual(control.value.prescription, { state: 'withdrawn', releaseRef: pRelease.ref });
    assert.deepEqual(control.value.medications, [
      { statementRef: statement1, control: { state: 'withdrawn', releaseRef: mRelease.ref } },
      { statementRef: statement2, control: { state: 'unreleased' } },
    ]);
  });

  it('does not read an earlier release if a later effect at the same head is unknown', () => {
    const intact = released([pRelease, mRelease]);
    const incomplete = { ...intact, control: { binding, version: 3 } };
    const readP = (s: ProjectionSnapshot) => projectSubjectPrescription(now, s, patient(), facts);
    const readM = (s: ProjectionSnapshot) =>
      projectSubjectMedication(now, s, patient('listPatientMedications'), m, facts);
    assert.equal(readP(intact).kind, 'visible');
    assert.equal(readM(intact).kind, 'visible');
    assert.deepEqual(readP(incomplete), { kind: 'unavailable' });
    assert.deepEqual(readM(incomplete), { kind: 'unavailable' });
  });
});

describe('C2 authorized medication source state', () => {
  const list = patient('listPatientMedications');
  const coverage: ProjectionMedicationCoverage = {
    subjectPersonId: subject.personId,
    deploymentId: binding.deploymentId,
    admissionEpoch,
    scope: 'released_prescribed_statements',
    authority: 'current',
    completeAuthorizedSet: true,
    authorizedRowCount: 0,
    observation: { ...source, state: 'verified_empty' },
    dispensing: {
      state: 'missing',
      freshness: 'unknown',
      completeness: 'unknown',
      capturedAtMs: now,
    },
  };
  it('only calls a complete authorized current released scope empty; dispensing remains missing', () => {
    const get = (candidate: ProjectionMedicationCoverage) =>
      projectSubjectMedicationCoverage(now, base.subject, list, candidate);
    const result = get(coverage);
    assert.equal(result.kind, 'visible');
    if (result.kind !== 'visible') return;
    assert.deepEqual(
      result.value.map(({ sourceId, sourceState }) => [sourceId, sourceState]),
      [
        ['prescribed_statement', 'verified_empty'],
        ['dispensing_history', 'missing'],
      ],
    );
    assert.doesNotMatch(JSON.stringify(result.value), /authorizedRowCount|F014|hiddenCount/);
    assert.deepEqual(get({ ...coverage, authority: 'denied' }), { kind: 'denied' });
    assert.deepEqual(get({ ...coverage, completeAuthorizedSet: false }), { kind: 'unavailable' });
    assert.deepEqual(get({ ...coverage, authorizedRowCount: 1 }), { kind: 'unavailable' });
    assert.deepEqual(
      get({ ...coverage, observation: { ...coverage.observation, freshness: 'unknown' } }),
      { kind: 'unavailable' },
    );
  });

  for (const [state, freshness, completeness] of [
    ['missing', 'unknown', 'unknown'],
    ['unavailable', 'unknown', 'unknown'],
    ['stale', 'stale', 'unknown'],
    ['partial', 'unknown', 'partial'],
    ['present', 'unknown', 'unknown'],
  ] as const) {
    it('preserves source state ' + state + ' with ' + freshness + ' freshness', () => {
      const result = projectSubjectMedicationCoverage(now, base.subject, list, {
        ...coverage,
        completeAuthorizedSet: false,
        observation: {
          state,
          freshness,
          completeness,
          capturedAtMs: now,
        },
      });
      assert.equal(result.kind, 'visible');
      if (result.kind !== 'visible') return;
      assert.equal(result.value[0].sourceState, state);
      assert.equal(result.value[0].freshness, freshness);
      assert.equal(Object.hasOwn(result.value[0], 'sourceUpdatedAt'), false);
    });
  }
});
