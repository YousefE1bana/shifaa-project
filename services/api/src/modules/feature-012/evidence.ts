import { createHash } from 'node:crypto';
import {
  clinicalEvidenceDigest,
  encodeFeature012Canonical,
  type ApprovedSyntheticMechanism,
  type Feature012CanonicalValue,
  type Feature012ClinicalEvidence,
  type PrescribingEvidence,
} from '@shifaa/core/feature-012';
import { ApiPolicyError, deny } from '../identity-onboarding/errors.js';
import { Feature012DependencyChanged, type Feature012Generations } from './coordinator.js';

type SourceBinding = Feature012ClinicalEvidence['requiredSources'][number];
type Producer = 'f011_allergy' | 'f011_content_status' | 'f012_prescribed_statements';

export type PrescribingSource = Readonly<
  | { producer: 'f011_content_status'; scope: 'deployment' }
  | { producer: Exclude<Producer, 'f011_content_status'>; scope: string }
>;

type Subject = Readonly<{
  deploymentId: string;
  admissionEpoch: string;
  patientId: string;
  managedPatientId: string;
}>;

type Member = Readonly<{
  id: string;
  revisionId: string;
  version: string;
  digest: string;
  sourceUpdatedAt: string | null;
}>;

type Mechanism = ApprovedSyntheticMechanism & { readonly inputDigests: readonly string[] };

type SourceDeclaration = Readonly<{
  source: PrescribingSource;
  contractVersion: '1';
  deploymentId: string;
  admissionEpoch: string;
  generation: string;
  projection: string;
  sourceRevision: string;
  sourceUpdatedAt: string | null;
  eligibilityDigest: string;
  state: SourceBinding['sourceState'];
  completeness: 'complete_within_declared_scope' | 'partial' | 'unknown';
  freshness: SourceBinding['freshness'];
  declaredCount: number;
  endReached: boolean;
  members: readonly Member[];
  mechanism?: Mechanism;
}>;

export type PrescribingProducerRead =
  | { readonly kind: 'denied' | 'unavailable' }
  | { readonly kind: 'authoritative'; readonly declaration: SourceDeclaration };

export interface PrescribingEvidenceReader<Tx> {
  // Resolve producer authorization and eligibility at actionAt on this same
  // authoritative connection, under the retained ranks.
  read(
    tx: Tx,
    subject: Subject,
    source: PrescribingSource,
    actionAt: string,
  ): Promise<PrescribingProducerRead>;
}

const sourceKind: Record<Producer, SourceBinding['sourceKind']> = {
  f011_allergy: 'allergy',
  f011_content_status: 'mechanism',
  f012_prescribed_statements: 'medication',
};

const sha256 = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export function prescribingSources({
  patientId,
  managedPatientId,
}: Pick<Subject, 'patientId' | 'managedPatientId'>): readonly PrescribingSource[] {
  return [
    { producer: 'f011_allergy', scope: managedPatientId },
    { producer: 'f011_content_status', scope: 'deployment' },
    { producer: 'f012_prescribed_statements', scope: patientId },
  ];
}

function digest(input: Feature012CanonicalValue): string {
  return createHash('sha256').update(encodeFeature012Canonical(input)).digest('hex');
}

function unavailable(): never {
  throw new ApiPolicyError('vendor-unavailable', 503, 'The required current state is unavailable.');
}

function label(value: string, maximum = 200): boolean {
  return typeof value === 'string' && value.length <= maximum && value.trim().length > 0;
}

function hasSourceTime(value: string | null): boolean {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function normalizeMembers(members: readonly Member[], current: boolean): readonly Member[] {
  const seen = new Set<string>();
  const normalized = members.map(({ id, revisionId, version, digest, sourceUpdatedAt }) => {
    if (
      !label(id) ||
      !uuid.test(revisionId) ||
      !label(version) ||
      !sha256.test(digest) ||
      (sourceUpdatedAt !== null && !hasSourceTime(sourceUpdatedAt)) ||
      (current && !hasSourceTime(sourceUpdatedAt)) ||
      seen.has(id)
    )
      unavailable();
    seen.add(id);
    return Object.freeze({ id, revisionId, version, digest, sourceUpdatedAt });
  });
  normalized.sort((left, right) => Buffer.compare(Buffer.from(left.id), Buffer.from(right.id)));
  return Object.freeze(normalized);
}

function normalizeMechanism(mechanism: Mechanism): Mechanism {
  if (
    mechanism.current !== true ||
    !['W-M', 'W-NA', 'N', 'E'].includes(mechanism.context) ||
    !label(mechanism.approvalRef) ||
    !sha256.test(mechanism.manifestDigest) ||
    mechanism.inputDigests.length === 0 ||
    !mechanism.inputDigests.every((value) => sha256.test(value)) ||
    new Set(mechanism.declaredZeroHistory).size !== mechanism.declaredZeroHistory.length ||
    !mechanism.declaredZeroHistory.every((value) => value === 'allergy' || value === 'medication')
  )
    unavailable();
  return Object.freeze({
    context: mechanism.context,
    approvalRef: mechanism.approvalRef,
    manifestDigest: mechanism.manifestDigest,
    current: mechanism.current,
    declaredZeroHistory: Object.freeze([...mechanism.declaredZeroHistory].sort()),
    inputDigests: Object.freeze([...mechanism.inputDigests]),
  });
}

function normalizedDeclaration(
  read: PrescribingProducerRead,
  subject: Subject,
  source: PrescribingSource,
  generation: bigint,
): SourceDeclaration {
  if (read.kind === 'denied') deny();
  if (read.kind !== 'authoritative') unavailable();
  const declaration = read.declaration;
  const { state, freshness, completeness, members, mechanism } = declaration;
  const complete = completeness === 'complete_within_declared_scope';
  const current = freshness === 'current';
  if (
    declaration.source.producer !== source.producer ||
    declaration.source.scope !== source.scope ||
    declaration.deploymentId !== subject.deploymentId ||
    declaration.admissionEpoch !== subject.admissionEpoch ||
    declaration.generation !== generation.toString() ||
    declaration.contractVersion !== '1' ||
    !label(declaration.projection, 300) ||
    !label(declaration.sourceRevision) ||
    !sha256.test(declaration.eligibilityDigest) ||
    !['present', 'verified_empty', 'missing', 'stale', 'partial', 'unavailable'].includes(state) ||
    !['complete_within_declared_scope', 'partial', 'unknown'].includes(completeness) ||
    !['current', 'stale', 'unknown'].includes(freshness) ||
    declaration.endReached !== true ||
    declaration.declaredCount !== members.length ||
    members.length > 10_000 ||
    (declaration.sourceUpdatedAt !== null && !hasSourceTime(declaration.sourceUpdatedAt)) ||
    (current && !hasSourceTime(declaration.sourceUpdatedAt)) ||
    (complete && state !== 'present' && state !== 'verified_empty') ||
    (state === 'verified_empty' && (!complete || freshness === 'stale' || members.length !== 0)) ||
    (state === 'present' && (!complete || members.length === 0)) ||
    (state === 'stale' && freshness !== 'stale') ||
    ((state === 'missing' || state === 'unavailable') &&
      (freshness !== 'unknown' || members.length !== 0)) ||
    (mechanism && (source.producer !== 'f011_content_status' || state !== 'present' || !current))
  )
    unavailable();

  return Object.freeze({
    source: Object.freeze({ ...source }),
    contractVersion: declaration.contractVersion,
    deploymentId: subject.deploymentId,
    admissionEpoch: subject.admissionEpoch,
    generation: declaration.generation,
    projection: declaration.projection,
    sourceRevision: declaration.sourceRevision,
    sourceUpdatedAt: declaration.sourceUpdatedAt,
    eligibilityDigest: declaration.eligibilityDigest,
    state,
    freshness,
    completeness,
    declaredCount: members.length,
    endReached: true,
    members: normalizeMembers(members, current),
    ...(mechanism && { mechanism: normalizeMechanism(mechanism) }),
  });
}

function bindings(declaration: SourceDeclaration): SourceBinding[] {
  const base = {
    sourceKind: sourceKind[declaration.source.producer],
    projectionScope: declaration.projection,
    sourceState: declaration.state,
    completeness: declaration.completeness,
    freshness: declaration.freshness,
  };
  return declaration.members.length === 0
    ? [{ ...base, sourceId: null, sourceRevisionId: null, sourceVersion: null }]
    : declaration.members.map(({ id, revisionId, version }) => ({
        ...base,
        sourceId: id,
        sourceRevisionId: revisionId,
        sourceVersion: version,
      }));
}

async function readPrescribingDeclarations<Tx>(
  tx: Tx,
  reader: PrescribingEvidenceReader<Tx>,
  subject: Subject,
  retained: Feature012Generations<PrescribingSource>,

  actionAt: string,
) {
  const sources = prescribingSources(subject);
  if (
    !hasSourceTime(actionAt) ||
    !uuid.test(subject.patientId) ||
    !uuid.test(subject.managedPatientId) ||
    retained.length !== sources.length
  )
    unavailable();
  const declarations = [];
  for (const source of sources) {
    const binding = retained.find(
      (entry) => entry.source.producer === source.producer && entry.source.scope === source.scope,
    );
    if (!binding || binding.generation < 1n) unavailable();
    declarations.push(
      normalizedDeclaration(
        await reader.read(tx, subject, source, actionAt),
        subject,
        source,
        binding.generation,
      ),
    );
  }
  return declarations;
}

export async function requireCurrentPrescribingReplaySources<Tx>(
  expectedDigest: string,
  ...read: Parameters<typeof readPrescribingDeclarations<Tx>>
): Promise<void> {
  if (digest(await readPrescribingDeclarations(...read)) !== expectedDigest) deny();
}

export async function capturePrescribingEvidence<Tx>(
  tx: Tx,
  reader: PrescribingEvidenceReader<Tx>,
  subject: Subject,
  retained: Feature012Generations<PrescribingSource>,
  revision: Feature012ClinicalEvidence['prescriptionRevision'],
  actionAt: string,
) {
  const declarations = await readPrescribingDeclarations(tx, reader, subject, retained, actionAt);
  const mechanism = declarations.find((declaration) => declaration.mechanism)?.mechanism;
  const sourceSetRevision = digest(
    declarations.map((declaration) => ({
      source: declaration.source,
      deploymentId: declaration.deploymentId,
      admissionEpoch: declaration.admissionEpoch,
      contractVersion: declaration.contractVersion,
      generation: declaration.generation,
      sourceRevision: declaration.sourceRevision,
    })),
  );
  const policyEvidence: PrescribingEvidence = {
    status: 'produced',
    sourceSetRevision,
    sources: Object.freeze(
      declarations.map((declaration) =>
        Object.freeze({
          kind: sourceKind[declaration.source.producer],
          state: declaration.state,
          freshness: declaration.freshness,
          complete: declaration.completeness === 'complete_within_declared_scope',
          required: true,
        }),
      ),
    ),
    ...(mechanism && { approvedScenario: mechanism }),
  };
  return Object.freeze({
    declarations: Object.freeze(declarations),
    capturedAt: actionAt,
    sourceSetRevision,
    sourceSetDigest: digest(declarations),
    clinicalEvidenceDigest: clinicalEvidenceDigest({
      prescriptionRevision: revision,
      requiredSources: declarations.flatMap(bindings),
      mechanism: mechanism ?? null,
    }),
    policyEvidence: Object.freeze(policyEvidence),
  });
}

export type CapturedPrescribingEvidence = Awaited<ReturnType<typeof capturePrescribingEvidence>>;

export async function revalidatePrescribingEvidence<Tx>(
  captured: CapturedPrescribingEvidence,
  ...read: Parameters<typeof capturePrescribingEvidence<Tx>>
): Promise<void> {
  const current = await capturePrescribingEvidence(...read);
  if (
    current.sourceSetDigest !== captured.sourceSetDigest ||
    current.clinicalEvidenceDigest !== captured.clinicalEvidenceDigest
  ) {
    throw new Feature012DependencyChanged();
  }
}
