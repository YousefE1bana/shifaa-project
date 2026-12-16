# F012 T039 guarded signing acceptance

T039 met its signing service and persistence criteria. The [implementation record](t039.json)
binds the verification to source `74632885745a412e241d71c35b24b3512069e713`.
[Issue #550](https://github.com/YousefE1bana/shifaa-project/issues/550)

- API typecheck, 59 focused tests and 17 verifier tests passed. Fresh and upgrade
  installations each passed 48 prescribing-schema and 24 signing-schema assertions.
- All 21 installed signing observations passed. The admitted synthetic warning and
  normal-review paths committed under current authority. Reviewer revocation and
  non-owner access were denied. One of two competing successors committed.
- Projection-control and receipt faults rolled back the signing bundle. An
  authorized original-key replay returned identical protected bytes. A changed
  request conflicted, and later authority loss denied disclosure.

## Protected integration

- [PR #714](https://github.com/YousefE1bana/shifaa-project/pull/714) published
  `60a793b096561805e68cb54b18910617aa0083dc`. The sole change from the tested
  source was the implementation record. All 14 checks passed on the published
  head, including the six required contexts, candidate proof and ordinary
  offline verification. The PR had zero unresolved review threads.
  [Required CI](https://github.com/YousefE1bana/shifaa-project/actions/runs/49536875326) ·
  [Candidate proof](https://github.com/YousefE1bana/shifaa-project/actions/runs/49536875201/job/152515380237) ·
  [Offline verification](https://github.com/YousefE1bana/shifaa-project/actions/runs/49536875339/job/152515381629)
- The opening metadata event failed the type-label requirement. A fresh event
  with the correct labels passed on the same commit.
  [Initial result](https://github.com/YousefE1bana/shifaa-project/actions/runs/49536875283/job/152515380550) ·
  [Passing result](https://github.com/YousefE1bana/shifaa-project/actions/runs/49537168186/job/152516405029)
- The verified remote `main` squash was `bc4aaeaf6d01d506cfeafa25eaa6e62051288195`.
  Its sole parent was `76599033d7b45942309bf66bf2a148be58bf8f63` and its tree
  `21c4d72e8e95ba65d90461140beaa8ff60658ed4` matched the published head.

## Primary checkout reconciliation

The reconciliation helper returned `SYNCED` for the canonical primary checkout.
The checkout was clean before and after the fast-forward from
`76599033d7b45942309bf66bf2a148be58bf8f63` to
`bc4aaeaf6d01d506cfeafa25eaa6e62051288195`. The branch was `main` and the upstream
was `refs/remotes/origin/main` both times. Final HEAD, `origin/main` and verified
remote `main` matched. The helper checked ignored inventory and hashed file
leaves. The private reconciliation receipt SHA-256 is
`88fcbc6fddcc796fcb3d959f13cf408fca7a8803cf25b3a9ae4068f84e77706a`.

T040 owns route integration. The T037 installed route cases and T044 integrated
acceptance remain open. The default source-facts producer fails closed without
admitted proof. Sign-time patient release remains gated to T058. Clinical
assessment remains `not_fully_checked`. Clinical and production readiness
remain `NOT_APPROVED`.
[Open specialist assurance #658](https://github.com/YousefE1bana/shifaa-project/issues/658)
