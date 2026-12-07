# SHIFAA engineering delivery dashboard

Snapshot of remote `main` at `c9cf83a26fb29c7d20f8a4f45675fd082aa8744c`,
2026-11-28. The owning task ledger and GitHub carry the current acceptance and
integration status.

The [December 7 F012 graduation scope decision](../../specs/012-prescription-safety-governed-overrides/decisions/graduation-demo-scope-2026-12-07.md)
records the January 15 demo and the cancelled live graduation scope, including
downstream dependencies. The snapshot below continues to record the protected
product track and its checkpoint history.

The [F012 graduation scope restoration](../../specs/012-prescription-safety-governed-overrides/decisions/f012-graduation-scope-restoration-2026-12-07.md)
supersedes that delivery-scope disposition: F012 and T010–T013 are restored to
active graduation development scope, PR #618 is integrated, and assurance
statuses are unchanged.

| Area                      | State and next action                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Delivery governance       | Constitution 4.0.0 and the Autonomous Engineering Delivery Policy were ratified and integrated in [PR #609](https://github.com/YousefE1bana/shifaa-project/pull/609).                                                                                                                                                                                                                                                      |
| Features 001–011          | Accepted engineering artifacts and their limits are in the [feature status map](repository-modernization-v1/feature-status-map.json). F003 fixes #643 and #644 are closed after [PR #646](https://github.com/YousefE1bana/shifaa-project/pull/646); the scoped compatibility successor 1.0.0 is active. F003 #642 is open.                                                                                                 |
| F012 foundation baseline  | T008 and T016 artifacts and the accepted T009 migration are integrated. T014 and T018 are accepted at their authoring checkpoints. T019 is accepted at its local implementation checkpoint, with installed verification retained at the owning checkpoints.                                                                                                                                                                |
| F012 T003 and handoff     | The exact-byte, hard-disabled T003 disposition remains in the owning ledger. The separate recipient handoff issue [#507](https://github.com/YousefE1bana/shifaa-project/issues/507) is closed.                                                                                                                                                                                                                             |
| F012 T010 and T011        | T010 exact internal NotAfter equality remains unexecuted. T011 candidate `74dd511612d90d1d6c12c4c842ec0698888eace4` has nine ordinary passes and 43 installed native guard passes. Qualified independent review and three hosted adapter scenarios remain outstanding. [PR #618](https://github.com/YousefE1bana/shifaa-project/pull/618) is draft.                                                                        |
| F012 T012                 | Five coverage rows remain open. The [authoritative matrix](../../specs/012-prescription-safety-governed-overrides/evidence/implementation/t012-writer-coverage.md) records the fourteen historical RED observations in both orderings and assigns each remaining assertion to its owning checkpoint.                                                                                                                       |
| F012 dependent foundation | T013 requires accepted T011 and T012. T015, T017 and T020 follow their ledger prerequisites. T021 gates story mutation.                                                                                                                                                                                                                                                                                                    |
| F012 and later features   | [F012 #493](https://github.com/YousefE1bana/shifaa-project/issues/493) is open. Clinical assessment is `not_fully_checked`. Clinical activation and production release are unauthorized. Spec Kit maintenance [#502](https://github.com/YousefE1bana/shifaa-project/issues/502) is deferred until F012 closes and before F013. Follow the [frozen roadmap](SHIFAA-Remaining-Specs-Roadmap.md) and its approved successors. |

[F012 task ledger](../../specs/012-prescription-safety-governed-overrides/tasks.md)
· [Current GitHub PRs](https://github.com/YousefE1bana/shifaa-project/pulls)
· [Authority map](SHIFAA-Current-Authority-Map-v1.md)
