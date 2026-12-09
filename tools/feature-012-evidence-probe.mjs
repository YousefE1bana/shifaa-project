// Installed T025 probe. Its only input is the disposable harness binding.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PostgresIdentityRepository } from '../services/api/src/adapters/postgres/identity-repository.ts';
import { PostgresIdentityContinuityService } from '../services/api/src/adapters/postgres/identity-continuity-service.ts';
import { postgresPrescribingEvidence } from '../services/api/src/adapters/postgres/feature-012-evidence.ts';
import { retainSourceCapture } from '../services/api/src/adapters/postgres/feature-012-source-fence.ts';
import { SupabaseAuthIssuer } from '../services/api/src/adapters/supabase-auth.ts';
import { verifyNativeAuthorityContext } from '../services/api/src/modules/feature-012/native-authority.ts';
import { Feature012DependencyChanged } from '../services/api/src/modules/feature-012/coordinator.ts';
import {
  capturePrescribingEvidence,
  prescribingSources,
  revalidatePrescribingEvidence,
} from '../services/api/src/modules/feature-012/evidence.ts';

assert.equal(import.meta.dirname, '/tmp/f012-core-api/tools');
assert.equal(process.env.F012_T025_CONTENT_WRITERS, '1');
const password = process.env.F012_CORE_API_PASSWORD;
assert.match(password, /^[a-f0-9]{64}$/);
const [fixture] = JSON.parse(readFileSync('/tmp/f012-admission-fixtures.json', 'utf8'));
const { instanceId, priorCapture } = JSON.parse(readFileSync(0, 'utf8'));
const issuer = 'http://auth:9999';
const auth = new SupabaseAuthIssuer({
  url: issuer,
  issuer,
  jwksUrl: issuer + '/.well-known/jwks.json',
  audience: 'authenticated',
  anonKey: 'unused-disposable-anon-key',
});
const subject = {
  deploymentId: process.env.F012_WRITER_DEPLOYMENT_ID,
  admissionEpoch: process.env.F012_WRITER_ADMISSION_EPOCH,
  patientId: 'f0110000-0000-4000-8000-000000000001',
  managedPatientId: 'f0110000-0000-4000-8100-000000000001',
};
const encounterId = 'f0110000-0000-4000-8400-000000000001';
const context = await verifyNativeAuthorityContext(
  auth,
  fixture.token,
  {
    ...subject,
    instanceId,
    personId: 'f0110000-0000-4000-8000-000000000002',
    facilityId: 'f0110000-0000-4000-8200-000000000001',
    caseId: encounterId,
    action: 'createPrescription',
    purpose: 'care',
  },
  'workforce_sensitive',
);
const repository = new PostgresIdentityRepository(
  `postgresql://shifaa_api:${password}@db:5432/postgres`,
);
const key = randomBytes(32);
const continuity = new PostgresIdentityContinuityService(repository, key, 'ci');
const reader = postgresPrescribingEvidence({ encounterId });
try {
  const result = await repository.withRawTransaction(() =>
    continuity.withNativeAuthorityTransaction(async (tx) => {
      await tx`SELECT
        set_config('transaction_timeout', '5000', true),
        set_config('statement_timeout', '4800', true),
        set_config('lock_timeout', '2000', true),
        set_config('shifaa.person_id', ${context.personId}, true),
        set_config('shifaa.principal', ${context.subjectId}, true),
        set_config('shifaa.session_id', ${context.sessionId}, true),
        set_config('shifaa.actor_role', 'CLN', true),
        set_config('shifaa.aal', ${String(context.aal)}, true),
        set_config('shifaa.purposes', ${context.purpose}, true),
        set_config('shifaa.facility_id', ${context.facilityId}, true),
        set_config('shifaa.case_id', ${context.caseId}, true),
        set_config('shifaa.action', ${context.action}, true)`;
      const admission = await retainSourceCapture(tx, subject);
      await continuity.retain(tx, context, 'workforce_sensitive');
      const retained = [];
      for (const source of prescribingSources(subject)) {
        retained.push({ source, generation: await admission.generation(source) });
      }
      const [observed] = await tx`SELECT session_user AS role, pg_backend_pid() AS pid,
        clock_timestamp()::text AS clock`;
      const revision = {
        items: [],
        substitutionAllowed: false,
        expiresAt: '2099-12-31T00:00:00.000000Z',
      };
      const captured = await capturePrescribingEvidence(
        tx,
        reader,
        subject,
        retained,
        revision,
        observed.clock,
      );
      const [later] = await tx`SELECT clock_timestamp()::text AS clock`;
      const revalidation = [tx, reader, subject, retained, revision, later.clock];
      await revalidatePrescribingEvidence(captured, ...revalidation);
      if (priorCapture) {
        await assert.rejects(
          revalidatePrescribingEvidence(priorCapture, ...revalidation),
          Feature012DependencyChanged,
        );
      }
      return {
        role: observed.role,
        pid: observed.pid,
        revalidated: true,
        priorRejected: Boolean(priorCapture),
        fingerprints: {
          sourceSetDigest: captured.sourceSetDigest,
          clinicalEvidenceDigest: captured.clinicalEvidenceDigest,
        },
        declarations: captured.declarations.map((declaration) => ({
          producer: declaration.source.producer,
          generation: declaration.generation,
          state: declaration.state,
          members: declaration.members.map((member) => member.id),
        })),
      };
    }),
  );
  console.log(JSON.stringify(result));
} finally {
  await repository.close();
  key.fill(0);
}
