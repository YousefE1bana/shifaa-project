export type RuntimeEnvironment = 'development' | 'test' | 'production';

export interface ApiConfig {
  environment: RuntimeEnvironment;
  host: string;
  port: number;
  corsOrigins: string[];
  databaseUrl: string;
  identityOnboardingEnabled: boolean;
  facilityOnboardingEnabled: boolean;
  familyCareEnabled: boolean;
  privacyDsrNotificationsEnabled: boolean;
  discoverySosEnabled: boolean;
  identityContinuityEnabled: boolean;
  clinicSchedulingNotificationsEnabled: boolean;
  feature011Enabled: boolean;
  feature011IsolatedTest: boolean;
  feature011KillSwitch: boolean;
  discoveryRadiusM: number;
  sosMatchRadiusM: number;
  capacitySourceCode: string;
  discoverySosPublicAppUrl: string;
  syntheticMode: boolean;
  syntheticModeExplicitlyEnabled: boolean;
  syntheticProofingEnabled: boolean;
  authAdapter: 'local' | 'supabase';
  repositoryAdapter: 'memory' | 'postgres';
  proofingAdapter: 'local' | 'valify';
  uploadAdapter: 'local' | 'supabase';
  identityEncryptionKey: Uint8Array;
  identityBlindIndexKey: Uint8Array;
  preauthHmacKey: Uint8Array;
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  supabaseServiceRoleKey?: string;
  supabaseJwksUrl?: string;
  supabaseJwtIssuer?: string;
  supabaseJwtAudience: string;
  auditExportServiceCredential?: string;
  healthProbeServiceCredential?: string;
  f012Us1Synthetic?: {
    instanceId: string;
    payloadKey: Uint8Array;
    totpFactors: ReadonlyMap<string, string>;
  };
  f012WriterAdmission?: { deploymentId: string; admissionEpoch: string };
}

export class ConfigurationError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'ConfigurationError';
  }
}

function f012WriterAdmission(env: NodeJS.ProcessEnv) {
  const deploymentId = env['F012_WRITER_DEPLOYMENT_ID'];
  const admissionEpoch = env['F012_WRITER_ADMISSION_EPOCH'];
  if (!deploymentId && !admissionEpoch) return {};
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!deploymentId || !admissionEpoch || !uuid.test(deploymentId) || !uuid.test(admissionEpoch))
    throw new ConfigurationError(
      'F012_WRITER_DEPLOYMENT_ID and F012_WRITER_ADMISSION_EPOCH must be set together as UUIDs.',
    );
  return { f012WriterAdmission: { deploymentId, admissionEpoch } };
}

function readBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new ConfigurationError(`Expected boolean environment value, received ${value}.`);
}

function readKey(name: string, value: string | undefined): Uint8Array {
  if (!value) throw new ConfigurationError(`${name} is required.`);
  const decoded = Buffer.from(value, 'base64');
  if (decoded.byteLength !== 32) throw new ConfigurationError(`${name} must decode to 32 bytes.`);
  return decoded;
}

const SYNTHETIC_TEST_KEY_CONSTANTS: readonly (readonly [string, Buffer])[] = [
  ['zero-filled', Buffer.alloc(32)],
  ['0x01-filled', Buffer.alloc(32, 1)],
  ['0x02-filled', Buffer.alloc(32, 2)],
];

function rejectSyntheticProductionKey(name: string, value: string): void {
  const decoded = Buffer.from(value, 'base64');
  for (const [label, constant] of SYNTHETIC_TEST_KEY_CONSTANTS) {
    if (decoded.equals(constant)) {
      throw new ConfigurationError(
        `Production startup denied: ${name} matches the documented ${label} seeded-synthetic test key.`,
      );
    }
  }
}

function assertDistinctKeys(keys: ReadonlyArray<readonly [string, Uint8Array]>): void {
  for (let left = 0; left < keys.length; left++) {
    for (let right = left + 1; right < keys.length; right++) {
      if (Buffer.from(keys[left]![1]).equals(Buffer.from(keys[right]![1]))) {
        throw new ConfigurationError(
          `${keys[left]![0]} and ${keys[right]![0]} must be distinct key material.`,
        );
      }
    }
  }
}

function readBoundedInteger(
  name: string,
  value: string | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const parsed = Number(value ?? fallback);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new ConfigurationError(`${name} must be an integer from ${minimum} to ${maximum}.`);
  }
  return parsed;
}

function f012Us1Synthetic(
  env: NodeJS.ProcessEnv,
  environment: RuntimeEnvironment,
  existingKeys: ReadonlyArray<readonly [string, Uint8Array]>,
) {
  const factorBindings = env['F012_US1_TOTP_FACTOR_BINDINGS'];
  if (!readBoolean(env['F012_US1_SYNTHETIC_ENABLED'], false)) {
    if (factorBindings !== undefined) {
      throw new ConfigurationError('Native TOTP bindings require the F012 synthetic profile.');
    }
    return {};
  }
  const instanceId = env['F012_US1_AUTH_INSTANCE_ID'];
  if (
    environment === 'production' ||
    env['SHIFAA_SYNTHETIC_MODE'] !== 'true' ||
    env['AUTH_ADAPTER'] !== 'supabase' ||
    env['REPOSITORY_ADAPTER'] !== 'postgres' ||
    !readBoolean(env['IDENTITY_CONTINUITY_ENABLED'], true) ||
    !f012WriterAdmission(env).f012WriterAdmission ||
    !instanceId ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(instanceId)
  ) {
    throw new ConfigurationError(
      'F012 US1 requires the admitted synthetic native authority profile.',
    );
  }
  const keyName = 'F012_US1_PAYLOAD_KEY';
  const payloadKey = readKey(keyName, env[keyName]);
  assertDistinctKeys([...existingKeys, [keyName, payloadKey]]);
  const totpFactors = new Map<string, string>();
  if (factorBindings !== undefined) {
    const pair =
      /^([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}):([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/;
    const bindings = factorBindings.split(',');
    if (bindings.length > 32) {
      throw new ConfigurationError('Too many F012 native TOTP bindings.');
    }
    for (const binding of bindings) {
      const parsed = pair.exec(binding);
      const subject = parsed?.[1];
      const factor = parsed?.[2];
      if (!subject || !factor || totpFactors.has(subject)) {
        throw new ConfigurationError('Invalid or duplicate F012 native TOTP binding.');
      }
      totpFactors.set(subject, factor);
    }
  }
  return { f012Us1Synthetic: { instanceId, payloadKey, totpFactors } };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const environment = (env['NODE_ENV'] ?? 'development') as RuntimeEnvironment;
  if (!['development', 'test', 'production'].includes(environment)) {
    throw new ConfigurationError(`Unsupported NODE_ENV ${environment}.`);
  }

  const syntheticMode = readBoolean(env['SHIFAA_SYNTHETIC_MODE'], environment !== 'production');
  const syntheticModeExplicitlyEnabled = env['SHIFAA_SYNTHETIC_MODE'] === 'true';
  const feature011Enabled = readBoolean(env['FEATURE_011_ENABLED'], false);
  const feature011IsolatedTest = readBoolean(env['FEATURE_011_ISOLATED_TEST'], false);
  const feature011KillSwitch = readBoolean(env['FEATURE_011_KILL_SWITCH'], true);
  if (
    feature011Enabled &&
    (environment !== 'test' ||
      !syntheticMode ||
      !syntheticModeExplicitlyEnabled ||
      !feature011IsolatedTest ||
      !['127.0.0.1', '::1', 'localhost'].includes(env['HOST'] ?? '127.0.0.1'))
  ) {
    throw new ConfigurationError(
      'Feature 011 exposure requires an explicitly isolated, loopback synthetic test runtime.',
    );
  }
  const syntheticProofingEnabled = readBoolean(
    env['SYNTHETIC_PROOFING_ENABLED'],
    environment !== 'production',
  );
  const authAdapter = (env['AUTH_ADAPTER'] ??
    (environment === 'test' ? 'local' : 'supabase')) as ApiConfig['authAdapter'];
  const repositoryAdapter = (env['REPOSITORY_ADAPTER'] ??
    (environment === 'test' ? 'memory' : 'postgres')) as ApiConfig['repositoryAdapter'];
  const proofingAdapter = (env['PROOFING_ADAPTER'] ?? 'local') as ApiConfig['proofingAdapter'];
  const uploadAdapter = (env['UPLOAD_ADAPTER'] ?? 'local') as ApiConfig['uploadAdapter'];
  const corsOrigins = (
    env['CORS_ALLOWED_ORIGINS'] ??
    'http://127.0.0.1:8081,http://localhost:8081,http://127.0.0.1:3001,http://localhost:3001,http://127.0.0.1:3013,http://localhost:3013'
  )
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (environment === 'production') {
    if (readBoolean(env['IDENTITY_ONBOARDING_ENABLED'], false)) {
      throw new ConfigurationError(
        'Production startup denied: automated identity proofing remains disabled by OPEN-VENDOR-001.',
      );
    }
    if (readBoolean(env['FACILITY_ONBOARDING_ENABLED'], false)) {
      throw new ConfigurationError(
        'Production startup denied: facility onboarding remains blocked by OPEN-SEC-001.',
      );
    }
    if (readBoolean(env['FAMILY_CARE_ENABLED'], false)) {
      throw new ConfigurationError(
        'Production startup denied: Family Care remains seeded-synthetic only.',
      );
    }
    if (readBoolean(env['PRIVACY_DSR_NOTIFICATIONS_ENABLED'], false)) {
      throw new ConfigurationError(
        'Production startup denied: Privacy DSR and messaging remain seeded-synthetic only.',
      );
    }
    if (readBoolean(env['DISCOVERY_SOS_ENABLED'], false)) {
      throw new ConfigurationError(
        'Production startup denied: Discovery and SOS remain seeded-synthetic only.',
      );
    }
    if (readBoolean(env['IDENTITY_CONTINUITY_ENABLED'], false)) {
      throw new ConfigurationError(
        'Production startup denied: Identity continuity remains seeded-synthetic only.',
      );
    }
    if (readBoolean(env['CLINIC_SCHEDULING_NOTIFICATIONS_ENABLED'], false)) {
      throw new ConfigurationError(
        'Production startup denied: Feature 009 messaging remains disabled by OPEN-VENDOR-002.',
      );
    }
    const forbidden = [
      syntheticMode && 'SHIFAA_SYNTHETIC_MODE',
      syntheticProofingEnabled && 'SYNTHETIC_PROOFING_ENABLED',
      authAdapter === 'local' && 'AUTH_ADAPTER=local',
      repositoryAdapter === 'memory' && 'REPOSITORY_ADAPTER=memory',
      proofingAdapter === 'local' && 'PROOFING_ADAPTER=local',
      uploadAdapter === 'local' && 'UPLOAD_ADAPTER=local',
    ].filter(Boolean);
    if (forbidden.length > 0) {
      throw new ConfigurationError(
        `Production startup denied: synthetic/local adapters enabled (${forbidden.join(', ')}).`,
      );
    }
    for (const required of [
      'SUPABASE_URL',
      'SUPABASE_ANON_KEY',
      'VALIFY_BASE_URL',
      'VALIFY_API_KEY',
    ]) {
      if (!env[required])
        throw new ConfigurationError(`Production startup denied: ${required} is required.`);
    }
    if (!env['CORS_ALLOWED_ORIGINS']) {
      throw new ConfigurationError('Production startup denied: CORS_ALLOWED_ORIGINS is required.');
    }
    for (const keyName of [
      'IDENTITY_ENCRYPTION_KEY_BASE64',
      'IDENTITY_BLIND_INDEX_KEY_BASE64',
      'PREAUTH_HMAC_KEY_BASE64',
    ] as const) {
      const keyValue = env[keyName];
      if (!keyValue) {
        throw new ConfigurationError(
          `Production startup denied: ${keyName} is required; fallback test keys are not permitted.`,
        );
      }
      rejectSyntheticProductionKey(keyName, keyValue);
    }
  }

  if (!['local', 'supabase'].includes(authAdapter))
    throw new ConfigurationError('Invalid AUTH_ADAPTER.');
  if (!['memory', 'postgres'].includes(repositoryAdapter))
    throw new ConfigurationError('Invalid REPOSITORY_ADAPTER.');
  if (!['local', 'valify'].includes(proofingAdapter))
    throw new ConfigurationError('Invalid PROOFING_ADAPTER.');
  if (!['local', 'supabase'].includes(uploadAdapter))
    throw new ConfigurationError('Invalid UPLOAD_ADAPTER.');

  if (
    environment !== 'test' &&
    (authAdapter === 'local' || repositoryAdapter === 'memory' || uploadAdapter === 'local')
  ) {
    throw new ConfigurationError(
      'Executable development runtime requires Supabase Auth, PostgreSQL, and Supabase Storage adapters.',
    );
  }
  if (authAdapter === 'supabase' || uploadAdapter === 'supabase') {
    for (const required of [
      'SUPABASE_URL',
      'SUPABASE_ANON_KEY',
      'SUPABASE_SERVICE_ROLE_KEY',
      'SUPABASE_JWKS_URL',
      'SUPABASE_JWT_ISSUER',
    ]) {
      if (!env[required])
        throw new ConfigurationError(`${required} is required for the Supabase runtime.`);
    }
  }

  const identityEncryptionKey = readKey(
    'IDENTITY_ENCRYPTION_KEY_BASE64',
    env['IDENTITY_ENCRYPTION_KEY_BASE64'] ?? Buffer.alloc(32).toString('base64'),
  );
  const identityBlindIndexKey = readKey(
    'IDENTITY_BLIND_INDEX_KEY_BASE64',
    env['IDENTITY_BLIND_INDEX_KEY_BASE64'] ?? Buffer.alloc(32, 1).toString('base64'),
  );
  const preauthHmacKey = readKey(
    'PREAUTH_HMAC_KEY_BASE64',
    env['PREAUTH_HMAC_KEY_BASE64'] ?? Buffer.alloc(32, 2).toString('base64'),
  );
  assertDistinctKeys([
    ['IDENTITY_ENCRYPTION_KEY_BASE64', identityEncryptionKey],
    ['IDENTITY_BLIND_INDEX_KEY_BASE64', identityBlindIndexKey],
    ['PREAUTH_HMAC_KEY_BASE64', preauthHmacKey],
  ]);

  return {
    feature011Enabled,
    feature011IsolatedTest,
    feature011KillSwitch,
    environment,
    host: env['HOST'] ?? '127.0.0.1',
    port: Number(env['PORT'] ?? 3000),
    corsOrigins,
    databaseUrl:
      env['DATABASE_URL'] ?? 'postgresql://shifaa_api:synthetic_api_only@127.0.0.1:5432/shifaa',
    identityOnboardingEnabled: readBoolean(
      env['IDENTITY_ONBOARDING_ENABLED'],
      environment !== 'production',
    ),
    facilityOnboardingEnabled: readBoolean(
      env['FACILITY_ONBOARDING_ENABLED'],
      environment !== 'production',
    ),
    familyCareEnabled: readBoolean(env['FAMILY_CARE_ENABLED'], environment !== 'production'),
    privacyDsrNotificationsEnabled: readBoolean(
      env['PRIVACY_DSR_NOTIFICATIONS_ENABLED'],
      environment !== 'production',
    ),
    discoverySosEnabled: readBoolean(env['DISCOVERY_SOS_ENABLED'], environment !== 'production'),
    identityContinuityEnabled: readBoolean(
      env['IDENTITY_CONTINUITY_ENABLED'],
      environment !== 'production',
    ),
    clinicSchedulingNotificationsEnabled: readBoolean(
      env['CLINIC_SCHEDULING_NOTIFICATIONS_ENABLED'],
      environment !== 'production',
    ),
    discoveryRadiusM: readBoundedInteger(
      'DISCOVERY_RADIUS_M',
      env['DISCOVERY_RADIUS_M'],
      25_000,
      100,
      100_000,
    ),
    sosMatchRadiusM: readBoundedInteger(
      'SOS_MATCH_RADIUS_M',
      env['SOS_MATCH_RADIUS_M'],
      25_000,
      100,
      100_000,
    ),
    capacitySourceCode: env['CAPACITY_SOURCE_CODE'] ?? 'synthetic_seed',
    discoverySosPublicAppUrl: env['DISCOVERY_SOS_PUBLIC_APP_URL'] ?? 'http://127.0.0.1:8081',
    syntheticMode,
    syntheticModeExplicitlyEnabled,
    syntheticProofingEnabled,
    authAdapter,
    repositoryAdapter,
    proofingAdapter,
    uploadAdapter,
    identityEncryptionKey,
    identityBlindIndexKey,
    preauthHmacKey,
    ...(env['SUPABASE_URL'] ? { supabaseUrl: env['SUPABASE_URL'] } : {}),
    ...(env['SUPABASE_ANON_KEY'] ? { supabaseAnonKey: env['SUPABASE_ANON_KEY'] } : {}),
    ...(env['SUPABASE_SERVICE_ROLE_KEY']
      ? { supabaseServiceRoleKey: env['SUPABASE_SERVICE_ROLE_KEY'] }
      : {}),
    ...(env['SUPABASE_JWKS_URL'] ? { supabaseJwksUrl: env['SUPABASE_JWKS_URL'] } : {}),
    ...(env['SUPABASE_JWT_ISSUER'] ? { supabaseJwtIssuer: env['SUPABASE_JWT_ISSUER'] } : {}),
    supabaseJwtAudience: env['SUPABASE_JWT_AUDIENCE'] ?? 'authenticated',
    ...(env['AUDIT_EXPORT_SERVICE_CREDENTIAL']
      ? { auditExportServiceCredential: env['AUDIT_EXPORT_SERVICE_CREDENTIAL'] }
      : {}),
    ...(env['HEALTH_PROBE_SERVICE_CREDENTIAL']
      ? { healthProbeServiceCredential: env['HEALTH_PROBE_SERVICE_CREDENTIAL'] }
      : {}),
    ...f012WriterAdmission(env),
    ...f012Us1Synthetic(env, environment, [
      ['IDENTITY_ENCRYPTION_KEY', identityEncryptionKey],
      ['IDENTITY_BLIND_INDEX_KEY', identityBlindIndexKey],
      ['PREAUTH_HMAC_KEY', preauthHmacKey],
    ]),
  };
}
