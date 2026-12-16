import { randomUUID } from 'node:crypto';
import type { Feature012SignRequest } from '@shifaa/contracts/feature-012';
import { expect, it, vi } from 'vitest';

import { ApiPolicyError } from '../identity-onboarding/errors.js';
import type { Feature012Mutation } from './coordinator.js';
import type { PrescribingSource } from './evidence.js';
import { verifyNativeAuthorityContext } from './native-authority.js';
import type { PrescribingRequest } from './prescriptions.js';
import { createSigningService, type SigningStore } from './signing.js';

const now = '2026-12-15T10:00:00.000Z';
const instant = Math.trunc(Date.parse(now) / 1000);
const body: Feature012SignRequest = {
  evidenceRevision: 'a'.repeat(64),
  signatureConfirmation: true,
  simulationConfirmation: true,
};

async function request(): Promise<PrescribingRequest> {
  const resourceId = randomUUID();
  const context = await verifyNativeAuthorityContext(
    {
      verifyAccessToken: async () => ({
        subjectId: randomUUID(),
        sessionId: randomUUID(),
        expiresAt: instant + 300,
        aal: 2,
        amr: [{ method: 'totp', timestamp: instant }],
      }),
    },
    'synthetic-unit-test',
    {
      action: 'signPrescription',
      purpose: 'care',
      caseId: resourceId,
      facilityId: randomUUID(),
      deploymentId: randomUUID(),
      admissionEpoch: randomUUID(),
      instanceId: randomUUID(),
      personId: randomUUID(),
    },
    'workforce_sensitive',
  );
  return {
    context,
    resourceId,
    key: randomUUID(),
    requestId: randomUUID(),
    patientId: randomUUID(),
    managedPatientId: randomUUID(),
    encounterId: randomUUID(),
    language: 'en-EG',
  };
}

type Target = { id: string; revisionId: string; version: number };
type Mutation = Feature012Mutation<undefined, PrescribingSource>;

function service(execute: (mutation: Mutation) => Promise<never>) {
  const store = {
    lockTarget: vi.fn(async (_tx, input) => ({
      id: input.resourceId,
      revisionId: randomUUID(),
      version: 1,
    })),
    inspectEffect: vi.fn(async () => {
      throw new ApiPolicyError('vendor-unavailable', 503, 'No authoritative current source proof.');
    }),
    inspectSigned: vi.fn(async () => {
      throw new ApiPolicyError('permission-denied', 403, 'Current care authority is required.');
    }),
    apply: vi.fn(),
  } satisfies SigningStore<undefined, Target>;
  const run = vi.fn(execute);
  return {
    store,
    run,
    ...createSigningService({ store, coordinator: { execute: run } }),
  };
}

it.each([
  ['invalid version', body, '1', 400],
  [
    'release intent before T058',
    {
      ...body,
      patientProjectionReleaseIntent: {
        policyVersion: 'F012-VP-2/0.2.0',
        audience: 'subject',
        projections: ['M'],
        confirmation: true,
      },
    } satisfies Feature012SignRequest,
    '"1"',
    422,
  ],
] as const)('rejects %s before a signing transaction', async (_name, input, ifMatch, status) => {
  const signing = service(async () => {
    throw new Error('Unexpected transaction');
  });
  await expect(signing.signPrescription(await request(), input, ifMatch)).rejects.toMatchObject({
    status,
  });
  expect(signing.run).not.toHaveBeenCalled();
});

it('stops signing on unavailable current proof after retaining the bound source scopes', async () => {
  const input = await request();
  const retained: PrescribingSource[] = [];
  const signing = service(async (mutation) => {
    await mutation.retainCapturedSources?.(undefined, async (source) => {
      retained.push(source);
      return 4n;
    });
    await mutation.retainAggregates(undefined, undefined);
    await mutation.requireCurrent(undefined, 'effect', now, undefined);
    throw new Error('Unavailable evidence should prevent the effect');
  });
  await expect(signing.signPrescription(input, body, '"1"')).rejects.toMatchObject({ status: 503 });
  expect(retained).toEqual([
    { producer: 'f011_allergy', scope: input.managedPatientId },
    { producer: 'f011_content_status', scope: 'deployment' },
    { producer: 'f012_prescribed_statements', scope: input.patientId },
  ]);
  expect(signing.store.apply).not.toHaveBeenCalled();
});

it('rechecks current care authority before allowing an original-key replay', async () => {
  const input = await request();
  const target = { targetId: input.resourceId };
  const signing = service(async (mutation) => {
    await mutation.retainAggregates(undefined, target);
    await mutation.requireCurrent(undefined, 'replay', now, target);
    throw new Error('Denied signing replay must not disclose a receipt');
  });
  await expect(signing.signPrescription(input, body, '"1"')).rejects.toMatchObject({ status: 403 });
  expect(signing.store.inspectSigned).toHaveBeenCalledWith(
    undefined,
    input,
    { version: 1, evidenceRevision: body.evidenceRevision },
    'replay',
  );
  expect(signing.store.inspectEffect).not.toHaveBeenCalled();
  expect(signing.store.apply).not.toHaveBeenCalled();
});
