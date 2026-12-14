# F012 T036 review route wiring checkpoint

Interim engineering record for [Issue #547](https://github.com/YousefE1bana/shifaa-project/issues/547) on `codex/issue-547-f012-t036`, based on `d604a1b` over remote `main` `5c7a219`. This record covers the production wiring of the five approved review operations. It is **not** T036 acceptance: the 26 authored installed cases remain unexecuted, so T036 stays open in [tasks.md](../../tasks.md).

## What is wired

- `services/api/src/modules/feature-012/review-runtime.ts` composes the real `createPostgresReviewService` with the guarded coordinator, continuity authority and `AP` payload protection, then resolves the server-verified native context for each operation:
  - claims must exist and carry `aal2`;
  - the prescriber branches (`acknowledgeWarning`, `requestContraindicatedOverride`) resolve the persisted issue care scope with `resolveReviewIssueScope` inside a retained-admission routing transaction, exactly as the prescribing runtime does;
  - the reviewer branches (`getOverrideReviewCases` discover/detail, `transitionOverrideReviewAssignment`, `decideOverride`) bind the caller's **single active** `identity.facility_memberships` facility;
  - the context is issued only through `verifyNativeAuthorityContext(..., 'workforce_sensitive')`, and `caseId` is the exact resource for mutations and detail discovery, `null` for discovery.
- `services/api/src/app.ts` registers `registerFeature012ReviewRoutes` next to the prescribing routes, inside the existing `config.f012Us1Synthetic` admission gate, only when the postgres/Supabase/continuity runtime is available.

## Reviewer facility binding decision

The contractual reviewers do not define a client-supplied facility or a facility selector, and `docs/architecture/SHIFAA-F012-Synthetic-Engineering-Boundary.md:77` requires an explicit reviewer/originating-facility relationship and default deny until one exists. The approved decision for this wiring is the actor's active `identity.facility_memberships` facility:

- exactly one active membership is required; zero or multiple active memberships fail closed with `403`;
- no new SQL resolver, selector, endpoint, role or grant is introduced;
- the isolated roster (`clinical.f012_reviewer_designations`) remains the only review authority, and S4 independently denies a designation that does not match the bound facility, lane or independence requirements.

This decision is a synthetic-engineering binding, not a clinical or production authorization.

## Verification actually executed

Local, non-containerized run on the authoring machine:

| Check              | Command                                                   | Result                                                   |
| ------------------ | --------------------------------------------------------- | -------------------------------------------------------- |
| API typecheck      | `tsc -p services/api/tsconfig.json --noEmit`              | PASS, no diagnostics                                     |
| API unit suites    | `vitest run src`                                          | 35 files passed, 1 skipped; 575 tests passed, 46 skipped |
| Review route suite | `vitest run src/routes/feature-012-review.routes.test.ts` | 8/8 PASS                                                 |

The 46 skipped tests are the pre-existing deferred installed suites, including the 26 T036 cases in `services/api/test/feature-012-normal-review.integration.test.ts`.

## Not executed

- The 26 authored installed review cases were **not run**. The file still declares `describe.skip` with a `bindAdmittedReviewScenario()` that throws, because no fixture-backed binder exists yet.
- No disposable PostgreSQL/Auth harness run and no hosted `f012-migration-chain-candidate` run occurred for this head; Docker is unavailable on the authoring machine.
- No CI result, review approval, merge, acceptance or clinical/production claim is made here.

## Remaining T036 work

1. Implement `services/api/test/support/feature-012-review-scenario.ts` binding all 26 cases to the admitted fixtures, roster designations, membership rows and independent SQL readback.
2. Gate the spec on an installed-harness environment flag instead of `describe.skip`.
3. Add the harness mode and workflow path/diff entries, then run the installed proof on hosted CI.
4. Record the installed evidence in `t036.json` and only then tick T036.
