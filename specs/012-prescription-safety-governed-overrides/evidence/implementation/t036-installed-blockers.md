# F012 T036 installed-case blockers and amendment decision

Investigation record for [Issue #547](https://github.com/YousefE1bana/shifaa-project/issues/547), companion to [t036-wiring.md](t036-wiring.md). This is not acceptance evidence and closes no gate. It records which cases of the authored installed suite the admitted contracts cannot express, the decision taken, and what that decision leaves unproven.

Scope reviewed: `services/api/test/feature-012-normal-review.integration.test.ts` (26 authored cases), the installed review SQL, and the admitted fixture bootstrap in `services/api/test/support/feature-012-reviewer-scenario.ts` and `tools/feature-012-harness-probe.cjs`.

## Decision taken (2026-12-14)

The Product Owner selected the amendment option for the three cases that require authoritative time to advance: each case now asserts the real post-deadline denial instead of an unrepresentable instant. The alternative — a synthetic-only action-clock seam inside the retained admission — was declined for now.

Amended in this branch:

| Case                                | Was                                                   | Now                                                                                            |
| ----------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `requestExpiry`, `assignmentExpiry` | denial "at equality" after `setActionClock(boundary)` | `scenario.expire(boundary)` then denial, where expiry is reached by a real short-lived request |
| native factor freshness             | `setNativeFactorAge(300_000)` then `301_000`          | `scenario.awaitNativeFactorAge(300_000)` accepted, `305_000` denied, by real elapsed time      |

What stays unproven, and must not be reported as proved:

- the exact equality instant of `request.expires_at` and of the assignment lease;
- the exact 300/301 second boundary of the factor window (the amended case proves inside-window acceptance and after-window denial, not the boundary second itself).

## Why the three cases cannot run unchanged

The guards derive time from the server; no admitted operation accepts a clock.

- Decision action time: `action_at := pg_catalog.clock_timestamp()` (`supabase/migrations/20261112001226_f012_review_normal_decision.sql:162`). The reviewer contract states the request body and query cannot choose a timer (`specs/012-prescription-safety-governed-overrides/contract-amendment/reviewer-contract-v0.1.0.md:23`).
- Deadline columns are immutable: the history guard permits `override_requests` updates to change only `state`, `version`, `updated_at`, and assignment updates only `released_at`, `invalidated_at`, `invalidity_reason` (`supabase/migrations/20261112001205_f012_review.sql`, `f012_review_history_guard_v1`). `expires_at` cannot be rewritten.
- The only client time lever is the request `expiresAt`, accepted in `(now, now + 30 minutes]` (`supabase/migrations/20261112001223_f012_review_normal_request.sql:411-412`).
- The assignment lease cannot outlive the request: `assignment_ends := LEAST(claimed_at + interval '5 minutes', review.request_ends, review.designation_ends)` (`supabase/migrations/20261112001225_f012_review_assignment_effects.sql:747`), and the row constraint requires exactly that value (`20261112001205_f012_review.sql:234`). A request with a few seconds of life therefore lets both deadlines pass within seconds.
- Native factor freshness is server clock too: `action_clock := pg_catalog.clock_timestamp()` and `AND (p_totp_at > action_seconds OR p_totp_at < action_seconds - 300)` denies (`supabase/migrations/20261112001201_f012_native_guard.sql:151-156`). `p_totp_at` comes from the verified token (`totpAt: latestQualifyingFactorAt(claims.amr)` at `services/api/src/modules/feature-012/native-authority.ts:49`), and the test application builds its own issuer with no injection point (`services/api/src/app.ts:167-177`), so the binder can only wait.

## Second blocker — "second account of the same person" is still open

The case "denies the requester acting through a second account" asserts that the requesting prescriber cannot act through `prescriberSecondAccount`.

- Person resolution is a direct user mapping: `platform.resolve_person_id(p_user_id)` returns `SELECT id FROM identity.people WHERE user_id = p_user_id` (`supabase/migrations/20260811000100_identity_onboarding_baseline.sql:276`). One auth user maps to one person row.
- The admitted fixture creates four independent GoTrue signups with four distinct person identifiers (`tools/feature-012-harness-probe.cjs`, `fixtures(clinical)` loop, `clinical ? 4 : 2`). None is a second account bound to an existing person.

A binder that uses the fourth fixture user for that actor would get a **different person**, so the expected `403` would be caused by "no roster designation for that person" rather than by same-person independence — a false positive. This case needs either an admitted fixture that binds a second auth account to the same synthetic person, or a rewrite with an authorized distinct-person reviewer plus a separate genuine same-person test once the identity model supports it. No amendment has been decided here, so the case stays authored as written and cannot pass for the right reason yet.

## Cases that are implementable

- `invalidateEvidence()` can advance each producer generation through `retainSourceWriter(...).lockGeneration/advance` (`services/api/src/adapters/postgres/feature-012-source-fence.ts`), the contracted API-role path.
- `revokeHolder()` can use the offline roster provisioner exactly as the T034/T035 fixture does (`tools/provision-feature-012-roster.mjs` with a `revoke` manifest), producing a new roster revision that `f012_current_roster_for_actor_v1` recognises as revoked.
- Reviewer facility binding uses a single active `identity.facility_memberships` row; the membership licence guard (`identity.facility_membership_license_guard`) requires a verified professional licence for non-`owner` roles, so the binder uses the `owner` role. Only the prescriber has a membership in the sealed F011 fixture, so the reviewers get exactly one each.
- One shared fixture facility is sufficient. Discovery is the only case that asserts cardinality (`data` has length 1, case "returns only discovery metadata before current own claim…"), and it runs after cases that either create no override request or leave a decided one, because `clinical.f012_discover_review_cases_v1` lists only `request.state = 'live'` with `lane.decision_state = 'pending'` for the `eligible` scope (`supabase/migrations/20261112001227_f012_review_discovery.sql:454-456`). Every other case addresses its own case by explicit `overrideId`.
- The decision `signatureDigest` is not exposed by the detail readback (`packages/contracts/src/feature-012.ts`, `Feature012DetailResultSchema`), so the binder must compute `relianceDigest(...)` from independent SQL readback of the assignment, designation and payload digest — the readback the authored helper already requires.

## Status

- T036 remains open in `tasks.md`.
- No installed case has been executed; no result is claimed.
- The three time-dependent cases are amended per the decision above; the second-account case is unchanged and still blocked.
- The route wiring is complete and verified at the type and unit level only ([t036-wiring.md](t036-wiring.md)).
- The binder itself is not written; `expire` and `awaitNativeFactorAge` are now specified rather than left to an unspecified clock seam.
