# F012 US2 T031–T033 review correction evidence

This record supersedes the execution counts for this candidate. The [T031](t031.json), [T032](t032.json), and [T033](t033.json) receipts retain their original revisions, results, and hashes. The [contract basis](us2-contract-basis.json) locates the approved F012 specification, P1, data model, OpenAPI, and task scope.

- PR #697 source `0601139f0a739080488679c5e898d41e9fed0f55` and remote `main` base `9e56454925b20a595d75aac64d32074e84865dbc`. Git source tree `15825c275e6b1b99146a500f127f2b4988c1045a`.
- The correction responds to [the independent review](https://github.com/YousefE1bana/shifaa-project/pull/697#pullrequestreview-6313084343) on `bd9740e1e9a0ed340245a9dcee33f2abefaec490`. The source SHA identifies the executable inputs for this record. The PR carries the checks and artifact references for the later evidence-only head.
- Implementation scope is T031–T033, linked to #542–#544. Independent acceptance and protected integration remain pending. T034 owns case-bound authorization, T035 owns atomic services, and T036 owns route installation and execution.

## Review corrections

1. `assignmentLeaseCeiling` calculates the immutable SQL lease from the earliest of server claim time plus five minutes, request expiry, and designation expiry. `assignmentEffectiveDeadline` also honors any earlier current invalidation established by the server. At equality, the previous holder loses decision, own-release, and approval reliance. Takeover still requires a current eligible independent contender, known invalidity, a live pending lane, and matching revisions. The migration, its grants, and the SQL proof fixture retain their reviewed contents. Explicit bounded request expiry and native TOTP freshness remain independent conditions. [Approved P1](../../readiness/architecture-contract-finalization-2026-10-23.md) · [Data model](../../data-model.md)
2. Four additional installed assertions cover own release with detail denial and lawful reclaim, different-reviewer refusal, revoked-holder refusal, and release from a still-current rejected lane. The readback checks the persisted release timestamp, request and assignment version increments, unchanged lease and immutable decision/signature history, and the audit/outbox/receipt effects. Vitest collected 26 installed cases and skipped all 26. T036 owns their execution through the installed routes.
3. The file hashes and execution receipts below are bound to the corrected source.

## Source SHA-256

| Repository file                                                   | SHA-256                                                            |
| ----------------------------------------------------------------- | ------------------------------------------------------------------ |
| `packages/core/src/feature-012/index.ts`                          | `da7e6dd6284594fc309d2a9aeb02216f261bb500e055e8a6421dd8b60a035c54` |
| `packages/core/src/feature-012/review-policy.ts`                  | `7f67a5ba811b56c4babb5804f68014251c221a21c4248ab44b3ee30ef0da1f8d` |
| `packages/core/src/feature-012/review-policy.test.ts`             | `0aa17519476301b4d46a345dc55886e1c8be05d404c28f71b01d7c9ea31158e5` |
| `services/api/test/feature-012-normal-review.integration.test.ts` | `04c15c273b5d32f7300ef185fde2f6112bc9a0db8d590fe1f9d0a17e0a51e381` |
| `supabase/migrations/20261112001205_f012_review.sql`              | `1e9150a35a47f449a60f3ecdde334d18ebde3c1ec6ff94414aac0b4c8ff1bd50` |
| `infra/db/tests/feature-012-review-schema.sql`                    | `2b6009720dda07320a6632a5edbcb7df10eaf3e7cd6f36225ae7834b8248426a` |
| `tools/verify-feature-012-harness.mjs`                            | `7c5129d8e9a8d5b4bd400801253902c1704b97ab954446d564152eef4503bafa` |
| `tools/verify-feature-012-migration-chain.mjs`                    | `68e480fad9d5a9e2e5e9ce168e991d326fef644a0210471119f774b37cb1f5b7` |
| `.github/workflows/f012-migration-chain-candidate.yml`            | `5e8e992e583adb69fca2b6e4bd68b8004356861eee8fb9d9b1e797ec0295f917` |

## Local verification

Executed on 2026-12-12 using Node 24.22.1 on the source SHA above. The raw receipts below are in the ignored `artifacts/feature-012/us2-review/` directory in the owner worktree.

| Command or check                                                                                                          | Actual result                                                                                                                    | Receipt and SHA-256                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `vitest run --reporter=json` on the review policy, US1 prescribing policy, digests, and the installed normal review suite | Exit 0. 55 review policy, 25 US1 policy, and 8 digest tests passed. 26 installed cases skipped, 0 installed cases executed.      | `correction-0601139-vitest.json` · `0042f9929fff07ed87797f490db3f2c89cef25354c1fb60d5a2476d9b09e7e75`                |
| `tsc --noEmit -p packages/core/tsconfig.json` and separate direct `tsc --noEmit -p services/api/tsconfig.json`            | Core exit 0. API exit 1 with unresolved workspace dependencies in the local worktree. Hosted CI covers the workspace type check. | `correction-0601139-tsc.log` · `f36996764810973698317167ea9cdbdb1903a31f808490cee00ef1d98c258498`                    |
| `node --test tools/verify-feature-012-migration-chain.test.mjs`                                                           | Exit 0, 10 verifier tests passed.                                                                                                | `correction-0601139-verifier.log` · `a1e0b3866438b19f44e534b809a810fa29f7341292a8a1eb586ae6dfe95ac055`               |
| `node tools/verify-feature-012-harness.mjs --review-schema`                                                               | Exit 0, 52 migrations, 53/53 SQL cases.                                                                                          | `correction-0601139-review-schema.json` · `f6e1b499cf9b6d01788fb27b524a033a7e851c6884fb014739af7d01024f6491`         |
| `node tools/verify-feature-012-harness.mjs --review-schema-upgrade`                                                       | Exit 0, 52 migrations, 53/53 SQL cases.                                                                                          | `correction-0601139-review-schema-upgrade.json` · `8165960e6f8b1fb67d2612fb229935dcbbaeae2f998a6fdebda514b1994f743f` |
| `node tools/verify-feature-012-harness.mjs --source-fence`                                                                | Exit 0, PASS.                                                                                                                    | `correction-0601139-source-fence.json` · `46beb5187c9cf269c54cd3012614584857b35c3c20cb0240c15c261bbadd6d9e`          |
| `node tools/verify-feature-012-harness.mjs --source-fence-upgrade`                                                        | Exit 0, PASS.                                                                                                                    | `correction-0601139-source-fence-upgrade.json` · `5d7fe438401331e1dff4bbb20e3db4e18213affc8a4404d0f8f8bca38f2cd6ee`  |

Both review-schema proofs ran against disposable databases. Each independently proved one committed holder, two distinct PostgreSQL backends, contender lock timeout, and zero stale retry writes. All four database runs reported retained-resource preservation. The race exercises database structure. Installed API concurrency remains deferred.

The historic T031 failure receipt was checked against its recorded hash and test-authoring commit `97a076d3ef1facabd99480b5903c6adeab4fb5ca`. The log shows the policy import was missing at that commit. The earlier local aggregate offline launcher exited 2 during an evidence update and remains inconclusive.

## Hosted verification

- All six mandatory checks and metadata passed on the source revision. The quality job recorded 16 executed workspace type checks, 55 review-policy tests, 25 US1 policy tests, 8 digest tests, and all 26 installed cases skipped. [SHIFAA CI](https://github.com/YousefE1bana/shifaa-project/actions/runs/48982793515) · [Metadata](https://github.com/YousefE1bana/shifaa-project/actions/runs/48982793518)
- The migration candidate workflow checked out the exact source. The downloaded ZIP matched the published SHA-256 `6ce51003f839ab8ea9ce6b220b42a99e53ba5e6ebace8a66b786c86581e3f1f8`. The fresh and upgrade review summaries each recorded 52 migrations, 53/53 SQL assertions, source and fixture hashes, one committed holder, and zero stale retry writes. Their SHA-256 hashes were `0f42f52c0256cbb134a6d8b287a4db518793bb14146032cf323f0747ffe4ee64` and `98c56d3764ba97cbec441cd524a250e4fae5d1e19b5471f5d51b34dfc7c936c3`. Fresh and upgrade source fences and T023 schema regression passed, with 48/48 T023 SQL cases per path. The roster, native authority guard, foundation RLS, and foundation checkpoint also passed. The Clinic native browser rerun was outside this workflow's impact predicate. [Candidate run](https://github.com/YousefE1bana/shifaa-project/actions/runs/48982793410) · [Artifact 16619994270](https://github.com/YousefE1bana/shifaa-project/actions/runs/48982793410/artifacts/16619994270)
- The hosted ordinary offline job recorded exit 0 and all nine ordinary checks passed. Its checkout was the GitHub test merge `24b866eb08a46292b455d09e3ba3a596d4d6fac8`, with the exact base and source as parents and a tree identical to the source tree above. Database, native and other nonordinary proof remains in the candidate and CI jobs. [Offline job](https://github.com/YousefE1bana/shifaa-project/actions/runs/48982793417/job/150659356306)

## Acceptance

Issue #658 is OPEN. Clinical assessment is `not_fully_checked`. Clinical and production readiness are `NOT_APPROVED`.
