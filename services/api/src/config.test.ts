import { describe, expect, it } from 'vitest';

import { ConfigurationError, loadConfig } from './config.js';

describe('production-deny runtime configuration', () => {
  it('keeps production identity proofing disabled under OPEN-VENDOR-001', () => {
    expect(() =>
      loadConfig({ NODE_ENV: 'production', IDENTITY_ONBOARDING_ENABLED: 'true' }),
    ).toThrowError(/OPEN-VENDOR-001/);
  });

  it('allows explicit seeded-synthetic test configuration', () => {
    const config = loadConfig({ NODE_ENV: 'test', SHIFAA_SYNTHETIC_MODE: 'true' });
    expect(config).toMatchObject({
      environment: 'test',
      syntheticMode: true,
      syntheticModeExplicitlyEnabled: true,
      authAdapter: 'local',
      discoverySosEnabled: true,
      discoveryRadiusM: 25_000,
      sosMatchRadiusM: 25_000,
      capacitySourceCode: 'synthetic_seed',
    });
  });

  it('does not treat the test environment as explicit synthetic reviewer enablement', () => {
    const config = loadConfig({ NODE_ENV: 'test' });
    expect(config.syntheticMode).toBe(true);
    expect(config.syntheticModeExplicitlyEnabled).toBe(false);
  });

  it('rejects production SOS enablement and invalid synthetic radius configuration', () => {
    expect(() =>
      loadConfig({ NODE_ENV: 'production', DISCOVERY_SOS_ENABLED: 'true' }),
    ).toThrowError(/Discovery and SOS remain seeded-synthetic only/);
    expect(() => loadConfig({ NODE_ENV: 'test', DISCOVERY_RADIUS_M: '99' })).toThrowError(
      /DISCOVERY_RADIUS_M/,
    );
  });

  it('rejects every local/synthetic adapter in production before listening', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        SHIFAA_SYNTHETIC_MODE: 'true',
        SYNTHETIC_PROOFING_ENABLED: 'true',
        AUTH_ADAPTER: 'local',
        PROOFING_ADAPTER: 'local',
        UPLOAD_ADAPTER: 'local',
      }),
    ).toThrowError(ConfigurationError);
  });

  it('rejects absent production vendor secrets even with local adapters disabled', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        SHIFAA_SYNTHETIC_MODE: 'false',
        SYNTHETIC_PROOFING_ENABLED: 'false',
        AUTH_ADAPTER: 'supabase',
        PROOFING_ADAPTER: 'valify',
        UPLOAD_ADAPTER: 'supabase',
      }),
    ).toThrowError(/SUPABASE_URL/);
  });
});

describe('SEC-002 production cryptographic key policy', () => {
  const productionBase: Record<string, string> = {
    NODE_ENV: 'production',
    SHIFAA_SYNTHETIC_MODE: 'false',
    SYNTHETIC_PROOFING_ENABLED: 'false',
    AUTH_ADAPTER: 'supabase',
    REPOSITORY_ADAPTER: 'postgres',
    PROOFING_ADAPTER: 'valify',
    UPLOAD_ADAPTER: 'supabase',
    SUPABASE_URL: 'https://supabase.example',
    SUPABASE_ANON_KEY: 'anon-key-placeholder-not-a-secret',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-placeholder-supplied-by-test-harness',
    SUPABASE_JWKS_URL: 'https://supabase.example/auth/v1/.well-known/jwks.json',
    SUPABASE_JWT_ISSUER: 'https://supabase.example/auth/v1',
    CORS_ALLOWED_ORIGINS: 'https://patient.example',
    VALIFY_BASE_URL: 'https://valify.example',
    VALIFY_API_KEY: 'valify-api-key-placeholder',
  };
  const key = (fill: number) => Buffer.alloc(32, fill).toString('base64');
  const productionKeys = {
    IDENTITY_ENCRYPTION_KEY_BASE64: key(10),
    IDENTITY_BLIND_INDEX_KEY_BASE64: key(11),
    PREAUTH_HMAC_KEY_BASE64: key(12),
  };

  it('requires all three cryptographic keys in production', () => {
    for (const omitted of Object.keys(productionKeys)) {
      const env: Record<string, string> = { ...productionBase, ...productionKeys };
      delete env[omitted];

      expect(() => loadConfig(env)).toThrowError(
        new RegExp(`${omitted} is required; fallback test keys are not permitted`),
      );
    }
  });

  it('rejects every documented synthetic placeholder in every production key slot', () => {
    const placeholders = [key(0), key(1), key(2)];

    for (const slot of Object.keys(productionKeys)) {
      for (const placeholder of placeholders) {
        expect(() =>
          loadConfig({ ...productionBase, ...productionKeys, [slot]: placeholder }),
        ).toThrowError(/seeded-synthetic test key/);
      }
    }
  });

  it('requires distinct key material across all three slots', () => {
    const duplicateCases = [
      [key(20), key(20), key(22)],
      [key(20), key(21), key(20)],
      [key(20), key(21), key(21)],
    ];

    for (const [encryptionKey, blindIndexKey, hmacKey] of duplicateCases) {
      expect(() =>
        loadConfig({
          NODE_ENV: 'test',
          IDENTITY_ENCRYPTION_KEY_BASE64: encryptionKey,
          IDENTITY_BLIND_INDEX_KEY_BASE64: blindIndexKey,
          PREAUTH_HMAC_KEY_BASE64: hmacKey,
        }),
      ).toThrowError(/must be distinct key material/);
    }
  });

  it('accepts three distinct non-placeholder production keys', () => {
    const production = loadConfig({ ...productionBase, ...productionKeys });
    expect(Buffer.from(production.identityEncryptionKey).toString('base64')).toBe(key(10));
    expect(Buffer.from(production.identityBlindIndexKey).toString('base64')).toBe(key(11));
    expect(Buffer.from(production.preauthHmacKey).toString('base64')).toBe(key(12));
  });

  it('preserves documented synthetic fallback keys outside production', () => {
    const synthetic = loadConfig({ NODE_ENV: 'test', SHIFAA_SYNTHETIC_MODE: 'true' });
    expect(Buffer.from(synthetic.identityEncryptionKey)).toEqual(Buffer.alloc(32));
    expect(Buffer.from(synthetic.identityBlindIndexKey)).toEqual(Buffer.alloc(32, 1));
    expect(Buffer.from(synthetic.preauthHmacKey)).toEqual(Buffer.alloc(32, 2));
  });
});

describe('F012 synthetic native TOTP selection', () => {
  const subject = 'f0120000-0000-4000-8000-000000000001';
  const factor = 'f0120000-0000-4000-8000-000000000002';
  const binding = subject + ':' + factor;
  const admitted = {
    NODE_ENV: 'test',
    SHIFAA_SYNTHETIC_MODE: 'true',
    AUTH_ADAPTER: 'supabase',
    REPOSITORY_ADAPTER: 'postgres',
    SUPABASE_URL: 'https://synthetic-auth.example',
    SUPABASE_ANON_KEY: 'synthetic-key-placeholder',
    SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service-key-placeholder',
    SUPABASE_JWKS_URL: 'https://synthetic-auth.example/auth/v1/.well-known/jwks.json',
    SUPABASE_JWT_ISSUER: 'https://synthetic-auth.example/auth/v1',
    F012_US1_SYNTHETIC_ENABLED: 'true',
    F012_WRITER_DEPLOYMENT_ID: 'f0120000-0000-4000-8000-000000000003',
    F012_WRITER_ADMISSION_EPOCH: 'f0120000-0000-4000-8000-000000000005',
    F012_US1_AUTH_INSTANCE_ID: 'f0120000-0000-4000-8000-000000000004',
    F012_US1_PAYLOAD_KEY: Buffer.alloc(32, 10).toString('base64'),
  };

  it('selects a factor only with an explicit binding in the admitted profile', () => {
    expect(loadConfig(admitted).f012Us1Synthetic?.totpFactors.size).toBe(0);
    expect(
      loadConfig({ ...admitted, F012_US1_TOTP_FACTOR_BINDINGS: binding }).f012Us1Synthetic
        ?.totpFactors,
    ).toEqual(new Map([[subject, factor]]));
  });

  it('rejects bindings with the synthetic profile disabled', () => {
    expect(() => loadConfig({ NODE_ENV: 'test', F012_US1_TOTP_FACTOR_BINDINGS: binding })).toThrow(
      /bindings require the F012 synthetic profile/,
    );
  });

  it.each(['not-a-binding', binding + ',' + binding])(
    'rejects malformed or duplicate factor selection',
    (input) => {
      expect(() => loadConfig({ ...admitted, F012_US1_TOTP_FACTOR_BINDINGS: input })).toThrow(
        /Invalid or duplicate F012 native TOTP binding/,
      );
    },
  );
});
