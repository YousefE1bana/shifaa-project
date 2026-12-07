import { createCipheriv, createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';

import type {
  AdminGrantProposalInput,
  DecisionInput,
  FacilityCreateInput,
  FacilityLicenseUploadInput,
  FacilityPatchInput,
  FacilityReviewInput,
  FacilityUploadMetadata,
  MembershipInviteInput,
  MembershipPatchInput,
  ProfessionalLicenseCreateInput,
  ProfessionalReviewInput,
  ReasonInput,
} from '@shifaa/contracts';
import type { TransactionSql } from 'postgres';

import {
  FacilityOnboardingService,
  type FacilityActor,
  type FacilityPageQuery,
  type Membership,
  type WorkforceFacility,
  type WorkforceLicence,
  type WorkforceMembershipTarget,
} from '../../modules/facility-onboarding/index.js';
import { ApiPolicyError } from '../../modules/identity-onboarding/errors.js';
import { PostgresIdentityRepository } from './identity-repository.js';

type MethodName = Exclude<
  keyof FacilityOnboardingService,
  | 'facilities'
  | 'professionalLicenses'
  | 'facilityLicenses'
  | 'memberships'
  | 'grants'
  | 'revocations'
  | 'audit'
  | 'outbox'
>;

const roleCode = (actor: FacilityActor) =>
  actor.adminRole === 'super_admin'
    ? 'ADM-SUPER'
    : actor.adminRole === 'facility_approver'
      ? 'ADM-FACILITY'
      : actor.adminRole
        ? `ADM-${actor.adminRole.toUpperCase().replaceAll('_', '-')}`
        : 'PAT';

type BoundMembership = WorkforceMembershipTarget &
  Pick<Membership, 'role_code' | 'employment_license_id' | 'version'>;

type LockedMembership = BoundMembership & {
  valid_from: Date;
  valid_until: Date | null;
  membership_status: Membership['status'];
  invite_expires_at: Date | null;
};

function missingInvite(): never {
  throw new ApiPolicyError('not-found', 404, 'The requested resource was not found.');
}

/**
 * Seeded-synthetic PostgreSQL adapter. It intentionally keeps the portable state
 * machine in FacilityOnboardingService and serializes an RLS-filtered snapshot
 * inside the active idempotency transaction. OPEN-SEC-001 still prevents this
 * adapter from constituting production approval.
 */
export class PostgresFacilityOnboardingService {
  private delegate: FacilityOnboardingService;

  public constructor(
    private readonly repository: PostgresIdentityRepository,
    private readonly encryptionKey: Uint8Array,
    private readonly blindIndexKey: Uint8Array,
    private readonly now?: () => Date,
  ) {
    this.delegate = new FacilityOnboardingService(now);
  }

  public get facilities() {
    return this.delegate.facilities;
  }
  public get professionalLicenses() {
    return this.delegate.professionalLicenses;
  }
  public get facilityLicenses() {
    return this.delegate.facilityLicenses;
  }
  public get memberships() {
    return this.delegate.memberships;
  }
  public get grants() {
    return this.delegate.grants;
  }
  public get revocations() {
    return this.delegate.revocations;
  }
  public get audit() {
    return this.delegate.audit;
  }
  public get outbox() {
    return this.delegate.outbox;
  }

  private setActorContext(sql: TransactionSql, actor: FacilityActor) {
    return sql`select set_config('shifaa.person_id',${actor.personId},true),set_config('shifaa.actor_role',${roleCode(actor)},true),set_config('shifaa.aal',${String(actor.aal)},true),set_config('shifaa.purposes',${actor.purpose ?? ''},true)`;
  }

  private async invoke<T>(
    method: MethodName,
    actor: FacilityActor,
    ...args: unknown[]
  ): Promise<T> {
    const readOnly = new Set<MethodName>([
      'getFacility',
      'listFacilityCases',
      'getProfessionalLicense',
      'listProfessionalCases',
      'listMemberships',
      'listGrants',
    ]).has(method);
    const transaction = readOnly
      ? this.repository.withRawTransaction.bind(this.repository)
      : this.repository.withAuthorityWriterEffect.bind(this.repository);
    return transaction(async (sql) => {
      await this.setActorContext(sql, actor);
      const delegate = new FacilityOnboardingService(this.now);
      await this.hydrate(sql, delegate);
      const existingFacilityIds = new Set<string>(delegate.facilities.keys());
      const existingEvidenceIds = new Set<string>((delegate as any).evidence.keys());
      const existingFacilityLicenseIds = new Set<string>(delegate.facilityLicenses.keys());
      const existingGrantIds = new Set<string>(delegate.grants.keys());
      const existingRevocationIds = new Set<string>(delegate.revocations.keys());
      const professionalLicenseVersions = new Map<string, number>(
        [...delegate.professionalLicenses.values()].map((licence) => [licence.id, licence.version]),
      );
      const result = (await (delegate[method] as (...values: unknown[]) => unknown)(
        actor,
        ...args,
      )) as T;
      const professionalSecrets = new Map<string, string>();
      const facilityLicenses: Array<{
        id: string;
        facilityId: string;
        evidenceId: string;
        body: FacilityLicenseUploadInput;
      }> = [];
      if (method === 'createProfessionalLicense') {
        const created = result as { id: string };
        professionalSecrets.set(
          created.id,
          (args[0] as ProfessionalLicenseCreateInput).license_number,
        );
      }
      if (method === 'createFacilityLicenseUpload') {
        const created = result as { object_id: string };
        const body = args[1] as FacilityLicenseUploadInput;
        const createdLicense = [...delegate.facilityLicenses.values()].find(
          (value) => value.evidence_object_id === created.object_id,
        );
        if (!createdLicense) throw new Error('Facility license was not created with its evidence.');
        facilityLicenses.push({
          id: createdLicense.id,
          facilityId: args[0] as string,
          evidenceId: created.object_id,
          body,
        });
      }
      if (!readOnly)
        await this.persist(
          sql,
          actor,
          delegate,
          professionalSecrets,
          facilityLicenses,
          method,
          existingFacilityIds,
          existingEvidenceIds,
          existingFacilityLicenseIds,
          existingGrantIds,
          existingRevocationIds,
          professionalLicenseVersions,
        );
      this.delegate = delegate;
      return result;
    });
  }

  private async hydrate(sql: any, delegate: FacilityOnboardingService) {
    const d = delegate as any;
    for (const map of [
      d.facilities,
      d.professionalLicenses,
      d.facilityLicenses,
      d.memberships,
      d.grants,
      d.revocations,
      d.evidence,
      d.facilityEvidence,
      d.professionalEvidence,
    ])
      map.clear();
    const facilities = await sql<
      any[]
    >`select f.*, (select e.scan_status from identity.private_evidence_objects e where e.facility_id=f.id order by e.created_at desc limit 1) evidence_scan_status from identity.facilities f for update`;
    for (const f of facilities)
      d.facilities.set(f.id, {
        id: f.id,
        facility_type: f.facility_type,
        name_ar: f.name_ar,
        name_en: f.name_en,
        governorate_code: f.governorate_code,
        city: f.city,
        district: f.district,
        address_line: f.address_line,
        facility_status: f.facility_status,
        created_by_person_id: f.created_by_person_id,
        evidence_scan_status: f.evidence_scan_status,
        decision_reason: f.decision_reason,
        version: f.version,
      });
    const evidence = await sql<any[]>`select * from identity.private_evidence_objects`;
    for (const e of evidence) {
      d.evidence.set(e.id, {
        objectId: e.id,
        sha256: e.sha256,
        scan: e.scan_status,
        ownerId: e.owner_person_id,
      });
      if (e.facility_id) d.facilityEvidence.set(e.facility_id, e.id);
    }
    const licenses = await sql<any[]>`select * from identity.professional_licenses for update`;
    for (const l of licenses) {
      d.professionalLicenses.set(l.id, {
        id: l.id,
        person_id: l.person_id,
        profession: l.profession,
        specialty_code: l.specialty_code,
        masked_license_number: l.masked_license_number,
        issuer: l.issuer,
        expires_on: l.expires_on.toISOString?.().slice(0, 10) ?? String(l.expires_on),
        status: l.status,
        evidence_scan_status: l.evidence_object_id
          ? (d.evidence.get(l.evidence_object_id)?.scan ?? null)
          : null,
        decision_reason: l.decision_reason,
        version: l.version,
      });
      if (l.evidence_object_id) d.professionalEvidence.set(l.id, l.evidence_object_id);
    }
    const facilityLicenses = await sql<any[]>`select * from identity.facility_licenses for update`;
    for (const l of facilityLicenses) {
      const evidence = d.evidence.get(l.evidence_object_id);
      d.facilityLicenses.set(l.id, {
        id: l.id,
        facility_id: l.facility_id,
        evidence_object_id: l.evidence_object_id,
        license_type: l.license_type,
        issuer: l.issuer,
        expires_on: l.expires_on.toISOString?.().slice(0, 10) ?? String(l.expires_on),
        licensed_activities: l.licensed_activities,
        mime_type: evidence?.mimeType ?? 'application/pdf',
        size_bytes: evidence?.sizeBytes ?? 1,
        sha256: evidence?.sha256 ?? '0'.repeat(64),
        status: l.status,
      });
    }
    const memberships = await sql<any[]>`select * from identity.facility_memberships for update`;
    for (const m of memberships)
      d.memberships.set(m.id, {
        id: m.id,
        facility_id: m.facility_id,
        person_id: m.person_id,
        role_code: m.role_code,
        employment_license_id: m.employment_license_id,
        valid_from: m.valid_from.toISOString(),
        valid_until: m.valid_until?.toISOString() ?? null,
        status: m.membership_status,
        invite_expires_at: m.invite_expires_at?.toISOString() ?? null,
        version: m.version,
      });
    const grants = await sql<any[]>`select * from identity.admin_role_grants for update`;
    for (const g of grants)
      d.grants.set(g.id, {
        id: g.id,
        person_id: g.person_id,
        role_code: g.role_code,
        valid_from: g.valid_from.toISOString(),
        valid_until: g.valid_until?.toISOString() ?? null,
        status: g.status,
        proposed_by: g.proposed_by,
        decided_by: g.decided_by,
        decision_reason: g.decision_reason,
        version: g.version,
      });
    const revocations = await sql<
      any[]
    >`select * from identity.admin_role_revocation_requests for update`;
    for (const r of revocations)
      d.revocations.set(r.id, {
        id: r.id,
        grant_id: r.grant_id,
        status: r.status,
        reason: r.reason,
        proposed_by: r.proposed_by,
        decided_by: r.decided_by,
        version: r.version,
      });
  }

  private protect(value: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.encryptionKey, iv);
    const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return {
      ciphertext: Buffer.concat([Buffer.from([1]), iv, cipher.getAuthTag(), ciphertext]),
      hash: createHmac('sha256', this.blindIndexKey).update(value.trim().toUpperCase()).digest(),
    };
  }

  private async persist(
    sql: any,
    actor: FacilityActor,
    delegate: FacilityOnboardingService,
    professionalSecrets: Map<string, string>,
    facilityLicenses: Array<{
      id: string;
      facilityId: string;
      evidenceId: string;
      body: FacilityLicenseUploadInput;
    }>,
    method: MethodName,
    existingFacilityIds: Set<string>,
    existingEvidenceIds: Set<string>,
    existingFacilityLicenseIds: Set<string>,
    existingGrantIds: Set<string>,
    existingRevocationIds: Set<string>,
    professionalLicenseVersions: ReadonlyMap<string, number>,
  ) {
    const d = delegate as any;
    for (const f of d.facilities.values()) {
      if (existingFacilityIds.has(f.id))
        await sql`update identity.facilities set name_ar=${f.name_ar},name_en=${f.name_en},facility_status=${f.facility_status},governorate_code=${f.governorate_code},city=${f.city},district=${f.district},address_line=${f.address_line},decision_reason=${f.decision_reason},version=${f.version} where id=${f.id}::uuid and (name_ar,name_en,facility_status,governorate_code,city,district,address_line,decision_reason,version) is distinct from (${f.name_ar},${f.name_en},${f.facility_status},${f.governorate_code},${f.city},${f.district},${f.address_line},${f.decision_reason},${f.version})`;
      else
        await sql`insert into identity.facilities(id,facility_type,name_ar,name_en,facility_status,governorate_code,city,district,address_line,created_by_person_id,decision_reason,version) values(${f.id}::uuid,${f.facility_type},${f.name_ar},${f.name_en},${f.facility_status},${f.governorate_code},${f.city},${f.district},${f.address_line},${f.created_by_person_id}::uuid,${f.decision_reason},${f.version})`;
    }
    for (const e of method === 'createFacilityLicenseUpload' ||
    method === 'createProfessionalUpload'
      ? [...d.evidence.values()].filter((value: any) => !existingEvidenceIds.has(value.objectId))
      : []) {
      const facilityId =
        [...d.facilityEvidence.entries()].find((x: any) => x[1] === e.objectId)?.[0] ?? null;
      await sql`insert into identity.private_evidence_objects(id,bucket_code,object_key,owner_person_id,facility_id,sha256,mime_type,size_bytes,scan_status) values(${e.objectId}::uuid,${facilityId ? 'facility-license-evidence' : 'professional-license-evidence'},${`synthetic/${e.objectId}`},${e.ownerId}::uuid,${facilityId}::uuid,${e.sha256},'application/pdf',1,${e.scan}) on conflict(id) do update set scan_status=excluded.scan_status,released_at=case when excluded.scan_status='released' then now() else null end`;
    }
    for (const l of delegate.professionalLicenses.values()) {
      if (professionalLicenseVersions.get(l.id) === l.version) continue;
      const secret = professionalSecrets.get(l.id);
      const protectedValue = this.protect(secret ?? l.id);
      const evidenceId = d.professionalEvidence.get(l.id) ?? null;
      await sql`insert into identity.professional_licenses(id,person_id,profession,specialty_code,number_ciphertext,number_hash,masked_license_number,issuer,expires_on,status,evidence_object_id,decision_reason,version) values(${l.id}::uuid,${l.person_id}::uuid,${l.profession},${l.specialty_code ?? null},${protectedValue.ciphertext},${protectedValue.hash},${l.masked_license_number},${l.issuer},${l.expires_on}::date,${l.status},${evidenceId}::uuid,${l.decision_reason},${l.version}) on conflict(id) do update set status=excluded.status,evidence_object_id=excluded.evidence_object_id,decision_reason=excluded.decision_reason,version=excluded.version`;
    }
    for (const m of d.memberships.values()) {
      const tokenHash = m.invite_token
        ? createHash('sha256').update(m.invite_token).digest()
        : null;
      await sql`insert into identity.facility_memberships(id,facility_id,person_id,role_code,employment_license_id,invite_token_hash,invite_expires_at,valid_from,valid_until,membership_status,created_by_person_id,version) values(${m.id}::uuid,${m.facility_id}::uuid,${m.person_id}::uuid,${m.role_code},${m.employment_license_id}::uuid,${tokenHash},${m.invite_expires_at}::timestamptz,${m.valid_from}::timestamptz,${m.valid_until}::timestamptz,${m.status},${actor.personId}::uuid,${m.version}) on conflict(id) do update set role_code=excluded.role_code,employment_license_id=excluded.employment_license_id,invite_token_hash=excluded.invite_token_hash,invite_expires_at=excluded.invite_expires_at,valid_from=excluded.valid_from,valid_until=excluded.valid_until,membership_status=excluded.membership_status,version=excluded.version`;
    }
    for (const r of d.revocations.values())
      if (existingRevocationIds.has(r.id))
        await sql`update identity.admin_role_revocation_requests set status=${r.status},decided_by=${r.decided_by}::uuid,version=${r.version} where id=${r.id}::uuid`;
      else
        await sql`insert into identity.admin_role_revocation_requests(id,grant_id,status,reason,proposed_by,decided_by,version) values(${r.id}::uuid,${r.grant_id}::uuid,${r.status},${r.reason},${r.proposed_by}::uuid,${r.decided_by}::uuid,${r.version})`;
    for (const g of d.grants.values())
      if (existingGrantIds.has(g.id))
        await sql`update identity.admin_role_grants set status=${g.status},decided_by=${g.decided_by}::uuid,decision_reason=${g.decision_reason},version=${g.version} where id=${g.id}::uuid`;
      else
        await sql`insert into identity.admin_role_grants(id,person_id,role_code,status,valid_from,valid_until,proposed_by,decided_by,decision_reason,version) values(${g.id}::uuid,${g.person_id}::uuid,${g.role_code},${g.status},${g.valid_from}::timestamptz,${g.valid_until}::timestamptz,${g.proposed_by}::uuid,${g.decided_by}::uuid,${g.decision_reason},${g.version})`;
    for (const fl of facilityLicenses) {
      const p = this.protect(fl.body.license_number);
      await sql`insert into identity.facility_licenses(id,facility_id,license_type,number_ciphertext,number_hash,issuer,expires_on,licensed_activities,status,evidence_object_id) values(${fl.id}::uuid,${fl.facilityId}::uuid,${fl.body.license_type},${p.ciphertext},${p.hash},${fl.body.issuer},${fl.body.expires_on}::date,${fl.body.licensed_activities},'pending',${fl.evidenceId}::uuid) on conflict(id) do nothing`;
    }
    for (const fl of d.facilityLicenses.values())
      if (existingFacilityLicenseIds.has(fl.id))
        await sql`update identity.facility_licenses set status=${fl.status} where id=${fl.id}::uuid and status is distinct from ${fl.status}`;
    await this.persistEvents(sql, actor, delegate.audit);
  }

  private async persistEvents(
    sql: TransactionSql,
    actor: FacilityActor,
    audit: FacilityOnboardingService['audit'],
  ) {
    for (const a of audit) {
      const type = a.action.startsWith('facility.')
        ? 'facility.changed'
        : a.action.startsWith('professional_license.')
          ? 'professional_license.changed'
          : a.action.startsWith('membership.')
            ? 'membership.changed'
            : 'admin_role.changed';
      const payload = {
        resource_id: a.resource_id,
        ...(a.facility_id === undefined ? {} : { facility_id: a.facility_id }),
        status: 'changed',
      };
      await sql`insert into platform.outbox_events(aggregate_type,aggregate_id,event_type,payload) values('facility-governance',${payload.resource_id}::uuid,${type},${sql.json(payload)})`;
      await sql`select platform.append_facility_governance_audit_v1(
        ${actor.requestId ?? randomUUID()}::uuid,
        ${a.action},
        ${payload.resource_id}::uuid,
        ${payload.facility_id ?? null}::uuid
      )`;
    }
  }

  createFacility(a: FacilityActor, b: FacilityCreateInput) {
    return this.invoke('createFacility', a, b);
  }
  getFacility(a: FacilityActor, id: string) {
    return this.invoke('getFacility', a, id);
  }
  updateFacility(a: FacilityActor, id: string, b: FacilityPatchInput, v: number) {
    return this.invoke('updateFacility', a, id, b, v);
  }
  createFacilityLicenseUpload(a: FacilityActor, id: string, b: FacilityLicenseUploadInput) {
    return this.invoke('createFacilityLicenseUpload', a, id, b);
  }
  submitFacility(a: FacilityActor, id: string, v: number) {
    return this.invoke('submitFacility', a, id, v);
  }
  listFacilityCases(a: FacilityActor, q: FacilityPageQuery = {}) {
    return this.invoke('listFacilityCases', a, q);
  }
  reviewFacility(a: FacilityActor, id: string, b: FacilityReviewInput, v: number) {
    return this.invoke('reviewFacility', a, id, b, v);
  }
  createProfessionalLicense(a: FacilityActor, b: ProfessionalLicenseCreateInput) {
    return this.invoke('createProfessionalLicense', a, b);
  }
  createProfessionalUpload(a: FacilityActor, id: string, b: FacilityUploadMetadata) {
    return this.invoke('createProfessionalUpload', a, id, b);
  }
  getProfessionalLicense(a: FacilityActor, id: string) {
    return this.invoke('getProfessionalLicense', a, id);
  }
  listProfessionalCases(a: FacilityActor, q: FacilityPageQuery = {}) {
    return this.invoke('listProfessionalCases', a, q);
  }
  reviewProfessional(a: FacilityActor, id: string, b: ProfessionalReviewInput, v: number) {
    return this.invoke('reviewProfessional', a, id, b, v);
  }
  listMemberships(a: FacilityActor, id: string, q: FacilityPageQuery = {}) {
    return this.invoke('listMemberships', a, id, q);
  }
  inviteMember(actor: FacilityActor, facilityId: string, body: MembershipInviteInput) {
    return this.repository.withAuthorityWriterEffect(async (sql) => {
      await this.setActorContext(sql, actor);
      const [facility] = await sql<WorkforceFacility[]>`
        select created_by_person_id, facility_status
        from identity.facilities
        where id = ${facilityId}::uuid for update
      `;
      let eligible = false;
      if (
        facility?.created_by_person_id === actor.personId &&
        facility.facility_status === 'active'
      ) {
        const [decision] = await sql<{ eligible: boolean }[]>`
          select identity.workforce_invite_eligible_v1(
            ${facilityId}::uuid, ${body.person_id}::uuid, ${body.role_code}::text,
            ${body.employment_license_id ?? null}::uuid
          ) as eligible
        `;
        eligible = decision?.eligible === true;
      }
      const delegate = new FacilityOnboardingService(this.now);
      const invited = delegate.inviteMember(actor, facilityId, body, { facility, eligible });
      const tokenHash = createHash('sha256').update(invited.invite_token, 'utf8').digest();
      await sql`
        insert into identity.facility_memberships (
          id, facility_id, person_id, role_code, employment_license_id, invite_token_hash,
          invite_expires_at, valid_from, valid_until, membership_status, created_by_person_id, version
        ) values (
          ${invited.id}::uuid, ${facilityId}::uuid, ${body.person_id}::uuid, ${body.role_code},
          ${body.employment_license_id ?? null}::uuid, ${tokenHash}, ${invited.invite_expires_at}::timestamptz,
          ${body.valid_from}::timestamptz, ${body.valid_until ?? null}::timestamptz, 'invited',
          ${actor.personId}::uuid, ${invited.version}
        )
      `;
      await this.persistEvents(sql, actor, delegate.audit);
      this.delegate = delegate;
      return invited;
    });
  }

  acceptMembership(actor: FacilityActor, token: string) {
    return this.repository.withAuthorityWriterEffect(async (sql) => {
      await this.setActorContext(sql, actor);
      const digest = createHash('sha256').update(token, 'utf8').digest();
      // Resolve the subject's bound token before assigning its lifecycle error.
      const candidates = await sql<BoundMembership[]>`
        select id, facility_id, person_id, role_code, employment_license_id, version
        from identity.facility_memberships
        where person_id = ${actor.personId}::uuid and invite_token_hash = ${digest}
        limit 2
      `;
      if (candidates.length !== 1) missingInvite();
      const candidate = candidates[0]!;
      const [decision] = await sql<{ eligible: boolean }[]>`
        select identity.workforce_accept_facility_eligible_v1(
          ${candidate.id}::uuid, ${digest}::bytea
        ) as eligible
      `;
      const [licence] = await sql<WorkforceLicence[]>`
        select person_id, profession, status, expires_on::text
        from identity.professional_licenses
        where id = ${candidate.employment_license_id}::uuid
          and person_id = ${actor.personId}::uuid for update
      `;
      const [locked] = await sql<LockedMembership[]>`
        select id, facility_id, person_id, role_code, employment_license_id, version,
          valid_from, valid_until, membership_status, invite_expires_at
        from identity.facility_memberships
        where id = ${candidate.id}::uuid and person_id = ${actor.personId}::uuid
          and invite_token_hash = ${digest} for update
      `;
      if (
        !locked ||
        locked.facility_id !== candidate.facility_id ||
        locked.role_code !== candidate.role_code ||
        locked.employment_license_id !== candidate.employment_license_id ||
        locked.version !== candidate.version
      )
        missingInvite();
      const delegate = new FacilityOnboardingService(this.now);
      const accepted = delegate.acceptMembership(actor, token, {
        facilityEligible: decision?.eligible === true,
        licence,
        membership: {
          id: locked.id,
          facility_id: locked.facility_id,
          person_id: locked.person_id,
          role_code: locked.role_code,
          employment_license_id: locked.employment_license_id,
          version: locked.version,
          valid_from: locked.valid_from.toISOString(),
          valid_until: locked.valid_until?.toISOString() ?? null,
          status: locked.membership_status,
          invite_expires_at: locked.invite_expires_at?.toISOString() ?? null,
          invite_token: token,
        },
      });
      const [changed] = await sql<{ id: string }[]>`
        update identity.facility_memberships
        set membership_status = 'active', invite_token_hash = null, invite_expires_at = null,
          version = ${accepted.version}
        where id = ${locked.id}::uuid and person_id = ${actor.personId}::uuid
          and membership_status = 'invited' and version = ${locked.version}
          and invite_token_hash = ${digest} returning id
      `;
      if (!changed) missingInvite();
      await this.persistEvents(sql, actor, delegate.audit);
      this.delegate = delegate;
      return accepted;
    });
  }

  canReplayWorkforceInvite(actor: FacilityActor, facilityId: string) {
    return this.repository.withRawTransaction(async (sql) => {
      await this.setActorContext(sql, actor);
      const [facility] = await sql<{ id: string }[]>`
        select id from identity.facilities
        where id = ${facilityId}::uuid and created_by_person_id = ${actor.personId}::uuid
        for share
      `;
      return facility !== undefined;
    });
  }

  canReplayWorkforceAcceptance(actor: FacilityActor, target: WorkforceMembershipTarget) {
    if (actor.personId !== target.person_id) return Promise.resolve(false);
    return this.repository.withRawTransaction(async (sql) => {
      await this.setActorContext(sql, actor);
      const [membership] = await sql<{ id: string }[]>`
        select id from identity.facility_memberships
        where id = ${target.id}::uuid and person_id = ${target.person_id}::uuid
          and facility_id = ${target.facility_id}::uuid
        for share
      `;
      return membership !== undefined;
    });
  }
  updateMembership(a: FacilityActor, f: string, id: string, b: MembershipPatchInput, v: number) {
    return this.invoke('updateMembership', a, f, id, b, v);
  }
  endMembership(a: FacilityActor, f: string, id: string, b: ReasonInput, v: number) {
    return this.invoke('endMembership', a, f, id, b, v);
  }
  listGrants(a: FacilityActor, q: FacilityPageQuery = {}) {
    return this.invoke('listGrants', a, q);
  }
  proposeGrant(a: FacilityActor, b: AdminGrantProposalInput) {
    return this.invoke('proposeGrant', a, b);
  }
  decideGrant(a: FacilityActor, id: string, b: DecisionInput, v: number) {
    return this.invoke('decideGrant', a, id, b, v);
  }
  proposeRevocation(a: FacilityActor, id: string, b: ReasonInput, v: number) {
    return this.invoke('proposeRevocation', a, id, b, v);
  }
  decideRevocation(a: FacilityActor, id: string, b: DecisionInput, v: number) {
    return this.invoke('decideRevocation', a, id, b, v);
  }
}
