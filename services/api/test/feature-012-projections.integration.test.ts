import { randomUUID } from 'node:crypto';
import {
  checkFeature012WireSchema as conforms,
  feature012HeaderSchemas as headers,
  feature012Schemas as schemas,
  type Feature012ItemP,
  type Feature012MedicationList,
  type Feature012PostSignProjectionRelease as Release,
  type Feature012PostSignProjectionWithdrawal as Withdrawal,
  type Feature012PrescriptionCareRead as Care,
  type Feature012PrescriptionP,
  type Feature012ProjectionControlResult as ControlResult,
  type Feature012SignRequest,
  type Feature012SignResult,
  type Feature012UpdatePrescriptionDraft,
} from '@shifaa/contracts/feature-012';
import { describe, expect, it, onTestFinished } from 'vitest';

// VP-2/0.2.0: these wire checks run without credentials, a server or a database.
// They cannot establish either a successful release or a successful subject read.
const policy = {
  policyVersion: 'F012-VP-2/0.2.0',
  audience: 'subject',
  confirmation: true,
} as const;

const tag = (ref: string, revision: string, version: number) =>
  `"ppc:${ref}:${revision}:${version}"`;

describe('C2 generated wire boundaries (offline)', () => {
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const refs = Array.from({ length: 102 }, (_, i) => id(i + 1));
  const binding = {
    ...policy,
    expectedPrescriptionVersion: 3,
    expectedSignedRevisionRef: id(201),
    expectedProjectionControlVersion: 1,
  };
  const release: Release = {
    ...binding,
    action: 'release_patient_projection',
    targets: { prescription: true },
  };
  const withdrawal: Withdrawal = {
    ...binding,
    action: 'withdraw_patient_projection',
    releaseRefs: [id(202)],
    reasonCategory: 'patient_request',
  };
  const update = (body: unknown) => conforms(schemas.UpdatePrescription, body);

  it.each([
    ['explicit P', { prescription: true }, true],
    ['one M', { medicationStatementRefs: [id(1)] }, true],
    ['both, 100 M', { prescription: true, medicationStatementRefs: refs.slice(0, 100) }, true],
    ['101 M', { medicationStatementRefs: refs.slice(0, 101) }, false],
    ['implicit release', {}, false],
    ['false P', { prescription: false }, false],
    ['empty M with P', { prescription: true, medicationStatementRefs: [] }, false],
    ['duplicate M', { medicationStatementRefs: [id(1), id(1)] }, false],
    ['caller-selected authority', { prescription: true, grantRef: id(1) }, false],
  ] as const)('release selection: %s', (_, targets, valid) => {
    expect(update({ ...release, targets })).toBe(valid);
  });

  it.each([
    ['zero', [], false],
    ['one', [id(1)], true],
    ['duplicate', [id(1), id(1)], false],
    ['101', refs.slice(0, 101), true],
    ['102', refs, false],
  ] as const)('withdrawal selection: %s', (_, releaseRefs, valid) => {
    expect(update({ ...withdrawal, releaseRefs })).toBe(valid);
  });

  it.each([
    ['clinical edit', { ...release, substitutionAllowed: true }],
    ['withdrawal inside release', { ...release, releaseRefs: [id(1)] }],
    ['release inside withdrawal', { ...withdrawal, targets: release.targets }],
    ['unconfirmed', { ...release, confirmation: false }],
    ['managed audience', { ...withdrawal, audience: 'guardian' }],
    ['free text reason', { ...withdrawal, reasonCategory: 'other' }],
    ['actor supplied', { ...withdrawal, actor: id(3) }],
    ['empty revision', { ...release, expectedSignedRevisionRef: '' }],
    ['missing CAS', { ...release, expectedProjectionControlVersion: undefined }],
  ] as const)('rejects %s on the metadata carrier', (_, body) => {
    expect(update(JSON.parse(JSON.stringify(body)))).toBe(false);
  });

  it.each([
    [[], false],
    [['P'], true],
    [['M'], true],
    [['M', 'P'], true],
    [['P', 'P'], false],
    [['P', 'M', 'P'], false],
    [['R'], false],
  ] as const)('sign-time explicit selection %j', (projections, accepted) => {
    expect(conforms(schemas.PatientProjectionReleaseIntent, { ...policy, projections })).toBe(
      accepted,
    );
  });

  it('rejects weak, zero and multi-valued metadata preconditions and clinical use of ppc', () => {
    const etag = tag(id(200), id(201), 2);
    expect(conforms(headers.UpdateIfMatch, etag)).toBe(true);
    expect(conforms(headers.IfMatch, etag)).toBe(false);
    for (const invalid of [`W/${etag}`, tag(id(200), id(201), 0), `${etag}, "2"`, '*']) {
      expect(conforms(headers.UpdateIfMatch, invalid)).toBe(false);
    }
  });

  const scope = {
    sourceState: 'present',
    freshness: 'current',
    completeness: 'complete_within_declared_scope',
    capturedAt: '2026-11-12T10:00:00Z',
    overallAssessment: 'not_fully_checked',
  } as const;
  const productCoding = { system: 'synthetic', code: 'synthetic', version: '1' };
  const item = { itemRef: id(3), productCoding };
  const p: Feature012PrescriptionP = {
    prescriptionRef: id(1),
    status: 'signed',
    version: 3,
    items: [item],
    source: { ...scope, sourceId: 'prescription', knownScope: 'released_prescription' },
  };
  const source = {
    ...scope,
    sourceId: 'prescribed_statement',
    knownScope: 'released_prescribed_statements',
  } as const;
  const prescribed = { statementRef: id(4), productCoding, status: 'prescribed', source } as const;
  const m: Feature012MedicationList = {
    data: [prescribed],
    meta: { requestId: id(5), sourceStates: [source] },
  };

  it.each([
    'signed',
    'cancelled',
    'superseded',
    'expired',
    'draft',
    'safety_review',
    'signature_pending',
  ])('P lifecycle status %s', (status) => {
    expect(conforms(schemas.PrescriptionP, { ...p, status })).toBe(
      ['signed', 'cancelled', 'superseded', 'expired'].includes(status),
    );
  });
  it.each([
    ['predecessor', { ...p, predecessorRef: id(2) }],
    ['successor', { ...p, successorRef: id(2) }],
    ['reviewer', { ...p, reviewer: id(2) }],
    ['clinical indication', { ...p, items: [{ ...item, indication: productCoding }] }],
    [
      'nested annotation',
      { ...p, items: [{ ...item, productCoding: { ...productCoding, note: 'private' } }] },
    ],
    ['source identity', { ...p, source: { ...p.source, signerRef: id(2) } }],
  ] as const)('no %s in P', (_, body) => {
    expect(conforms(schemas.PrescriptionP, body)).toBe(false);
  });

  it('accepts prescribed M but no private source data, target counts or dispensing inference', () => {
    expect(conforms(schemas.MedicationList, m)).toBe(true);
    for (const status of ['dispensed', 'active', 'discontinued', 'superseded']) {
      expect(conforms(schemas.MedicationList, { ...m, data: [{ ...prescribed, status }] })).toBe(
        false,
      );
    }
    for (const field of ['projectionControl', 'releaseRef', 'hiddenCount', 'grantRef', 'issuer']) {
      const leaked = { ...source, [field]: id(2) };
      expect(
        conforms(schemas.MedicationList, { ...m, data: [{ ...prescribed, source: leaked }] }),
      ).toBe(false);
      expect(
        conforms(schemas.MedicationList, { ...m, meta: { ...m.meta, sourceStates: [leaked] } }),
      ).toBe(false);
    }
  });
});

// Installed suite entry point: T055–T059/T063 supply an admitted driver that
// maps these operations to the real generated routes and uses independent,
// committed SQL readback. Never synthesize an HTTP result from these oracles.
// Cases use a single admitted synthetic subject. Multi-item cases require a
// separately verified multi-item sign, never new or owner-seeded P3 rows.
// No driver is present in T054; registration is explicit, not a runtime PASS.
type Target = 'P' | 'M';
type Actor =
  | 'original'
  | 'alternateClinician'
  | 'subject'
  | 'guardian'
  | 'delegate'
  | 'reviewer'
  | 'otherSubject';
type Command = {
  operation:
    | 'signPrescription'
    | 'updatePrescription'
    | 'getPrescription'
    | 'listPatientMedications';
  resource: string;
  actor: Actor;
  body?: object;
  match?: string;
  key?: string;
  query?: { cursor?: string; limit?: number; status?: 'prescribed' };
};
type Reply = { status: number; body: unknown; headers: Record<string, string>; bodySha256: string };
type Issuance = { ref: string; kind: Target; target: string; revision: string; subject: string };
type Clinical = {
  ref: string;
  version: number;
  status: Care['status'];
  revision: string | null;
  evidenceRevision: string;
  items: Feature012ItemP[];
  statements: { ref: string; item: string }[];
  // Includes signature, signed content, safety checks, P2 and P3 provenance.
  clinicalDigest: string;
};
type Snapshot = {
  clinical: Clinical;
  controlVersion: number;
  released: Issuance[];
  withdrawn: string[];
  generation: number;
  // Resource-scoped successful writes only, not denial or read audit.
  audit: number;
  outbox: number;
  receipts: string[];
  completedKeys: string[];
};
type Fault =
  | 'release'
  | 'withdrawal'
  | 'generation'
  | 'audit'
  | 'outbox'
  | 'receipt'
  | 'idempotency';
type Change =
  | 'revoked-session'
  | 'substituted-account'
  | 'stale-totp'
  | 'insufficient-assurance'
  | 'wrong-facility'
  | 'wrong-purpose'
  | 'lost-care'
  | 'sign-only'
  | 'no-M-grant'
  | 'withdraw-only'
  | 'release-only'
  | 'policy-revoked'
  | 'issuer-grant-revoked'
  | 'subject-inactive'
  | 'subject-session-revoked'
  | 'issuer-grant-restored'
  | 'source-unproven'
  | 'superseded'
  | 'expired'
  | 'cancelled'
  | 'epoch-changed';
type Seed =
  | 'current-approval'
  | 'signed'
  | 'multiple-signed-items'
  | 'draft'
  | 'safety_review'
  | 'signature_pending';
type Fixture = {
  patient: string;
  draft: Feature012UpdatePrescriptionDraft;
  // Separately committed, non-target records from the admitted synthetic fixture.
  otherRevision: string;
  otherStatement: string;
  otherRelease: string;
  privateCanaries: string[];
  invoke(command: Command): Promise<Reply>;
  snapshot(): Promise<Snapshot>;
  change(condition: Change): Promise<void>;
  source(state: 'missing' | 'unavailable' | 'stale' | 'partial' | 'unknown'): Promise<void>;
  failNextWrite(fault: Fault): Promise<void>;
  observedWriteFault(): Promise<Fault | null>;
  commitWithoutResponse(command: Command): Promise<void>;
  compete(first: Command, second: Command): Promise<{ sessions: number; results: [Reply, Reply] }>;
  close(): Promise<void>;
};
type Prepare = (seed: Seed) => Promise<Fixture>;

function metadata(state: Snapshot) {
  const { ref, revision, version } = state.clinical;
  if (!revision) throw new Error('metadata requires a committed signed revision');
  return {
    match: tag(ref, revision, state.controlVersion),
    binding: {
      ...policy,
      expectedSignedRevisionRef: revision,
      expectedPrescriptionVersion: version,
      expectedProjectionControlVersion: state.controlVersion,
    },
  };
}

function patch(state: Snapshot, body: Release | Withdrawal): Command {
  return {
    operation: 'updatePrescription',
    resource: state.clinical.ref,
    actor: 'original',
    match: metadata(state).match,
    key: randomUUID(),
    body,
  };
}

function release(state: Snapshot, targets: Release['targets'] = { prescription: true }) {
  return patch(state, {
    ...metadata(state).binding,
    action: 'release_patient_projection',
    targets,
  });
}

function withdraw(state: Snapshot, releaseRefs = state.released.map(({ ref }) => ref)) {
  return patch(state, {
    ...metadata(state).binding,
    action: 'withdraw_patient_projection',
    releaseRefs,
    reasonCategory: 'privacy_restriction',
  });
}

function sign(state: Snapshot, projections: Target[]): Command {
  const body: Feature012SignRequest = {
    evidenceRevision: state.clinical.evidenceRevision,
    signatureConfirmation: true,
    simulationConfirmation: true,
    ...(projections.length ? { patientProjectionReleaseIntent: { ...policy, projections } } : {}),
  };
  return {
    operation: 'signPrescription',
    resource: state.clinical.ref,
    actor: 'original',
    match: `"${state.clinical.version}"`,
    key: randomUUID(),
    body,
  };
}

const get = (state: Snapshot, actor: Actor = 'subject'): Command => ({
  operation: 'getPrescription',
  resource: state.clinical.ref,
  actor,
});
const list = (f: Fixture, actor: Actor = 'subject'): Command => ({
  operation: 'listPatientMedications',
  resource: f.patient,
  actor,
});

function requireResponse(reply: Reply, schema: Parameters<typeof conforms>[0]) {
  expect(reply.status).toBe(200);
  expect(reply.headers['cache-control']).toBe('private, no-store');
  expect(reply.headers['content-type']).toContain('application/json');
  expect(conforms(headers.RequestId, reply.headers['x-request-id'])).toBe(true);
  expect(conforms(schema, reply.body)).toBe(true);
}

function concealed(f: Fixture, body: unknown) {
  expect(f.privateCanaries.length).toBeGreaterThan(0);
  const serialized = JSON.stringify(body);
  for (const ref of f.privateCanaries) expect(serialized.includes(ref)).toBe(false);
}

function denied(f: Fixture, reply: Reply, statuses: readonly number[]) {
  expect(statuses).toContain(reply.status);
  expect(reply.headers['cache-control']).toBe('private, no-store');
  expect(reply.headers['content-type']).toContain('application/problem+json');
  expect(conforms(schemas.Problem, reply.body)).toBe(true);
  expect(conforms(headers.RequestId, reply.headers['x-request-id'])).toBe(true);
  expect(reply.body).toMatchObject({
    status: reply.status,
    request_id: reply.headers['x-request-id'],
  });
  concealed(f, reply.body);
}

async function rejectMutation(f: Fixture, command: Command, statuses: readonly number[]) {
  const before = await f.snapshot();
  denied(f, await f.invoke(command), statuses);
  expect(await f.snapshot()).toEqual(before);
}

async function changed(f: Fixture, command: Command): Promise<Snapshot> {
  const before = await f.snapshot();
  const reply = await f.invoke(command);
  requireResponse(reply, schemas.ProjectionControlResult);
  const result = reply.body as ControlResult;
  const after = await f.snapshot();
  const body = command.body as Release | Withdrawal;
  expect(before.clinical.clinicalDigest).toMatch(/^[a-f0-9]{64}$/);
  expect(after.clinical).toEqual(before.clinical);
  expect(result).toMatchObject({
    action: body.action,
    prescriptionRef: before.clinical.ref,
    signedRevisionRef: before.clinical.revision,
    prescriptionVersion: before.clinical.version,
    projectionControlVersion: after.controlVersion,
  });
  expect(after.controlVersion).toBeGreaterThan(before.controlVersion);
  expect(reply.headers['etag']).toBe(metadata(after).match);
  expect(after.generation).toBeGreaterThan(before.generation);
  expect(after.audit).toBeGreaterThan(before.audit);
  expect(after.outbox).toBeGreaterThan(before.outbox);
  expect(after.receipts).toEqual([...before.receipts, result.receipt.receiptId]);
  expect(after.completedKeys).toEqual([...before.completedKeys, command.key]);
  expect(after.released.slice(0, before.released.length)).toEqual(before.released);
  if (body.action === 'release_patient_projection') {
    const added = after.released.slice(before.released.length);
    expect(after.withdrawn).toEqual(before.withdrawn);
    expect(added.map((x) => x.ref).sort()).toEqual([...result.changedReleaseRefs].sort());
    expect(added.map((x) => x.target).sort()).toEqual(
      [
        ...(body.targets.prescription ? [before.clinical.ref] : []),
        ...(body.targets.medicationStatementRefs ?? []),
      ].sort(),
    );
    for (const event of added) {
      expect(event.subject).toBe(f.patient);
      expect(event.revision).toBe(before.clinical.revision);
      expect(event.kind).toBe(event.target === before.clinical.ref ? 'P' : 'M');
    }
  } else {
    expect(after.released).toEqual(before.released);
    expect([...result.changedReleaseRefs].sort()).toEqual([...body.releaseRefs].sort());
    expect([...after.withdrawn].sort()).toEqual([...before.withdrawn, ...body.releaseRefs].sort());
  }
  return after;
}

function statements(state: Snapshot) {
  const refs = state.clinical.statements.map((x) => x.ref);
  expect(refs.length).toBeGreaterThan(0);
  expect(new Set(refs).size).toBe(refs.length);
  expect(state.clinical.statements.map((x) => x.item).sort()).toEqual(
    state.clinical.items.map((x) => x.itemRef).sort(),
  );
  return refs;
}

function both(state: Snapshot) {
  return { prescription: true, medicationStatementRefs: statements(state) } as const;
}

async function expectP(f: Fixture, state: Snapshot) {
  const reply = await f.invoke(get(state));
  requireResponse(reply, schemas.PrescriptionP);
  const p = reply.body as Feature012PrescriptionP;
  expect(p.prescriptionRef).toBe(state.clinical.ref);
  expect(p.version).toBe(state.clinical.version);
  expect(p.status).toBe(state.clinical.status);
  expect(p.items).toHaveLength(state.clinical.items.length);
  expect(p.items).toEqual(expect.arrayContaining(state.clinical.items));
  expect(p.source).toMatchObject({
    sourceId: 'prescription',
    knownScope: 'released_prescription',
    overallAssessment: 'not_fully_checked',
  });
  expect(reply.headers['etag']).toBe(`"${p.version}"`);
  concealed(f, p);
}

async function medicationPage(f: Fixture, command: Command = list(f)) {
  const reply = await f.invoke(command);
  requireResponse(reply, schemas.MedicationList);
  const page = reply.body as Feature012MedicationList;
  concealed(f, page);
  expect(page.meta.requestId).toBe(reply.headers['x-request-id']);
  expect(page.meta.sourceStates.length).toBeGreaterThan(0);
  return page;
}

async function expectM(f: Fixture, state: Snapshot, visible: string[], hasP: boolean) {
  const page = await medicationPage(f);
  expect(page.data.map((x) => x.statementRef).sort()).toEqual([...visible].sort());
  expect(page.meta.nextCursor).toBeUndefined();
  const sources = page.meta.sourceStates;
  expect(
    sources.some(
      (x) =>
        (x.sourceId === 'dispensing_history' && x.sourceState === 'missing') ||
        x.missingScope?.includes('dispensing_records'),
    ),
  ).toBe(true);
  expect(sources.find((x) => x.sourceId === 'prescribed_statement')).toMatchObject({
    sourceState: visible.length ? 'present' : 'verified_empty',
    knownScope: 'released_prescribed_statements',
    completeness: 'complete_within_declared_scope',
  });
  for (const row of page.data) {
    const mapping = state.clinical.statements.find((x) => x.ref === row.statementRef)!;
    const item = state.clinical.items.find((x) => x.itemRef === mapping.item)!;
    expect(row.status).toBe('prescribed');
    expect(row.productCoding).toEqual(item.productCoding);
    expect(row.source).toMatchObject({
      sourceId: 'prescribed_statement',
      knownScope: 'released_prescribed_statements',
      overallAssessment: 'not_fully_checked',
    });
    if (!hasP) expect(row).not.toHaveProperty('prescriptionItemRef');
    else if (row.prescriptionItemRef !== undefined)
      expect(row.prescriptionItemRef).toBe(item.itemRef);
  }
  if (!hasP) {
    const serialized = JSON.stringify(page);
    for (const ref of [state.clinical.ref, ...state.clinical.items.map((x) => x.itemRef)]) {
      expect(serialized.includes(ref)).toBe(false);
    }
  }
}

async function expectAudience(f: Fixture, state: Snapshot, targets: Target[]) {
  const refs = statements(state);
  const hasP = targets.includes('P');
  const visible = targets.includes('M') ? refs : [];
  expect(state.released.map((x) => x.target).sort()).toEqual(
    [...(hasP ? [state.clinical.ref] : []), ...visible].sort(),
  );
  for (const event of state.released) {
    expect(event).toMatchObject({
      subject: f.patient,
      revision: state.clinical.revision,
      kind: event.target === state.clinical.ref ? 'P' : 'M',
    });
  }
  if (hasP) await expectP(f, state);
  else denied(f, await f.invoke(get(state)), [403, 404]);
  await expectM(f, state, visible, hasP);
}

const selections: { name: string; targets: Target[] }[] = [
  { name: 'neither', targets: [] },
  { name: 'c2-read-positive-exact-subject-P', targets: ['P'] },
  { name: 'c2-read-positive-exact-subject-M', targets: ['M'] },
  { name: 'both', targets: ['P', 'M'] },
];

// T063 must exercise this export with fresh, disposable fixtures. No fixture
// runner, missing native context, or missing SQL readback is a behavioral RED.
export function registerInstalledProjectionTests(prepare: Prepare) {
  const open = async (seed: Seed = 'signed') => {
    const f = await prepare(seed);
    onTestFinished(() => f.close());
    return f;
  };

  describe('C2 installed release and reader matrix', () => {
    it.each(selections)(
      'c2-release-subject-target-matrix / at sign / $name',
      async ({ targets }) => {
        const f = await open('current-approval');
        const before = await f.snapshot();
        expect(before.clinical.revision).toBeNull();
        expect(before.released).toHaveLength(0);
        const reply = await f.invoke(sign(before, targets));
        requireResponse(reply, schemas.SignResult);
        const signed = reply.body as Feature012SignResult;
        const state = await f.snapshot();
        expect(signed.signedRevisionRef).toBe(state.clinical.revision);
        expect(state.clinical.ref).toBe(signed.prescription.prescriptionRef);
        expect(state.clinical.status).toBe('signed');
        expect(state.clinical.statements).toHaveLength(state.clinical.items.length);
        if (!targets.length) expect(state.controlVersion).toBe(1);
        await expectAudience(f, state, targets);
      },
    );

    it.each(selections)(
      'c2-release-subject-target-matrix / post-sign / $name',
      async ({ targets }) => {
        const f = await open();
        const before = await f.snapshot();
        expect(before.controlVersion).toBe(1);
        expect(before.released).toHaveLength(0);
        const selected: Release['targets'] = targets.includes('M')
          ? {
              medicationStatementRefs: statements(before),
              ...(targets.includes('P') ? { prescription: true } : {}),
            }
          : { prescription: true };
        const state = targets.length ? await changed(f, release(before, selected)) : before;
        await expectAudience(f, state, targets);
      },
    );

    it('c2-draft-and-metadata-branch-boundary: numeric and ppc tokens cannot change branches', async () => {
      const f = await open();
      const state = await f.snapshot();
      const command = release(state);
      await rejectMutation(f, { ...command, match: `"${state.clinical.version}"` }, [400]);
      await rejectMutation(f, { ...command, body: { ...command.body, ...f.draft } }, [400]);
      await rejectMutation(f, { ...command, body: f.draft }, [400]);
      await rejectMutation(f, { ...command, body: { ...command.body, targets: {} } }, [400]);
      await rejectMutation(
        f,
        { ...command, body: { ...command.body, targets: { prescription: false } } },
        [400],
      );
      const draft = await open('draft');
      const current = await draft.snapshot();
      const response = await draft.invoke({
        ...command,
        resource: current.clinical.ref,
        match: `"${current.clinical.version}"`,
        body: draft.draft,
      });
      requireResponse(response, schemas.PrescriptionMutation);
      expect(conforms(headers.ETag, response.headers['etag'])).toBe(true);
      expect((await draft.snapshot()).released).toHaveLength(0);
    });

    it.each(['draft', 'safety_review', 'signature_pending'] as const)(
      'c2-current-signed-release-precondition: unsigned %s cannot acquire a release',
      async (seed) => {
        const f = await open(seed);
        const state = await f.snapshot();
        expect(state.clinical.status).toBe(seed);
        expect(state.clinical.revision).toBeNull();
        await rejectMutation(
          f,
          {
            operation: 'updatePrescription',
            resource: state.clinical.ref,
            actor: 'original',
            match: tag(state.clinical.ref, f.otherRevision, 1),
            key: randomUUID(),
            body: {
              ...policy,
              action: 'release_patient_projection',
              expectedSignedRevisionRef: f.otherRevision,
              expectedPrescriptionVersion: state.clinical.version,
              expectedProjectionControlVersion: 1,
              targets: { prescription: true },
            } satisfies Release,
          },
          [403, 404, 409],
        );
      },
    );

    it.each(['cancelled', 'superseded', 'expired'] as const)(
      'c2-terminal-withdrawal-and-authorization: retained %s history is readable but not newly releasable',
      async (status) => {
        const f = await open();
        await changed(f, release(await f.snapshot()));
        await f.change(status);
        const history = await f.snapshot();
        expect(history.clinical.status).toBe(status);
        await expectP(f, history);
        await rejectMutation(
          f,
          release(history, { medicationStatementRefs: statements(history) }),
          [409],
        );
        const withdrawn = await changed(f, withdraw(history));
        denied(f, await f.invoke(get(withdrawn)), [403, 404]);
      },
    );

    it.each([
      ['revoked-session', [401]],
      ['substituted-account', [403, 404]],
      ['wrong-purpose', [403]],
      ['wrong-facility', [403, 404]],
      ['lost-care', [403, 404]],
      ['sign-only', [403, 404]],
      ['withdraw-only', [403, 404]],
      ['stale-totp', [403]],
      ['insufficient-assurance', [403]],
      ['policy-revoked', [403, 404]],
      ['issuer-grant-revoked', [403, 404]],
      ['source-unproven', [503]],
    ] as const)('c2-current-original-authority: %s', async (condition, statuses) => {
      const f = await open();
      const command = release(await f.snapshot());
      await f.change(condition);
      await rejectMutation(f, command, statuses);
    });

    it('c2-versioned-control-and-private-reader: control is restricted to the original authorized person', async () => {
      const f = await open();
      const start = await f.snapshot();
      await rejectMutation(f, { ...release(start), actor: 'alternateClinician' }, [403, 404]);
      const state = await changed(f, release(start));
      const care = async (actor: Actor) => {
        const response = await f.invoke(get(state, actor));
        requireResponse(response, schemas.PrescriptionCareRead);
        return response.body as Care;
      };
      const original = await care('original');
      expect(original.projectionControl).toMatchObject({
        etag: metadata(state).match,
        signedRevisionRef: state.clinical.revision,
        version: state.controlVersion,
        prescription: { state: 'released', releaseRef: state.released[0]!.ref },
      });
      expect((await care('alternateClinician')).projectionControl).toBeUndefined();
      await f.change('sign-only');
      expect((await care('original')).projectionControl).toBeUndefined();
      await expectP(f, state);
    });

    it.each(['guardian', 'delegate', 'reviewer', 'otherSubject'] as const)(
      'c2-denied-readers-and-unreleased-targets: %s does not inherit subject access',
      async (actor) => {
        const f = await open();
        const before = await f.snapshot();
        const state = await changed(f, release(before, both(before)));
        await expectAudience(f, state, ['P', 'M']);
        // The admitted driver must authenticate this reader in a separate
        // current session for its own synthetic identity. Raw SQL coverage
        // outside the current case cannot substitute for this API check.
        denied(f, await f.invoke(get(state, actor)), [403, 404]);
        denied(f, await f.invoke(list(f, actor)), [403, 404]);
      },
    );

    it.each([
      'subject-inactive',
      'subject-session-revoked',
      'issuer-grant-revoked',
      'policy-revoked',
    ] as const)(
      'reauthorizes each already released subject projection after %s',
      async (reason) => {
        const f = await open();
        const before = await f.snapshot();
        const state = await changed(f, release(before, both(before)));
        await expectAudience(f, state, ['P', 'M']);
        await f.change(reason);
        const statuses = reason === 'subject-session-revoked' ? [401] : [403, 404];
        denied(f, await f.invoke(get(state)), statuses);
        denied(f, await f.invoke(list(f)), statuses);
      },
    );

    it('c2-selection-all-or-none: one foreign or unauthorized M prevents the entire P and M operation', async () => {
      const f = await open();
      const state = await f.snapshot();
      const selected = both(state);
      const statement = selected.medicationStatementRefs[0]!;
      await rejectMutation(
        f,
        {
          ...release(state),
          body: {
            ...release(state).body,
            targets: { prescription: true, medicationStatementRefs: [statement, statement] },
          },
        },
        [400],
      );
      await rejectMutation(
        f,
        release(state, {
          prescription: true,
          medicationStatementRefs: [...selected.medicationStatementRefs, f.otherStatement],
        }),
        [403, 404, 409, 422],
      );
      await f.change('no-M-grant');
      await rejectMutation(f, release(state, selected), [403, 404]);
      await changed(f, release(state));
    });

    it('no-M-grant denies and rolls back combined sign but allows P-only sign', async () => {
      const f = await open('current-approval');
      await f.change('no-M-grant');
      const before = await f.snapshot();
      expect(before.clinical.revision).toBeNull();
      expect(before.released).toHaveLength(0);
      await rejectMutation(f, sign(before, ['P', 'M']), [403, 404]);

      // Same current approval, actor and grant state; only the selection differs.
      const reply = await f.invoke(sign(before, ['P']));
      requireResponse(reply, schemas.SignResult);
      const signed = reply.body as Feature012SignResult;
      const after = await f.snapshot();
      expect(signed.prescription.prescriptionRef).toBe(before.clinical.ref);
      expect(after.clinical.ref).toBe(before.clinical.ref);
      expect(signed.signedRevisionRef).toBe(after.clinical.revision);
      expect(after.clinical.status).toBe('signed');
      await expectAudience(f, after, ['P']);
    });

    it('withholds only the selected M and removes linkage if P is withdrawn', async () => {
      const f = await open('multiple-signed-items');
      const before = await f.snapshot();
      const [first, second] = statements(before);
      if (!first || !second)
        throw new Error('partial M selection requires two admitted P3 statements');
      const state = await changed(
        f,
        release(before, {
          prescription: true,
          medicationStatementRefs: [first, second],
        }),
      );
      const removed = state.released
        .filter((x) => x.kind === 'P' || x.target === second)
        .map((x) => x.ref);
      await rejectMutation(f, withdraw(state, [...removed, f.otherRelease]), [403, 404, 409]);
      const after = await changed(f, withdraw(state, removed));
      denied(f, await f.invoke(get(after)), [403, 404]);
      await expectM(f, after, [first], false);
      await rejectMutation(f, withdraw(after, removed), [409]);
      await rejectMutation(f, release(after, { medicationStatementRefs: [second] }), [409]);
      await f.change('issuer-grant-revoked');
      await f.change('issuer-grant-restored');
      await rejectMutation(f, release(after), [409]);
      await expectM(f, after, [first], false);
    });

    it('release alone is insufficient to withdraw, and later care loss does not erase a lawful subject release', async () => {
      const f = await open();
      await f.change('release-only');
      const state = await changed(f, release(await f.snapshot()));
      await rejectMutation(f, withdraw(state), [403, 404]);
      await f.change('lost-care');
      await expectP(f, state);
    });

    it('an existing release can be withdrawn with withdrawal-only permission', async () => {
      const f = await open();
      const current = await changed(f, release(await f.snapshot()));
      await f.change('withdraw-only');
      const after = await changed(f, withdraw(current));
      denied(f, await f.invoke(get(after)), [403, 404]);
    });

    it('c2-no-implicit-release-replay: exact original-key receipt, changed payload conflict and fresh authorization', async () => {
      const f = await open();
      const state = await f.snapshot();
      const command = release(state);
      const first = await f.invoke(command);
      requireResponse(first, schemas.ProjectionControlResult);
      const committed = await f.snapshot();
      expect(committed.released).toHaveLength(1);
      expect(first.bodySha256).toMatch(/^[a-f0-9]{64}$/);
      const replay = await f.invoke(command);
      requireResponse(replay, schemas.ProjectionControlResult);
      expect(replay.bodySha256).toBe(first.bodySha256);
      expect(replay.headers['etag']).toBe(first.headers['etag']);
      expect(replay.headers['x-request-id']).toBe(first.headers['x-request-id']);
      expect(await f.snapshot()).toEqual(committed);
      await rejectMutation(f, { ...release(state, both(state)), key: command.key! }, [409]);
      await rejectMutation(f, { ...withdraw(committed), key: command.key! }, [409]);
      await rejectMutation(f, release(committed), [409]);
      const withheld = await changed(f, withdraw(committed));
      await rejectMutation(f, command, [403, 404, 409]);
      denied(f, await f.invoke(get(withheld)), [403, 404]);
    });

    it('reconciles one uncertain commit without re-signing or issuing a second target', async () => {
      const f = await open();
      const command = release(await f.snapshot());
      await f.commitWithoutResponse(command);
      const committed = await f.snapshot();
      expect(committed.released).toHaveLength(1);
      const response = await f.invoke(command);
      requireResponse(response, schemas.ProjectionControlResult);
      expect((response.body as ControlResult).changedReleaseRefs).toEqual([
        committed.released[0]!.ref,
      ]);
      expect(await f.snapshot()).toEqual(committed);
      await f.change('lost-care');
      await rejectMutation(f, command, [403, 404]);
    });

    it('requires separate clinical version, signed revision and current control CAS', async () => {
      const f = await open();
      const state = await f.snapshot();
      const old = release(state, { medicationStatementRefs: statements(state) });
      const current = await changed(f, release(state));
      await rejectMutation(f, old, [409]);
      const fresh = release(current, { medicationStatementRefs: statements(current) });
      const revision = current.clinical.revision!;
      const { ref, version } = current.clinical;
      await rejectMutation(
        f,
        { ...fresh, body: { ...fresh.body, expectedPrescriptionVersion: version + 1 } },
        [409],
      );
      await rejectMutation(
        f,
        {
          ...fresh,
          match: tag(ref, f.otherRevision, current.controlVersion),
          body: { ...fresh.body, expectedSignedRevisionRef: f.otherRevision },
        },
        [403, 404, 409],
      );
      await rejectMutation(
        f,
        { ...fresh, match: tag(ref, revision, state.controlVersion) },
        [400, 409],
      );
    });

    it('competing selections with the same CAS permit exactly one transaction to commit', async () => {
      const f = await open();
      const state = await f.snapshot();
      const p = release(state);
      const m = release(state, { medicationStatementRefs: statements(state) });
      const { sessions, results } = await f.compete(p, m);
      expect(sessions).toBe(2);
      expect(results.map((x) => x.status).sort()).toEqual([200, 409]);
      const winner = results[0].status === 200 ? 0 : 1;
      requireResponse(results[winner], schemas.ProjectionControlResult);
      denied(f, results[winner === 0 ? 1 : 0], [409]);
      const committed = await f.snapshot();
      expect(committed.clinical).toEqual(state.clinical);
      expect(committed.receipts).toHaveLength(state.receipts.length + 1);
      await expectAudience(f, committed, winner === 0 ? ['P'] : ['M']);
    });

    for (const action of ['sign', 'release', 'withdraw'] as const) {
      const faults: Fault[] = [
        action === 'withdraw' ? 'withdrawal' : 'release',
        'generation',
        'audit',
        'outbox',
        'receipt',
        'idempotency',
      ];
      it.each(faults)(`c2-atomic-projection-faults / ${action} / %s`, async (fault) => {
        const f = await open(action === 'sign' ? 'current-approval' : 'signed');
        const before = await f.snapshot();
        const command =
          action === 'withdraw'
            ? withdraw(await changed(f, release(before, both(before))))
            : action === 'sign'
              ? sign(before, ['P', 'M'])
              : release(before, both(before));
        await f.failNextWrite(fault);
        await rejectMutation(f, command, [503]);
        expect(await f.observedWriteFault()).toBe(fault);
      });
    }

    it.each(['missing', 'unavailable', 'stale', 'partial', 'unknown'] as const)(
      'c2-reauthorize-source-and-continuation / source %s is not a complete empty history',
      async (state) => {
        const f = await open();
        const before = await f.snapshot();
        await changed(f, release(before, both(before)));
        await f.source(state);
        const page = await medicationPage(f);
        const source = page.meta.sourceStates.find((x) => x.sourceId === 'prescribed_statement');
        expect(source?.sourceState).not.toBe('verified_empty');
        if (state === 'unknown') expect(source?.freshness).toBe('unknown');
        else expect(source?.sourceState).toBe(state);
        if (state === 'missing' || state === 'unavailable') expect(page.data).toHaveLength(0);
      },
    );

    it.each(['epoch-changed', 'subject-session-revoked', 'policy-revoked', 'withdraw'] as const)(
      'discard continuation following %s',
      async (reason) => {
        const f = await open('multiple-signed-items');
        const state = await f.snapshot();
        const current = await changed(f, release(state, both(state)));
        const first = await medicationPage(f, { ...list(f), query: { limit: 1 } });
        expect(first.data).toHaveLength(1);
        const cursor = first.meta.nextCursor;
        if (!cursor) throw new Error('expected a bounded continuation for two released statements');
        const next = { ...list(f), query: { limit: 1, cursor } };
        const second = await medicationPage(f, next);
        expect(second.data).toHaveLength(1);
        expect(second.data[0]!.statementRef).not.toBe(first.data[0]!.statementRef);
        await expectM(f, current, statements(state), true);
        denied(f, await f.invoke({ ...next, actor: 'otherSubject' }), [400, 403, 404]);
        denied(
          f,
          await f.invoke({ ...next, query: { ...next.query, status: 'prescribed' } }),
          [400, 403, 404],
        );
        if (reason === 'withdraw') await changed(f, withdraw(current));
        else await f.change(reason);
        denied(
          f,
          await f.invoke(next),
          reason === 'subject-session-revoked' ? [401] : [400, 403, 404, 409],
        );
      },
    );
  });
}
