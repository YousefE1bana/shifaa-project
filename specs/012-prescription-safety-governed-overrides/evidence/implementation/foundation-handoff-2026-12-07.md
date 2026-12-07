# F012 foundation handoff — 2026-12-07

Clean starting point for the next team member. Verified remote `main` at
handoff preparation: `d45be04ba3cd623b6cff0fa63d99934e2fdc11ad` (this record
itself lands by a follow-up docs PR; start from current `origin/main`).

## Completed foundation cycle

| Task                              | Issue       | Integration                                    | Verification (reused, retained)                                             |
| --------------------------------- | ----------- | ---------------------------------------------- | --------------------------------------------------------------------------- |
| T010 NAC-1 tests + exact equality | #521 CLOSED | PR #616/#666 lineage; equality run `564b6ee3…` | `PASS_T010_NATIVE_NOTAFTER_EQUALITY`, receipt SHA-256 `013E0582…`           |
| T011 native authority retention   | #522 CLOSED | PR #618 at `2b07cf35…`                         | 14/14 CI incl. hosted adapters                                              |
| T012 writer accounting            | #523 CLOSED | Ledger PR #674 at `7cafc77…`                   | Current-revision observations in [writer coverage](t012-writer-coverage.md) |
| F003 workforce correction         | #642 CLOSED | PR #673 at `72ff98b…`                          | Live drain PASS run `544e4424…`, receipt `16154EB4…`                        |
| T013 writer participation         | #524 CLOSED | PR #675 at `d45be04b…`                         | 11/11 focused both-order modes + adapter modes PASS; chain PASS             |

Acceptance dimensions (all five): implementation integrated; **academic
acceptance ACCEPTED** on documented Codex technical review (ADAS 1.1.0, PR #668);
**protected acceptance ACCEPTED by Product Owner decision** (2026-12-07,
transcribed on the PRs); **qualified independent specialist review NOT
performed** — deferred under [#658](https://github.com/YousefE1bana/shifaa-project/issues/658),
not claimed as completed. Clinical/production readiness remains
**NOT_APPROVED**; assessment remains `not_fully_checked`. Parent #493 stays open.

## Next eligible task (not started, not assigned)

**T015** — [issue #526](https://github.com/YousefE1bana/shifaa-project/issues/526):
restricted offline deployment roster import/revocation and immutable trusted
revision binding. Prerequisites: T013 (integrated) + T014 (authoring complete,
checked in [tasks.md](../../tasks.md)). Deliverables from the ledger:
`supabase/migrations/20261112001203_f012_roster.sql`,
`tools/provision-feature-012-roster.mjs`,
`services/api/src/adapters/postgres/feature-012-roster.ts`; acceptance evidence
at `evidence/implementation/t015.json`. Existing authoring tests to build on:
`packages/test-kit/src/feature-012-roster.test.ts`,
`infra/db/tests/feature-012-roster.sql`. No online administration operation may
be added. Start with the established team-start workflow
([TEAM-ONBOARDING-DRAFT.md](../../../../docs/TEAM-ONBOARDING-DRAFT.md)) on a
feature branch from current `origin/main`; do not reuse the retained private
T013 worktrees as a base.

## Verification commands

- Ordinary: `pnpm verify` (disposable offline container — see
  [safe verification](../../../../docs/testing/SHIFAA-Safe-Verification.md)).
- Migration chain: `node tools/verify-feature-012-migration-chain.mjs <predecessor-worktree>`
  and `node --test tools/verify-feature-012-migration-chain.test.mjs`.
- Installed harness modes: `node tools/verify-feature-012-harness.mjs --participating-<writer>`
  (focused both-order), `--predecessor-native-recovery-api`,
  `--f003-workforce-correction-candidate`. Use Node 24.22.1 (`.node-version`).

## Known limitations and retained evidence

- Independent specialist review outstanding (#658) for T010–T013/#642 protected dimensions.
- Retry-matrix execution belongs to T017/T021; restore/readback to T084; scheduler/external triggers remain excluded capabilities.
- Raw receipts with synthetic session material stay in workstation custody under
  `%LOCALAPPDATA%/SHIFAA-Recovery/2026-12-07` (t010 equality, t013 modes, f003 drain);
  this record and the linked issues/PRs carry their hashes and scoped results only.
- Private candidate branches/worktrees are retained untouched; no secrets were published.
