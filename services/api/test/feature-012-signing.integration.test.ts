import { randomUUID } from 'node:crypto';
import {
  checkFeature012WireSchema,
  Feature012SignResultSchema,
  type Feature012SignRequest,
  type Feature012SignResult,
} from '@shifaa/contracts/feature-012';
import { describe, expect, it } from 'vitest';

type Actor = 'originalPrescriber' | 'currentClinician' | 'patientWithoutRelease';
type Prescription = { ref: string; version: number; evidenceRevision: string };
type Fixture = {
  predecessor: Prescription;
  successors: [Prescription, Prescription];
  managedPatientRef: string;
};
type Command = {
  actor: Actor;
  method: 'GET' | 'POST';
  path: string;
  headers?: Record<string, string>;
  body?: object;
};
type RouteResult = {
  status: number;
  headers: Record<string, string>;
  body: unknown;
  bodySha256: string;
};
type SignedItem = { itemRef: string; signedRevisionRef: string };
type Readback = {
  predecessors: { ref: string; version: number; status: string; signedDigest: string }[];
  successors: { ref: string; supersedes: string | null; signedRevisionRef: string | null }[];
  signedItems: SignedItem[];
  statements: (SignedItem & {
    ref: string;
    prescriptionRef: string;
    source: string;
    status: string;
  })[];
  controls: { prescriptionRef: string; signedRevisionRef: string; version: number }[];
  releases: string[];
  signatures: string[];
  audit: string[];
  outbox: string[];
  receipts: string[];
  cancellations: string[];
};

// The later installed harness owns fixture creation, native sessions and separate
// SQL readback. Explicit opt-in requires a real runner and fails if it is absent.
async function fixtureCall<T>(operation: string, input: unknown): Promise<T> {
  const port = Number(process.env['F012_T037_FIXTURE_PORT']);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('T037 requires the admitted loopback fixture runner');
  const response = await fetch(`http://127.0.0.1:${port}/${operation}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`T037 fixture operation ${operation} failed (${response.status})`);
  }
  return (await response.json()) as T;
}

function prepare(
  scenario:
    | 'failed-check'
    | 'current-approval'
    | 'root-write-failure'
    | 'competing-replacements'
    | 'cancel-first'
    | 'wrong-prescriber'
    | 'unreadable-predecessor',
) {
  return fixtureCall<Fixture>('prepare', { scenario });
}

function sign(prescription: Prescription, actor: Actor = 'originalPrescriber'): Command {
  const body: Feature012SignRequest = {
    evidenceRevision: prescription.evidenceRevision,
    signatureConfirmation: true,
    simulationConfirmation: true,
  };
  return {
    actor,
    method: 'POST',
    path: `/v1/prescriptions/${prescription.ref}/sign`,
    headers: { 'if-match': `"${prescription.version}"`, 'idempotency-key': randomUUID() },
    body,
  };
}

function cancel(prescription: Prescription): Command {
  return {
    actor: 'originalPrescriber',
    method: 'POST',
    path: `/v1/prescriptions/${prescription.ref}/cancel`,
    headers: { 'if-match': `"${prescription.version}"`, 'idempotency-key': randomUUID() },
    body: { reason: 'Synthetic cancellation' },
  };
}

const invoke = (command: Command) => fixtureCall<RouteResult>('invoke', command);
const readback = (fixture: Fixture) => fixtureCall<Readback>('readback', fixture);

function requireSigned(result: RouteResult): Feature012SignResult {
  expect(result.status).toBe(200);
  expect(checkFeature012WireSchema(Feature012SignResultSchema, result.body)).toBe(true);
  return result.body as Feature012SignResult;
}

function deny(result: RouteResult, statuses: readonly number[]) {
  expect(statuses).toContain(result.status);
  expect(result.headers['content-type']).toContain('application/problem+json');
  expect(result.headers['cache-control']).toBe('private, no-store');
  expect(result.body).not.toHaveProperty('prescription');
  expect(result.body).not.toHaveProperty('signedRevisionRef');
}

function expectSingleSign(
  before: Readback,
  after: Readback,
  signed: Feature012SignResult,
  predecessor: Prescription,
) {
  const { prescription, signedRevisionRef } = signed;
  const addedItems = after.signedItems.filter(
    (item) => item.signedRevisionRef === signedRevisionRef,
  );
  expect(addedItems.length).toBeGreaterThan(0);
  expect(after.successors.filter((row) => row.signedRevisionRef !== null)).toEqual([
    { ref: prescription.prescriptionRef, signedRevisionRef, supersedes: predecessor.ref },
  ]);
  const prior = before.predecessors.find(({ ref }) => ref === predecessor.ref);
  expect(prior).toMatchObject({ status: 'signed', version: predecessor.version });
  const superseded = after.predecessors.find(({ ref }) => ref === predecessor.ref);
  expect(superseded).toEqual({ ...prior, status: 'superseded', version: predecessor.version + 1 });
  const statements = after.statements.filter((row) => row.signedRevisionRef === signedRevisionRef);
  expect(statements).toHaveLength(addedItems.length);
  expect(new Set(statements.map(({ ref }) => ref)).size).toBe(addedItems.length);
  expect(statements.map(({ itemRef }) => itemRef).sort()).toEqual(
    addedItems.map(({ itemRef }) => itemRef).sort(),
  );
  expect(
    statements.every(
      (row) =>
        row.prescriptionRef === prescription.prescriptionRef &&
        row.source === 'F012-sign' &&
        row.status === 'prescribed',
    ),
  ).toBe(true);
  expect(after.statements).toHaveLength(before.statements.length + addedItems.length);
  expect(after.controls.filter((row) => row.signedRevisionRef === signedRevisionRef)).toEqual([
    { prescriptionRef: prescription.prescriptionRef, signedRevisionRef, version: 1 },
  ]);
  expect(after.controls).toHaveLength(before.controls.length + 1);
  expect(after.releases).toEqual(before.releases);
  for (const kind of ['signatures', 'receipts'] as const) {
    expect(after[kind]).toHaveLength(before[kind].length + 1);
    expect(after[kind]).toEqual(expect.arrayContaining(before[kind]));
  }
  for (const kind of ['audit', 'outbox'] as const) {
    expect(after[kind].length).toBeGreaterThan(before[kind].length);
    expect(after[kind]).toEqual(expect.arrayContaining(before[kind]));
  }
}

describe.skipIf(process.env['F012_T037_INSTALLED'] !== '1')('installed F012 signing', () => {
  it.each([
    ['failed-check', [403, 409, 422, 503]],
    ['root-write-failure', [503]],
    ['wrong-prescriber', [403, 404]],
  ] as const)('rejects %s and preserves the complete effect set', async (scenario, statuses) => {
    const fixture = await prepare(scenario);
    const before = await readback(fixture);
    const actor = scenario === 'wrong-prescriber' ? 'currentClinician' : 'originalPrescriber';
    deny(await invoke(sign(fixture.successors[0], actor)), statuses);
    if (scenario === 'root-write-failure') {
      expect(await fixtureCall<boolean>('projection-root-fault-observed', fixture)).toBe(true);
    }
    expect(await readback(fixture)).toEqual(before);
  });

  it('supersedes only at a separate sign and replays without a second effect or release', async () => {
    const fixture = await prepare('current-approval');
    const before = await readback(fixture);
    expect(
      before.successors.every((row) => row.supersedes === null && row.signedRevisionRef === null),
    ).toBe(true);
    const command = sign(fixture.successors[0]);
    const first = await invoke(command);
    const signed = requireSigned(first);
    const committed = await readback(fixture);
    expectSingleSign(before, committed, signed, fixture.predecessor);
    const replay = await invoke(command);
    expect(replay.status).toBe(first.status);
    expect(replay.body).toEqual(first.body);
    expect(first.bodySha256).toMatch(/^[a-f0-9]{64}$/);
    expect(replay.bodySha256).toBe(first.bodySha256);
    expect(first.headers['etag']).toBeTruthy();
    expect(replay.headers['etag']).toBe(first.headers['etag']);
    expect(replay.headers['x-request-id']).toBe(first.headers['x-request-id']);
    expect(await readback(fixture)).toEqual(committed);

    const projection = await invoke({
      actor: 'patientWithoutRelease',
      method: 'GET',
      path: `/v1/prescriptions/${signed.prescription.prescriptionRef}`,
    });
    deny(projection, [403, 404]);
    const medications = await invoke({
      actor: 'patientWithoutRelease',
      method: 'GET',
      path: `/v1/patients/${fixture.managedPatientRef}/medications`,
    });
    expect(medications.status).toBe(200);
    const rendered = JSON.stringify(medications.body);
    for (const statement of committed.statements.filter(
      (row) => row.signedRevisionRef === signed.signedRevisionRef,
    )) {
      expect(rendered).not.toContain(statement.ref);
    }
  });

  it('commits one successor when separate database sessions attempt competing signs', async () => {
    const fixture = await prepare('competing-replacements');
    const before = await readback(fixture);
    const observed = await fixtureCall<{
      independentSessions: number;
      results: [RouteResult, RouteResult];
    }>('race', { commands: fixture.successors.map((candidate) => sign(candidate)) });
    expect(observed.independentSessions).toBe(2);
    expect(observed.results.map(({ status }) => status).sort()).toEqual([200, 409]);
    const signed = requireSigned(observed.results.find(({ status }) => status === 200)!);
    expectSingleSign(before, await readback(fixture), signed, fixture.predecessor);
  });

  it('keeps a cancellation that wins before a delayed sign and produces no signing effect', async () => {
    const fixture = await prepare('cancel-first');
    const target = fixture.successors[0];
    const beforeCancel = await readback(fixture);
    const cancelled = await invoke(cancel(target));
    expect(cancelled.status).toBe(200);
    const before = await readback(fixture);
    expect(before.cancellations).toHaveLength(beforeCancel.cancellations.length + 1);
    expect(before.predecessors).toEqual(beforeCancel.predecessors);
    expect(before.signatures).toEqual(beforeCancel.signatures);
    expect(before.statements).toEqual(beforeCancel.statements);
    expect(before.controls).toEqual(beforeCancel.controls);
    expect(before.successors.find(({ ref }) => ref === target.ref)?.signedRevisionRef).toBeNull();
    deny(await invoke(sign(target)), [403, 409]);
    expect(await readback(fixture)).toEqual(before);
  });

  it('withholds independently unreadable predecessor lineage from an authorized successor response', async () => {
    const fixture = await prepare('unreadable-predecessor');
    const successor = await invoke({
      actor: 'currentClinician',
      method: 'GET',
      path: `/v1/prescriptions/${fixture.successors[0].ref}`,
    });
    expect(successor.status).toBe(200);
    expect(JSON.stringify(successor.body)).not.toContain(fixture.predecessor.ref);
    deny(
      await invoke({
        actor: 'currentClinician',
        method: 'GET',
        path: `/v1/prescriptions/${fixture.predecessor.ref}`,
      }),
      [403, 404],
    );
  });
});
