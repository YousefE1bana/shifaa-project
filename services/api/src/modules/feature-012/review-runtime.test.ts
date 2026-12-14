import { describe, expect, it } from 'vitest';

import { ApiPolicyError } from '../identity-onboarding/errors.js';
import { requireVerifiedClaims, singleActiveFacility } from './review-runtime.js';

const facilityA = '11111111-1111-4111-8111-111111111111';
const facilityB = '22222222-2222-4222-8222-222222222222';

describe('requireVerifiedClaims', () => {
  it('accepts a verified second-factor session', () => {
    const claims = { subjectId: 'subject', aal: 2 } as const;
    expect(requireVerifiedClaims(claims)).toBe(claims);
  });

  it('rejects an absent session', () => {
    expect(() => requireVerifiedClaims(null)).toThrow(
      expect.objectContaining({ status: 401, code: 'authentication-required' }),
    );
    expect(() => requireVerifiedClaims(undefined)).toThrow(ApiPolicyError);
  });

  it('rejects a single-factor session before any retained read', () => {
    expect(() => requireVerifiedClaims({ subjectId: 'subject', aal: 1 })).toThrow(
      expect.objectContaining({ status: 403, code: 'mfa-required' }),
    );
  });
});

describe('singleActiveFacility', () => {
  it('binds the actor to its one active facility membership', () => {
    expect(singleActiveFacility([facilityA])).toBe(facilityA);
  });

  it('fails closed when the actor has no active facility membership', () => {
    expect(() => singleActiveFacility([])).toThrow(ApiPolicyError);
    expect(() => singleActiveFacility([])).toThrow(
      expect.objectContaining({ status: 403, code: 'permission-denied' }),
    );
  });

  it('fails closed when the actor has several active facility memberships', () => {
    expect(() => singleActiveFacility([facilityA, facilityB])).toThrow(
      expect.objectContaining({ status: 403, code: 'permission-denied' }),
    );
  });
});
