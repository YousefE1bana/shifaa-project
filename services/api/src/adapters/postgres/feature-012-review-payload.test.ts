import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createLocalFeature012PayloadProtection } from '../../modules/feature-012/protection.js';
import {
  openNormalOverridePayload,
  sealNormalOverridePayload,
  sealWarningPayload,
} from './feature-012-review-payload.js';

const protection = createLocalFeature012PayloadProtection(
  'synthetic-review-test',
  Buffer.alloc(32, 6),
);
const fields = {
  rationale: 'Synthetic reason e\u0301',
  alternativesConsidered: ['Synthetic alternative 1', 'Synthetic alternative 2'],
  monitoringPlan: 'Synthetic monitoring',
};

describe('protected F012 review text', () => {
  it('recovers the exact request payload from its immutable resource and fields', () => {
    const id = randomUUID();
    const payload = sealNormalOverridePayload(protection, id, fields);
    expect(openNormalOverridePayload(protection, id, payload)).toEqual(fields);
  });

  it.each(['field', 'resource'] as const)(
    'rejects substitution of the protected %s',
    (substitution) => {
      const id = randomUUID();
      const payload = sealNormalOverridePayload(protection, id, fields);
      const supplied =
        substitution === 'field' ? { ...payload, rationale: payload.monitoring } : payload;
      expect(() =>
        openNormalOverridePayload(
          protection,
          substitution === 'resource' ? randomUUID() : id,
          supplied,
        ),
      ).toThrow(expect.objectContaining({ code: 'vendor-unavailable' }));
    },
  );

  it('keeps absent W-NA monitoring absent from the protected row payload', () => {
    const payload = sealWarningPayload(protection, randomUUID(), {
      context: 'W-NA',
      evidenceRevision: 'a'.repeat(64),
      structuredReason: 'Synthetic reason',
      justification: 'Synthetic justification',
    });
    expect(payload.justification.ciphertext.length).toBeGreaterThan(0);
    expect(payload).not.toHaveProperty('monitoring');
  });
});
