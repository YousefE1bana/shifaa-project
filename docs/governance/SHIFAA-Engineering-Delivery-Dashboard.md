# SHIFAA engineering delivery dashboard

Snapshot of remote `main` at `c9cf83a26fb29c7d20f8a4f45675fd082aa8744c`,
2026-11-28. The owning task ledger and GitHub carry the current acceptance and
integration status.

## Current project and feature views

Run the [read-only status generator](../../tools/project-intelligence.mjs) from
the repository root with Node.js 24 and Git:

```text
node tools/project-intelligence.mjs --format md
node tools/project-intelligence.mjs --feature F012
```

The report identifies the verified remote-main revision. Fetch `origin/main`
if the local Git object is unavailable. For GitHub issue and PR observations,
pass `--github` with a current, revision-bound snapshot. Without that input the
report marks GitHub data unavailable. Ledger eligibility does not confer task
authorization, engineering acceptance or assurance closure.

## Recorded delivery snapshot

The [December 7 F012 graduation scope decision](../../specs/012-prescription-safety-governed-overrides/decisions/graduation-demo-scope-2026-12-07.md)
records the January 15 demo and the cancelled live graduation scope, including
downstream dependencies. The snapshot below continues to record the protected
product track and its checkpoint history.

The [F012 graduation scope restoration](../../specs/012-prescription-safety-governed-overrides/decisions/f012-graduation-scope-restoration-2026-12-07.md)
supersedes that delivery-scope disposition: F012 and T010–T013 are restored to
active graduation development scope, PR #618 is integrated, and assurance
statuses are unchanged.

| Area                      | State and next action                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Delivery governance       | Constitution 4.0.0 and the Autonomous Engineering Delivery Policy were ratified and integrated in [PR #609](https://github.com/YousefE1bana/shifaa-project/pull/609).                                                                                                                                                                                                                                                                                                                                                     |
| Features 001–011          | Accepted engineering artifacts and their limits are in the [feature status map](repository-modernization-v1/feature-status-map.json). F003 fixes #643 and #644 are closed after [PR #646](https://github.com/YousefE1bana/shifaa-project/pull/646); the scoped compatibility successor 1.0.0 is active. F003 #642 is closed COMPLETED after [PR #673](https://github.com/YousefE1bana/shifaa-project/pull/673) at `72ff98b` (PO-recorded protected acceptance; independent review deferred in #658).                      |
| F012 foundation baseline  | T008 and T016 artifacts and the accepted T009 migration are integrated. T014 and T018 are accepted at their authoring checkpoints. T019 is accepted at its local implementation checkpoint, with installed verification retained at the owning checkpoints.                                                                                                                                                                                                                                                               |
| F012 T003 and handoff     | The exact-byte, hard-disabled T003 disposition remains in the owning ledger. The separate recipient handoff issue [#507](https://github.com/YousefE1bana/shifaa-project/issues/507) is closed.                                                                                                                                                                                                                                                                                                                            |
| F012 T010 and T011        | COMPLETED 2026-12-07. T010 exact internal `NotAfter` equality executed PASS (run `564b6ee3…`); T011 integrated via [PR #618](https://github.com/YousefE1bana/shifaa-project/pull/618) at `2b07cf35` with hosted adapter PASS. Issues #521/#522 closed COMPLETED (academic acceptance + PO-recorded protected acceptance; independent review deferred in #658, not claimed).                                                                                                                                               |
| F012 T012                 | COMPLETED 2026-12-07. All five rows complete at academic dimension in the [authoritative matrix](../../specs/012-prescription-safety-governed-overrides/evidence/implementation/t012-writer-coverage.md) (PR #674 `7cafc77` + #642 integration); issue #523 closed COMPLETED (PO-recorded protected acceptance; independent review deferred in #658).                                                                                                                                                                     |
| F012 dependent foundation | T001–T021 are complete in the engineering ledger (21/21). The integrated [T021 checkpoint](../../specs/012-prescription-safety-governed-overrides/evidence/implementation/foundation-checkpoint.json) records 20 coordinator cases, 55 non-owner forced-RLS cases and 21 roster cases. [US1 handoff](../../specs/012-prescription-safety-governed-overrides/evidence/implementation/us1-t022-handoff-2026-12-08.md).                                                                                                      |
| F012 and later features   | [F012 #493](https://github.com/YousefE1bana/shifaa-project/issues/493) is open. Clinical assessment is `not_fully_checked`. Clinical activation and production release are unauthorized. Spec Kit maintenance [#502](https://github.com/YousefE1bana/shifaa-project/issues/502) is deferred until F012 closes and before F013. Follow the [frozen roadmap](SHIFAA-Remaining-Specs-Roadmap.md) and its approved successors.                                                                                                |

## F012 foundation update, 2026-12-08

T015 completed 21 installed roster cases and closed issue #526. T017 completed
16 installed coordinator cases. Its reviewed tree was integrated in PR #679
and verified on main at `85f881044e211a5c8036b410abc4b047dbf34c17`.
T020 passed 55 installed non-owner forced-RLS cases. PR #681 integrated the verified suite and the additive receipt isolation policy at 9434c2b61bf826b13014ce981b7e5cdac7ca4763. T021 passed the combined checkpoint and integrated in PR #683 at
`63a6db082b92d68fbc639fc7d727fecad07e5571`. T019's local implementation acceptance is recorded in PR #620. Independent specialist assurance remains open under #658.
Clinical and production readiness remains `NOT_APPROVED`.

[T015 evidence](../../specs/012-prescription-safety-governed-overrides/evidence/implementation/t015.json)
· [T017 evidence](../../specs/012-prescription-safety-governed-overrides/evidence/implementation/t017.json)
· [T020 evidence](../../specs/012-prescription-safety-governed-overrides/evidence/implementation/t020.json)

## F012 US1 Batch 1 update, 2026-12-08

T022 completed the draft and safety test authoring milestone. The 28 draft route
cases carried forward to T026 and T027. T023 passed 48 schema and non-owner
checks on a fresh install and 48 on an upgrade. T024 passed 25 policy tests,
including all 15 source matrix rows. Overall clinical assessment remains
`not_fully_checked`.

[T022 evidence](../../specs/012-prescription-safety-governed-overrides/evidence/implementation/t022.json)
· [T023 evidence](../../specs/012-prescription-safety-governed-overrides/evidence/implementation/t023.json)
· [T024 evidence](../../specs/012-prescription-safety-governed-overrides/evidence/implementation/t024.json)

## F012 US1 Batch 2 update, 2026-12-09

T025 records installed allergy and content generation ordering, publication,
revocation, rollback, and expiry observations. T026 and T027 completed the
three guarded unsigned operations in the admitted synthetic profile. All 28
T022 route cases and the added replay currentness case passed. The 10 real-source
API scenarios passed, including readback of three exact audit, outbox and
receipt linkages. The integrated US1 checkpoint remains with T030. Batch 3
begins with T028 after the continuation decision.

[T025 evidence](../../specs/012-prescription-safety-governed-overrides/evidence/implementation/t025.json)
· [T026 evidence](../../specs/012-prescription-safety-governed-overrides/evidence/implementation/t026.json)
· [T027 evidence](../../specs/012-prescription-safety-governed-overrides/evidence/implementation/t027.json)

## F012 US1 Batch 3 update, 2026-12-10

T028 delivers the bilingual Clinic workspace for unsigned prescribing. The
installed browser passed ten native Auth and authorization cases and verified
one saved revision after all denied attempts. T029 passed 91 Clinic tests and
18 Chromium cases with intercepted responses across Arabic RTL, English LTR,
and four viewport sizes. The evidence index retains twelve screenshot hashes.
The independent US1 engineering checkpoint remains with T030. Independent
specialist assurance stays open under #658. Clinical and production readiness
remain `NOT_APPROVED`.

[Batch 3 PR #687](https://github.com/YousefE1bana/shifaa-project/pull/687)
· [T028 evidence](../../specs/012-prescription-safety-governed-overrides/evidence/implementation/t028.json)
· [T029 evidence](../../specs/012-prescription-safety-governed-overrides/evidence/implementation/t029.json)

## F012 US1 checkpoint update, 2026-12-11

T030 closes the US1 engineering checkpoint on candidate
`e3c50db5d09c909c5b28b3074736738040dc5cd3`. The hosted candidate job passed the
real Clinic native TOTP entry journey 14/14 with resources preserved, alongside
55/55 non-owner forced-RLS assertions, 16/16 checkpoint composition, 21/21
roster, 48/48 fresh and 48/48 upgrade schema, and both source fences. The
inherited 29/29 draft, 10/10 route, and atomicity SQL receipts stay bound to
`13259f2`, where no product, migration, contract, or checkpoint tool differs.
The predecessor implementation by Amira Saad stays preserved in draft PR #688
after the recorded ownership reconciliation on #541. Native screen-reader and
human bilingual acceptance remain separate, independent specialist assurance
stays OPEN under #658, and clinical and production readiness remain
`NOT_APPROVED`.

[T030 receipt](../../specs/012-prescription-safety-governed-overrides/evidence/implementation/t030.json)
· [US1 checkpoint](../../specs/012-prescription-safety-governed-overrides/evidence/implementation/us1-checkpoint.json)
· [Preserved draft PR #688](https://github.com/YousefE1bana/shifaa-project/pull/688)

[F012 task ledger](../../specs/012-prescription-safety-governed-overrides/tasks.md)
· [Current GitHub PRs](https://github.com/YousefE1bana/shifaa-project/pulls)
· [Authority map](SHIFAA-Current-Authority-Map-v1.md)
