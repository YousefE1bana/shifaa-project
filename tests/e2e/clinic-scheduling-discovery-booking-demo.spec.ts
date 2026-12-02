import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { createPatientClinicSchedulingClient } from '../../apps/patient/src/clinic-scheduling-api.ts';
import {
  bookingResultMatchesSelection,
  validateBookingSelection,
} from '../../apps/patient/src/clinic-scheduling-booking.ts';
import {
  canContinueToBooking,
  doctorResultPresentation,
} from '../../apps/patient/src/clinic-scheduling-discovery.ts';

const facilityId = '90000000-0000-4000-8000-000000000001';
const doctorId = '91000000-0000-4000-8000-000000000001';
const patientId = '91000000-0000-4000-8000-000000000003';
const selected = {
  facilityId,
  doctorId,
  startsAt: '2030-01-07T09:00:00+02:00',
  endsAt: '2030-01-07T09:30:00+02:00',
  civilDate: '2030-01-07',
  timezone: 'Africa/Cairo',
  paymentMethod: 'cash_on_arrival',
};
const doctor = {
  doctorId,
  doctorDisplayName: 'Synthetic Doctor',
  specialty: 'Internal medicine',
  professionalLicenseVerified: true,
  facilityId,
  facilityDisplayName: 'Synthetic Clinic',
  facilityVerified: true,
  feeMinorUnits: 35000,
  currency: 'EGP',
  paymentMethod: 'cash_on_arrival',
  nextAvailableSlot: selected,
  distanceMeters: null,
  availabilityVersion: 1,
  updatedAt: '2029-12-01T08:00:00.000Z',
  stale: false,
};
const page = {
  items: [selected],
  feeMinorUnits: 35000,
  currency: 'EGP',
  paymentMethod: 'cash_on_arrival',
  version: 1,
  freshness: 'fresh',
  generatedAt: '2029-12-01T08:00:00.000Z',
};
const appointment = {
  id: '92000000-0000-4000-8000-000000000001',
  patientId,
  ...selected,
  status: 'confirmed',
  feeMinorUnits: 35000,
  currency: 'EGP',
  paymentMethod: 'cash_on_arrival',
  version: 1,
};

function response(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function fetcherFor(
  options: {
    bookingStatus?: number;
    offline?: boolean;
    availability?: typeof page;
    oneWinner?: boolean;
  } = {},
): typeof fetch {
  let bookingCalls = 0;
  return async (input, init) => {
    if (options.offline) throw new TypeError('offline-no-queue');
    const url = String(input);
    if (url.includes('/discovery/doctors'))
      return response({ items: [doctor], nextCursor: null, freshness: 'fresh' });
    if (url.includes('/availability')) return response(options.availability ?? page);
    if (url.endsWith('/appointments')) {
      bookingCalls += 1;
      if (options.oneWinner && bookingCalls > 1) return response({ code: 'slot_conflict' }, 409);
      if (options.bookingStatus) return response({ code: 'slot_conflict' }, options.bookingStatus);
      assert.equal(
        new Headers(init?.headers).get('idempotency-key')?.startsWith('clinic-ui-009-'),
        true,
      );
      return response(appointment);
    }
    throw new Error(`unexpected synthetic request: ${url}`);
  };
}

test('AC-01/02/03/14 discovery-to-booking HTTP journey is bilingual and server-authoritative', async () => {
  for (const [locale, direction] of [
    ['ar-EG', 'rtl'],
    ['en-EG', 'ltr'],
  ] as const) {
    const api = createPatientClinicSchedulingClient({
      locale,
      patientId,
      accessToken: 'synthetic-person:patient',
      apiBaseUrl: 'https://synthetic.invalid',
      fetch: fetcherFor(),
    });
    const found = await api.searchDoctors({ facilityId });
    assert.equal(found.items[0]?.facilityVerified, true);
    assert.equal(
      doctorResultPresentation(found.items[0], locale, found.freshness)?.direction,
      direction,
    );
    const availability = await api.listDoctorAvailability(facilityId, doctorId, {
      fromDate: selected.civilDate,
      toDate: selected.civilDate,
    });
    assert.equal(validateBookingSelection(availability, selected), 'ready');
    assert.equal(canContinueToBooking(availability.freshness, true, true), true);
    const booked = await api.createAppointment(selected);
    assert.equal(bookingResultMatchesSelection(booked, selected, patientId), true);
    assert.equal(booked.currency, 'EGP');
    assert.equal(booked.paymentMethod, 'cash_on_arrival');
  }
});

test('AC-02/16 stale and offline reads disable continuation without an offline mutation queue', async () => {
  const staleApi = createPatientClinicSchedulingClient({
    locale: 'ar-EG',
    apiBaseUrl: 'https://synthetic.invalid',
    fetch: fetcherFor({ availability: { ...page, freshness: 'stale' } }),
  });
  const stale = await staleApi.listDoctorAvailability(facilityId, doctorId, {
    fromDate: selected.civilDate,
    toDate: selected.civilDate,
  });
  assert.equal(validateBookingSelection(stale, selected), 'stale');
  assert.equal(canContinueToBooking('stale', true, true), false);
  const offlineApi = createPatientClinicSchedulingClient({
    locale: 'en-EG',
    patientId,
    accessToken: 'synthetic-person:patient',
    apiBaseUrl: 'https://synthetic.invalid',
    fetch: fetcherFor({ offline: true }),
  });
  await assert.rejects(() => offlineApi.createAppointment(selected), /offline-no-queue/);
});

test('AC-05 conflict leaves the current slot authoritative and does not claim a winner', async () => {
  const api = createPatientClinicSchedulingClient({
    locale: 'en-EG',
    patientId,
    accessToken: 'synthetic-person:patient',
    apiBaseUrl: 'https://synthetic.invalid',
    fetch: fetcherFor({ bookingStatus: 409 }),
  });
  await assert.rejects(() => api.createAppointment(selected), /slot_conflict|409/);
});

test('AC-05 one-winner booking race returns one confirmation and one conflict', async () => {
  const fetch = fetcherFor({ oneWinner: true });
  const makeClient = () =>
    createPatientClinicSchedulingClient({
      locale: 'en-EG',
      patientId,
      accessToken: 'synthetic-person:patient',
      apiBaseUrl: 'https://synthetic.invalid',
      fetch,
    });
  const results = await Promise.allSettled([
    makeClient().createAppointment(selected),
    makeClient().createAppointment(selected),
  ]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter((result) => result.status === 'rejected').length, 1);
});

test('patient P0 route families are mapped to the T056 structural journey', () => {
  for (const path of [
    'apps/patient/app/discover/index.tsx',
    'apps/patient/app/doctors/[id].tsx',
    'apps/patient/app/appointments/new.tsx',
  ])
    assert.equal(fs.existsSync(path), true, path);
  // Browser rendering, keyboard traversal, screen-reader output, 360x800/412x915,
  // 200%/400% reflow, forced-colors, and reduced-motion need live/manual evidence.
});
