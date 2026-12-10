import { performance } from 'node:perf_hooks';

const stages = {
  environment_preparation: 'NATIVE_ENVIRONMENT_REJECTED',
  dependency_installation: 'NATIVE_DEPENDENCY_INSTALL_FAILED',
  registry_image_availability: 'NATIVE_REGISTRY_IMAGE_NOT_OBSERVED',
  port_availability: 'NATIVE_PORT_CHECK_FAILED',
  native_service_startup: 'NATIVE_SERVICE_START_NOT_OBSERVED',
  database_migration: 'NATIVE_MIGRATION_FAILED',
  auth_readiness: 'NATIVE_AUTH_READINESS_FAILED',
  api_readiness: 'NATIVE_API_READINESS_FAILED',
  case_execution: 'NATIVE_CASE_EXECUTION_FAILED',
  evidence_validation: 'NATIVE_EVIDENCE_REJECTED',
  resource_preservation: 'NATIVE_OWNERSHIP_REJECTED',
  teardown: 'NATIVE_TEARDOWN_FAILED',
};

export function nativeCiReceipt(binding, { emit, now = () => performance.now() }) {
  const observed = new Set();
  function row(stage, outcome, reasonCode, fields = {}) {
    observed.add(stage);
    emit({
      profile: 'f012-native-ci-stage',
      ...binding,
      stage,
      outcome,
      reasonCode,
      durationMs: fields.durationMs ?? null,
      exitCode: fields.exitCode ?? null,
      counts: fields.counts ?? null,
      preservation: fields.preservation ?? 'NOT_OBSERVED',
      diagnosticLocator: 'github-actions-job',
    });
  }
  return {
    async observe(stage, operation, { counts, preservation, exitCode } = {}) {
      if (!Object.hasOwn(stages, stage)) throw new TypeError('Unknown native verification stage');
      const started = now();
      try {
        const result = await operation();
        const reportedExit = exitCode ? exitCode(result) : 0;
        row(
          stage,
          reportedExit === 0 ? 'PASS' : 'FAIL',
          reportedExit === 0 ? 'STAGE_PASSED' : stages[stage],
          {
            durationMs: Math.round(now() - started),
            exitCode: reportedExit,
            counts: counts?.(result),
            preservation,
          },
        );
        return result;
      } catch (error) {
        row(stage, 'FAIL', stages[stage], {
          durationMs: Math.round(now() - started),
          exitCode: typeof error?.status === 'number' ? error.status : null,
          preservation: stage === 'resource_preservation' ? 'OWNERSHIP_NOT_VERIFIED' : undefined,
        });
        throw error;
      }
    },
    finish() {
      for (const stage of Object.keys(stages)) {
        if (!observed.has(stage)) row(stage, 'UNOBSERVED', 'NO_STAGE_OBSERVATION');
      }
    },
  };
}
