# F012 T042 Clinic safety controls acceptance

T042 met the Clinic engineering criteria for the admitted synthetic scope.
The [implementation record](t042.json) binds the focused verification to
`5a804519a36bf2b9dfcede775f2bdee42165d128`.
[Issue #553](https://github.com/YousefE1bana/shifaa-project/issues/553)

- The four installed modes passed 98 observations. They exercised item-bound
  prescriber reads, both warning variants, review status and corrected request
  lineage, guarded signing, and original-key replay with native authorization
  and PostgreSQL. Retained resource inventories matched.
- The hosted browser ran both warning variants, normal review and linked
  recovery, and separate signing confirmation. The positive browser cases used
  synthetic API responses. The hosted native browser also verified that
  incomplete evidence blocks signing in Arabic and English.
- The safety display shows the implicated item, captured source revision and
  signing restriction. It explicitly marks clinical conflict and consequence
  unavailable when the admitted evidence has no such details. Clinical
  assessment stays `not_fully_checked`. Clinical and production readiness remain
  `NOT_APPROVED`. Integrated Clinic and Pharmacy acceptance remains in T043
  and T044. [Open specialist assurance #658](https://github.com/YousefE1bana/shifaa-project/issues/658)

## Protected integration

- [PR #720](https://github.com/YousefE1bana/shifaa-project/pull/720) published
  `6e227ce7eb2dd836daa882a16a5a64e774de87ad`. The refreshed head added
  verification evidence and incorporated the Deep Worker profile update from
  the base. All 14 checks passed, including the six required contexts, fresh
  metadata, the hosted candidate proof and ordinary offline verification.
  No review threads were unresolved.
  [Metadata](https://github.com/YousefE1bana/shifaa-project/actions/runs/49627318860/job/152838578726) ·
  [Candidate proof](https://github.com/YousefE1bana/shifaa-project/actions/runs/49627318858/job/152838578480) ·
  [Offline verification](https://github.com/YousefE1bana/shifaa-project/actions/runs/49627318963/job/152838579910)
- Remote `main` advanced to squash `b1098d2cb204346eaa468f84d78dd07ea60cedbb`.
  Its sole parent was `1778b1c7bb09cf07e7be8fa1047b263ab840a3f5`, and its tree
  `9e120269d446c16a1b6e3a008d025023fd47c841` matched the published head.

## Primary checkout reconciliation

The helper returned `SYNCED`. The primary checkout was clean before and after
the fast-forward from `1778b1c7bb09cf07e7be8fa1047b263ab840a3f5` to
`b1098d2cb204346eaa468f84d78dd07ea60cedbb`. The branch was `main` with upstream
`refs/remotes/origin/main` before and after. Final HEAD and both local and
verified remote `main` matched. The helper checked the ignored inventory and
hashed file leaves. The private receipt SHA-256 is
`163036a09daa53d8328aab4fc4811b846723dce3843a5a6add95e0afb68adfc6`.
