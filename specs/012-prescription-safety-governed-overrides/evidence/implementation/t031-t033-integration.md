# F012 US2 T031–T033 engineering acceptance

Recorded 2026-12-12 by the implementing session for Issues #542–#544 after the delegated independent re-review and protected integration.

- Accepted candidate `16e796c2ed86b0a6293e9a6c530185ebc1d3bb5c` against base `9e56454925b20a595d75aac64d32074e84865dbc`. Yousef's attributable delegated review approved that revision and resolved all three findings. All six mandatory contexts, fresh metadata, hosted ordinary offline verification, and the F012 candidate workflow passed. There were zero review threads. Ruleset 20676724 enforced squash, strict checks, and thread resolution. [Approval](https://github.com/YousefE1bana/shifaa-project/pull/697#pullrequestreview-6313324730) · [CI](https://github.com/YousefE1bana/shifaa-project/actions/runs/48983496594) · [Metadata](https://github.com/YousefE1bana/shifaa-project/actions/runs/48984126489)
- The squash on remote `main` is `2849376bac809ce76277c1ade5bb469d7d3be9fb`. Its only parent is the reviewed base and its tree `635bdcf08dc75d22d292e0d628406c24ae7d9cf0` matches the approved head. The mandatory primary reconciliation returned `SYNCED`. The clean primary `main` advanced from the reviewed base and matched `origin/main` at the verified squash. The helper's ignored-state inventory and preservation comparison passed. [Merged PR](https://github.com/YousefE1bana/shifaa-project/pull/697)

## Accepted task evidence

| Task | Accepted engineering result                                                                                                                                                                                                                                                                                                 |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T031 | Policy and contracted route test authoring. The historical initial missing-module failure was captured before implementation. The approved head ran 55 review-policy cases. The 26 installed route cases were collected and skipped. Execution is still a T036 obligation. [Historical receipt](t031.json)                  |
| T032 | Five forced-RLS relations and immutable structural guards. Fresh and upgrade applied 52 migrations and passed 53 SQL assertions each. Both two-backend races recorded one committed holder and zero stale retry writes. Both source fences passed. [Historical receipt](t032.json)                                          |
| T033 | Pure policy with explicit bounded immutable request expiry, a separate persisted lease ceiling and effective authority cutoff, and underlying-person independence. Twenty-five US1 regressions and eight digest tests passed. Hosted workspace TypeScript and local Core TypeScript passed. [Historical receipt](t033.json) |

The [correction evidence](us2-review-corrections.md) preserves the source receipts and exact hashes. The approved-head hosted ZIP `16620946011` was downloaded and matched the published digest below. The fresh and upgrade SQL summaries bind the approved head, migration and fixture hashes. Hosted ordinary offline passed nine checks against the tree-equivalent GitHub test merge. The earlier local launcher exit 2 remains inconclusive. The direct local API typecheck reported unresolved workspace dependencies. [Hosted artifact](https://github.com/YousefE1bana/shifaa-project/actions/runs/48983496593/artifacts/16620946011) · [Offline verification](https://github.com/YousefE1bana/shifaa-project/actions/runs/48983496621)

## Evidence custody

The PR worktree and branch are retained. The receipts below were read and hashed in the original ignored `artifacts/feature-012/us2-review/` directory of the existing `issue-542-f012-us2-review/Gradution-Project` worktree on 2026-12-12. The ZIP was also opened and the run metadata and proofs compared with the approved head. The local source receipts and their individual hashes remain indexed in the correction record. Historical files and development tools remain in original custody.

| Retained file                              |   Bytes | SHA-256                                                            |
| ------------------------------------------ | ------: | ------------------------------------------------------------------ |
| `primary-main-after-pr697.json`            |   2,276 | `428392b521c2d4e04f44b27db625bcad473ce80253c469e05cd843466f3573bb` |
| `hosted-16e796c-candidate-16620946011.zip` |  11,952 | `a5d0e051d9b5c50391a5343781fd2ead9460953bb76e4bd56f09ba237f35cbef` |
| `hosted-16e796c-offline.log`               | 362,207 | `c78f7396c1a66a707ce19eae734972fcfc65a523f1c792fc71eb484b358cc7cc` |
| `hosted-16e796c-quality.log`               | 407,886 | `19313d2d9df0d8c6dff4bffd00c990a71a02a216805e1b3abcea5810cf3857e1` |

Engineering acceptance applies to T031–T033. T034, T035 and T036 retain separate acceptance. #658 remains OPEN. Clinical assessment is `not_fully_checked`. Clinical and production readiness are `NOT_APPROVED`.
