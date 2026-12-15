# F012 T038 signing-schema acceptance

T038 met its database acceptance criteria. The [source-bound record](t038.json)
binds the migration and tests to source `a145a9f5c91dc65859e903c979f5078936f3cf1b`.
[Issue #549](https://github.com/YousefE1bana/shifaa-project/issues/549)

- Fresh and upgrade installations each passed 24 signing-schema, 48
  prescribing-schema, 53 review-schema and 23 reviewer-boundary assertions.
  The installed suite passed 26 review-route cases, four route-authority
  checks and 29 prescribing draft cases. The admitted disposable runner
  verified that retained resource inventories matched.
- The signing proof covers immutable signature history, a unique successor,
  one prescribed statement per signed item, a version-one projection control,
  fail-closed direct access and atomic generation rollback. The ordered
  migration is `20261112001231_f012_signing.sql` after the integrated 01230
  migration.

## Protected integration

- [PR #712](https://github.com/YousefE1bana/shifaa-project/pull/712) published
  `f2ffd69c4e613da854ddba150ddc070926daa416`. The sole change from the tested
  source was the evidence record. The exact head passed all 14 checks,
  including the six required contexts, candidate proof and ordinary offline
  verification. The PR had zero unresolved review threads.
  [Required CI](https://github.com/YousefE1bana/shifaa-project/actions/runs/49526728963) ·
  [Candidate proof](https://github.com/YousefE1bana/shifaa-project/actions/runs/49526729109/job/152480108558) ·
  [Offline verification](https://github.com/YousefE1bana/shifaa-project/actions/runs/49526729039/job/152480108944)
- The opening metadata event failed the type-label requirement. A fresh event
  with the PR labels applied passed on the same commit.
  [Initial result](https://github.com/YousefE1bana/shifaa-project/actions/runs/49526728941/job/152480108496) ·
  [Passing result](https://github.com/YousefE1bana/shifaa-project/actions/runs/49527064105/job/152481279879)
- Remote `main` advanced to squash `fdbb0ee3e2a14caabfeb70597629b74c0efb35c1`.
  Its sole parent was `53f12ec2980033fe68d1d73c892c9a78f060de56` and its tree
  `d6228ef80aee300a9183b02b3bbd4f114ebc606b` matched the published head.

## Primary checkout reconciliation

The helper returned `SYNCED` for `D:/ECU/Gradution-Project`. The checkout was
clean before and after the fast-forward from
`53f12ec2980033fe68d1d73c892c9a78f060de56` to
`fdbb0ee3e2a14caabfeb70597629b74c0efb35c1`. The branch was `main` and its
upstream was `refs/remotes/origin/main` both times. Final HEAD, `origin/main`
and verified remote `main` matched. The helper verified its ignored inventory
and hashed file leaves. The private reconciliation receipt SHA-256 is
`3f93c52bc6b6338d31de0d74107f9349ca953e1377abac325363a1d9799f71a8`.

T039 and T040 own the guarded product operations needed to execute the T037
signing and cancellation cases. T055 owns projection release and withdrawal.
The clinical assessment remains `not_fully_checked`. Clinical and production
readiness remain `NOT_APPROVED`.
[Open specialist assurance #658](https://github.com/YousefE1bana/shifaa-project/issues/658)
