import { provisionAdmission, provisionGovernance } from './provision-feature-011-evidence.mjs';

function retainF011Writer(session, admission) {
  if (
    typeof session?.pool?.begin !== 'function' ||
    typeof session.authorize !== 'function' ||
    !admission?.deploymentId ||
    !admission.admissionEpoch
  )
    throw new TypeError('The admitted F011 offline writer requires an authorized session.');
  return {
    ...session,
    authorize: session.authorize.bind(session),
    pool: {
      begin(work) {
        return session.pool.begin(async (tx) => {
          await tx`
            SELECT platform.f012_retain_f011_offline_writer_v1(
              ${admission.deploymentId}::uuid, ${admission.admissionEpoch}::uuid
            )
          `;
          return work(tx);
        });
      },
    },
  };
}

export function provisionAdmittedF011Governance(
  { config, source, session, admission },
  profile,
  value,
  expectedVersion,
) {
  return provisionGovernance(
    config,
    source,
    retainF011Writer(session, admission),
    profile,
    value,
    expectedVersion,
  );
}

export function provisionAdmittedF011ContentBinding({ config, source, session, admission }, value) {
  return provisionAdmission(config, source, retainF011Writer(session, admission), value);
}
