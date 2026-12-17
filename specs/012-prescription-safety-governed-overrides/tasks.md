# Tasks: F012 Prescription safety and governed overrides

> **Feature:** `012-prescription-safety-governed-overrides` · **Plan status:** `PLAN_APPROVED` · **Task inventory:** `TASKED / GENERATED_FOR_REVIEW`, 2026-11-12.
> **Authorization:** Yousef Osama, Product Owner, direct “Authorize Tasks Phase Only” instruction, followed by “Authorize Tasks Analyze and Review Only” on 2026-11-12. This document includes the expressly authorized post-generation Tasks corrections; **all 86 implementation/verification tasks below remain unstarted, and publication, implementation and release remain separately gated**. A checked box requires actual acceptance evidence; none is checked here.

## Graduation delivery scope

The [January 15 graduation scope decision](decisions/graduation-demo-scope-2026-12-07.md)
retains the isolated academic demo and removes the live F012 implementation
from the graduation delivery plan. T010–T013 are **CANCELLED FROM GRADUATION
SCOPE**. The protected task definitions and checkbox history remain as the
engineering record. Read downstream dependencies through the scope decision.

The [F012 graduation scope restoration](decisions/f012-graduation-scope-restoration-2026-12-07.md)
supersedes that delivery-scope disposition for graduation planning: F012 live
implementation and T010–T013 are restored to active graduation development
scope. The protected task definitions and checkbox history remain unchanged,
and no checkbox is checked by the restoration.

## Effective input and execution boundary

Read the [exact Plan approval](readiness/plan-approval-2026-11-12.md) (SHA-256 `d95797de61827aa474d5eb7bd52836c2e583f44d01d64f1b4a34f0d73a741ef1`) with its [post-merge authority reconciliation](readiness/post-merge-plan-approval-2026-11-12.md) (SHA-256 `d7b53e97de147a1e3cc1ee04f777d1b9a799f18b620cc1a7c6e73fcfb14c6825`). Canonical integration is `d62ec5d15d831552065da256ab7041e7f227964f`; local `codex/f012-specify-20261023` HEAD `aaa9a1afa6bb2d23c61548785649e8e434728563` has the identical tree `4b88327f46c46dc757d8fb8683d4efc40c5e8290`. This is not an unperformed merge or synchronization claim.

The six approved Plan sources and the approved [Specification](spec.md) remain unchanged. Read [consolidated v0.2.0](contract-amendment/plan-closure-consolidated-v0.2.0.md) specific resolutions over the older [NAC-1](contract-amendment/native-authority-nac1-successor-v0.1.0.md), [source-consumption](contract-amendment/source-consumption-successor-v0.1.0.md), model/rank alternatives and preserved preparation labels. [Reviewer contract](contract-amendment/reviewer-contract-v0.1.0.md), integrated PRD/Master/UI/API/Data appendices, accepted D1–D3/P1–P3/S1–S8/S4/C1/C2/U1 and exact C2/C3 visual approvals control. No settled decision is reopened. Source clauses and hashes are in the bound reconciliation §§2–5 and the [generation receipt](readiness/tasks-generation-2026-11-12.json).

F012’s named pre-Plan OPEN-UX-001 composition requirement and positive J-04/AC-13 **logical** path are satisfied by integrated design authority. They are not implemented positive reads or native/device/security PASS. OPEN-TECH-001/002, OPEN-UX-002/OPEN-TECH-003 and independent security/native/RLS/race/recovery obligations remain at their assigned implementation/verification stages. Full OpenAPI 3.1.1 semantics remains **VALIDATION_NOT_AVAILABLE** until T080 obtains actual evidence. Genuine clinical/legal/credential/facility/production gates restrict their actual capabilities; no production PHI, clinical executable vectors or signatures are authorized. Preserve `not_fully_checked`.

Workflow 2.3.0 orders exact Plan approval → Tasks → separately authorized analysis/review → baseline publication → Issue handoff → separately authorized implementation. No rule requires a new Git integration between the recorded local Plan decision and this expressly authorized local Tasks generation. PR-only integration remains mandatory when publication is authorized; neither local approval nor this file authorizes publishing. Preserve both feature pointers and all historical/private evidence.

## Task interpretation and evidence contract

- Each task has exact dependency and acceptance-evidence lines. All evidence destinations below are **future outputs**, not files or PASS results claimed to exist. New implementation paths are planned destinations inside verified existing repository roots; allocate migration names safely against the execution baseline before writing, never overwrite an existing migration.
- Task source is the approved spec journey/AC, Plan §6, accepted consolidated §§3–8 and integrated canonical appendices. Coverage tables below identify exact requirements and operations. Verbatim model constraints are attached to their owning implementation task; preparation words such as “proposed” in those quotations retain their historical attribution, while accepted consolidated resolutions/current approval control their meaning. Earlier model §13 signing-only/offline-only withdrawal and workforce-only profile/rank summaries are superseded; do not implement them.
- Verification tasks before implementation mean **author tests and record expected RED**, not weaken tests or claim a checkpoint passed. The corresponding checkpoint requires actual GREEN/raw evidence. Every evidence record binds commit, input hashes, runtime/database/role/config identities, actual command/exit/raw output, expected and observed effects, omissions and owner review. Independent API and forced-RLS results are distinct; tester PASS is not security acceptance.
- Root retains lifecycle, acceptance, ledgers and Git. `[P]` marks only disjoint authoring/implementation files after listed dependencies; it does not authorize agents or concurrent database/Docker/harness operations. Shared routes/migrations/catalogs/generator outputs and all harness execution are serialized. Generation authorizes no task execution, installation or database reset; the generation receipt discloses actual tooling checks and side effects.
- Existing scripts (for example `pnpm verify`) must be inspected again at execution; retained Supabase state is never disposable merely because the worktree differs. New tools/commands named below must be implemented by their owning task before invocation. No hand edits to generated clients/contracts or approved source bytes.

## Story order and minimum demonstrable increment

The Specification supplies J-01…J-05 without P1/P2 priority labels; US1…US5 below preserve that order and do not invent product priority. The smallest demonstrable synthetic increment is **US1 after Phase 2**, not complete F012 or clinical release. US2 depends on US1; US3 adds emergency to US2; US4 depends on US2 signing but not US3; US5 exercises the completed affected journeys. No story checkpoint relies on a later story.

## Phase 1 — Setup and approved-input gates

**Independent outcome:** Establish reproducible inputs and a safe future execution harness. No stage or runtime work is authorized by generating this inventory.

- [X] T001 [NFR-QUALITY-001, NFR-API-001] Bind the approved Specification, exact six Plan hashes, C1/C2/U1, C2/C3 baselines and current OPEN-gate restrictions; classify synthetic versus professional/release gates without reopening accepted decisions — `specs/012-prescription-safety-governed-overrides/evidence/implementation/input-binding.json`
  - Depends on: `none`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t001.json` — Record every source SHA, approval owner, integrated commit and gate capability/earliest stage; mismatch stops execution; no fabricated Design or professional signature; AC-14, AC-15, AC-16.

- [X] T002 [NFR-QUALITY-001, NFR-PRIV-002, NFR-DATA-001] Specify and verify an isolated, synthetic, non-owner API/PostgreSQL harness with distinct native sessions/persons, controlled failpoints and separate restore target; inspect every script resource before use — `specs/012-prescription-safety-governed-overrides/evidence/implementation/harness-admission.json`, `tools/verify-feature-012-harness.mjs`
  - Depends on: `T001`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t002.json` — Record actual Docker/project/volume/database ownership, synthetic provenance, pinned image/config, raw commands and exits; retained shifaa-local-supabase records/volumes are never reset; unknown isolation denies destructive work. Before any package-manager invocation, record PATH resolution and approved Node/pnpm versions, inspect any vite-plus/shim delegation and confirm dependency completion/integrity; a partially populated ignored store is not a usable installation. No implicit installation or directory cleanup; AC-06, AC-10, AC-12, AC-14.

- [X] T003 [FR-SAFE-003, FR-SAFE-004, FR-SAFE-005, FR-SAFE-007, NFR-QUALITY-001] Prepare nonclinical W-M/W-NA/N/E executable harness candidates and obtain their separately applicable exact-byte acceptance before use; preserve original three fixtures and all five approved artifact hashes — `packages/test-kit/src/feature-012.ts`, `specs/012-prescription-safety-governed-overrides/evidence/implementation/mechanism-input-acceptance.json`
  - Depends on: `T001`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t003.json` — Record logical context, exact accepted manifest/vector/harness hashes and owner; unaccepted candidate remains disabled, not a clinical rule. Controlled/NTI flags never select severity, monitoring applicability or emergency eligibility; AC-01, AC-04, AC-07, AC-14.
  - [Product Owner exact-byte acceptance and evidence retention](decisions/t003-reusable-nonclinical-acceptance-2026-11-22.md)

- [X] T004 [P] [NFR-API-001, NFR-API-002, NFR-SEC-001] Author separately selectable schema-only and future route-integration positive/negative cases for all twelve tuples, closed R1/R2 and three update branches, branch-specific ETags, nullable/omitted fields, errors, security and cursor scope — `packages/contracts/src/feature-012.test.ts`, `services/api/src/routes/feature-012.contract.test.ts`
  - Depends on: `T001`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t004.json` — Tests reject extra/mixed fields, selector/assignee/patient/facility injection, forged context and hidden nested fields; preserve nine mutations and six version-precondition carriers. Initial RED is recorded, not acceptance. T005 requires only generated schema/client tests GREEN; actual route assertions remain RED/unexecuted until the owning routes exist, then run at their story checkpoints. Complete source-only OpenAPI semantics can be checked before code generation if an already approved trusted validator is available; absence remains VALIDATION_NOT_AVAILABLE and never triggers an implicit install. Final implemented parity stays in T080; AC-06, AC-08, AC-09, AC-13, AC-16.

- [X] T005 [NFR-API-001, NFR-API-002, NFR-PORT-001] Implement deterministic F012 contract/client generators from the unchanged approved OpenAPI; add scripts and package exports using existing F011 generation conventions, never handwrite generated operation methods — `tools/generate-feature-012-contract.mjs`, `tools/generate-feature-012-client.mjs`, `packages/contracts/package.json`, `packages/api-client/package.json`, `packages/contracts/src/feature-012.ts`, `packages/api-client/src/feature-012.ts`
  - Depends on: `T004`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t005.json` — New node tools/generate-feature-012-contract.mjs and node tools/generate-feature-012-client.mjs commands generate exact twelve tuples; their --check modes return zero diff; approved YAML hash unchanged; schema/client-only contract negatives pass without requiring not-yet-implemented routes. No route authorization/RLS PASS is inferred; AC-06, AC-13, AC-16.

- [X] T006 [P] [NFR-I18N-001, NFR-A11Y-001] Author Arabic-first/English parity, semantic safety/source states and accessible-name tests including terminal manual re-release prohibition and inability to recall disclosed information — `packages/i18n/src/feature-012.test.ts`
  - Depends on: `T001`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t006.json` — Tests enumerate both locales, six distinct source meanings, blocked actions, historical non-use, withdrawal irreversibility and no unexplained F014 terminology; missing strings or collapsed meanings fail; AC-03, AC-13, AC-15.

- [X] T007 [NFR-I18N-001, NFR-A11Y-001] Implement shared ar-EG/en-EG catalogs using approved C2/C3 copy, isolated bidi identifiers and plain source-state wording; export through existing i18n boundary; register the new parity suite in the existing explicit test script — `packages/i18n/src/feature-012.ts`, `packages/i18n/src/index.ts`, `packages/i18n/package.json`
  - Depends on: `T006`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t007.json` — Parity and accessible-name tests pass; no clinical assurance/dispensing wording; all action/result/error/reference/time/next-step copy available in both languages; AC-03, AC-13, AC-15.

## Phase 2 — Foundational authority, transactions and protection

**Independent outcome:** Every dependent sensitive effect remains disabled until the complete writer/native/configuration fence is admitted and its independent tests pass.

- [X] T008 [NFR-SEC-001, NFR-DATA-001, NFR-DATA-002] Author admission/generation schema and zero-row/current-set tests, including unknown scope, empty-to-first insert, content series head changes, clock-driven eligibility and failed generation writes — `infra/db/tests/feature-012-source-fence.sql`
  - Depends on: `T002`
  - Acceptance evidence: [Historical task receipt](evidence/implementation/t008.json) and [integration finalization](evidence/implementation/t008-t016-finalization.md) — Raw SQL demonstrates constraints and no complete-set claim from public pagination or per-assertion CAS; generation alone never passes commit-currentness checks; AC-01, AC-02, AC-10, AC-14.

- [X] T009 [FR-SAFE-001, FR-SAFE-003, NFR-SEC-001, NFR-DATA-001, NFR-DATA-002] Add expand-only source-admission and producer-generation schema/functions; initialize approved scopes through restricted provisioning, never caller upsert; enforce rank-zero SHARE reads/exclusive mutations before original writer locks — `supabase/migrations/20261112001200_f012_source_admission.sql`, `services/api/src/adapters/postgres/feature-012-source-fence.ts`
  - Depends on: `T008`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t009-finalization.md` and historical `specs/012-prescription-safety-governed-overrides/evidence/implementation/t009.json` — Migration up/upgrade tests on admitted disposable harness pass; missing row/generation/epoch denies; same-transaction source write increments generation; constraints quoted below are enforced; AC-01, AC-02, AC-10, AC-14.

  Verbatim model constraints for this task (accepted resolutions above prevail):

  > platform.f012_source_admission | deployment_id UUID PK, admission_epoch UUID NOT NULL with unique deployment/epoch pair; one provisioned trusted row per isolated deployment. No request-side upsert/repair; missing/unknown epoch denies. Non-owner capture SHARE; participating writer/mutation UPDATE lock, no upgrade.

  > clinical.safety_source_generations | Composite PK deployment_id/admission_epoch/producer_key/scope_key/contract_version; FK to exact admission deployment/epoch; generation bigint NOT NULL CHECK >0 with no wrap. Closed admitted producer/scope registry; authority-only writers also acquire admission. Source mutation/generation advance same transaction. No generation reset on ordinary retry.

- [X] T010 [P] [NFR-SEC-001, NFR-SEC-003, NFR-SEC-004, NFR-SEC-007] Author NAC-1 raw non-owner privilege/context and pinned-native race tests; include user ban, session delete/downgrade, recovery, expiry equality, access expiry after wait, refresh inverse order and SKIP LOCKED exhaustion - `infra/db/tests/feature-012-native-guard.sql`, `services/api/test/feature-012-native-authority.integration.test.ts`
  - Completion (2026-12-07): exact internal `NotAfter` equality executed and passing (run `564b6ee3…`, receipt SHA-256 `013E0582…`); issue #521 closed COMPLETED with academic acceptance and PO-recorded protected acceptance (independent review deferred in #658, not claimed).
  - Depends on: `T002, T009`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t010.json` — Deny untrusted direct role/GUC forgery, missing/mismatched person/session/instance and workforce-to-subject fallback; prove users/session FOR SHARE conflicts, bounded abort/retry and current authorized replay; no network under locks; AC-06, AC-09, AC-10, AC-12.

- [X] T011 [NFR-SEC-001, NFR-SEC-003, NFR-SEC-004, NFR-SEC-007, NFR-PORT-001] Implement internal retain(tx,serverVerifiedContext,profile) and narrow fixed-search-path NAC-1 helper under accepted NOLOGIN/non-owner/NOBYPASSRLS executor; compose through current repository transaction rather than a separate boolean-check transaction - `supabase/migrations/20261112001201_f012_native_guard.sql`, `services/api/src/modules/identity-continuity/types.ts`, `services/api/src/adapters/postgres/identity-continuity-service.ts`, `services/api/src/adapters/postgres/identity-repository.ts`, `services/api/src/modules/feature-012/native-authority.ts`
  - Completion (2026-12-07): integrated via PR #618 at `2b07cf35…` (14/14 CI incl. hosted adapters); issue #522 closed COMPLETED with academic acceptance and PO-recorded protected acceptance (independent review deferred in #658, not claimed).
  - Depends on: `T010`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t011.json` — Same connection retains native users then matching sessions FOR SHARE through commit; minimal EXECUTE only for trusted Core API, no direct application Auth SELECT/mutation/SET ROLE or service-role; workforce AAL2 and qualifying TOTP inclusive five-minute whole-second freshness, future denied; subject profile no new MFA demand. Post-wait and pre-effect clock checks; expiry is not a physical-WAL deadline; AC-06, AC-09, AC-10, AC-12.

- [X] T012 [P] [NFR-SEC-001, NFR-DATA-001, NFR-QUALITY-001] Enumerate actual online/offline/provisioning/restore writers and test each source/local-authority invalidation against exclusive admission; compare effective functions/grants/triggers with accepted participant inventory — `infra/db/tests/feature-012-participating-writers.sql`, `specs/012-prescription-safety-governed-overrides/evidence/implementation/writer-inventory.json`
  - Completion (2026-12-07): authoritative ledger reconciled (PR #674 `7cafc77…`, #642 integration `72ff98b…`); all five rows complete at academic dimension with recorded exclusions; issue #523 closed COMPLETED with PO-recorded protected acceptance (independent review deferred in #658, not claimed).
  - Depends on: `T002, T009`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t012.json` — Inventory covers F011 allergy insert/head correction, content publish/supersede/eligibility/governance, F010 lifecycle/participants, family/consent, workforce/facility/licence, local F007 recovery, roster, release policy/withdrawal and P3. Unknown/bypassing writer disables affected capability; native writers separately use real row conflicts; AC-02, AC-10, AC-14.
  - [Partial artifact disposition](evidence/implementation/t012-writer-coverage.md) for Issue #523. Fourteen pre-fix RED writer observations are retained in both orderings. Effective writer attribution, remaining predicate and lifecycle cases, and offline and restore boundaries remain open. T013 requires accepted T011 and T012 and owns correction and both-order GREEN.

- [X] T013 [FR-SAFE-001, FR-SAFE-003, NFR-SEC-001, NFR-SEC-003, NFR-DATA-001, NFR-PORT-001] Compose participating SQL and adapter writers under rank-zero admission plus atomic generation changes, preserving their original F007/F010/F011 internal rank order and protected-content boundary; drain unparticipating offline/owner/restore paths — `supabase/migrations/20261112001202_f012_writer_participation.sql`, `services/api/src/adapters/postgres/feature-011-allergies.ts`, `services/api/src/adapters/postgres/feature-011-content.ts`, `services/api/src/adapters/postgres/feature-010-encounters.ts`, `services/api/src/adapters/postgres/facility-service.ts`, `services/api/src/adapters/postgres/family-service.ts`, `services/api/src/adapters/postgres/identity-continuity-service.ts`
  - Completion (2026-12-07): integrated via PR #675 at `d45be04b…`; installed both-order modes 11/11 PASS and adapter modes PASS on the composed tree; issue #524 closed COMPLETED with academic acceptance and PO-recorded protected acceptance (independent review deferred in #658, not claimed).
  - Depends on: `T011, T012`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t013.json` — Actual writer inventory and independent two-session races pass; no unchecked lower-rank dependency or lock upgrade, no local-lock claim over Auth/Docker; source/current-authority mutation and generation are all-or-none. Preserve all predecessor API semantics and historical blobs; AC-02, AC-10, AC-14, AC-16.

- [X] T014 [P] [FR-SAFE-006, FR-SAFE-007, NFR-SEC-001, NFR-SEC-004] Author foundation roster admission/revocation/person-independence tests; include multiple accounts for one person, foreign facility/lane, effective dates, rollback revision and designation expiry equality — `packages/test-kit/src/feature-012-roster.test.ts`, `infra/db/tests/feature-012-roster.sql`
  - Depends on: `T002, T009`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t014.json` — Fail every substituted/expired/revoked designation and untrusted manifest. This foundation suite tests designation authority only; request/assignment lease and takeover tests belong to T031/T032 after their tables exist; AC-05, AC-06, AC-08, AC-10.
  - [Authoring disposition](evidence/implementation/t014.json) under Task interpretation and evidence contract. Sixteen installed cases were skipped and SQL was unexecuted. T015 owns fixture binding and roster GREEN, T020 owns independent non-owner RLS, and T021 owns foundation execution before activation.

- [X] T015 [FR-SAFE-006, FR-SAFE-007, NFR-SEC-001, NFR-SEC-004, NFR-DATA-001] Implement restricted offline deployment roster import/revocation and immutable trusted revision binding, using existing people/accounts and explicit facility/lane synthetic designations; add no online administration operation — `supabase/migrations/20261112001203_f012_roster.sql`, `tools/provision-feature-012-roster.mjs`, `services/api/src/adapters/postgres/feature-012-roster.ts`
  - Depends on: `T013, T014`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t015.json` — Roster tests pass for monotonic trusted versions, immediate revocation and current identity resolution; no credential claim/document stored; source admission and generation protect every import/revoke. Provisioner has dry-run/manifest readback and cannot create live users; AC-05, AC-06, AC-08, AC-10.
  - [Engineering acceptance and integration evidence](evidence/implementation/t015.json) records 21 passing installed cases, the SQL preflight, exact-head technical review, Product Owner authorization and the protected squash of PR #677. Independent assurance remains open under #658.

  Verbatim model constraints for this task (accepted resolutions above prevail):

  > `clinical.f012_reviewer_roster_versions` and `clinical.f012_reviewer_designations` / isolated deployment provisioner | Roster: `deployment_id, revision, manifest_digest, approved_by_ref, provisioned_at`; designation: `roster_version_id, person_id, user_id, facility_id, lane, designation_version, valid_from, valid_until, revoked_at?, revocation_ref?` | Append roster versions; active trusted revision pointer guarded by proposed restricted offline process, no online API. Exact digest/approval and monotonic revision; no rollback activation. Distinct person per attending/second/pharmacist. Revocation current immediately; failure to establish roster denies. No credential document stored.

- [X] T016 [NFR-SEC-005, NFR-SEC-006, NFR-DATA-001, NFR-API-002] Author foundational coordinator failpoint/replay tests using a harness-local guarded probe plus existing audit/outbox/receipt/idempotency infrastructure; cover before/after commit response loss and changed body/action — `services/api/test/feature-012-atomicity.integration.test.ts`
  - Depends on: `T002, T005`
  - Acceptance evidence: [Historical task receipt](evidence/implementation/t016.json) and [integration finalization](evidence/implementation/t008-t016-finalization.md) — Raw counts/digests prove probe/audit/outbox/receipt/idempotency all-or-none, original-key reconciliation when commit unknown, changed body 409 and current reauthorization before receipt disclosure. No new public operation; actual prescribing/sign/review/projection failpoints are tested in T022/T031/T037/T045/T054/T064, not prematurely claimed by this probe; AC-09, AC-12.

- [X] T017 [NFR-SEC-005, NFR-SEC-006, NFR-DATA-001, NFR-API-002, NFR-PORT-001] Implement shared F012 guarded coordinator using existing idempotency/audit/outbox infrastructure and canonical protected receipts; enforce consolidated rank graph, fresh reads and bounded whole-transaction retry — `services/api/src/modules/feature-012/coordinator.ts`, `services/api/src/adapters/postgres/feature-012-receipts.ts`, `services/api/src/adapters/postgres/idempotency-store.ts`
  - Depends on: `T011, T013, T015, T016`
  - Acceptance evidence: [T017 installed coordinator and integration receipt](evidence/implementation/t017.json) — Exclusive admission -> idempotency -> native user/session -> producer generations -> existing F011 -> F012 aggregates -> local authority/roster -> projection control -> all effects/receipt; 10,000 members/scope, 5s total, 2s lock wait, <=3 confirmed-aborted attempts within budget. Unknown commit uses original key; no nested independent transaction/network under locks; AC-02, AC-08, AC-09, AC-10, AC-12.

  Verbatim model constraints for this task (accepted resolutions above prevail):

  > Existing audit/outbox/idempotency + F012 receipt binding / platform/F012 | Opaque event/resource/version/sequence; actor/route/key/body hash; canonical response ciphertext and status/headers; original authority/evidence/assignment bindings | Same transaction as domain. Exact existing infrastructure adapters must be verified, not reimplemented as parallel platform. Receipt unique idempotency record; no purging signed clinical receipt history via generic key expiry. Strict least-field outbox.

- [X] T018 [NFR-SEC-002, NFR-PRIV-002, NFR-PRIV-004, NFR-PORT-001] Author payload protection, canonicalization, absent/null, decimal/UTC, tamper and redaction tests; preserve exact UTF-8 and reject reuse of F011 protected executors or identity normalization — `services/api/src/modules/feature-012/protection.test.ts`, `packages/core/src/feature-012/digests.test.ts`
  - Depends on: `T001`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t018.json` — Cross-language golden digest inputs explicit; nonce/key/AAD/resource/version mismatch fails; no plaintext clinical payload, secret, token or protected artifact in logs/outbox/receipts/errors; retention validity TTL never becomes deletion authority; AC-02, AC-14, AC-15.
  - [Authoring disposition](evidence/implementation/t018.json) under Task interpretation and evidence contract. Three reference vectors passed and fourteen implementation cases were skipped. T019 owns encoder/adapter binding and GREEN, T021 owns foundation execution, and T077 owns the current-head security and protected-data review.

- [X] T019 [NFR-SEC-002, NFR-PRIV-002, NFR-PRIV-004, NFR-DATA-002, NFR-PORT-001] Implement F012 payload protection port/local adapter and canonical evidence/reliance encoding with separate aggregate CAS; bind retention classes without inventing durations or production key custody and expose the new feature entry point without vendor imports — `services/api/src/modules/feature-012/protection.ts`, `packages/core/src/feature-012/digests.ts`, `packages/core/src/feature-012/index.ts`, `packages/core/src/index.ts`, `packages/core/package.json`
  - Depends on: `T018`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t019.json` — Protection/golden-vector tests pass; all field constraints quoted below preserved; clinicalEvidenceDigest excludes request CAS, relianceDigest binds own lane/assignment/designation, opposite-lane CAS does not change clinical evidence; AC-02, AC-08, AC-14, AC-15.
  - [Local implementation acceptance and installed-case prerequisites](evidence/implementation/t019.json) for Issue #530. PR #620 integrated the verified local protection and digest implementation. T020 and T021 verified executor isolation and protected receipts in the disposable foundation. Actual route output redaction and clinical validity transitions remain with their owning schema and mutation checkpoints and T077.

  Verbatim model constraints for this task (accepted resolutions above prevail):

  > Unless marked `?`, fields are NOT NULL. PK/FK identifiers are UUID; version fields are positive int32; timestamps are UTC `timestamptz`, transport RFC 3339. Hashes are exact 32-byte SHA-256, transport lowercase 64 hex. Quantities are positive arbitrary-precision numeric with explicit unit code, carried as decimal strings to avoid floating-point loss. Text/codes are checked closed values or referenced immutable coding, never free-text-only product identity. Constraints reject cross-patient/encounter/facility links. Identity FKs reference existing `identity.people`, `identity.patients`, `identity.facilities` and `auth.users`; account-to-person is resolved server-side at use. Roster cannot create a person or credential.

  > Mutable aggregate rows: `id, version, created_at, updated_at, retention_class`. Append records: `id, created_at, retention_class`, immutable resource/version binding and no UPDATE/DELETE. All FKs to clinical/history/evidence are RESTRICT, not cascade. Designated free-text rationale/monitoring/indication/signature/receipt payloads use a field/resource/version-bound clinical payload protection adapter preserving exact UTF-8 bytes, random nonce, key reference, ciphertext and authentication tag; no identity normalization, identity blind-index reuse, raw SQL/log/outbox payload or plaintext key. Existing F011 protection/receipt patterns are references, not permission to copy protected material or claim adapter compatibility. Production key custody/retention remains gated. Synthetic identifiers/neutral text only.

  > Each field group named `protected_X` expands to `X_contract_id text`, `X_key_ref text`, `X_nonce bytea`, `X_ciphertext bytea`, `X_auth_tag bytea`, all NOT NULL when the logical value exists; an optional group is either entirely absent/null or entirely present, enforced by a check constraint. Reference/ID fields are UUID except declared external source/approval identifiers, which are bounded text; source versions are external strings, F012 aggregate versions int32. State/code/contract/unit fields are text with the listed closed checks; sequence numbers are positive bigint; stored digests are bytea with length=32. Required clinical payload arrays/codings retain their exact typed contract inside protected payloads. No generic untyped JSON is an authorization surface.

- [X] T020 [NFR-SEC-001, NFR-SEC-007, NFR-PRIV-001, NFR-PRIV-002] Add independent forced-RLS foundation tests under actual non-owner roles for admitted scopes, roster/protection/context and denied helper execution; distinguish trusted Core API boundary from user-forgeable SQL settings — `infra/db/tests/feature-012-foundation-rls.sql`
  - Depends on: `T011, T013, T015, T017, T019`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t020.json` — Inspect raw SQL identity/role/policy outcomes, ENABLE+FORCE RLS/default deny, owner/worker/direct-role rejection and no broad Auth/F011 executor privilege; tester success alone is not security acceptance; AC-06, AC-10, AC-14.
  - [Engineering acceptance and integration evidence](evidence/implementation/t020.json) records 55 installed non-owner forced-RLS passes, 16 installed coordinator passes, the additive F011/F012 receipt isolation policy and the protected squash of PR #681. Independent assurance remains open under #658.

- [X] T021 [NFR-SEC-001, NFR-SEC-003, NFR-SEC-005, NFR-QUALITY-001] Execute foundational admission/native/writer/roster/protection/idempotency/RLS checkpoint on the separately admitted harness before enabling any story mutation — `specs/012-prescription-safety-governed-overrides/evidence/implementation/foundation-checkpoint.json`
  - Depends on: `T008, T010, T012, T014, T016, T018, T020`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t021.json` — Attach commit, source/config/profile, actual commands/exits, independent sessions, raw lock/wait/rollback/receipt evidence and omissions. All applicable foundation tests green; unknown writer/configuration keeps dependent effects disabled, not a mock PASS; AC-06, AC-09, AC-10, AC-12, AC-14.
  - [Integrated checkpoint](evidence/implementation/foundation-checkpoint.json) and [engineering receipt](evidence/implementation/t021.json) record the installed coordinator, non-owner RLS, roster, writer ordering and native profiles. Independent assurance remains open under #658.

## Phase 3 — US1 / J-01: prepare, check and correct

**Independent outcome:** An authorized synthetic prescriber creates/corrects/checks an unsigned prescription; sees truthful evidence, incomplete states and recovery. No reviewer or patient-release flow is required for this checkpoint.

- [X] T022 [US1] [FR-SAFE-001, FR-SAFE-003, NFR-DATA-001, NFR-AVAIL-002] Author draft/check tests for all fifteen A0–A4/M0–M4/C0–C4 rows, true-empty versus missing, T1 versus approved T2+G, stale currentness and required-producer create/update/check failures — `packages/core/src/feature-012/prescribing-policy.test.ts`, `services/api/test/feature-012-drafts.integration.test.ts`
  - Depends on: `T003, T005, T021`
  - Acceptance evidence: [Task receipt](evidence/implementation/t022.json) — Complete API pagination != clinical evidence; verified-empty != allergy/medication-free. Unknown required evidence never sim-sign eligible; required producer failure rolls back create/update/check, existing draft unchanged; truthful produced incomplete is not execution failure. The authored P2 assertions cover foreign patient/origin/predecessor, stale predecessor version, substituted prescribing person, missing current correction permission and authorized intent preserving the predecessor. T022 is complete at authoring scope. T026/T027 own the 28 deferred route cases, and T030 owns the integrated checkpoint; AC-01, AC-02, AC-03, AC-05, AC-06, AC-10, AC-14.

- [X] T023 [US1] [FR-SAFE-001, FR-SAFE-003, NFR-DATA-001, NFR-DATA-002] Add prescription/revision/item/check/evidence/issue expand schema, indexes, constraints and minimal current-context forced RLS; retain immutable protected history and approved fixture inputs — `supabase/migrations/20261112001204_f012_prescribing.sql`, `infra/db/tests/feature-012-prescribing-schema.sql`
  - Depends on: `T022`
  - Acceptance evidence: [Task receipt](evidence/implementation/t023.json) — Enforce verbatim scoped model constraints below and accepted consolidated refinements; raw direct signed UPDATE/DELETE, foreign encounter/patient/facility and fabricated source/protected artifact writes denied; AC-01, AC-02, AC-12, AC-14.

  Verbatim model constraints for this task (accepted resolutions above prevail):

  > `clinical.prescriptions` / F012 | `patient_id, encounter_id, facility_id, prescriber_user_id, prescriber_person_id, status, substitution_allowed boolean, expires_at, current_revision_id, signed_revision_id?, supersedes_prescription_id?, replacement_intent_predecessor_id?, replacement_intent_expected_version?` | Status = draft/safety_review/signature_pending/signed/cancelled/expired/superseded. FK encounter's patient/facility; prescriber user/person verified. Unique `(id, patient_id, facility_id)`. Index patient/status/update and encounter. Signed revision immutable. Replacement-intent UUID/positive-int pair is both absent or both present, immutable and same-subject; actual supersession remains unset until separate successful sign. Unique successful successor per predecessor; no extra API.

  > `clinical.prescription_revisions` / F012 | `prescription_id, prescription_version, predecessor_revision_id?, actor_user_id, actor_person_id, content_digest, payload_contract_id, payload_key_ref, payload_nonce, payload_ciphertext, payload_auth_tag` | Unique prescription/version; same-prescription predecessor; digest exact immutable canonical items/substitution/expiry; ciphertext protects designated clinical values. No signed revision overwrite.

  > `clinical.prescription_items` / F012 | `prescription_revision_id, item_id, fixture_case_id, immutable_input_digest, item_status` plus exact immutable item carrier payload | Unique revision/item. `fixture_case_id` only the three approved IDs. Payload's productCoding, ingredientCoding, strength, formCoding, routeCoding, dose, frequency, duration, quantity, indicationCoding, classificationEvidence and itemStatus retain the unchanged [fixture schema](readiness/engineering-fixtures.schema.json). No renamed real drug code or altered original prescription/item IDs. Runtime aggregate association is separate from immutable fixture bytes.

  > `clinical.prescription_safety_checks` / F012 | `prescription_id, prescription_revision_id, evidence_snapshot_id, check_digest, mechanism_context?, mechanism_approval_ref?, check_outcome, created_by_person_id` | Append-only. Outcome = mechanism_complete/not_fully_checked; overall clinical assessment always not_fully_checked. mechanism_complete requires approved coherent T2, not clinical clearance. Partial truthful result can be stored; failed required producer produces no successful row.

  > `clinical.f012_evidence_snapshots` / F012 | `patient_id, prescription_revision_id, source_set_digest, mechanism_context?, mechanism_approval_ref?, mechanism_manifest_digest?, captured_at, source_set_revision?, technical_level, overall_assessment` plus protected allowed snapshot payload | Append-only captured evidence, not current authority. technical_level=T1/T2; overall_assessment constant not_fully_checked. Source-set revision nullable only when actually absent, never synthesized. T2 requires complete approved mechanism envelope; missing fence means currentness not proven.

  > `clinical.f012_evidence_members` / F012 | `snapshot_id, source_kind, source_id?, projection_scope, source_revision_id?, source_version?, source_state, page_set_digest?, captured_at, source_updated_at?, completeness, freshness, required boolean` | Source kind allergy/medication/mechanism; source state verified_empty/present/missing/stale/partial/unavailable; freshness current/stale/unknown. Unique snapshot/kind/source/projection identity; no arbitrary protected artifact body or code. Required member missing/unproven cannot satisfy G. Revision-set digest sorts exact source/kind/revision bindings.

  > `clinical.detected_issues` / F012 | `prescription_id, prescription_revision_id, item_id, safety_check_id, category, issue_status, source_version, evidence_digest, mechanism_context, mechanism_approval_ref` | Category informational/warning/contraindicated from a separately accepted executable mechanism only. Status open/acknowledged/invalidated/resolved_as_history. Research results cannot insert here. Issue metadata/version append; no overwrite of historical check.

- [X] T024 [US1] [FR-SAFE-001, FR-SAFE-003, FR-SAFE-009, FR-SAFE-010, NFR-PORT-001] Implement pure unsigned prescribing/evidence policies, approved coded carriers and substitution/controlled prerequisites without closing F014/F019 ownership or inventing a medical rule — `packages/core/src/feature-012/prescribing-policy.ts`, `packages/core/src/feature-012/types.ts`, `packages/core/src/feature-012/index.ts`
  - Depends on: `T022, T023, T019`
  - Acceptance evidence: [Task receipt](evidence/implementation/t024.json) — All fifteen state/action cases pass; W/N/E designation is not inferred from fixture flags; not_fully_checked always retained; no substitution/dispense/controlled coordination side effect or genuine clinical assessment; AC-01, AC-03, AC-14, AC-16.

- [X] T025 [US1] [FR-SAFE-001, FR-SAFE-003, NFR-SEC-001, NFR-DATA-001] Implement permitted producer-internal complete capture/revalidation under one authoritative transaction and initialized generation; current head/eligibility/authorization and zero-row coverage are checked without protected F011 bodies — `services/api/src/adapters/postgres/feature-012-evidence.ts`, `services/api/src/modules/feature-012/evidence.ts`
  - Depends on: `T013, T017, T019, T023, T024`
  - Acceptance evidence: [Task receipt](evidence/implementation/t025.json) — Tests prove empty-to-first insertion, concurrent head/publication/revocation, stale replica/unavailable source, no truncated complete result and no public-pagination fence substitution; fresh clock after waits; captured snapshot is not current authority; AC-01, AC-02, AC-03, AC-10, AC-14.

  Verbatim model constraints for this task (accepted resolutions above prevail):

  > Immutable captured envelope | Closed stored producer/version/scope/projection/coverage/generation, ordered immutable member revision/digests, declared count/end reached, actual capture/source times and explicit source state, applicable eligibility/scenario bindings and manifest digest. Omitted unavailable source time means freshness-unknown. No arbitrary clinical JSON or public source token extension.

  > `clinicalEvidenceDigest = SHA256(canonical prescription revision + sorted required source revision/scope/completeness/freshness facts + exact approved mechanism context/manifest/input digests)`. Canonicalization proposal: existing deterministic JSON contract encoding, UTF-8, sorted object keys, decimal strings and explicit absent/null distinctions; exact cross-language golden vectors require later acceptance. Capture time is provenance, not a guessed freshness interval. A changing source-set token must be producer-authoritative, not a timestamp invented by F012.

  > `relianceDigest = SHA256(clinicalEvidenceDigest + immutable request identity/payload digest + lane identity + own assignment identity/revision + own designation identity/version + original roster binding)`. Store immutable exact decision bindings. Current G revalidates the same designation's continued eligibility; an unrelated roster revision requires current roster CAS on the next mutation, not a fabricated clinical-evidence change. Revocation/material designation change denies reliance. Global request CAS is NOT part of clinicalEvidenceDigest; opposite-lane actions advance request.version, not another lane's evidence/approval. Raw aggregate versions must nevertheless match on each mutation.

- [X] T026 [US1] [FR-SAFE-001, FR-SAFE-003, NFR-SEC-001, NFR-SEC-005, NFR-SEC-006] Implement createPrescription including P2 predecessor intent, unsigned updatePrescription draft-edit and runPrescriptionSafety on the guarded coordinator with atomic required safety result and independent evidence/CAS invalidation — `services/api/src/modules/feature-012/prescriptions.ts`
  - Depends on: `T017, T023, T024, T025`
  - Acceptance evidence: [Task receipt](evidence/implementation/t026.json) — Three operations obey exact contract; failed recomputation leaves prior draft/version/approvals/receipt unchanged; stale input aborts without partial mutation; approved incomplete draft storage remains possible. Validate and persist only the closed optional replacementIntent predecessor/version pair under current original-person, same-patient/origin and distinct correction authority on both resources at create; retain the accepted lock order and leave predecessor status/history unchanged. T039 independently rechecks at separate sign and alone may supersede. No new save endpoint or offline queue; AC-01, AC-02, AC-03, AC-05, AC-06, AC-09, AC-10, AC-12.

- [X] T027 [US1] [FR-SAFE-001, FR-SAFE-003, NFR-API-001, NFR-API-002] Register generated create/draft-update/check route branches and current encounter/purpose/AAL/context authorization using exact /v1 methods/paths, RFC9457 errors and version carriers — `services/api/src/routes/feature-012.ts`, `services/api/src/app.ts`
  - Depends on: `T005, T026`
  - Acceptance evidence: [Task receipt](evidence/implementation/t027.json) — Contract cases pass with neutral denial and request IDs, no extra operation/role, auth/care/facility substitution rejected and no success on dependency outage; route composition preserves prior features; AC-01, AC-03, AC-06, AC-16.

- [x] T028 [US1] [FR-SAFE-001, FR-SAFE-003, NFR-I18N-001, NFR-A11Y-001, NFR-AVAIL-002] Build Clinic unsigned prescription safety composition using shared components/generated client and approved C3 safety anatomy; block actions on stale/conflict/unavailable/unknown outcome until authoritative reconciliation — `apps/clinic/src/app/prescriptions/page.tsx`, `apps/clinic/src/app/prescriptions/PrescriptionWorkspace.tsx`
  - Depends on: `T005, T007, T027`
  - Acceptance evidence: [Task receipt](evidence/implementation/t028.json) — Both locales show reason/source/version/time/current next action and not_fully_checked, accessible loading/empty/denied/offline/error states; no decorative motion or offline mutation queue. The installed Clinic run passed all ten native authentication and authorization cases. AC-01, AC-03, AC-15.

- [x] T029 [US1] [FR-SAFE-001, FR-SAFE-003, NFR-I18N-001, NFR-A11Y-001] Test Clinic prepare/check/correct UI against approved sources, keyboard focus, shared-dark, text scaling and both-language error/recovery paths — `apps/clinic/test/feature-012-prescribing.test.tsx`, `tests/e2e/feature-012-prescribing.spec.ts`
  - Depends on: `T028`
  - Acceptance evidence: [Task receipt](evidence/implementation/t029.json) — 18 Chromium cases with intercepted HTTP responses passed, with representative states at 360x800, 412x915, 768x1024, and 1440x900 in both locales. Tests covered action restrictions under stale/conflict/producer/uncertain states. Native screen-reader acceptance remains separate. AC-01, AC-03, AC-15.

- [x] T030 [US1] [FR-SAFE-001, FR-SAFE-003, NFR-SEC-001, NFR-DATA-001] Run independent US1 checkpoint with synthetic encounter/current prescriber, unsigned positive path and all evidence/atomic failure negatives — `specs/012-prescription-safety-governed-overrides/evidence/implementation/us1-checkpoint.json`
  - Depends on: `T022, T023, T024, T025, T026, T027, T029`
  - Acceptance evidence: [Task receipt](evidence/implementation/t030.json) — Candidate `e3c50db5d09c909c5b28b3074736738040dc5cd3` passed the hosted 14/14 native Clinic TOTP journey with resources preserved, plus 55/55 non-owner forced-RLS, 16/16 checkpoint composition, 21/21 roster, 48/48 fresh and 48/48 upgrade schema, and both source fences. The 29/29 draft, 10/10 route, and atomicity SQL receipts stay bound to `13259f2` because no product, migration, contract, or checkpoint tool differs there. Successful incomplete evidence is visibly distinct from failed producer outcomes. Native screen-reader and human bilingual acceptance remain separate. AC-01, AC-02, AC-03, AC-06, AC-12, AC-14, AC-15.

## Phase 4 — US2 / J-02: warning and normal independent review

[T031–T033 protected integration and engineering acceptance](evidence/implementation/t031-t033-integration.md). T036 retains execution of all 26 authored installed cases.

**Independent outcome:** Independent pharmacist discovery → own claim → minimized detail → decision → separate current prescriber sign; warning acknowledgements cannot clear contraindications. Signing includes P2/P3 without patient release.

- [x] T031 [US2] [FR-SAFE-004, FR-SAFE-005, FR-SAFE-006, NFR-SEC-001, NFR-SEC-005] Author W-M/W-NA/N required-field, normal review/state/CAS/R1/R2, P1 lease and person-level independence tests before implementation — `packages/core/src/feature-012/review-policy.test.ts`, `services/api/test/feature-012-normal-review.integration.test.ts`
  - Depends on: `T003, T005, T021, T030`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t031.json` — W requires structured reason/justification, monitoring required W-M only; N rationale/alternatives/monitoring/expiry/current independent pharmacist. Assignment end=min(claim+5m,request expiry,designation expiry,earlier invalidity); request<=creation+30m; equality expired, replay/heartbeat never renews. Reject self-review via second account, fabricated assignment, mixed selectors, valid-holder takeover, stale evidence and terminal late decisions; AC-04, AC-05, AC-06, AC-08, AC-10.

- [x] T032 [US2] [FR-SAFE-004, FR-SAFE-005, FR-SAFE-006, NFR-DATA-001, NFR-DATA-002] Add immutable acknowledgements/requests/lanes/assignments/decisions and P1 expiry/CAS/uniqueness schema/functions with forced RLS — `supabase/migrations/20261112001205_f012_review.sql`, `infra/db/tests/feature-012-review-schema.sql`
  - Depends on: `T015, T023, T031`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t032.json` — Verbatim model constraints below and accepted P1 hold: five-minute nonrenewable assignment/request<=30m, exact equality expired, initial assignment revision 1, no terminal reopen or historical rewrite; two claim sessions yield one holder; AC-04, AC-05, AC-08, AC-10, AC-12.

  Verbatim model constraints for this task (accepted resolutions above prevail):

  > `clinical.warning_acknowledgements` / F012 | `issue_id, evidence_digest, actor_user_id, actor_person_id, structured_reason, protected_justification, protected_monitoring?, mechanism_context, acknowledgement_digest` | Immutable issue/evidence/actor binding; W-M monitoring required, W-NA optional; reason nonempty, no invented clinical reason-code dictionary (proposed stable engineering reason reference). Relevant change invalidates reliance, not bytes.

  > `clinical.override_requests` / F012 | `issue_id, patient_id, prescription_id, requester_person_id, pathway, state, evidence_digest, expires_at, predecessor_request_id?, protected_rationale, protected_alternatives, protected_monitoring` | pathway normal/emergency; state live/rejected/expired/cancelled/invalidated. Expiry > created and proposed <=30 min. Each request immutable clinical payload; current state/version guard; one live request per issue/evidence/pathway proposed partial unique. Fresh request links terminal predecessor, never reopens. Index facility/pathway/state/created/id, expiry.

  > `clinical.override_review_lanes` / F012 | `request_id, lane, decision_state, assignment_version, current_assignment_id?, decision_id?` | Unique request/lane; lane pharmacist/second_physician; decision pending/approved/rejected. Normal exactly pharmacist; emergency exactly both, enforced deferred completeness. Initial unassigned revision is 1, never zero/null. Current decision pointer cannot be rewritten.

  > `clinical.override_review_assignments` / F012 | `lane_id, assignee_person_id, assignee_user_id, designation_id, designation_version, roster_revision, claimed_at, expires_at, released_at?, invalidated_at?, invalidity_reason?` | Immutable claim identity; release/invalidation append events, materialized timestamps derived under CAS. One currently held assignment per lane; validity evaluated from current time/authority, not stale row boolean. Lease min(5 min, request expiry, designation end), no renewal. Nullable end dates mean no event yet, not unbounded authority.

  > `clinical.override_review_decisions` / F012 | `request_id, lane_id, assignment_id, actor_user_id, actor_person_id, decision, evidence_digest, reliance_digest, request_version_at_decision, assignment_version_at_decision, designation_version, roster_revision, protected_comment, signature_evidence_id` | decision approve/reject only; unique lane decision for its exact request/evidence. Signature evidence immutable, binds exact decision/digest/current actor; synthetic signature evidence is not actual professional signing. No late decision on terminal request.

- [x] T033 [US2] [FR-SAFE-004, FR-SAFE-005, FR-SAFE-006, NFR-PORT-001] Implement pure warning acknowledgement, normal override and assignment transition policies with evidence-bound invalidation, own release and current invalid-holder-only takeover — `packages/core/src/feature-012/review-policy.ts`, `packages/core/src/feature-012/index.ts`
  - Depends on: `T031, T032`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t033.json` — Current request CAS separate from immutable evidence/reliance; opposite lane changes cannot erase approval; release/revocation invalidates future reliance, not stored signatures/history; rejection/expiry requires corrected evidence and fresh linked request; AC-02, AC-04, AC-05, AC-08, AC-10.

- [x] T034 [US2] [FR-SAFE-006, NFR-SEC-001, NFR-SEC-004, NFR-PRIV-001] Implement narrow internal S4 case-bound validation and forced-RLS predicates for current assigned independent reviewer, origin/purpose/lane/current authority and already-lawfully-captured evidence only — `services/api/src/modules/feature-012/reviewer-authorization.ts`, `services/api/src/adapters/postgres/feature-012-review.ts`
  - Depends on: `T011, T015, T025, T032, T033`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t034.json` — Unclaimed discovery exposes minimal metadata; detail requires current own assignment. S4 yields only valid/invalid/unavailable and allowed opaque binding, no new allergy records/history/counts/changed-member/protected content/credentials; no prescriber borrowing/general F011 read; AC-05, AC-06, AC-10, AC-14.
  - [Protected integration and engineering acceptance](evidence/implementation/t034-integration.md) and [roster continuity verification](evidence/implementation/t034-roster-continuity.md). Discovery, decision writes and installed review routes retain their T035/T036 boundaries.

- [x] T035 [US2] [FR-SAFE-004, FR-SAFE-005, FR-SAFE-006, NFR-SEC-005, NFR-SEC-006] Implement acknowledgeWarning, normal requestContraindicatedOverride, R1 discover/detail, R2 claim/release_own/takeover_invalid and normal decideOverride with atomic current guards and minimized outputs — `services/api/src/modules/feature-012/reviews.ts`
  - Depends on: `T017, T033, T034`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t035.json` — Exact closed selectors/actions, request/assignment/roster CAS, person independence and no caller assignee; current holder terminal decision recovery only while authorized; stale evidence or failed audit/outbox/receipt commits nothing; AC-04, AC-05, AC-06, AC-08, AC-09, AC-10, AC-12.
  - [Protected integration and engineering acceptance](evidence/implementation/t035-integration.md). T036 retains public routes and execution of the 26 authored installed route cases.

- [x] T036 [US2] [FR-SAFE-004, FR-SAFE-005, FR-SAFE-006, NFR-API-001, NFR-API-002] Compose warning/request/review/R1/R2 route branches, generated DTOs, current cursor scope and privacy-preserving RFC9457 failures — `services/api/src/routes/feature-012.ts`
  - Depends on: `T005, T027, T035`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t036.json` — Exact five review-related operation IDs plus earlier draft IDs only; no public S4/admin/reviewer browse endpoint, invalid discover/detail mixed queries rejected, cursor cannot cross reader/facility/lane/filter/authority; AC-04, AC-05, AC-06, AC-08, AC-16.
  - [Protected integration and engineering acceptance](evidence/implementation/t036-integration.md) records all 26 installed cases passing, hosted proofs, the comprehensive baseline comparison and primary reconciliation.

- [x] T037 [P] [US2] [FR-SAFE-001, FR-SAFE-005, FR-SAFE-006, FR-SAFE-011, NFR-DATA-001, NFR-SEC-005] Author separate signing/cancellation/P2/P3 and direct-RLS tests, including failed signing, competing successors, cancel-first, original-prescriber correction authority immutable per-item prescribed identity and unconditional no-release projection-control root initialization — `services/api/test/feature-012-signing.integration.test.ts`, `infra/db/tests/feature-012-signing.sql`
  - Depends on: `T031, T035`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t037.json` — Exactly one signed history/successor and prescribed statement per uniquely committed signed item/version; zero on failed sign; duplicate replay no extra effect; predecessor unchanged until separate successful sign; independently deny unreadable lineage. Exactly one version-1 root commits with each successful sign; forced root failure rolls back the whole sign outcome, replay creates no second root, and no-release never exposes P/M. AC-02, AC-05, AC-09, AC-10, AC-12, AC-13.
  - [Protected integration and test-authoring acceptance](evidence/implementation/t037-integration.md) records seven authored API cases and sixteen SQL assertions. Installed execution remains pending.

- [x] T038 [US2] [FR-SAFE-001, FR-SAFE-011, FR-SAFE-009, FR-SAFE-010, NFR-DATA-001, NFR-DATA-002] Add immutable signature, one-successor and sign-owned prescribed statement constraints/deferred exact-one obligations, minimal per-signed-revision projection-control root, narrow derived writer/RLS and generation changes; preserve F014/F019 prerequisite boundaries — `supabase/migrations/20261112001231_f012_signing.sql`
  - Depends on: `T032, T037`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t038.json` — Uniqueness=(F012-sign,prescription,signedRevision,signedItem); no create/check/approve emission, no inferred dispense/active/completed/discontinued; exact predecessor/version pair and independent target checks; append-only clinical/history constraints pass. Create the minimal unique projection-control root schema here so T039 can atomically initialize version 1 on every successful sign, even without release; default deny all projection disclosure. T055 later extends this root with release/withdrawal policy/history, never creates a duplicate or rewrites a signed revision; AC-02, AC-05, AC-10, AC-12, AC-13, AC-16.
  - [Protected integration and engineering acceptance](evidence/implementation/t038-integration.md) records both installation paths, installed regressions and primary reconciliation.

  Verbatim model constraints for this task (accepted resolutions above prevail):

  > `clinical.medication_statements` / source owner | `patient_id, prescription_item_revision_id?, product_coding, medication_status, starts_at?, ends_at?, source_id, source_revision, source_updated_at?` plus provenance envelope | Proposed F012 unique signed-item/version `prescribed` emission at sign only (P3 Product trigger approved; technical writer/uniqueness/RLS candidate in successor §7). Other statuses require their actual producer. No fabricated active/dispensed/complete/discontinued/expired/error rows. Do not link unreadable prescription fields in M. Index patient/status/source/update/id.

- [x] T039 [US2] [FR-SAFE-001, FR-SAFE-005, FR-SAFE-006, FR-SAFE-011, NFR-SEC-005, NFR-SEC-006] Implement signPrescription as separate guarded current-prescriber action with T2+G and current required independent review, atomic P2 supersession/P3 emission and protected signature/receipt — `services/api/src/modules/feature-012/signing.ts`, `services/api/src/adapters/postgres/feature-012-signing.ts`
  - Depends on: `T017, T025, T035, T037, T038`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t039.json` — Sign never follows implicit review; same-subject/original-person correction permission checked at create/sign on both resources; UUID lock order and expected predecessor version prevent two successors. Every successful sign atomically initializes exactly one signed-revision projection-control root at version 1, without disclosing P or M; root-write failure rolls back sign/P2/P3/audit/outbox/receipt. Before T058, a supplied release intent fails closed rather than being silently ignored; absent intent releases neither. T037 signing tests and T044 checkpoint cover this no-release root outcome; AC-02, AC-05, AC-09, AC-10, AC-12, AC-13.
  - [Protected integration and engineering acceptance](evidence/implementation/t039-integration.md) records installed signing proofs, protected CI and primary reconciliation.

- [x] T040 [US2] [FR-SAFE-001, FR-SAFE-011, NFR-SEC-001, NFR-API-002] Implement cancelPrescription and authorized care getPrescription plus sign/cancel routes, immutable status/history and independent linkage visibility; patient projection remains default denied until US4 — `services/api/src/modules/feature-012/prescriptions.ts`, `services/api/src/routes/feature-012.ts`
  - Depends on: `T026, T036, T039`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t040.json` — Cancel/sign serialize; signed bytes retained, pending cases invalidated and future emergency blocked obligation preserved when present; linked predecessor/successor access independently authorized; no new patient release grant from signed state; AC-02, AC-06, AC-10, AC-13.
  - [Protected integration and engineering acceptance](evidence/implementation/t040-integration.md) records installed lifecycle proofs, protected CI and primary reconciliation.

- [x] T041 [US2] [FR-SAFE-005, FR-SAFE-006, NFR-I18N-001, NFR-A11Y-001] Build distinct Pharmacy Safety Review discover → claim → authorized detail → decide composition using generated clients and shared current-authority shell; do not reuse F014 fulfilment as permission — `apps/pharmacy/src/app/safety-review/page.tsx`, `apps/pharmacy/src/app/safety-review/SafetyReviewWorkspace.tsx`
  - Depends on: `T005, T007, T036`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t041.json` — Both locales show minimal discover data, held assignment/expiry/current lane and explicit independent decision; denied/released/revoked/conflict/uncertain states block action; no medication-history browsing or dispense controls; AC-05, AC-06, AC-08, AC-15.

- [x] T042 [US2] [FR-SAFE-004, FR-SAFE-005, FR-SAFE-006, NFR-I18N-001, NFR-A11Y-001] Extend Clinic warnings/normal request/current review status and separate sign/cancel controls with approved safety anatomy and correction/rejection/expiry recovery — `apps/clinic/src/app/prescriptions/PrescriptionWorkspace.tsx`
  - Depends on: `T028, T036, T039, T040`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t042.json` — No acknowledgement clears contraindication; required W-M/W-NA/N fields exact, no invented monitoring advice; fresh linked request after rejection/expiry, current-source refresh before action, historical non-use warnings; AC-02, AC-04, AC-05, AC-15.
  - [Protected integration and engineering acceptance](evidence/implementation/t042-integration.md) records the installed and browser results, protected CI and primary reconciliation.

- [x] T043 [US2] [FR-SAFE-004, FR-SAFE-005, FR-SAFE-006, NFR-I18N-001, NFR-A11Y-001] Test both Clinic and Pharmacy normal flows in Arabic/English with keyboard, focus return, disclosure minimization and held-assignment/conflict/rejection recovery — `apps/pharmacy/test/feature-012-review.test.tsx`, `apps/clinic/test/feature-012-normal-review.test.tsx`, `tests/e2e/feature-012-normal-review.spec.ts`
  - Depends on: `T041, T042`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t043.json` — Cross-account self-review denied; discovery never reveals detail before claim; separate sign required; all affected viewports/states match named approved baseline intent without fabricating native-device acceptance; AC-04, AC-05, AC-06, AC-08, AC-15.

- [x] T044 [US2] [FR-SAFE-004, FR-SAFE-005, FR-SAFE-006, FR-SAFE-011, NFR-SEC-001] Execute independent US2 checkpoint with distinct attending/pharmacist persons and normal case; verify P2/P3/raw RLS/atomic and UI outcomes — `specs/012-prescription-safety-governed-overrides/evidence/implementation/us2-checkpoint.json`
  - Depends on: `T031, T032, T033, T034, T035, T036, T037, T038, T039, T040, T043`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t044.json` — Record successful normal sign only with current claimed independent approval plus all rejection/expiry/revocation/P2/P3 negatives; patient disclosure remains absent without US4 explicit release. Emergency implementation is not required; AC-02, AC-04, AC-05, AC-06, AC-08, AC-09, AC-10, AC-12, AC-13, AC-15.

## Phase 5 — US3 / J-03: emergency independent lanes

**Independent outcome:** Explicit synthetic emergency creates both review lanes and immediate durable pharmacist obligation; independent physician authorization starts one virtual window, and signing stays separate.

- [x] T045 [US3] [FR-SAFE-007, NFR-DATA-001, NFR-SEC-005] Author emergency E context and complete timing truth-table tests: 72 active/expired × live/terminal × pharmacist/physician pending/approved/rejected × signed/not combinations, plus unstarted and equality cases — `packages/core/src/feature-012/emergency-policy.test.ts`, `services/api/test/feature-012-emergency.integration.test.ts`
  - Depends on: `T003, T037, T044`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t045.json` — Reject inconsistent combinations, late terminal review, reset/extension, implicit sign, delivery-as-review and pharmacist-substitutes-for-physician. Still-live current pharmacist review may complete after window expiry without restoring sign; immutable past sign never repeats; AC-07, AC-08, AC-10, AC-11, AC-12.

- [ ] T046 [US3] [FR-SAFE-007, NFR-DATA-001, NFR-DATA-002] Add exact-two emergency lane completeness, durable immediate pharmacist obligation and immutable first virtual-window start constraints/functions — `supabase/migrations/20261112001207_f012_emergency.sql`, `infra/db/tests/feature-012-emergency-schema.sql`
  - Depends on: `T032, T045`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t046.json` — Request+both lanes+obligation commit together; first independent second-physician approval starts end=start+60 virtual seconds exactly once, equality expired; terminal unreviewed obligation remains blocked history, never deleted; AC-07, AC-11, AC-12.

  Verbatim model constraints for this task (accepted resolutions above prevail):

  > `clinical.emergency_pharmacist_obligations` / F012 | `request_id, pharmacist_lane_id, created_event_id, outcome, reviewed_decision_id?, terminal_reason?, virtual_window_started_at?, virtual_window_ends_at?, clock_version?` | Unique request. Outcome pending/reviewed/blocked_unreviewed. Created with emergency request, never on delivery. Window times both absent or end=start+60s; one immutable first-start event. Only accepted current pharmacist decision sets reviewed; terminal unreviewed becomes blocked history, never deleted.

- [ ] T047 [US3] [FR-SAFE-007, NFR-PORT-001] Implement pure emergency state/virtual-clock policy independently of browser time and real facility emergency policy — `packages/core/src/feature-012/emergency-policy.ts`, `packages/core/src/feature-012/index.ts`
  - Depends on: `T045, T046`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t047.json` — Complete timing truth table passes with three distinct persons, separate pharmacist/physician lanes and terminal no-reopen; no real clinical authority or actual 60-second facility deadline; AC-07, AC-08, AC-10.

- [ ] T048 [US3] [FR-SAFE-007, NFR-SEC-005, NFR-SEC-006] Extend existing request/decision/sign/cancel paths for emergency lanes, immediate obligation, current independent second-physician authorization and separate guarded sign — `services/api/src/modules/feature-012/reviews.ts`, `services/api/src/modules/feature-012/signing.ts`, `services/api/src/modules/feature-012/prescriptions.ts`
  - Depends on: `T035, T039, T040, T046, T047`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t048.json` — One atomic first-start decision binds obligation, pharmacist rejection blocks authorization, early pharmacist approval never replaces physician; expired/revoked/terminal state prevents new reliance; no public clock/extra operation; AC-07, AC-08, AC-10, AC-11, AC-12.

- [ ] T049 [P] [US3] [FR-SAFE-007, NFR-AVAIL-002, NFR-OBS-001, NFR-SEC-006] Author delivery duplicate/reorder/crash/retry/DLQ and obligation-recovery tests before worker wiring — `services/worker/src/feature-012.test.ts`
  - Depends on: `T002, T046`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t049.json` — Verify accepted retry 1m/5m/30m/2h/12h ±10%, 30s lease, immediate permanent/schema/auth DLQ and exhausted retries; notification failure never drops obligation or approves case; metadata-only aging observation at 5m/request expiry; AC-07, AC-11, AC-12.

- [ ] T050 [US3] [FR-SAFE-007, NFR-AVAIL-002, NFR-OBS-001, NFR-SEC-006] Wire existing outbox delivery transport for minimal F012 obligation/status metadata, leases/dedup/retries/DLQ and operator observation; leave external channels disabled without existing accepted template/channel — `services/worker/src/feature-012.ts`, `services/worker/src/feature-012-runner.ts`, `services/worker/package.json`
  - Depends on: `T048, T049`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t050.json` — Worker tests pass with no new operations or clinical payload recipient inference; R1 durable discovery works during transport failure, delivery does not count as review; domain/outbox sequencing and existing platform transport boundaries preserved; AC-07, AC-11, AC-12, AC-15.

- [ ] T051 [US3] [FR-SAFE-007, NFR-I18N-001, NFR-A11Y-001] Build Clinic second-physician emergency composition and extend Pharmacy pending/blocked obligation recovery within approved routes and fixed safety presentation — `apps/clinic/src/app/safety-review/page.tsx`, `apps/clinic/src/app/safety-review/EmergencyReviewWorkspace.tsx`, `apps/pharmacy/src/app/safety-review/SafetyReviewWorkspace.tsx`, `apps/clinic/src/app/prescriptions/PrescriptionWorkspace.tsx`
  - Depends on: `T007, T041, T042, T048, T050`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t051.json` — Both locales distinguish attending/physician/pharmacist, authorization vs sign vs delivery and virtual remaining/expired window; all stale/conflict/unknown/error actions blocked pending reconciliation; no fabricated professional credentials; AC-07, AC-08, AC-11, AC-15.

- [ ] T052 [US3] [FR-SAFE-007, NFR-I18N-001, NFR-A11Y-001] Test emergency compositions, independent people/lane actions, exact expiry, irreversible terminal history and failed-delivery recovery across approved locales/viewports — `apps/clinic/test/feature-012-emergency.test.tsx`, `apps/pharmacy/test/feature-012-emergency.test.tsx`, `tests/e2e/feature-012-emergency.spec.ts`
  - Depends on: `T051`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t052.json` — Observe current API state rather than browser-selected time; no implicit sign/reopen/approval; virtual clock equality and disabled controls visible; durable obligation survives refresh/lost notification; AC-07, AC-08, AC-11, AC-15.

- [ ] T053 [US3] [FR-SAFE-007, NFR-SEC-001, NFR-SEC-005, NFR-DATA-001] Execute independent US3 checkpoint and lane/decision/sign races with three current independent persons, raw obligation/audit/outbox/receipt readback and all timing cases — `specs/012-prescription-safety-governed-overrides/evidence/implementation/us3-checkpoint.json`
  - Depends on: `T045, T046, T047, T048, T049, T050, T052`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t053.json` — Every admissible ordering has exact expected outcome; other physical combinations fail closed; no window restart or real clinical signing claim. Include failed obligation/outbox writes and transport outages; AC-07, AC-08, AC-09, AC-10, AC-11, AC-12, AC-15.

## Phase 6 — US4 / J-04: explicit subject-only visibility

**Independent outcome:** Independent prescription/medication release at signing or afterward, audited terminal withdrawal and current authorized patient reads, with historical/source warnings. Logical authority is already integrated; actual functionality must be positively tested.

- [ ] T054 [US4] [FR-SAFE-001, FR-SAFE-011, NFR-SEC-001, NFR-PRIV-001, NFR-API-002] Author C2 branch/API/raw RLS and reader/status/field/source matrix tests, including original prescriber, P-only/M-only/neither, post-sign release, terminal withdrawal, current subject and denied guardian/delegate/reviewer — `services/api/test/feature-012-projections.integration.test.ts`, `infra/db/tests/feature-012-projections-rls.sql`
  - Depends on: `T005, T021, T044`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t054.json` — Require positive P and M reads after distinct releases, deny signed-but-unreleased and withdrawn/current-invalid targets, reject mixed branches/foreign IDs/stale control, hide private nested/lineage/source fields and never call denial-only a positive AC-13 PASS; AC-06, AC-09, AC-10, AC-12, AC-13, AC-14.

- [ ] T055 [US4] [FR-SAFE-001, FR-SAFE-011, NFR-SEC-001, NFR-DATA-001, NFR-PRIV-001] Extend the T038/T039 projection-control root with append-only release/withdrawal events, unique exact target/revision/audience, resource-specific grants and forced non-owner RLS; preserve existing no-release roots and signed bytes — `supabase/migrations/20261112001208_f012_projections.sql`, `infra/db/tests/feature-012-projections-schema.sql`
  - Depends on: `T038, T054`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t055.json` — C2 release/withdrawal predicates and all constraints below enforced independently; no signed clinical UPDATE/grant bypass/general audience. Withdrawal terminal for same target/revision, restoration never resurrects it; metadata effects atomic with audit/outbox/receipt; AC-06, AC-10, AC-12, AC-13.

  Verbatim model constraints for this task (accepted resolutions above prevail):

  > projection_controls root: unique (deployment, prescription, signed_revision), initialized version=1 at successful sign under C2; source subject, current control version, immutable event chain. No row/unknown binding denies; clinical aggregate version remains separate.

  > release event: (release UUID, P/M exact target/source revision, subject, policy/grant revision, original prescriber, issued_at, operation/action/commit identity, request digest, prior/resulting control versions). Unique target/revision/audience prevents second successful issuance across keys. Post-sign references an existing sign/P3, never creates it.

  > withdrawal event: exact release, bounded reason category, current distinct withdrawal grant, actor/time/original-key receipt and prior/resulting control CAS. Supports historical withholding. Withdrawn target cannot be reopened/re-released by this contract; offline owner policy/grant withdrawal remains a separately fenced writer.

  > getPrescription C.projectionControl is optional and only authorized to the original prescriber with current release/withdrawal authority; exact current signed revision/control ETag and permitted per-target statuses. P/M/R never contain these fields. Stale control/clinical version or foreign target aborts all selected effects.

  > Data writer admission/RLS applies to release/withdrawal, separate projection generation and all existing source/native/current-context fences. One atomic metadata mutation changes only projection history/generation/audit/outbox/receipt/idempotency. Signed clinical hashes, signatures, review bindings, P2 lineage and P3 item uniqueness stay unchanged.

- [ ] T056 [US4] [FR-SAFE-001, FR-SAFE-011, NFR-PRIV-001, NFR-PORT-001] Implement pure C2 release/withdrawal and reader/status/field minimization policy from accepted D3 and VP-2/0.2.0; keep subject-profile native read separate from workforce mutations — `packages/core/src/feature-012/projection-policy.ts`, `packages/core/src/feature-012/index.ts`
  - Depends on: `T054, T055`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t056.json` — New release only signed/unexpired original-person/current distinct permission; history withdrawal allowed, no same-target manual re-release; P/M independent; no guardian/delegate/reviewer grant, dispensing/current-use inference or new patient AAL2 policy; AC-06, AC-10, AC-13, AC-14.

- [ ] T057 [US4] [FR-SAFE-001, FR-SAFE-011, NFR-SEC-005, NFR-SEC-006, NFR-API-002] Implement strictly discriminated updatePrescription release_patient_projection and withdraw_patient_projection metadata paths with strong ppc ETag/body CAS, current original-person/care/facility/purpose/AAL2/TOTP/permission and independent target checks — `services/api/src/modules/feature-012/projections.ts`, `services/api/src/adapters/postgres/feature-012-projections.ts`, `services/api/src/routes/feature-012.ts`
  - Depends on: `T017, T036, T040, T055, T056`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t057.json` — Entire selection or none; current clinical version/signed revision and projection CAS checked separately; no clinical version/hash/signature/P2/P3 change or safety rerun. Mixed/extra fields/cross-branch tokens reject; unknown commit original-key recovery; current sensitive replay denied after withdrawal; AC-06, AC-09, AC-10, AC-12, AC-13.

- [ ] T058 [US4] [FR-SAFE-001, FR-SAFE-011, NFR-SEC-005, NFR-DATA-001] Extend existing T039 atomic root initialization with optional explicit sign-time patientProjectionReleaseIntent and selected independent P/M release within atomic sign/P2/P3/audit/outbox/receipt; absent selection releases neither — `services/api/src/modules/feature-012/signing.ts`, `services/api/src/adapters/postgres/feature-012-signing.ts`
  - Depends on: `T039, T055, T056, T057`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t058.json` — Sign-time M only this sign’s actual P3 set; unauthorized selected target or release write failure rolls back whole selected sign outcome; no automatic P-to-M, M-to-P or replacement release; AC-09, AC-12, AC-13.

- [ ] T059 [US4] [FR-SAFE-001, FR-SAFE-011, NFR-SEC-001, NFR-API-002, NFR-PRIV-001, NFR-AVAIL-002] Implement subject getPrescription/listPatientMedications and authorized C projectionControl read with exact source/status/field predicates, current native identity/policy/grant/release, per-page reauthorization and epoch-bound cursor — `services/api/src/modules/feature-012/projections.ts`, `services/api/src/adapters/postgres/feature-012-projections.ts`, `services/api/src/modules/feature-012/prescriptions.ts`, `services/api/src/routes/feature-012.ts`
  - Depends on: `T011, T040, T055, T056, T057, T058`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t059.json` — Prove subject positive P and M independently, C.control only current original prescriber with release/withdraw authority; no P/M/R control leakage or hidden unreleased counts. Cancelled/superseded/expired prior-release P historical; F014 missing remains missing; withdrawal-first denies/read-first may finish authorized minimized history; AC-03, AC-06, AC-09, AC-10, AC-13, AC-14.

- [ ] T060 [P] [US4] [FR-SAFE-001, FR-SAFE-011, NFR-I18N-001, NFR-A11Y-001, NFR-AVAIL-002, NFR-PERF-001] Build Patient prescription/medication composition and reference-profile performance instrumentation from generated reads and approved C3 mobile layout; distinct missing/unavailable/stale/partial/freshness-unknown/verified-empty states and unmistakable historical non-use warnings — `apps/patient/src/PrescriptionMedicationsPanel.tsx`, `apps/patient/src/feature-012-api.ts`, `apps/patient/src/PatientScreen.tsx`
  - Depends on: `T005, T007, T059`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t060.json` — Help/navigation never overlays initial 360/412px content; preserve accessible reach/focus/scroll and RTL/LTR; no unexplained feature IDs, private release control, false medication-free or currently-taking claims; no offline mutations. Instrument cold start/input under accepted NFR-PERF-001 profile without PHI; measured acceptance is T076; AC-03, AC-13, AC-15.

- [ ] T061 [P] [US4] [FR-SAFE-001, FR-SAFE-011, NFR-I18N-001, NFR-A11Y-001] Build essential approved C2 sign choices and post-sign projection panel separate from clinical editing/sign/cancel, explicit confirmation, durable result and audited withdrawal — `apps/clinic/src/app/prescriptions/ProjectionControls.tsx`, `apps/clinic/src/app/prescriptions/PrescriptionWorkspace.tsx`
  - Depends on: `T007, T042, T057, T058, T059`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t061.json` — Independent unchecked P/M choices; only eligible signed/unexpired new release. Both languages explicitly warn terminal withdrawal includes manual re-release of same target/revision and cannot recall already-disclosed information. Stale/conflict/uncertain/offline/failure disables action until refresh/reconciliation; AC-09, AC-10, AC-13, AC-15.

- [ ] T062 [US4] [FR-SAFE-001, FR-SAFE-011, NFR-I18N-001, NFR-A11Y-001, NFR-AVAIL-002] Test C2/C3 Patient and Clinic release/withdraw/history/source states, authorized positive reads and blocked-action recovery against exact approved manifests in both locales/four viewports — `apps/patient/test/feature-012-medications.test.tsx`, `apps/clinic/test/feature-012-projections.test.tsx`, `tests/e2e/feature-012-patient-projections.spec.ts`
  - Depends on: `T060, T061`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t062.json` — P-only/M-only/both/neither, manual re-release denial, withdrawal/read orderings and 360/412 initial viewport non-occlusion pass; keyboard focus visible at 200% text and applicable 400% web reflow; retain original baseline bytes; AC-03, AC-06, AC-09, AC-10, AC-13, AC-15.

- [ ] T063 [US4] [FR-SAFE-001, FR-SAFE-011, NFR-PRIV-001, NFR-SEC-001] Execute independent US4 checkpoint with genuinely positive subject prescription AND medication reads, API/RLS negative matrix and immutable clinical/P2/P3 digests — `specs/012-prescription-safety-governed-overrides/evidence/implementation/us4-checkpoint.json`
  - Depends on: `T054, T055, T056, T057, T058, T059, T062`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t063.json` — Bind current subject/profile/source/release/policy/grant/status/field proof and raw rows. Former/guardian/delegate/reviewer readers denied; signed alone is never release. Positive logical authority is not substituted for executed functionality; AC-03, AC-06, AC-09, AC-10, AC-12, AC-13, AC-14, AC-15.

## Phase 7 — US5 / J-05: uncertain responses and recovery

**Independent outcome:** All existing operations recover under current authority after lost responses, concurrent authority/source changes and transport outages; no duplicate effect, unsafe retry or historical rewrite.

- [ ] T064 [US5] [NFR-SEC-003, NFR-SEC-005, NFR-SEC-006, NFR-AVAIL-002] Author cross-operation before-commit/after-commit/unknown-result, current-authority loss and same-key sensitive receipt tests covering all nine mutations and C2 sub-actions — `services/api/test/feature-012-recovery.integration.test.ts`
  - Depends on: `T030, T044, T053, T063`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t064.json` — Before-commit abort leaves no successful effect; after-commit lost response returns authorized original receipt once; changed body/action conflicts, revoked session/person/facility/designation/policy/assignment hides sensitive payload; no new key shortcut or offline queue; AC-03, AC-08, AC-09, AC-10, AC-11, AC-12, AC-13.

- [ ] T065 [US5] [NFR-SEC-003, NFR-SEC-005, NFR-SEC-006, NFR-AVAIL-002] Complete shared original-key reconciliation and current-state/terminal readback using existing operations and canonical receipts, preserving deadlines and current disclosure authority — `services/api/src/modules/feature-012/recovery.ts`, `services/api/src/modules/feature-012/coordinator.ts`
  - Depends on: `T017, T064`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t065.json` — All recovery tests pass; no replay window/lease extension, terminal reopen, duplicate signature/statement/release/audit/outbox; revoked own assignment cannot recover unauthorized detail; AC-03, AC-08, AC-09, AC-10, AC-12, AC-13.

- [ ] T066 [US5] [NFR-AVAIL-002, NFR-I18N-001, NFR-A11Y-001] Wire common current refresh/original-key reconciliation UI into Clinic, Pharmacy and Patient without optimistic success or another enabled mutation during uncertain/stale state — `apps/clinic/src/app/prescriptions/PrescriptionWorkspace.tsx`, `apps/clinic/src/app/safety-review/EmergencyReviewWorkspace.tsx`, `apps/pharmacy/src/app/safety-review/SafetyReviewWorkspace.tsx`, `apps/patient/src/PrescriptionMedicationsPanel.tsx`
  - Depends on: `T051, T060, T061, T065`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t066.json` — Both locales expose clear blocked action, actual status/reference/time and safe next step; no re-creation/re-sign or fabricated empty after denied read; recovery works after reconnect with current authority; AC-03, AC-08, AC-09, AC-10, AC-13, AC-15.

- [ ] T067 [P] [US5] [FR-SAFE-007, NFR-AVAIL-002, NFR-DATA-001, NFR-SEC-006] Author restore/re-admission and worker crash/dedup tests including committed pending obligations, lost receipts, withdrawn projections and new deployment epoch — `services/worker/src/feature-012-restore.test.ts`, `infra/db/tests/feature-012-restore.sql`
  - Depends on: `T002, T050, T055, T065`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t067.json` — Only separately admitted disposable restore target used; preserve original history/receipt bytes and dedup, never resurrect withdrawal or reuse old evidence/cursor; restored unknown writer/configuration remains disabled; AC-02, AC-09, AC-11, AC-12, AC-13.

- [ ] T068 [US5] [NFR-AVAIL-002, NFR-OBS-001, NFR-PRIV-004] Implement bounded restore/drain/readmit procedure and recovery observation using existing transport/tooling, preserving every signed record/receipt/obligation and avoiding retention deletion — `infra/runbooks/feature-012-recovery.md`, `tools/verify-feature-012-restore.mjs`
  - Depends on: `T067`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t068.json` — On admitted disposable target execute documented steps and capture actual command/results at specs/012-prescription-safety-governed-overrides/evidence/implementation/restore.json; new epoch invalidates old reliance, not historical bytes; no unapproved RPO/RTO or cleanup; AC-02, AC-09, AC-11, AC-12, AC-13.

- [ ] T069 [US5] [NFR-SEC-001, NFR-SEC-004, NFR-SEC-005, NFR-DATA-001] Execute independent-session claim/claim, lane/lane, decision/release, sign/cancel/P2, source-update/sign, native revoke/sign and release/withdraw/read races in admitted PostgreSQL and native-compatible runtimes — `services/api/test/feature-012-races.integration.test.ts`, `infra/db/tests/feature-012-concurrency.sql`
  - Depends on: `T013, T021, T053, T063, T065`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t069.json` — Raw lock acquisition/wait/victim/commit rows prove both serial orderings; valid holder protected, CAS distinct from evidence; bound deadlock victims retry whole transaction only after confirmed abort; native HTTP arrival is not linearization; no physical expiry/WAL claim; AC-02, AC-07, AC-08, AC-09, AC-10, AC-12, AC-13.

- [ ] T070 [US5] [NFR-SEC-001, NFR-SEC-003, NFR-SEC-004, NFR-SEC-007, NFR-PRIV-001] Execute full independent API and raw non-owner RLS negative matrix, including JWT/GUC/identity/facility/purpose/lane/current authority substitution, revocation replay, protected-data minimization and cross-resource C2 targets — `infra/db/tests/feature-012-rls.sql`, `services/api/test/feature-012-security.integration.test.ts`
  - Depends on: `T034, T059, T065, T069`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t070.json` — Inspect actual roles/grants/policies/functions/callers and raw denial/effect counts, including S4 and both native profiles. No owner/service-role bypass accepted, test PASS not independent security approval; attach unresolved findings/capability restrictions; AC-06, AC-09, AC-10, AC-12, AC-13, AC-14.

- [ ] T071 [US5] [NFR-SEC-005, NFR-AVAIL-002, NFR-QUALITY-001] Execute independent US5 checkpoint with lost response, revocation, competing action, transport outage and restored-state reconciliation across affected clients — `specs/012-prescription-safety-governed-overrides/evidence/implementation/us5-checkpoint.json`
  - Depends on: `T064, T065, T066, T067, T068, T069, T070`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t071.json` — Bind all nine mutation paths/sub-actions, exact original-key/body and current authorized reads; inspect zero duplicate/partial effects and blocked unsafe recovery. Include actual failures/omissions and ownership, never replace them with synthetic success; AC-02, AC-03, AC-07, AC-08, AC-09, AC-10, AC-11, AC-12, AC-13, AC-15.

## Phase 8 — Cross-cutting verification and release evidence

**Independent outcome:** These are later implementation/verification/release obligations, not commands executed or approvals granted by Tasks generation. Preserve disabled clinical/production capabilities and the human integration boundary.

- [ ] T072 [NFR-PERF-002, NFR-QUALITY-001] Build and execute source-capture/API load and lock-contention benchmark on the declared isolated topology/dataset without weakening admission or limits — `tools/verify-feature-012-performance.mjs`
  - Depends on: `T030, T044, T053, T063, T071`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t072.json` — Record warmup/sample sizes/dataset/pinned topology and raw percentiles; in-region reads p95<=400ms, mutations p95<=800ms excluding vendors; expose five-second capture/2s waits/10k-member failures honestly, no timing claim from static tests; AC-01, AC-07, AC-08, AC-13, AC-15.

- [ ] T073 [NFR-QUALITY-001, NFR-PORT-001] Verify Node/pnpm/dependencies/native SDK and actual reference-device profile under OPEN-TECH-001/002/003, recording versions and unavailable tooling rather than installing silently — `specs/012-prescription-safety-governed-overrides/evidence/implementation/toolchain-and-device-profile.json`
  - Depends on: `T002, T005, T071`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t073.json` — Bind reproducible build/SBOM/dependency and source/config identities; reference Android/network profile attributed to its actual acceptance owner before claiming perf/native acceptance; no Android Studio MCP prerequisite; AC-15, AC-16.

- [ ] T074 [NFR-A11Y-001, NFR-I18N-001, NFR-SEC-003] Use locally available Android SDK/ADB and Android Studio Pixel Emulator at implementation/verification stage to test actual Patient P/M/history/withdrawal recovery in both locales with TalkBack, keyboard/focus, text scaling and secure session handling — `tests/e2e/feature-012-android.md`, `specs/012-prescription-safety-governed-overrides/evidence/implementation/android-pixel.json`
  - Depends on: `T060, T062, T066, T073`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t074.json` — Record SDK/ADB/emulator/API/device/build IDs, actual commands, viewport/RTL/LTR, initial Help/navigation non-occlusion at 360/412, 200% text, screen-reader names/focus and failures. Browser screenshots/emulator evidence do not claim physical-device acceptance; missing native tools remains NOT EXECUTED; AC-03, AC-13, AC-15.

- [ ] T075 [NFR-A11Y-001, NFR-I18N-001] Execute affected web Clinic/Pharmacy and Patient accessibility/localization/approved visual acceptance, including NVDA where contracted, keyboard, focus return, high contrast/reduced motion and four viewports — `tests/e2e/feature-012-accessibility.spec.ts`, `specs/012-prescription-safety-governed-overrides/evidence/implementation/accessibility.json`
  - Depends on: `T029, T043, T052, T062, T066`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t075.json` — ar-EG RTL/en-EG LTR complete; 360x800/412x915/768x1024/1440x900, shared-dark, 200% text/applicable 400% web reflow, 44x44 targets and patient primary>=48px. Compare original approved C2/C3 hashes; live/native acceptance attributed only if actually performed; OPEN-UX-002 not silently closed; AC-15.

- [ ] T076 [NFR-PERF-001, NFR-A11Y-001] Execute actual Patient cold-start/input benchmark on the accepted reference Android/network profile, retaining raw native measurements and limits — `specs/012-prescription-safety-governed-overrides/evidence/implementation/patient-performance.json`
  - Depends on: `T060, T073, T074`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t076.json` — At 1.6Mbps/300ms profile record actual p95 cold-start LCP<=3.0s and input<=200ms after interactive under contract-appropriate instrumentation; unavailable web/native metric or physical reference evidence is explicitly incomplete, not emulator substitution; AC-13, AC-15.

- [ ] T077 [NFR-SEC-002, NFR-SEC-007, NFR-PRIV-002] Run applicable ASVS L2/L3/API-abuse, dependency/secret/SAST and protected-data reviews on current implemented head without suppressing failures or treating CodeQL backlog as accepted remediation — `specs/012-prescription-safety-governed-overrides/evidence/implementation/security-review.json`
  - Depends on: `T070, T071, T073`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t077.json` — Record actual scanner versions/exits/findings, independent authorization negatives and risk owners; genuine unresolved critical capability defects block applicable acceptance. No professional/production security acceptance manufactured; AC-06, AC-10, AC-14, AC-15, AC-16.

- [ ] T078 [NFR-OBS-001, NFR-SEC-002, NFR-SEC-006] Implement and verify minimum request/trace, source/authority-denial, conflict/replay, obligation/worker/DLQ and recovery metrics/alerts using existing observability infrastructure without clinical payloads — `services/api/src/modules/feature-012/observability.ts`, `services/api/src/modules/feature-012/observability.test.ts`
  - Depends on: `T050, T065, T068, T071`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t078.json` — Redaction tests inspect raw errors/events/logs for tokens, private free text, raw identifiers, protected artifacts and credentials; minimum metadata correlates actual failure/recovery and assigned owner without hidden patient-source counts; AC-03, AC-11, AC-12, AC-14, AC-15.

- [ ] T079 [NFR-QUALITY-001, NFR-SEC-002, NFR-I18N-001, NFR-A11Y-001, NFR-PERF-002] Register all new focused/runtime/SQL suites in existing verification entry points behind the admitted-harness guard before running aggregate checks; run comprehensive pnpm verify only after inspecting its full side-effect chain and proving disposable isolation; later authorized feature PR requires all six current-head CI contexts and metadata/review — `package.json`, `services/api/package.json`, `specs/012-prescription-safety-governed-overrides/evidence/implementation/verification-matrix.json`
  - Depends on: `T071, T072, T074, T075, T076, T077, T078`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t079.json` — Prove test discovery and safe target guards before collecting aggregate GREEN; every intended suite must run or be explicitly unexecuted. Report command/scope/exits/raw results, actual CI head and unrun checks; never reset retained Supabase/volumes, reuse PR-specific exceptions, bypass failure or equate automation with milestone human/native acceptance. Later relevant changes invalidate stale results: final publication must use fresh required checks on its actual head, including subsequent verification-tool/traceability changes. Publication/merge requires separate authorization; AC-15, AC-16.

- [ ] T080 [NFR-API-001, NFR-API-002, NFR-QUALITY-001] Validate complete OpenAPI 3.1.1 semantics at its assigned later stage using an approved trusted available validator, plus refs/security/closed unions and generated-client parity; do not relabel existing bounded Ajv checks as full validation — `tools/verify-feature-012-contract.mjs`, `specs/012-prescription-safety-governed-overrides/evidence/implementation/openapi-validation.json`
  - Depends on: `T005, T036, T048, T059, T079`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t080.json` — Resolve all refs, twelve unique tuples, security/parameters/responses/discriminators/schema compatibility and C2/R1/R2 ceilings; generation --check zero diff. If full trusted validator unavailable retain VALIDATION_NOT_AVAILABLE with owner/capability disposition, not invented PASS or automatic installation; AC-06, AC-13, AC-16.

- [ ] T081 [FR-SAFE-001, FR-SAFE-003, FR-SAFE-004, FR-SAFE-005, FR-SAFE-006, FR-SAFE-007, FR-SAFE-011, FR-SAFE-009, FR-SAFE-010, NFR-PORT-001, NFR-QUALITY-001, NFR-PRIV-004] Run scope/predecessor regression and immutable fixture/Specify/F011 evidence preservation checks; verify closure versus prerequisite ownership and no unintended F013/F014/F019 behavior — `tools/verify-feature-012-scope.mjs`, `specs/012-prescription-safety-governed-overrides/evidence/implementation/scope-regression.json`
  - Depends on: `T013, T063, T071, T080`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t081.json` — Twelve operations/nine mutations/six version carriers; seven closure/two prerequisite FRs/22 NFRs/16 ACs; FR-SAFE-012 professional obligation stays separate; no thirteenth route/new app/general role, no protected F011 mutation/read grant, no retention deletion or clinical executable rule from research; AC-14, AC-16.

- [ ] T082 [NFR-QUALITY-001, NFR-API-001, NFR-DATA-001] Update implementation traceability, source/writer/API/data/UI evidence locators and current additive status without rewriting hash-bound originals or claiming future gates closed; audit the suite registration already performed before T079 checks — `docs/traceability/SHIFAA-Traceability-Matrix.md`, `specs/012-prescription-safety-governed-overrides/evidence/implementation/coverage.json`
  - Depends on: `T079, T080, T081`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t082.json` — Trace all twelve operations, seven closure/two prerequisite FRs, 22 NFRs and all sixteen acceptance criteria to implemented code, tests and raw evidence/remaining gaps; new contract deviation returns to governed decision, never hidden scope change. Test-discovery inventory proves every new suite is discoverable by the existing six-context verification architecture; retained data cannot be a reset target and no required CI context is removed; AC-16.

- [ ] T083 [NFR-QUALITY-001, NFR-PRIV-002, NFR-PRIV-004] Prepare actual acceptance and capability-gate ledger with artifact digests, named professional/legal/facility/production restrictions and separately authorized release decision; preserve not_fully_checked — `specs/012-prescription-safety-governed-overrides/evidence/implementation/acceptance-ledger.json`
  - Depends on: `T074, T075, T076, T077, T079, T080, T081, T082`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t083.json` — No checkbox or generated task permits real patients, actual clinical vectors/signatures, release or production. Record OPEN IDs/owners/closure evidence/earliest blocked stages verbatim from current register; only attributable authorized decisions change them; AC-14, AC-15, AC-16.

- [ ] T084 [NFR-AVAIL-002, NFR-OBS-001, NFR-SEC-001] Demonstrate separately authorized synthetic rollout/disable/drain/rollback and image/config/schema/writer-change re-admission without destructive downgrade or data deletion — `infra/runbooks/feature-012-rollout.md`, `specs/012-prescription-safety-governed-overrides/evidence/implementation/rollout-rollback.json`
  - Depends on: `T068, T078, T083`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t084.json` — Changed native image/source/security policy/hook/admin/schema/helper/writer withdraws admission; restore/readback/new epoch required before exposure, no admission-row claim over Docker. Previous history/withdrawals/receipts intact; no automatic deployment authorization; AC-09, AC-10, AC-11, AC-12, AC-13.

- [ ] T085 [NFR-QUALITY-001, NFR-PRIV-002, NFR-PRIV-004] Inventory tracked/untracked/relevant ignored implementation and historical/private evidence with original hashes, retention/non-retention reasons, restrictions, recovery checks and feature-owner references — `specs/012-prescription-safety-governed-overrides/evidence/artifact-finalization/index.json`
  - Depends on: `T082, T083, T084`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t085.json` — Official artifacts stay with F012; private evidence not auto-staged. Missing essential bytes, unclassified evidence or unverified recovery remains a finalization blocker, not cleanup permission; AC-16.

- [ ] T086 [NFR-QUALITY-001] After separately authorized publication/current-head required checks and Yousef’s human squash merge, verify required feature artifacts in remote main against the Feature Artifact Finalization Gate; retain open Issues and worktrees until separate authorized cleanup — `specs/012-prescription-safety-governed-overrides/evidence/artifact-finalization/acceptance.json`
  - Depends on: `T085`
  - Acceptance evidence: `specs/012-prescription-safety-governed-overrides/evidence/implementation/t086.json` — Actual merged main/hash/evidence inventory verified; no automatic commit/push/Issue closure/merge/cleanup from this task inventory. Closeout only by gate owner with no unresolved preservation gap; AC-16.

## Requirement traceability

Each row identifies implementation and verification work, not achieved closure. FR-SAFE-009/F014 and FR-SAFE-010/F019 stay prerequisite-only; FR-SAFE-012 remains separately professionally owned.

| Requirement     | Assignment        | Implementation task(s)                                                                                     | Verification task(s)                                                                           |
| --------------- | ----------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| FR-SAFE-001     | Closure           | T009, T013, T023, T024, T025, T026, T027, T028, T038, T039, T040, T055, T056, T057, T058, T059, T060, T061 | T022, T029, T030, T037, T054, T062, T063, T081                                                 |
| FR-SAFE-003     | Closure           | T009, T013, T023, T024, T025, T026, T027, T028                                                             | T003, T022, T029, T030, T081                                                                   |
| FR-SAFE-004     | Closure           | T032, T033, T035, T036, T042                                                                               | T003, T031, T043, T044, T081                                                                   |
| FR-SAFE-005     | Closure           | T032, T033, T035, T036, T039, T041, T042                                                                   | T003, T031, T037, T043, T044, T081                                                             |
| FR-SAFE-006     | Closure           | T015, T032, T033, T034, T035, T036, T039, T041, T042                                                       | T014, T031, T037, T043, T044, T081                                                             |
| FR-SAFE-007     | Closure           | T015, T046, T047, T048, T050, T051                                                                         | T003, T014, T045, T049, T052, T053, T067, T081                                                 |
| FR-SAFE-011     | Closure           | T038, T039, T040, T055, T056, T057, T058, T059, T060, T061                                                 | T037, T044, T054, T062, T063, T081                                                             |
| FR-SAFE-009     | Prerequisite only | T024, T038                                                                                                 | T081                                                                                           |
| FR-SAFE-010     | Prerequisite only | T024, T038                                                                                                 | T081                                                                                           |
| NFR-SEC-001     | NFR               | T009, T011, T013, T015, T025, T034, T040, T055, T059, T026                                                 | T004, T008, T010, T012, T014, T020, T021, T030, T031, T044, T053, T054, T063, T069, T070, T084 |
| NFR-SEC-002     | NFR               | T019, T078                                                                                                 | T018, T077, T079                                                                               |
| NFR-SEC-003     | NFR               | T011, T013, T065                                                                                           | T010, T021, T064, T070, T074                                                                   |
| NFR-SEC-004     | NFR               | T011, T015, T034                                                                                           | T010, T014, T069, T070                                                                         |
| NFR-SEC-005     | NFR               | T017, T026, T035, T039, T048, T057, T058, T065                                                             | T016, T021, T031, T037, T045, T053, T064, T069, T071                                           |
| NFR-SEC-006     | NFR               | T017, T026, T035, T039, T048, T050, T057, T065, T078                                                       | T016, T049, T064, T067                                                                         |
| NFR-SEC-007     | NFR               | T011                                                                                                       | T010, T020, T070, T077                                                                         |
| NFR-PRIV-001    | NFR               | T034, T055, T056, T059                                                                                     | T020, T054, T063, T070                                                                         |
| NFR-PRIV-002    | NFR               | T019                                                                                                       | T002, T018, T020, T077, T083, T085                                                             |
| NFR-PRIV-004    | NFR               | T019, T068                                                                                                 | T018, T081, T083, T085                                                                         |
| NFR-I18N-001    | NFR               | T007, T028, T041, T042, T051, T060, T061, T066                                                             | T006, T029, T043, T052, T062, T074, T075, T079                                                 |
| NFR-A11Y-001    | NFR               | T007, T028, T041, T042, T051, T060, T061, T066                                                             | T006, T029, T043, T052, T062, T074, T075, T076, T079                                           |
| NFR-PERF-001    | NFR               | T060                                                                                                       | T076                                                                                           |
| NFR-PERF-002    | NFR               | T072                                                                                                       | T072, T079                                                                                     |
| NFR-AVAIL-002   | NFR               | T028, T050, T059, T060, T065, T066, T068                                                                   | T022, T049, T062, T064, T067, T071, T084                                                       |
| NFR-DATA-001    | NFR               | T009, T013, T015, T017, T023, T025, T032, T038, T046, T055, T058, T082                                     | T002, T008, T012, T016, T022, T030, T037, T045, T053, T067, T069                               |
| NFR-DATA-002    | NFR               | T009, T019, T023, T032, T038, T046                                                                         | T008                                                                                           |
| NFR-API-001     | NFR               | T005, T027, T036, T082                                                                                     | T001, T004, T080                                                                               |
| NFR-API-002     | NFR               | T005, T017, T027, T036, T040, T057, T059                                                                   | T004, T016, T054, T080                                                                         |
| NFR-OBS-001     | NFR               | T050, T068, T078                                                                                           | T049, T084                                                                                     |
| NFR-QUALITY-001 | NFR               | T072, T082                                                                                                 | T001, T002, T003, T012, T021, T071, T072, T073, T079, T080, T081, T083, T085, T086             |
| NFR-PORT-001    | NFR               | T005, T011, T013, T017, T019, T024, T033, T047, T056                                                       | T018, T073, T081                                                                               |

## Success-criterion coverage

These are the seven buildable success criteria from Specification §11. Entries map planned implementation and executable evidence; none is an observed result yet.

| Criterion | Task coverage                                                                | Required outcome                                                                                       |
| --------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| SC-001    | T026, T035, T039, T048, T057, T059, T065, T030, T044, T053, T063, T071, T081 | All five journeys and twelve operations; no additional capability.                                     |
| SC-002    | T003, T022, T024, T025, T028, T054, T059, T060, T063                         | Zero false clearance from missing/unknown/research evidence; overall not_fully_checked.                |
| SC-003    | T010, T011, T020, T034, T054, T059, T064, T069, T070                         | Independent API and raw RLS prove current-authority denial, including replay.                          |
| SC-004    | T016, T017, T026, T037, T039, T055, T057, T058, T064, T067, T069             | One coherent effect, immutable history and all-or-none audit/outbox/receipt.                           |
| SC-005    | T045, T046, T048, T049, T050, T053, T067, T068                               | Durable authorized pending/blocked obligation survives delivery failure; never false reviewed.         |
| SC-006    | T006, T007, T028, T041, T042, T051, T060, T061, T062, T066, T074, T075       | Both locales, all required states, visible operable recovery, keyboard/screen-reader evidence.         |
| SC-007    | T060, T073, T074, T076                                                       | Accepted reference profile; p95 LCP <=3.0s and input <=200ms, with metric/device limitations explicit. |

## AC coverage

| AC    | Task coverage (author/implement/execute; not PASS)                                                                                                                                                                                                                           |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-01 | T003, T008, T009, T022, T023, T024, T025, T026, T027, T028, T029, T030, T072                                                                                                                                                                                                 |
| AC-02 | T008, T009, T012, T013, T017, T018, T019, T022, T023, T025, T026, T030, T033, T037, T038, T039, T040, T042, T044, T067, T068, T069, T071                                                                                                                                     |
| AC-03 | T006, T007, T022, T024, T025, T026, T027, T028, T029, T030, T059, T060, T062, T063, T064, T065, T066, T071, T074, T078                                                                                                                                                       |
| AC-04 | T003, T031, T032, T033, T035, T036, T042, T043, T044                                                                                                                                                                                                                         |
| AC-05 | T014, T015, T022, T026, T031, T032, T033, T034, T035, T036, T037, T038, T039, T041, T042, T043, T044                                                                                                                                                                         |
| AC-06 | T002, T004, T005, T010, T011, T014, T015, T020, T021, T022, T026, T027, T030, T031, T034, T035, T036, T040, T041, T043, T044, T054, T055, T056, T057, T059, T062, T063, T070, T077, T080                                                                                     |
| AC-07 | T003, T045, T046, T047, T048, T049, T050, T051, T052, T053, T069, T071, T072                                                                                                                                                                                                 |
| AC-08 | T004, T014, T015, T017, T019, T031, T032, T033, T035, T036, T041, T043, T044, T045, T047, T048, T051, T052, T053, T064, T065, T066, T069, T071, T072                                                                                                                         |
| AC-09 | T004, T010, T011, T016, T017, T021, T026, T035, T037, T039, T044, T053, T054, T057, T058, T059, T061, T062, T063, T064, T065, T066, T067, T068, T069, T070, T071, T084                                                                                                       |
| AC-10 | T002, T008, T009, T010, T011, T012, T013, T014, T015, T017, T020, T021, T022, T025, T026, T031, T032, T033, T034, T035, T037, T038, T039, T040, T044, T045, T047, T048, T053, T054, T055, T056, T057, T059, T061, T062, T063, T064, T065, T066, T069, T070, T071, T077, T084 |
| AC-11 | T045, T046, T048, T049, T050, T051, T052, T053, T064, T067, T068, T071, T078, T084                                                                                                                                                                                           |
| AC-12 | T002, T010, T011, T016, T017, T021, T023, T026, T030, T032, T035, T037, T038, T039, T044, T045, T046, T048, T049, T050, T053, T054, T055, T057, T058, T063, T064, T065, T067, T068, T069, T070, T071, T078, T084                                                             |
| AC-13 | T004, T005, T006, T007, T037, T038, T039, T040, T044, T054, T055, T056, T057, T058, T059, T060, T061, T062, T063, T064, T065, T066, T067, T068, T069, T070, T071, T072, T074, T076, T080, T084                                                                               |
| AC-14 | T001, T002, T003, T008, T009, T012, T013, T018, T019, T020, T021, T022, T023, T024, T025, T030, T034, T054, T056, T059, T063, T070, T077, T078, T081, T083                                                                                                                   |
| AC-15 | T001, T006, T007, T018, T019, T028, T029, T030, T041, T042, T043, T044, T050, T051, T052, T053, T060, T061, T062, T063, T066, T071, T072, T073, T074, T075, T076, T077, T078, T079, T083                                                                                     |
| AC-16 | T001, T004, T005, T013, T024, T027, T036, T038, T073, T077, T079, T080, T081, T082, T083, T085, T086                                                                                                                                                                         |

## Twelve-operation inventory

All paths are relative to the existing `/v1` server prefix. Exactly twelve IDs; nine mutations and six optimistic-version carriers. No internal S4/NAC/admission/roster/worker API is added.

| Operation                          | Method/path                                                   | Tasks                                                            |
| ---------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------- |
| createPrescription                 | `POST /encounters/{encounterId}/prescriptions`                | T004, T005, T022, T026, T027, T030                               |
| updatePrescription                 | `PATCH /prescriptions/{prescriptionId}`                       | T004, T005, T022, T026, T027, T054, T057, T062, T063, T064       |
| getPrescription                    | `GET /prescriptions/{prescriptionId}`                         | T004, T005, T040, T054, T059, T062, T063                         |
| runPrescriptionSafety              | `POST /prescriptions/{prescriptionId}/safety-checks`          | T004, T005, T022, T026, T027, T030                               |
| acknowledgeWarning                 | `POST /detected-issues/{issueId}/acknowledgements`            | T004, T031, T033, T035, T036, T043, T044                         |
| requestContraindicatedOverride     | `POST /detected-issues/{issueId}/override-requests`           | T004, T031, T035, T036, T044, T045, T048, T053                   |
| decideOverride                     | `POST /override-requests/{overrideId}/decisions`              | T004, T031, T034, T035, T036, T044, T045, T048, T053             |
| signPrescription                   | `POST /prescriptions/{prescriptionId}/sign`                   | T004, T037, T038, T039, T040, T044, T048, T053, T054, T058, T063 |
| cancelPrescription                 | `POST /prescriptions/{prescriptionId}/cancel`                 | T004, T037, T040, T048, T054, T063, T069                         |
| listPatientMedications             | `GET /patients/{managedPatientId}/medications`                | T004, T054, T059, T062, T063                                     |
| getOverrideReviewCases             | `GET /override-review-cases`                                  | T004, T031, T034, T035, T036, T043, T044, T050, T053             |
| transitionOverrideReviewAssignment | `POST /override-requests/{overrideId}/assignment-transitions` | T004, T014, T031, T032, T033, T035, T036, T043, T044, T053, T069 |

## Dependency order and safe parallel examples

1. T001 establishes the exact source and gate ledger. T002 admits a future safe harness; T003 separately accepts future mechanism inputs. T004/T005 establish generated boundaries; T006/T007 establish locale parity.
2. T008–T021 are the shared authority/transaction/protection foundation; no story bypasses its execution checkpoint.
3. US1 T022–T030 → US2 T031–T044. US3 T045–T053 follows normal foundation/signing. US4 T054–T063 needs T044, not US3; the listed earlier dependencies, not layout alone, control scheduling. Shared signing/routes/Clinic files still serialize US3 and US4 writes.
4. US5 T064–T071 follows every affected story. Cross-cutting T072–T084 aggregates actual verification; T085–T086 is artifact finalization, not automatic publication or cleanup.

Parallel examples after prerequisites: T004 contract-test authoring with T006 locale-test authoring; T010 native-test authoring with T012 writer-test authoring and T014 roster-test authoring, only within actual authorized agent capacity (normally at most Root + two children). Run their DB/native tests serially. T049 worker test authoring is disjoint after T046; never parallelize shared services or assume Docker isolation. Tests may be authored ahead of implementation; checkpoints cannot pass with RED dependencies.

| Story | Parallel opportunity after the stated prerequisites                                                                                                  |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| US1   | Keep its capture → mutation → route → UI pipeline serial; no safe independent implementation pair is designated.                                     |
| US2   | Once T035 passes, T036 route composition and T037 sign-test authoring touch disjoint files; do not run shared harnesses concurrently.                |
| US3   | Once T046 passes, T047 pure emergency policy and T049 worker-test authoring are disjoint; worker execution waits for T050.                           |
| US4   | Once T059 passes, T060 Patient composition and T061 Clinic projection panel are disjoint; their shared generator/locale inputs are already complete. |
| US5   | Once T065 passes, T066 UI recovery and T067 restore-test authoring are disjoint; actual restore/native/database execution is serialized.             |

## Independent story acceptance

| Story      | Checkpoint | Independently observable criterion                                                                                                                                                               |
| ---------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| US1 / J-01 | T030       | Current prescriber creates/corrects/checks synthetic unsigned draft; honest complete/incomplete evidence and atomic producer failure/recovery; no reviewer/patient release needed.               |
| US2 / J-02 | T044       | W-M/W-NA acknowledgement or N independent pharmacist discovery/claim/detail/decision, then separate sign with immutable P2/P3; no emergency or patient release needed.                           |
| US3 / J-03 | T053       | Three independent persons, immediate durable pharmacist obligation, one 60-second virtual window and separate guarded sign; transport failure is recoverable and never review.                   |
| US4 / J-04 | T063       | Explicit independent P/M release at sign/post-sign permits actual current subject positive reads; terminal withdrawal/current-authority loss denies and history/source warnings remain accurate. |
| US5 / J-05 | T071       | Current-authority original-key reconciliation, release/claim/revoke/evidence/transport races and restore recover without duplicate/partial effect or immutable-history loss.                     |

## Current completion and lifecycle boundary

This inventory was generated under the Tasks-only authorization and corrected under the subsequent explicit Analyze/review authorization. **No task is executed or complete.** Plan and Specification approvals remain bound to original bytes. Baseline publication, GitHub Issue handoff and implementation require their applicable separate authorization; none is initiated by this review. Full OpenAPI semantics, F012 installed native helpers/writers/forced RLS/generated parity, runtime races/recovery/security and Android/native accessibility remain scheduled evidence obligations, not fabricated current PASS. Historical failures, private captures, outstanding Issues and retained Supabase resources remain intact.

## Post-Tasks review correction record — 2026-11-12

Original generated Tasks SHA-256: `522b995dd1cb8d444a3965473a77b01d816d7c66e9b154d3968a04cafe102153`. The original [generation receipt](readiness/tasks-generation-2026-11-12.json) remains immutable and binds that original version, not these later corrections. Its original task bytes are preserved in the ignored local review backup `.tmp/f012-analyze-20261112/tasks-original.md`; they must not replace the corrected baseline on publication.

The official Analyze pass was read-only. The following manual Tasks-only corrections use the Product Owner's express authorization in “Authorize Tasks Analyze and Review Only”; no second lifecycle command or implementation was performed:

| Finding | Severity | Original location   | Resolution and controlling source                                                                                                                                                                                                                                    |
| ------- | -------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1      | HIGH     | T004/T005           | Separate schema/client GREEN from future route RED; route authorization assertions run at owning story checkpoints, not before handlers exist. Approved generated-client boundary and task dependencies are unchanged.                                               |
| D2      | HIGH     | T022/T026           | Name the create-time P2 authorization/persistence owner and negatives, already required by consolidated v0.2.0 §5 and the closed OpenAPI replacementIntent carrier. T039 independently rechecks at sign.                                                             |
| D3      | HIGH     | T038/T039/T055/T058 | Move the unconditional minimal projection-control root into the first signing schema/use case and no-release checkpoint; US4 extends it. Consolidated §6.3 requires initialization even without release. No premature patient grant or later-story dependency.       |
| D4      | HIGH     | T079/T082           | Register/guard suites before aggregate verification; later traceability audits discovery and final publication refreshes applicable checks on the actual head. Existing API integration script's explicit suite list cannot prove discovery of new suites by itself. |
| C1      | MEDIUM   | Coverage tables     | Explicitly map SC-001..SC-007 to existing work and evidence; no new requirement or task.                                                                                                                                                                             |

The ten [P] markers retain authoring-only/disjoint-file meaning and do not authorize agents or parallel DB/native/restore work. US3 and US4 still share signing/routes/Clinic files: the scheduler must serialize any intersecting path set and apply each edit to the latest accepted file contents, even when the task DAG otherwise permits independent story work.

Execution prerequisites remain explicit: the current worktree's ignored dependency store is partial/unverified and the PATH pnpm shim delegates through vite-plus. T002 must establish safe tool resolution and usable dependencies before any future invocation. No installer, cleanup, harness or native-device test was run in this review. Full OpenAPI semantics remains VALIDATION_NOT_AVAILABLE with the approved later-stage disposition; source-only validation may run earlier when a trusted tool is actually available, without changing approved contracts or inventing a new Plan gate.
