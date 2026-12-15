# F012 T040 prescription lifecycle acceptance

T040 met its installed route and persistence criteria. The [implementation record](t040.json)
binds verification to source `7c341f4fe9f2924040a6f0e2b3662627d5dcf68d`.
[Issue #551](https://github.com/YousefE1bana/shifaa-project/issues/551)

- Ten installed route observations and one independent sign/cancel race passed.
  Cancellation preserved signed and review history, terminalized the live normal
  request, and rolled back when receipt completion failed. Original-key retry
  recovered the result, and loss of native authority denied replay.
- Care reads independently checked both lineage targets. The patient-subject
  read without release and direct non-owner cancellation evidence read were
  denied.
- The fresh and upgrade paths each installed 32 additive migrations and passed
  48 prescribing, 24 signing and six lifecycle schema assertions. The admitted
  runner verified retained resource inventories.

## Protected integration

- [PR #716](https://github.com/YousefE1bana/shifaa-project/pull/716) published
  `133e76e9b82286e4cb0ad4563031b9ee78d0acca`. Only the implementation record
  changed after runtime verification. All 14 checks passed on the published
  head, including six required contexts, fresh metadata, the hosted candidate
  proof and ordinary offline verification. No review threads were unresolved.
  [Required CI](https://github.com/YousefE1bana/shifaa-project/actions/runs/49586478157) ·
  [Fresh metadata](https://github.com/YousefE1bana/shifaa-project/actions/runs/49586584297/job/152692114725) ·
  [Candidate proof](https://github.com/YousefE1bana/shifaa-project/actions/runs/49586478187/job/152691729081) ·
  [Offline verification](https://github.com/YousefE1bana/shifaa-project/actions/runs/49586477822/job/152691733199)
- Remote `main` advanced to squash `69a7b56b9b31234e17edfbd21f1fa6b4bb46d0d7`.
  Its sole parent was `ffbebd64ba0fa97da501181371f4096e73eb9a41` and its tree
  `0d5eb8502e748a3402e4fa2b8bb6f1fd65a5cf13` matched the published head.

## Primary checkout reconciliation

The helper returned `SYNCED` for the canonical primary checkout. The checkout
was clean before and after the fast-forward from
`ffbebd64ba0fa97da501181371f4096e73eb9a41` to
`69a7b56b9b31234e17edfbd21f1fa6b4bb46d0d7`. The branch was `main` and its upstream
was `refs/remotes/origin/main` both times. Final HEAD, `origin/main` and verified
remote `main` matched. The helper checked the ignored inventory and hashed file
leaves. The private reconciliation receipt SHA-256 is
`89444671fc61e4eab78356a5bb3491c0c55194ef5823429dea8f6d5674b71e6b`.

Positive signing used the admitted synthetic fixture. T044 integrated acceptance
is still pending, and the original T037 loopback suite's medications assertion
requires the T059 route. Live emergency cancellation requiring an unavailable
obligation transition remains gated to T046/T048. Clinical assessment remains
`not_fully_checked`. Clinical and production readiness remain `NOT_APPROVED`.
[Open specialist assurance #658](https://github.com/YousefE1bana/shifaa-project/issues/658)
