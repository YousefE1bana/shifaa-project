// The deployment owner supplies a separately authenticated approval source and
// an existing offline database session. This module has no CLI or HTTP entry.
import { createHash, randomUUID } from 'node:crypto';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const timestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const offlineOwners = new Set(['shifaa_owner', 'supabase_admin']);
const scopeFields = ['personId', 'userId', 'facilityId', 'lane', 'designationVersion'];

function deny() {
  throw new Error('F012 synthetic roster operation denied');
}

function exact(value, keys) {
  if (
    !value ||
    typeof value !== 'object' ||
    Object.keys(value).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(value, key))
  )
    deny();
}

function uuid(value) {
  if (typeof value !== 'string' || !uuidPattern.test(value)) deny();
  return value;
}

function version(value) {
  if (!Number.isInteger(value) || value < 1 || value > 2147483647) deny();
  return value;
}

function timestamp(value) {
  if (
    typeof value !== 'string' ||
    !timestampPattern.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString() !== value
  )
    deny();
  return value;
}

function scope(value) {
  if (!['pharmacist', 'second_physician'].includes(value.lane)) deny();
  return {
    personId: uuid(value.personId),
    userId: uuid(value.userId),
    facilityId: uuid(value.facilityId),
    lane: value.lane,
    designationVersion: version(value.designationVersion),
  };
}

function scopeKey({ personId, userId, facilityId, lane }) {
  return [personId, userId, facilityId, lane].join(':');
}

function designation(value) {
  exact(value, [...scopeFields, 'validFrom', 'validUntil']);
  const validFrom = timestamp(value.validFrom);
  const validUntil = timestamp(value.validUntil);
  if (validFrom >= validUntil) deny();
  return { ...scope(value), validFrom, validUntil };
}

function manifest(value) {
  if (value?.kind === 'import') {
    exact(value, ['kind', 'revision', 'designations']);
    if (!Array.isArray(value.designations) || value.designations.length > 10000) deny();
    const designations = value.designations.map(designation);
    if (new Set(designations.map(scopeKey)).size !== designations.length) deny();
    designations.sort((left, right) => {
      const a = scopeKey(left);
      const b = scopeKey(right);
      return a < b ? -1 : Number(a > b);
    });
    return { kind: 'import', revision: version(value.revision), designations };
  }
  exact(value, ['kind', 'revision', 'designation']);
  if (value.kind !== 'revoke') deny();
  exact(value.designation, scopeFields);
  return {
    kind: 'revoke',
    revision: version(value.revision),
    designation: scope(value.designation),
  };
}

function binding(config) {
  if (config?.mode !== 'isolated-synthetic' || !config.sourceIdentity) deny();
  return {
    deploymentId: uuid(config.deploymentId),
    admissionEpoch: uuid(config.admissionEpoch),
  };
}

async function owner(tx) {
  const [role] = await tx`select session_user as actor, current_user as executor`;
  if (!offlineOwners.has(role?.actor) || role.actor !== role.executor) deny();
}

async function current(tx, { deploymentId, admissionEpoch }) {
  const [row] = await tx`
    select id, revision, manifest_digest as "manifestDigest",
           approved_by_ref as "approvedByRef", provisioned_at::text as "provisionedAt"
    from clinical.f012_reviewer_roster_versions
    where deployment_id = ${deploymentId}::uuid and admission_epoch = ${admissionEpoch}::uuid
    order by revision desc limit 1
  `;
  return row ?? null;
}

async function readTrustedManifest(tx, config, roster) {
  const rows = await tx`
    select person_id as "personId", user_id as "userId", facility_id as "facilityId", lane,
           designation_version as "designationVersion",
           valid_from as "validFrom", valid_until as "validUntil", revoked_at as "revokedAt",
           revocation_ref as "revocationRef", revocation_manifest_digest as "revocationManifestDigest"
    from clinical.f012_reviewer_designations
    where roster_version_id = ${roster.id}::uuid
    order by person_id, user_id, facility_id, lane
  `;
  const designations = rows.map(({ validFrom, validUntil, revokedAt, ...row }) => ({
    ...row,
    validFrom: validFrom.toISOString(),
    validUntil: validUntil.toISOString(),
    revokedAt: revokedAt?.toISOString() ?? null,
  }));
  const approved = designations.map((item) => ({
    ...scope(item),
    validFrom: item.validFrom,
    validUntil: item.validUntil,
  }));
  if (
    digestFeature012Roster(config, {
      kind: 'import',
      revision: roster.revision,
      designations: approved,
    }) !== roster.manifestDigest
  )
    deny();
  return { ...roster, designations };
}

export async function readFeature012Roster(config, session) {
  const deployment = binding(config);
  if (!session?.authorize) deny();
  await session.authorize('read', structuredClone(deployment));
  return session.pool.begin('isolation level repeatable read read only', async (tx) => {
    await owner(tx);
    const roster = await current(tx, deployment);
    return roster ? readTrustedManifest(tx, config, roster) : null;
  });
}

async function validateDesignations(tx, deployment, designations) {
  const [denied] = await tx`
    select 1
    from pg_catalog.jsonb_to_recordset(${tx.json(designations)}) item(
      "personId" uuid, "userId" uuid, "facilityId" uuid, lane text,
      "designationVersion" integer, "validFrom" timestamptz, "validUntil" timestamptz
    )
    left join identity.people person on person.id = item."personId"
      and person.user_id = item."userId" and person.profile_status = 'active'
    left join identity.facilities facility on facility.id = item."facilityId"
      and facility.facility_status = 'active'
    left join lateral (
      select d.designation_version, d.valid_from, d.valid_until
      from clinical.f012_reviewer_designations d
      join clinical.f012_reviewer_roster_versions r on r.id = d.roster_version_id
      where r.deployment_id = ${deployment.deploymentId}::uuid
        and r.admission_epoch = ${deployment.admissionEpoch}::uuid
        and (d.person_id, d.user_id, d.facility_id, d.lane)
          = (item."personId", item."userId", item."facilityId", item.lane)
      order by r.revision desc limit 1
    ) prior on true
    where person.id is null or facility.id is null
       or item."designationVersion" < prior.designation_version
       or (item."designationVersion" = prior.designation_version
         and (item."validFrom", item."validUntil") is distinct from (prior.valid_from, prior.valid_until))
    limit 1
  `;
  if (denied) deny();
}

async function importDesignations(tx, deployment, input, digest, actor) {
  const [saved] = await tx`
    insert into clinical.f012_reviewer_roster_versions
      (deployment_id, admission_epoch, revision, manifest_digest, approved_by_ref)
    values (${deployment.deploymentId}::uuid, ${deployment.admissionEpoch}::uuid,
      ${input.revision}, ${digest}, ${actor}::uuid)
    returning id
  `;
  await tx`
    insert into clinical.f012_reviewer_designations
      (roster_version_id, person_id, user_id, facility_id, lane,
       designation_version, valid_from, valid_until)
    select ${saved.id}::uuid, "personId", "userId", "facilityId", lane,
           "designationVersion", "validFrom", "validUntil"
    from pg_catalog.jsonb_to_recordset(${tx.json(input.designations)}) item(
      "personId" uuid, "userId" uuid, "facilityId" uuid, lane text,
      "designationVersion" integer, "validFrom" timestamptz, "validUntil" timestamptz
    )
  `;

  return saved.id;
}

async function findRevocationTarget(tx, rosterId, item) {
  const [target] = await tx`
    select id from clinical.f012_reviewer_designations
    where roster_version_id = ${rosterId}::uuid
      and person_id = ${item.personId}::uuid and user_id = ${item.userId}::uuid
      and facility_id = ${item.facilityId}::uuid and lane = ${item.lane}
      and designation_version = ${item.designationVersion} and revoked_at is null
  `;
  if (!target) deny();
  return target.id;
}

export function digestFeature012Roster(config, value) {
  return createHash('sha256')
    .update(
      JSON.stringify({
        version: 1,
        mode: 'isolated-synthetic',
        ...binding(config),
        ...manifest(value),
      }),
    )
    .digest('hex');
}

export async function provisionFeature012Roster(
  config,
  source,
  session,
  input,
  { dryRun = true } = {},
) {
  const deployment = binding(config);
  const value = manifest(input);
  const digest = digestFeature012Roster(config, value);
  const actor = uuid(session?.actorPersonId);
  if (!session?.authorize || !source?.approve || typeof dryRun !== 'boolean') deny();
  await session.authorize(value.kind, structuredClone(deployment));
  const approval = await source.approve(Object.freeze({ ...deployment, digest, kind: value.kind }));
  if (
    approval?.sourceIdentity !== config.sourceIdentity ||
    approval.approverPersonId !== actor ||
    approval.digest !== digest ||
    approval.deploymentId !== deployment.deploymentId ||
    approval.admissionEpoch !== deployment.admissionEpoch
  )
    deny();

  return session.pool.begin(async (tx) => {
    await owner(tx);
    const [retained] = await tx`
      select platform.f012_roster_writer_v1(
        ${deployment.deploymentId}::uuid, ${deployment.admissionEpoch}::uuid
      )::text as generation
    `;
    const latest = await current(tx, deployment);
    let target;
    if (value.kind === 'import') {
      if (latest && value.revision <= latest.revision) deny();
      await validateDesignations(tx, deployment, value.designations);
    } else {
      if (latest?.revision !== value.revision) deny();
      target = await findRevocationTarget(tx, latest.id, value.designation);
    }
    if (dryRun) return { dryRun, revision: value.revision, digest };

    let resourceId;
    if (value.kind === 'import') {
      resourceId = await importDesignations(tx, deployment, value, digest, actor);
      await readTrustedManifest(tx, config, {
        id: resourceId,
        revision: value.revision,
        manifestDigest: digest,
      });
    } else {
      resourceId = target;
      await tx`
        update clinical.f012_reviewer_designations
        set revoked_at = pg_catalog.clock_timestamp(), revocation_ref = ${actor}::uuid,
            revocation_manifest_digest = ${digest}
        where id = ${resourceId}::uuid
      `;
    }
    const [advanced] = await tx`
      select platform.f012_roster_writer_v1(
        ${deployment.deploymentId}::uuid, ${deployment.admissionEpoch}::uuid,
        ${retained.generation}::bigint
      )::text as generation
    `;
    const request = randomUUID();
    await tx`
      select * from audit.append_event_v1(
        ${request}::uuid, ${request}, ${'f012_roster.' + value.kind},
        ${value.kind === 'import' ? 'f012_reviewer_roster_version' : 'f012_reviewer_designation'},
        'success', p_actor_person_id => ${actor}::uuid, p_resource_id => ${resourceId}::uuid,
        p_resource_version => ${value.revision}, p_purpose_code => 'governed.feature012.provision',
        p_user_agent_class => 'service'
      )
    `;
    return { dryRun, revision: value.revision, digest, generation: advanced.generation };
  });
}
