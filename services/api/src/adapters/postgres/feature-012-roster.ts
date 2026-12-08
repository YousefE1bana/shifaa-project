import type { TransactionSql } from 'postgres';

type RosterScope = {
  deploymentId: string;
  admissionEpoch: string;
  personId: string;
  userId: string;
  facilityId: string;
  lane: 'pharmacist' | 'second_physician';
  attendingPersonId: string;
  otherReviewerPersonId: string | null;
  actionAt: string;
};

type RosterBinding = {
  rosterRevision: number;
  manifestDigest: string;
  designationVersion: number;
  validUntil: string;
};

// The coordinator owns the transaction and retains native authority and the
// roster generation first. The scope comes from current server/case authority.
export async function readCurrentReviewerDesignation(
  tx: TransactionSql,
  scope: RosterScope,
): Promise<RosterBinding | null> {
  const [binding] = await tx<RosterBinding[]>`
    select roster_revision as "rosterRevision", manifest_digest as "manifestDigest",
           designation_version as "designationVersion", valid_until::text as "validUntil"
    from clinical.f012_roster_eligible_v1(
      ${scope.deploymentId}::uuid, ${scope.admissionEpoch}::uuid,
      ${scope.personId}::uuid, ${scope.userId}::uuid, ${scope.facilityId}::uuid,
      ${scope.lane}, ${scope.attendingPersonId}::uuid,
      ${scope.otherReviewerPersonId}::uuid, ${scope.actionAt}::timestamptz
    )
  `;
  return binding ?? null;
}
