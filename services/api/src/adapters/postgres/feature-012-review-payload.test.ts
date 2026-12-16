import { createHash, randomUUID } from 'node:crypto';
import { encodeFeature012Canonical } from '@shifaa/core/feature-012';
import { describe, expect, it } from 'vitest';
import { createLocalFeature012PayloadProtection } from '../../modules/feature-012/protection.js';
import {
  openNormalOverridePayload,
  sealNormalOverridePayload,
  sealReviewDecisionPayload,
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
  it('seals the canonical decision digest and rejects altered ciphertext or resource binding', () => {
    const id = randomUUID();
    const context = {
      contract: 'F012_SYNTHETIC_REVIEW_DECISION_V1',
      sessionId: randomUUID(),
      comment: 'Synthetic rationale',
    };
    function read(decision: 'approve' | 'reject') {
      const attestation = { ...context, decision };
      const sealed = sealReviewDecisionPayload(protection, id, attestation);
      const envelope = {
        ...sealed,
        nonce: Buffer.from(sealed.nonce, 'base64'),
        ciphertext: Buffer.from(sealed.ciphertext, 'base64'),
        authTag: Buffer.from(sealed.authTag, 'base64'),
      };
      const binding = {
        resourceId: id,
        field: 'review_decision_comment',
        resourceVersion: 1,
        retentionClass: 'PRESCRIPTION_DISPENSE',
      } as const;
      const opened = JSON.parse(Buffer.from(protection.open(binding, envelope)).toString('utf8'));
      expect(opened).toEqual({
        attestation,
        digest: createHash('sha256').update(encodeFeature012Canonical(attestation)).digest('hex'),
      });
      expect(() => protection.open({ ...binding, resourceId: randomUUID() }, envelope)).toThrow();
      envelope.ciphertext[0] = envelope.ciphertext.readUInt8(0) ^ 1;
      expect(() => protection.open(binding, envelope)).toThrow();
      return opened.digest;
    }
    expect(read('approve')).not.toEqual(read('reject'));
  });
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
