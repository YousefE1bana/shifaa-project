import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { checkFeature012WireSchema, feature012Schemas } from '@shifaa/contracts/feature-012';
import { encodeFeature012Canonical, type PrescribingFixtureInput } from '@shifaa/core/feature-012';
import type { ContinuityAuthPort } from '@shifaa/auth';
import type { TransactionSql } from 'postgres';

import {
  postgresCancellationStore,
  resolveCancellationScope,
} from '../../adapters/postgres/feature-012-cancellation.js';
import {
  readCarePrescription,
  resolveCareReadFacility,
} from '../../adapters/postgres/feature-012-prescription-read.js';
import { postgresPrescribingStore } from '../../adapters/postgres/feature-012-prescriptions.js';
import { postgresPostSignProjectionMutation } from '../../adapters/postgres/feature-012-projections.js';
import {
  createPostgresFeature012Coordinator,
  postgresFeature012WorkforceRead,
} from '../../adapters/postgres/feature-012-receipts.js';
import {
  postgresSigningStore,
  resolveSigningScope,
} from '../../adapters/postgres/feature-012-signing.js';
import { retainSourceCapture } from '../../adapters/postgres/feature-012-source-fence.js';
import type { PostgresIdentityContinuityService } from '../../adapters/postgres/identity-continuity-service.js';
import type { PostgresIdentityRepository } from '../../adapters/postgres/identity-repository.js';
import { PostgresIdempotencyStore } from '../../adapters/postgres/idempotency-store.js';
import type { ApiConfig } from '../../config.js';
import { ApiPolicyError, deny } from '../identity-onboarding/errors.js';
import type {
  Feature012LifecycleAction,
  Feature012LifecycleRoutes,
  Feature012PrescribingAction,
  Feature012PrescribingRoutes,
} from '../../routes/feature-012.js';
import { verifyNativeAuthorityContext } from './native-authority.js';
import { createLocalFeature012PayloadProtection } from './protection.js';
import {
  createCancellationService,
  createPrescriptionService,
  type PrescribingScope,
} from './prescriptions.js';
import { createSigningService } from './signing.js';
import type { PrescribingEvidenceReader, PrescribingSource } from './evidence.js';

export type PrescribingFixtureEvidence = (
  scenarioRef: string | undefined,
) => PrescribingEvidenceReader<TransactionSql>;

function readApprovedFixtures() {
  const bytes = readFileSync(
    new URL(
      '../../../../../specs/012-prescription-safety-governed-overrides/readiness/engineering-fixtures.candidate.json',
      import.meta.url,
    ),
  );
  if (
    createHash('sha256').update(bytes).digest('hex') !==
    'cff3d02db260e5b4d187ba16cf9f52af0afe60ee8d3129b09a538297032be1ae'
  ) {
    throw new Error('F012 requires the approved synthetic fixture seal');
  }
  const { cases } = JSON.parse(bytes.toString('utf8')) as {
    cases: Omit<PrescribingFixtureInput, 'inputSha256'>[];
  };
  return new Map(
    cases.map(({ caseId, item }) => {
      const input = {
        caseId,
        item,
        inputSha256: createHash('sha256').update(encodeFeature012Canonical(item)).digest('hex'),
      };
      if (!checkFeature012WireSchema(feature012Schemas.FixtureInput, input)) {
        throw new Error('F012 synthetic fixture does not match the generated contract');
      }
      return [caseId, input];
    }),
  );
}

export function postgresPrescribingRoutes(input: {
  config: ApiConfig;
  auth: Pick<ContinuityAuthPort, 'verifyAccessToken'>;
  repository: PostgresIdentityRepository;
  continuity: PostgresIdentityContinuityService;
  fixtureEvidence?: PrescribingFixtureEvidence;
}): Feature012PrescribingRoutes & { lifecycle: Feature012LifecycleRoutes } {
  const { config, auth, repository, continuity, fixtureEvidence } = input;
  const admission = config.f012WriterAdmission;
  const profile = config.f012Us1Synthetic;
  if (
    !profile ||
    !admission ||
    config.environment === 'production' ||
    (fixtureEvidence && config.environment !== 'test') ||
    !config.syntheticModeExplicitlyEnabled ||
    config.repositoryAdapter !== 'postgres' ||
    config.authAdapter !== 'supabase' ||
    !config.identityContinuityEnabled
  ) {
    throw new Error('F012 prescribing requires the admitted synthetic profile');
  }

  const protection = createLocalFeature012PayloadProtection('synthetic-us1-v1', profile.payloadKey);
  const coordinator = createPostgresFeature012Coordinator<PrescribingSource>({
    repository,
    continuity,
    protection,
    role: 'CLN',
    idempotency: new PostgresIdempotencyStore(repository, config.identityEncryptionKey),
  });
  const store = postgresPrescribingStore(protection);
  const service = createPrescriptionService({
    coordinator,
    store: fixtureEvidence
      ? { ...store, evidence: (_scope, scenarioRef) => fixtureEvidence(scenarioRef) }
      : store,
    approvedFixtures: readApprovedFixtures(),
  });
  const { signPrescription } = createSigningService({
    coordinator,
    store: postgresSigningStore(protection),
  });
  const cancelPrescription = createCancellationService({
    coordinator,
    store: postgresCancellationStore(protection),
  });
  const readCare = postgresFeature012WorkforceRead(repository, continuity, 'CLN');
  const instanceId = profile.instanceId;
  const deployment = admission;

  async function resolveWith<T extends { facilityId: string }>(
    token: string,
    action: Feature012PrescribingAction | Feature012LifecycleAction,
    resourceId: string,
    resolve: (tx: TransactionSql) => Promise<T | undefined>,
  ) {
    const claims = await auth.verifyAccessToken(token);
    if (!claims) throw new ApiPolicyError('authentication-required', 401, 'Sign in to continue.');
    if (claims.aal !== 2) {
      throw new ApiPolicyError('mfa-required', 403, 'Complete the required verification.');
    }
    const basis = await repository.transaction(() =>
      repository.withExistingRawTransaction(async (tx) => {
        await retainSourceCapture(tx, deployment);
        const [actor] = await tx<{ personId: string | null }[]>`
          SELECT platform.resolve_person_id(${claims.subjectId}::uuid) AS "personId"
        `;
        if (!actor?.personId) deny();
        await tx`SELECT set_config('shifaa.person_id', ${actor.personId}, true),
          set_config('shifaa.principal', ${claims.subjectId}, true),
          set_config('shifaa.session_id', ${claims.sessionId}, true),
          set_config('shifaa.actor_role', 'CLN', true), set_config('shifaa.aal', '2', true),
          set_config('shifaa.purposes', 'care', true), set_config('shifaa.case_id', ${resourceId}, true),
          set_config('shifaa.action', ${action}, true)`;
        const scope = await resolve(tx);
        if (!scope) deny();
        return { ...scope, personId: actor.personId };
      }),
    );
    const { personId, facilityId, ...scope } = basis;
    // Use the claims already verified for this exact token. The coordinator
    // independently retains the provider session on its mutation connection.
    const context = await verifyNativeAuthorityContext(
      { verifyAccessToken: async () => claims },
      token,
      {
        ...deployment,
        instanceId,
        personId,
        facilityId,
        purpose: 'care',
        action,
        caseId: resourceId,
      },
      'workforce_sensitive',
    );
    return { ...scope, context };
  }

  // T057's forward SQL and authoritative native verification are not yet
  // admitted. Even the isolated synthetic profile must not enable a stub.
  const postSignProjection = postgresPostSignProjectionMutation({
    repository,
    continuity,
    protection,
    idempotencyKey: config.identityEncryptionKey,
    admission: null,
  });
  return {
    service,
    ...(postSignProjection && { postSignProjection }),
    resolveScope(token, action, resourceId) {
      return resolveWith(token, action, resourceId, async (tx) => {
        const [scope] = await tx<(Omit<PrescribingScope, 'context'> & { facilityId: string })[]>`
          SELECT * FROM clinical.f012_resolve_prescribing_scope_v1(
            ${deployment.deploymentId}::uuid, ${deployment.admissionEpoch}::uuid
          )
        `;
        return scope;
      });
    },
    lifecycle: {
      resolveScope(token, action, resourceId) {
        const resolve =
          action === 'signPrescription' ? resolveSigningScope : resolveCancellationScope;
        return resolveWith(token, action, resourceId, (tx) => resolve(tx, deployment));
      },
      async resolveReadContext(token, resourceId) {
        const { context } = await resolveWith(token, 'getPrescription', resourceId, async (tx) => {
          const facilityId = await resolveCareReadFacility(tx, deployment);
          return facilityId ? { facilityId } : undefined;
        });
        return context;
      },
      getPrescription(context) {
        return readCare(context, (tx) => readCarePrescription(tx, context, protection));
      },
      signPrescription,
      cancelPrescription,
    },
  };
}
