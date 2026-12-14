import { latestQualifyingFactorAt, type ContinuityAuthPort } from '@shifaa/auth';
import { createPostgresReviewService } from '../../adapters/postgres/feature-012-review-store.js';
import { resolveReviewIssueScope } from '../../adapters/postgres/feature-012-review-issue.js';
import { retainSourceCapture } from '../../adapters/postgres/feature-012-source-fence.js';
import type { PostgresIdentityContinuityService } from '../../adapters/postgres/identity-continuity-service.js';
import type { PostgresIdentityRepository } from '../../adapters/postgres/identity-repository.js';
import type { ApiConfig } from '../../config.js';
import type { Feature012ReviewRoutes } from '../../routes/feature-012.js';
import { ApiPolicyError, deny } from '../identity-onboarding/errors.js';
import { verifyNativeAuthorityContext } from './native-authority.js';
import { createLocalFeature012PayloadProtection } from './protection.js';

export function postgresReviewRoutes({
  config,
  auth,
  repository,
  continuity,
}: {
  config: ApiConfig;
  auth: Pick<ContinuityAuthPort, 'verifyAccessToken'>;
  repository: PostgresIdentityRepository;
  continuity: PostgresIdentityContinuityService;
}): Feature012ReviewRoutes {
  const admission = config.f012WriterAdmission;
  const profile = config.f012Us1Synthetic;
  if (
    !profile ||
    !admission ||
    config.environment === 'production' ||
    !config.syntheticModeExplicitlyEnabled ||
    config.repositoryAdapter !== 'postgres' ||
    config.authAdapter !== 'supabase' ||
    !config.identityContinuityEnabled
  ) {
    throw new Error('F012 review requires the admitted synthetic profile');
  }

  return {
    service: createPostgresReviewService({
      repository,
      continuity,
      idempotencyKey: Buffer.from(config.identityEncryptionKey),
      protection: createLocalFeature012PayloadProtection('synthetic-us1-v1', profile.payloadKey),
    }),
    async resolveContext(token, action, caseId) {
      const claims = await auth.verifyAccessToken(token);
      if (!claims) throw new ApiPolicyError('authentication-required', 401, 'Sign in to continue.');
      if (claims.aal !== 2) {
        throw new ApiPolicyError('mfa-required', 403, 'Complete the required verification.');
      }
      const prescriber =
        action === 'acknowledgeWarning' || action === 'requestContraindicatedOverride';

      // Resolve only routing metadata. T034/T035 retain and recheck native,
      // case and source authority in the actual read or effect transaction.
      const { personId, facilityId } = await repository.transaction(() =>
        repository.withExistingRawTransaction(async (tx) => {
          await retainSourceCapture(tx, admission);
          const [actor] = await tx<{ personId: string | null }[]>`
            SELECT platform.resolve_person_id(${claims.subjectId}::uuid) AS "personId"
          `;
          if (!actor?.personId) deny();
          await tx`SELECT set_config('shifaa.person_id', ${actor.personId}, true),
            set_config('shifaa.principal', ${claims.subjectId}, true),
            set_config('shifaa.session_id', ${claims.sessionId}, true),
            set_config('shifaa.actor_role', ${prescriber ? 'CLN' : 'PHA'}, true),
            set_config('shifaa.aal', '2', true), set_config('shifaa.purposes', 'care', true),
            set_config('shifaa.case_id', ${caseId ?? ''}, true),
            set_config('shifaa.action', ${action}, true)`;

          if (prescriber) {
            const scope = await resolveReviewIssueScope(tx, admission);
            if (!scope) deny();
            return { personId: actor.personId, facilityId: scope.facilityId };
          }

          const [scope] = await tx<{ status: string; facility_id: string | null }[]>`
            SELECT * FROM clinical.f012_resolve_review_route_facility_v1(
              ${admission.deploymentId}::uuid, ${admission.admissionEpoch}::uuid,
              ${profile.instanceId}::uuid, ${claims.sessionId}::uuid, ${claims.expiresAt}::bigint,
              ${latestQualifyingFactorAt(claims.amr) ?? null}::bigint
            )
          `;
          if (scope?.status === 'unavailable') {
            throw new ApiPolicyError(
              'vendor-unavailable',
              503,
              'Current review authority is unavailable.',
            );
          }
          if (scope?.status !== 'valid' || !scope.facility_id) deny();
          return { personId: actor.personId, facilityId: scope.facility_id };
        }),
      );

      return verifyNativeAuthorityContext(
        { verifyAccessToken: async () => claims },
        token,
        {
          ...admission,
          instanceId: profile.instanceId,
          personId,
          facilityId,
          purpose: 'care',
          action,
          caseId,
        },
        'workforce_sensitive',
      );
    },
  };
}
