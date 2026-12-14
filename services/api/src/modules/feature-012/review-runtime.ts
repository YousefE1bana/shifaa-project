import type { ContinuityAuthPort } from '@shifaa/auth';

import { resolveReviewIssueScope } from '../../adapters/postgres/feature-012-review-issue.js';
import { createPostgresReviewService } from '../../adapters/postgres/feature-012-review-store.js';
import { retainSourceCapture } from '../../adapters/postgres/feature-012-source-fence.js';
import type { PostgresIdentityContinuityService } from '../../adapters/postgres/identity-continuity-service.js';
import type { PostgresIdentityRepository } from '../../adapters/postgres/identity-repository.js';
import type { ApiConfig } from '../../config.js';
import type { Feature012ReviewAction, Feature012ReviewRoutes } from '../../routes/feature-012.js';
import { ApiPolicyError, deny } from '../identity-onboarding/errors.js';
import { verifyNativeAuthorityContext } from './native-authority.js';
import { createLocalFeature012PayloadProtection } from './protection.js';

// The prescriber branches resolve the persisted issue and its current care
// scope. The reviewer branches bind the caller's single active facility
// membership; the isolated roster remains the only review authority and S4
// independently denies a designation that does not match that facility.
const prescriberActions = new Set<Feature012ReviewAction>([
  'acknowledgeWarning',
  'requestContraindicatedOverride',
]);

type ResolvedBasis = Readonly<{ personId: string; facilityId: string }>;

type ReviewClaims = Readonly<{ subjectId: string; aal: number }>;

// Every review operation is workforce-sensitive, so an expired session, an
// unverified second factor or a token without claims fails closed before any
// retained read, roster lookup or mutation.
export function requireVerifiedClaims<Claims extends ReviewClaims>(
  claims: Claims | null | undefined,
): Claims {
  if (!claims) throw new ApiPolicyError('authentication-required', 401, 'Sign in to continue.');
  if (claims.aal !== 2) {
    throw new ApiPolicyError('mfa-required', 403, 'Complete the required verification.');
  }
  return claims;
}

// The contracted reviewer binding is the actor's exactly-one active facility
// membership. Zero or several memberships are ambiguous, so they fail closed
// until an explicit selector is contracted.
export function singleActiveFacility(facilities: readonly string[]): string {
  if (facilities.length !== 1) deny();
  return facilities[0]!;
}

export function postgresReviewRoutes(input: {
  config: ApiConfig;
  auth: Pick<ContinuityAuthPort, 'verifyAccessToken'>;
  repository: PostgresIdentityRepository;
  continuity: PostgresIdentityContinuityService;
}): Feature012ReviewRoutes {
  const { config, auth, repository, continuity } = input;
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

  const protection = createLocalFeature012PayloadProtection('synthetic-us2-v1', profile.payloadKey);
  const service = createPostgresReviewService({
    repository,
    continuity,
    idempotencyKey: Buffer.from(config.identityEncryptionKey),
    protection,
  });

  return {
    service,
    async resolveNative(token, action, resourceId) {
      const claims = requireVerifiedClaims(await auth.verifyAccessToken(token));
      const reviewer = !prescriberActions.has(action);
      // Discovery carries no case; every other branch binds the exact resource.
      const caseId = resourceId;
      const basis: ResolvedBasis = await repository.transaction(() =>
        repository.withExistingRawTransaction(async (tx) => {
          await retainSourceCapture(tx, admission);
          const [actor] = await tx<{ personId: string | null }[]>`
            SELECT platform.resolve_person_id(${claims.subjectId}::uuid) AS "personId"
          `;
          if (!actor?.personId) deny();
          await tx`SELECT set_config('shifaa.person_id', ${actor.personId}, true),
            set_config('shifaa.principal', ${claims.subjectId}, true),
            set_config('shifaa.actor_role', ${reviewer ? 'PHA' : 'CLN'}, true),
            set_config('shifaa.aal', '2', true), set_config('shifaa.purposes', 'care', true),
            set_config('shifaa.case_id', ${caseId ?? ''}, true),
            set_config('shifaa.action', ${action}, true)`;
          if (!reviewer) {
            const scope = await resolveReviewIssueScope(tx, admission);
            if (!scope) deny();
            return { personId: actor.personId, facilityId: scope.facilityId };
          }
          // An explicit originating-facility designation is required. More
          // than one active membership is ambiguous and fails closed until an
          // explicit selector is contracted.
          const facilities = await tx<{ facilityId: string }[]>`
            SELECT DISTINCT facility_id AS "facilityId"
            FROM identity.facility_memberships
            WHERE person_id = ${actor.personId}::uuid
              AND membership_status = 'active'
              AND valid_from <= clock_timestamp()
              AND (valid_until IS NULL OR valid_until > clock_timestamp())
          `;
          return {
            personId: actor.personId,
            facilityId: singleActiveFacility(facilities.map(({ facilityId }) => facilityId)),
          };
        }),
      );
      // Use the claims already verified for this exact token. The coordinator
      // independently retains the provider session on its mutation connection.
      return verifyNativeAuthorityContext(
        { verifyAccessToken: async () => claims },
        token,
        {
          ...admission,
          instanceId: profile.instanceId,
          personId: basis.personId,
          facilityId: basis.facilityId,
          purpose: 'care',
          action,
          caseId,
        },
        'workforce_sensitive',
      );
    },
  };
}
