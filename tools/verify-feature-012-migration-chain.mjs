// Verify the sealed F011 source and the separately bound additive F012 migrations.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { f012CiWorkflowSha256 } from './tooling-history.mjs';
import { safeSource } from './verification/sandbox.mjs';

const predecessor = 'fbd2b5312a5038aad21db0001a17dac22bdcbf7e';
const governanceSuccessor = '9ab593e010672f3482c31d6cf002b82bdba5f28d';
const governanceInputs = new Set([
  '.specify/memory/constitution.md',
  'shifaa-prd.md',
  'SHIFAA-Implementation-Plan-MASTER.md',
]);
const directory = 'supabase/migrations';
const additions = new Map([
  [
    `${directory}/20261112001200_f012_source_admission.sql`,
    '96719e8101fc247df4e2b75b7bb46c1f0709f82985208f50286a5176253d89da',
  ],
  [
    `${directory}/20261112001201_f012_native_guard.sql`,
    'a47178ccf493a466aa174f9002277b370f793d8e85db94e601303d91e838f50e',
  ],
  [
    `${directory}/20261112001202_f012_writer_participation.sql`,
    '2d195a4bdab4f503508193ec5ef12decdd46185736cbcde65f0935b8456673a3',
  ],
  [
    `${directory}/20261112001203_f012_roster.sql`,
    'c0f6b303b9c5f142400b2ba9a0680dce36c9b90db0cfc8f9e5b9193418c73c71',
  ],
  [
    `${directory}/20261112001204_f012_prescribing.sql`,
    'cf5c25598ea558c0db2766ad9ad0b1a75a7318312308c5f9865f0f203865f3bb',
  ],
  [
    `${directory}/20261112001205_f012_review.sql`,
    '1e9150a35a47f449a60f3ecdde334d18ebde3c1ec6ff94414aac0b4c8ff1bd50',
  ],
  [
    `${directory}/20261112001209_f003_workforce_eligibility.sql`,
    'dc5130a7288e77584d3c049f5be36076ec0456baca27065632ca116980a25cb4',
  ],
  [
    `${directory}/20261112001210_f012_receipt_executor_isolation.sql`,
    'de37e91b4b2b6296fe472ba0f1eae8c84f0a3a57a94429b5884e5b92395910f2',
  ],
  [
    `${directory}/20261112001211_f012_f011_source_writers.sql`,
    '6a1914ab3fa54a8c440723efe364627cb0e5e39d47b07db6d955cf862c8a78c8',
  ],
  [
    `${directory}/20261112001212_f012_f011_evidence_projection.sql`,
    'cf8e3e098491a01f5ce4f069801173876cd37b8d60408424c364edd8f4a85846',
  ],
  [
    `${directory}/20261112001213_f012_unsigned_authority.sql`,
    '9cb03324f81d2a5cec126b9e4b79d3d111ce9d30e2c9ddd161baaed1a20728a4',
  ],
  [
    `${directory}/20261112001214_f012_unsigned_outcome.sql`,
    '57b7ee86e76d9e5f1b42a6c3f90ddbab68142b44eef53fecb4621c48ae402054',
  ],
  [
    `${directory}/20261112001215_f012_unsigned_effects.sql`,
    '40596ac8fc1d891e0ec664a0e39159fb236248d70bce8966d4bd43d7094d9038',
  ],
  [
    `${directory}/20261112001216_f012_prescribing_routes.sql`,
    'b6f521369821d46c4e2ce7a17109dd42a4aefbedd876f85646808f87379b2cf6',
  ],
  [
    `${directory}/20261112001217_f012_reviewer_authorization.sql`,
    '09a92891131d839d33dfe582f06972acabea1736a978f6b5f66e24ee4557232d',
  ],
  [
    `${directory}/20261112001218_f012_review_issue_authority.sql`,
    'ab023b49b92bbf6009e3b92db030b8639e6f0355f7af193f55147332f9688985',
  ],
  [
    `${directory}/20261112001219_f012_review_decision_readback.sql`,
    'efaf4e52263a694cfc3cd0f402e158948134ea90dccc0a2717085ac6bbf9d461',
  ],
  [
    `${directory}/20261112001220_f012_review_request_payload_digest.sql`,
    '3a96537a073b85737ffec3cd26c7ef0bf97c505bca3cedda353c896d294c05bc',
  ],
  [
    `${directory}/20261112001221_f012_review_commit_effects.sql`,
    '7f83523039f480db4eb5720da81e864ee874603103fe1861452480c868afd838',
  ],
  [
    `${directory}/20261112001222_f012_review_warning_effect.sql`,
    '67e4929e08a16a76e43381e6b939f19dbed129c043a4ab351300496599b0c9f4',
  ],
  [
    `${directory}/20261112001223_f012_review_normal_request.sql`,
    '94af99f94b252423734778c9be3573b3ec3d6b432243fedfe68827e7650aeeaa',
  ],
  [
    `${directory}/20261112001224_f012_review_detail_selector.sql`,
    '875e14f68ed47e69ea37c7dce52d12a9f3b93bbcb4613e7272f6dfe1a042e76b',
  ],
  [
    `${directory}/20261112001225_f012_review_assignment_effects.sql`,
    '1d49eb67e0a2891ad49c6a41afda17c75658e601aaa555bae29176f582c2433b',
  ],
  [
    `${directory}/20261112001226_f012_review_normal_decision.sql`,
    'bcb21fd0a7ace72ac2fc21c4c7c974dc4ddc325dce72f76071e2449b9f56fc73',
  ],
  [
    `${directory}/20261112001227_f012_review_discovery.sql`,
    '1fa3630f2f7167cb54484be113445ffa56d361bd218978e4a7ae97a312511391',
  ],
  [
    `${directory}/20261112001228_f012_review_issue_receipt.sql`,
    'bd7d370667c8532c77dbbc2298ffc7551e8dc92d50b75ffd1b878f908a6f3937',
  ],
  [
    `${directory}/20261112001229_f012_review_detail_projection.sql`,
    'e24105020e29488954cb7095cfcddf9a56ea3881ba6275b0bbaf1d9ef6541e05',
  ],
  [
    `${directory}/20261112001230_f012_review_route_scope.sql`,
    'f00a57d1b9cda4b65726d95c0e68608a29c5c12352596bf4d2fe8298f0815a88',
  ],
  [
    `${directory}/20261112001231_f012_signing.sql`,
    'ef9eaf6e76a3948f031a3385313543a2323419b096380cda1137655cc7367447',
  ],
  [
    `${directory}/20261112001232_f012_signing_effects.sql`,
    '2852c6b7fe7f1fcc555280b0a42e9e9cba0fcf152a4e26f4af4a3058d716cb61',
  ],
  [
    `${directory}/20261112001233_f012_cancel_effects.sql`,
    '4beb000ab8bf0e601dc32ada30595ec51ca281592b3e45ce6d40f7e9dc57a7dd',
  ],
  [
    `${directory}/20261112001234_f012_prescription_care_read.sql`,
    'd3c4077ec5f50c333c2c14f0f19f385978c44e0492b31821e3f0d955f5e41eee',
  ],
  [
    `${directory}/20261112001235_f012_prescriber_safety_read.sql`,
    '9dca74a5fc0940d351cf581974a999a24c1ecf8ad4476cf502b3995127777a4e',
  ],
]);
export const additivePaths = Object.freeze([...additions.keys()]);
const ciWorkflow = '.github/workflows/ci.yml';
const verifier = 'tools/verify-feature-011-contracts.mjs';
const f011 = 'specs/011-allergies-clinical-content-governance';
const decisionDirectory = 'specs/012-prescription-safety-governed-overrides/decisions';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
}

function predecessorBlobs(cwd) {
  const entries = git(cwd, 'ls-tree', '-rz', predecessor).toString('utf8').split('\0');
  return new Map(
    entries.filter(Boolean).flatMap((entry) => {
      const tab = entry.indexOf('\t');
      const [mode, type, oid] = entry.slice(0, tab).split(' ');
      return type === 'blob' && (mode === '100644' || mode === '100755')
        ? [[entry.slice(tab + 1), oid]]
        : [];
    }),
  );
}

function assertSealedBytes(cwd, file, blob, gitFormat) {
  assert.ok(blob, `Missing regular F011 predecessor blob: ${file}`);
  const content = bytes(cwd, file);
  const oid = createHash(gitFormat)
    .update(`blob ${content.length}\0`)
    .update(content)
    .digest('hex');
  assert.equal(oid, blob, `F011 input changed: ${file}`);
}

function bytes(cwd, file) {
  return readFileSync(safeSource(cwd, file));
}

function sha256(input) {
  return createHash('sha256').update(input).digest('hex');
}

export function assertExactMigrationInventory(actual, sealed) {
  assert.equal(sealed.length, 38, 'Original F011 migration inventory has drifted');
  const expected = [...sealed, ...additivePaths];
  const versions = expected.map((file) => {
    const format = /^supabase\/migrations\/(\d{14})_[a-z0-9_]+\.sql$/;
    const match = format.exec(file);
    assert.ok(match, `Invalid migration path: ${file}`);
    return match[1];
  });
  assert.ok(
    versions.every((version, i) => i === 0 || version > versions[i - 1]),
    'Migration versions must be unique and increasing',
  );
  assert.deepEqual(actual, expected, 'Migration inventory has unexpected changes');
}

export function readCandidateMigration(candidateRoot, path) {
  assert.ok(additions.has(path), `Path is outside the exact F012 migration inventory: ${path}`);
  const migration = bytes(candidateRoot, path);
  assert.equal(sha256(migration), additions.get(path), `F012 migration bytes differ: ${path}`);
  return migration;
}

function readApprovedSuccessor(candidateRoot, approvalName, approvalSha256, bindingName) {
  const approvalBytes = bytes(candidateRoot, `${decisionDirectory}/${approvalName}`);
  assert.equal(
    sha256(approvalBytes),
    approvalSha256,
    'The exact Product Owner approval record has changed',
  );
  const approval = JSON.parse(approvalBytes);
  const bindingBytes = bytes(candidateRoot, `${decisionDirectory}/${bindingName}`);
  assert.equal(
    sha256(bindingBytes),
    approval.bindingSha256,
    'The exact approved successor binding has changed',
  );
  const binding = JSON.parse(bindingBytes);
  assert.equal(approval.decision, 'APPROVED_FOR_VERIFICATION_COMPATIBILITY');
  assert.equal(binding.predecessor, predecessor);
  for (const field of ['bindingId', 'predecessor', 'candidateRevision', 'integrationBase']) {
    assert.equal(approval[field], binding[field], `Approval binding differs at ${field}`);
  }
  assert.equal(approval.bindingVersion, binding.version);
  assert.deepEqual(approval.owningIssues, binding.owningIssues);
  assert.deepEqual(approval.input, binding.input);
  return approval;
}

export function readApprovedFacilitySuccessor(candidateRoot) {
  return readApprovedSuccessor(
    candidateRoot,
    'f003-workforce-persistence-approval-v1.json',
    '66f4fdfee4bf2a7bb1892208b385b3687d9b1f7010ee19272ae864fe83d4d8fb',
    'f003-workforce-persistence-successor-v1.json',
  );
}

export function readApprovedWorkforceEligibilitySuccessor(candidateRoot) {
  return readApprovedSuccessor(
    candidateRoot,
    'f003-workforce-eligibility-approval-v1.json',
    '9778f5926153e258bbbfca7761c9dacd89159952853b6e979a5e73b51a72d00a',
    'f003-workforce-eligibility-successor-v1.json',
  );
}

export function readApprovedNativeRepositorySuccessor(candidateRoot) {
  return readApprovedSuccessor(
    candidateRoot,
    'f012-t011-native-repository-approval-v1.json',
    'e1cb40f308e5bf4af66627afe0d7c9f6da139bb901b9f12f9ac297c32a8f1a22',
    'f012-t011-native-repository-successor-v1.json',
  );
}

export function readApprovedFacilityCompositionSuccessor(candidateRoot) {
  return readApprovedSuccessor(
    candidateRoot,
    'f012-t013-facility-composition-approval-v1.json',
    'd7a1c14fff102a292aa3f6dc5c8466c2c82ac1948a723fa9b50b12089d95312a',
    'f012-t013-facility-composition-successor-v1.json',
  );
}

export function readApprovedT013NativeRepositorySuccessor(candidateRoot) {
  return readApprovedSuccessor(
    candidateRoot,
    'f012-t013-native-repository-approval-v1.json',
    '740a3307de0c3b46b0dc8e1c39b4e86cc75d93f4a88fa408b1d85572c4902e3e',
    'f012-t013-native-repository-successor-v1.json',
  );
}

export async function verifyExtendedChain(predecessorRoot, candidateRoot = root) {
  const historical = realpathSync(predecessorRoot);
  const candidate = realpathSync(candidateRoot);
  const approval = readApprovedFacilitySuccessor(candidate);
  const workforceEligibilityApproval = readApprovedWorkforceEligibilitySuccessor(candidate);
  assert.deepEqual(
    workforceEligibilityApproval.input.historical,
    approval.input.historical,
    'Workforce eligibility successor historical input differs from persistence successor',
  );
  assert.deepEqual(
    workforceEligibilityApproval.input.active,
    approval.input.candidate,
    'Workforce eligibility successor does not chain from the persistence candidate',
  );
  const facilityCompositionApproval = readApprovedFacilityCompositionSuccessor(candidate);
  assert.deepEqual(
    facilityCompositionApproval.input.historical,
    approval.input.historical,
    'Facility composition successor historical input differs from persistence successor',
  );
  assert.deepEqual(
    facilityCompositionApproval.input.active,
    workforceEligibilityApproval.input.candidate,
    'Facility composition successor does not chain from the eligibility candidate',
  );
  const nativeRepositoryApproval = readApprovedNativeRepositorySuccessor(candidate);
  const t013NativeRepositoryApproval = readApprovedT013NativeRepositorySuccessor(candidate);
  assert.deepEqual(
    t013NativeRepositoryApproval.input.historical,
    nativeRepositoryApproval.input.historical,
    'T013 native-repository successor historical input differs from T011 successor',
  );
  assert.deepEqual(
    t013NativeRepositoryApproval.input.active,
    nativeRepositoryApproval.input.candidate,
    'T013 native-repository successor does not chain from the T011 candidate',
  );
  const successors = [t013NativeRepositoryApproval, facilityCompositionApproval];
  assert.equal(
    new Set(successors.map((successor) => successor.input.path)).size,
    successors.length,
    'Approved successors must bind distinct sealed inputs',
  );
  assert.notEqual(historical, candidate, 'Separate predecessor view required');
  assert.equal(git(historical, 'rev-parse', 'HEAD').toString().trim(), predecessor);
  assert.equal(git(historical, 'status', '--porcelain=v1').toString(), '', 'Dirty predecessor');
  git(candidate, 'merge-base', '--is-ancestor', predecessor, 'HEAD');
  git(candidate, 'merge-base', '--is-ancestor', governanceSuccessor, 'HEAD');
  const blobs = predecessorBlobs(candidate);
  const gitFormat = git(candidate, 'rev-parse', '--show-object-format').toString().trim();
  const sealedPaths = (dir) =>
    [...blobs.keys()].filter((file) => file.startsWith(dir + '/')).sort();
  const sealed = sealedPaths(directory);
  const list = (cwd) =>
    readdirSync(join(cwd, directory))
      .map((name) => `${directory}/${name}`)
      .sort();
  assert.deepEqual(list(historical), sealed, 'Original migration view changed');
  assertExactMigrationInventory(list(candidate), sealed);
  assertSealedBytes(historical, verifier, blobs.get(verifier), gitFormat);
  const { verifyFeature011Contracts } = await import(
    pathToFileURL(join(historical, verifier)).href
  );
  const original = await verifyFeature011Contracts({ root: historical });
  assert.equal(original.result, 'PASS', original.failures.join('\n'));
  const sealedInputs = new Set([
    ...sealedPaths(f011),
    ...Object.keys(original.inputDigests),
    ...sealed,
    verifier,
    'tools/feature-011-native-supabase-bootstrap.mjs',
  ]);
  // The pinned F011 verifier sees the original workflow. The candidate workflow
  // is bound separately because it orchestrates historical and extended views.
  assert(sealedInputs.delete(ciWorkflow), 'Missing historical workflow binding');
  assertSealedBytes(historical, ciWorkflow, blobs.get(ciWorkflow), gitFormat);
  assert.equal(
    sha256(bytes(candidate, ciWorkflow)),
    f012CiWorkflowSha256,
    'The exact additive CI workflow has changed',
  );
  for (const successor of successors) {
    const { input } = successor;
    assert(sealedInputs.has(input.path), 'Expected one original sealed input');
    assert.equal(blobs.get(input.path), input.historical.blob);
    assert.equal(sha256(bytes(historical, input.path)), input.historical.sha256);
    assert.equal(sha256(bytes(candidate, input.path)), input.candidate.sha256);
  }
  for (const file of sealedInputs) {
    assertSealedBytes(historical, file, blobs.get(file), gitFormat);
    // PR #609 ratified exact appendices on these three documents.
    const candidateBlob = governanceInputs.has(file)
      ? git(candidate, 'rev-parse', `${governanceSuccessor}:${file}`).toString().trim()
      : blobs.get(file);
    const successor = successors.find(({ input }) => input.path === file);
    const expectedBlob = successor ? successor.input.candidate.blob : candidateBlob;
    assertSealedBytes(candidate, file, expectedBlob, gitFormat);
  }
  const extended = sealed.map((file) => ({
    path: file,
    sha256: sha256(bytes(candidate, file)),
  }));
  for (const path of additivePaths) {
    extended.push({ path, sha256: sha256(readCandidateMigration(candidate, path)) });
  }
  return {
    historical: {
      result: original.result,
      predecessor,
      preservedInputs: sealedInputs.size,
      migrations: sealed.length,
    },
    extended: {
      result: 'SOURCE_INVENTORY_PASS',
      approvedBinding: approval.bindingId,
      approval: approval.approvalId,
      approvedRuntimeCandidate: approval.candidateRevision,
      nativeRepositorySuccessor: {
        approvedBinding: nativeRepositoryApproval.bindingId,
        approval: nativeRepositoryApproval.approvalId,
        approvedRuntimeCandidate: nativeRepositoryApproval.candidateRevision,
        input: nativeRepositoryApproval.input,
      },
      workforceEligibilitySuccessor: {
        approvedBinding: workforceEligibilityApproval.bindingId,
        approval: workforceEligibilityApproval.approvalId,
        approvedRuntimeCandidate: workforceEligibilityApproval.candidateRevision,
        input: workforceEligibilityApproval.input,
      },
      facilityCompositionSuccessor: {
        approvedBinding: facilityCompositionApproval.bindingId,
        approval: facilityCompositionApproval.approvalId,
        approvedRuntimeCandidate: facilityCompositionApproval.candidateRevision,
        input: facilityCompositionApproval.input,
      },
      t013NativeRepositorySuccessor: {
        approvedBinding: t013NativeRepositoryApproval.bindingId,
        approval: t013NativeRepositoryApproval.approvalId,
        approvedRuntimeCandidate: t013NativeRepositoryApproval.candidateRevision,
        input: t013NativeRepositoryApproval.input,
      },
      migrations: extended,
      ciWorkflowSha256: f012CiWorkflowSha256,
      governanceSuccessor,
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.equal(process.argv.length, 3, 'Supply the separate clean predecessor worktree path');
  const result = await verifyExtendedChain(process.argv[2]);
  console.log(JSON.stringify(result, null, 2));
}
