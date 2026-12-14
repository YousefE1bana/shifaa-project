import { describe, expect, it } from 'vitest';

import { ApiPolicyError } from '../identity-onboarding/errors.js';
import { singleActiveFacility } from './review-runtime.js';

const facilityA = '11111111-1111-4111-8111-111111111111';
const facilityB = '22222222-2222-4222-8222-222222222222';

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
