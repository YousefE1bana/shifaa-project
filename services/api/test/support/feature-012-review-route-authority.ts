import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Sql, TransactionSql } from 'postgres';
import { retainSourceCapture } from '../../src/adapters/postgres/feature-012-source-fence.js';
import type { ServerVerifiedNativeContext } from '../../src/modules/feature-012/native-authority.js';

export async function verifyReviewRouteFacilityAuthority(
  api: Sql,
  owner: Sql,
  context: ServerVerifiedNativeContext,
) {
  async function lookup(sessionId: string) {
    return api.begin(async (tx) => {
      await retainSourceCapture(tx, context);
      await tx`SELECT set_config('shifaa.person_id', ${context.personId}, true),
        set_config('shifaa.principal', ${context.subjectId}, true),
        set_config('shifaa.session_id', ${sessionId}, true),
        set_config('shifaa.actor_role', 'PHA', true),
        set_config('shifaa.aal', '2', true), set_config('shifaa.purposes', 'care', true),
        set_config('shifaa.case_id', '', true),
        set_config('shifaa.action', 'getOverrideReviewCases', true)`;
      const [result] = await tx<{ status: string; facility_id: string | null }[]>`
        SELECT * FROM clinical.f012_resolve_review_route_facility_v1(
          ${context.deploymentId}::uuid, ${context.admissionEpoch}::uuid,
          ${context.instanceId}::uuid, ${sessionId}::uuid, ${context.expiresAt}::bigint,
          ${context.totpAt}::bigint)
      `;
      return result;
    });
  }

  assert.deepEqual(await lookup(context.sessionId), {
    status: 'valid',
    facility_id: context.facilityId,
  });
  assert.deepEqual(await lookup(randomUUID()), { status: 'invalid', facility_id: null });
  const [privileges] = await owner<{ allowed: boolean; unrelated: boolean }[]>`
    SELECT has_function_privilege('shifaa_api', endpoint, 'EXECUTE') AS allowed,
      EXISTS (SELECT FROM pg_roles r WHERE r.rolname IN ('anon','authenticated','service_role','shifaa_worker')
        AND has_function_privilege(r.oid, endpoint, 'EXECUTE')) AS unrelated
    FROM (VALUES ('clinical.f012_resolve_review_route_facility_v1(uuid,uuid,uuid,uuid,bigint,bigint)'::regprocedure))
      AS scope(endpoint)
  `;
  assert.deepEqual(privileges, { allowed: true, unrelated: false });
  await assert.rejects(
    api.begin(
      (tx: TransactionSql) =>
        tx`SELECT facility_id FROM clinical.f012_reviewer_designations LIMIT 1`,
    ),
    { code: '42501' },
  );
  return [
    'native-current-reviewer-resolves-only-the-originating-facility',
    'unbound-native-session-receives-no-facility',
    'review-routing-function-execution-is-api-only',
    'online-role-cannot-read-the-roster-directly',
  ];
}
