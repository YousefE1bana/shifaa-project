import assert from 'node:assert/strict';
import test from 'node:test';
import postgres, { type Sql, type TransactionSql } from 'postgres';

import { buildApp } from '../../services/api/src/app.ts';
import { loadConfig } from '../../services/api/src/config.ts';
import { PostgresClinicSchedulingService } from '../../services/api/src/adapters/postgres/clinic-scheduling-service.ts';
import { PostgresIdentityRepository } from '../../services/api/src/adapters/postgres/identity-repository.ts';
import { ClinicSchedulingService } from '../../services/api/src/modules/clinic-scheduling/service.ts';
import { idempotencyScopeHash } from '../../services/api/src/platform/idempotency.ts';

import './clinic-scheduling-discovery-booking-demo.spec.ts';

const databaseName = process.env['SHIFAA_F009_DATABASE'];
const dbHost = process.env['SHIFAA_PG_HOST'] ?? '127.0.0.1';
const dbPort = process.env['SHIFAA_PG_PORT'] ?? '5432';
const realIds = {
  owner: 'f009e100-0000-4000-8c00-000000000001',
  doctor: 'f009e100-0000-4000-8c00-000000000002',
  patientA: 'f009e100-0000-4000-8c00-000000000003',
  patientB: 'f009e100-0000-4000-8c00-000000000004',
  facility: 'f009e100-0000-4000-8d00-000000000001',
  schedule: 'f009e100-0000-4000-8e00-000000000001',
  patientRowA: 'f009e100-0000-4000-8f00-000000000001',
  patientRowB: 'f009e100-0000-4000-8f00-000000000002',
  license: 'f009e100-0000-4000-8a00-000000000010',
} as const;

function realDb(): Sql {
  if (!databaseName) throw new Error('SHIFAA_F009_DATABASE is required for the real T056 race');
  return postgres({
    host: dbHost,
    port: Number(dbPort),
    username: 'shifaa_owner',
    password: 'synthetic_owner_only',
    database: databaseName,
    max: 1,
  });
}

async function seedRealFixture(sql: Sql): Promise<void> {
  await sql.begin(async (tx) => {
    await tx.unsafe(`
      SELECT set_config('shifaa.person_id','${realIds.owner}',true), set_config('shifaa.environment','local',true), set_config('shifaa.test_now','2029-12-01T08:00:00Z',true);
      INSERT INTO identity.people(id,user_id,display_name,profile_status) VALUES
        ('${realIds.owner}','f009e100-0000-4000-9c00-000000000001','F009 T056 owner','active'),
        ('${realIds.doctor}','f009e100-0000-4000-9c00-000000000002','F009 T056 doctor','active'),
        ('${realIds.patientA}','f009e100-0000-4000-9c00-000000000003','F009 T056 patient A','active'),
        ('${realIds.patientB}','f009e100-0000-4000-9c00-000000000004','F009 T056 patient B','active');
      INSERT INTO identity.patients(id,person_id,medical_record_number,record_status) VALUES
        ('${realIds.patientRowA}','${realIds.patientA}','F009-T056-A','active'), ('${realIds.patientRowB}','${realIds.patientB}','F009-T056-B','active');
      INSERT INTO identity.facilities(id,facility_type,name_ar,name_en,facility_status,governorate_code,city,district,address_line,created_by_person_id)
        VALUES ('${realIds.facility}','clinic','عيادة اختبار','T056 Synthetic Clinic','active','C','Cairo','T056','Synthetic address','${realIds.owner}');
      INSERT INTO identity.professional_licenses(id,person_id,profession,number_ciphertext,number_hash,issuer,expires_on,status)
        VALUES ('${realIds.license}','${realIds.doctor}','doctor',decode(repeat('3',16),'hex'),decode(repeat('4',64),'hex'),'T056 synthetic regulator','2099-12-31','verified');
      INSERT INTO identity.facility_memberships(facility_id,person_id,role_code,valid_from,membership_status,created_by_person_id)
        VALUES ('${realIds.facility}','${realIds.owner}','owner','2020-01-01','active','${realIds.owner}');
      INSERT INTO identity.facility_memberships(facility_id,person_id,role_code,employment_license_id,valid_from,membership_status,created_by_person_id)
        VALUES ('${realIds.facility}','${realIds.doctor}','doctor','${realIds.license}','2020-01-01','active','${realIds.owner}');
      INSERT INTO clinical.schedules(id,facility_id,doctor_person_id,timezone_name,valid_from,valid_to,slot_duration_minutes,fee_minor_units,currency_code,status,created_by_person_id,updated_by_person_id)
        VALUES ('${realIds.schedule}','${realIds.facility}','${realIds.doctor}','Africa/Cairo','2030-01-01','2030-01-31',30,35000,'EGP','active','${realIds.owner}','${realIds.owner}');
      INSERT INTO clinical.schedule_windows(schedule_id,iso_weekday,local_start,local_end)
        VALUES ('${realIds.schedule}',2,'09:00','10:00');
    `);
  });
}

async function cleanRealFixture(sql: Sql): Promise<void> {
  const keyHashes = ['a', 'b'].map((suffix) =>
    idempotencyScopeHash('key', `f009-t056-race-${suffix}`),
  );
  await sql.begin(async (tx) => {
    await tx.unsafe("SET LOCAL session_replication_role='replica'");
    await tx.unsafe(`
      DELETE FROM audit.events WHERE facility_id='${realIds.facility}';
      DELETE FROM platform.outbox_events WHERE aggregate_id IN (SELECT id FROM clinical.appointments WHERE facility_id='${realIds.facility}');
      DELETE FROM clinical.queue_entries WHERE facility_id='${realIds.facility}';
      DELETE FROM clinical.appointments WHERE facility_id='${realIds.facility}';
      DELETE FROM clinical.schedule_windows WHERE schedule_id='${realIds.schedule}';
      DELETE FROM clinical.schedules WHERE id='${realIds.schedule}';
      DELETE FROM identity.facility_memberships WHERE facility_id='${realIds.facility}';
      DELETE FROM identity.professional_licenses WHERE id='${realIds.license}';
      DELETE FROM identity.patients WHERE id IN ('${realIds.patientRowA}','${realIds.patientRowB}');
      DELETE FROM identity.facilities WHERE id='${realIds.facility}';
      DELETE FROM identity.people WHERE id IN ('${realIds.owner}','${realIds.doctor}','${realIds.patientA}','${realIds.patientB}');
    `);
    await tx`DELETE FROM platform.idempotency_records WHERE key_hash = ANY(${keyHashes})`;
  });
}

test(
  'AC-05 real serial PostgreSQL/API race has exactly one winner',
  { skip: !databaseName },
  async () => {
    const sql = realDb();
    const apiUrl = `postgresql://shifaa_api:synthetic_api_only@${dbHost}:${dbPort}/${databaseName}`;
    const identity = new PostgresIdentityRepository(apiUrl);
    let harness: Awaited<ReturnType<typeof buildApp>> | undefined;
    try {
      await seedRealFixture(sql);
      await identity.ready();
      const adapter = new PostgresClinicSchedulingService(
        {
          withRawTransaction: <T>(work: (tx: TransactionSql) => Promise<T>) =>
            identity.withRawTransaction(work),
        },
        'local',
      );
      const base = loadConfig({ NODE_ENV: 'test' });
      harness = await buildApp({
        config: {
          ...base,
          repositoryAdapter: 'postgres',
          databaseUrl: apiUrl,
          identityOnboardingEnabled: true,
          syntheticMode: true,
        },
        clinicSchedulingService: new ClinicSchedulingService({
          authorization: {
            authorize: async (actor, action, target) => ({
              action,
              facilityId: target.facilityId ?? realIds.facility,
              ...(target.doctorId ? { doctorId: target.doctorId } : {}),
              ...(target.patientId ? { patientId: target.patientId } : {}),
              facilityVerified: true,
              doctorLicenseVerified: true,
              relationship: actor.personId === realIds.owner ? 'owner' : 'self',
            }),
          },
          featureFlags: { enabled: async () => true },
          read: adapter,
          repository: adapter,
          clock: { now: () => new Date('2030-01-01T00:00:00Z') },
          cache: { get: async () => undefined, set: async () => undefined },
        }),
      });
      const payload = {
        patientId: realIds.patientA,
        facilityId: realIds.facility,
        doctorId: realIds.doctor,
        startsAt: '2030-01-07T07:00:00.000Z',
        endsAt: '2030-01-07T07:30:00.000Z',
        timezone: 'Africa/Cairo',
        civilDate: '2030-01-07',
        paymentMethod: 'cash_on_arrival',
      };
      const book = (suffix: string) =>
        harness!.app.inject({
          method: 'POST',
          url: '/v1/appointments',
          headers: {
            authorization: `Bearer synthetic-person:${realIds.patientA}`,
            'idempotency-key': `f009-t056-race-${suffix}`,
          },
          payload,
        });
      const outcomes = await Promise.all([book('a'), book('b')]);
      assert.equal(outcomes.filter((result) => result.statusCode < 300).length, 1);
      assert.equal(outcomes.filter((result) => result.statusCode >= 400).length, 1);
    } finally {
      await harness?.app.close();
      await identity.close();
      await cleanRealFixture(sql);
      await sql.end({ timeout: 5 });
    }
  },
);
