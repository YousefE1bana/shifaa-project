# F012 T036 installed-case blockers

Investigation record for [Issue #547](https://github.com/YousefE1bana/shifaa-project/issues/547), companion to [t036-wiring.md](t036-wiring.md). This is not acceptance evidence and closes no gate. It records two cases in the authored suite that the current admitted contracts and fixtures cannot express, so that the owning authority can take the smallest decision instead of the implementation silently bending the tests.

Scope reviewed: `services/api/test/feature-012-normal-review.integration.test.ts` (26 authored cases), the installed review SQL, and the admitted fixture bootstrap in `services/api/test/support/feature-012-reviewer-scenario.ts` and `tools/feature-012-harness-probe.cjs`.

## Blocker 1 — exact deadline equality is not representable

The suite asserts two denials "at equality" (`it.each(['requestExpiry','assignmentExpiry'])`, test lines 280–287) after `setActionClock(boundary)`. That helper has no honest implementation against the installed stack:

- The decision action time is server clock: `action_at := pg_catalog.clock_timestamp()` at `supabase/migrations/20261112001226_f012_review_normal_decision.sql:162`. No operation accepts an action timestamp; the request body/query cannot choose a timer (`specs/012-prescription-safety-governed-overrides/contract-amendment/reviewer-contract-v0.1.0.md:23`).
- The deadline columns cannot be rewritten to hit equality. `clinical.f012_review_history_guard_v1()` (`supabase/migrations/20261112001205_f012_review.sql`, history guard) permits `override_requests` updates to change only `state`, `version`, `updated_at`, and `override_review_assignments` updates to change only `released_at`, `invalidated_at`, `invalidity_reason`. `expires_at` is immutable after insert.
- The assignment lease also has a hard bound: `expires_at <= claimed_at + interval '5 minutes'` (`supabase/migrations/20261112001205_f012_review.sql`, assignment table check).
- The only time lever is the client-supplied request `expiresAt`, which the contract accepts in the window `(now, now + 30 minutes]` (`supabase/migrations/20261112001223_f012_review_normal_request.sql:411-412`). A one-second request plus a real wait therefore reaches **post-expiry**, never the exact equality instant.

A binder could still reach a genuine `409` by creating a short-expiry request, claiming it, and waiting past both deadlines. That exercises a real expiry denial but not the authored equality assertion, so it is a test-intent deviation, not an implementation detail.

Smallest decision needed: either add a synthetic-only action-time seam (for example a session setting consumed only under retained admitted synthetic deployment) or amend these two cases to assert post-expiry denial with the deviation recorded. The second option changes a contracted negative, so it belongs to the owning authority, not the implementation.

## Blocker 2 — "second account of the same person" is not representable

Test lines 178–183 assert that the requesting prescriber cannot act through `prescriberSecondAccount`:

- Person resolution is a direct user mapping: `platform.resolve_person_id(p_user_id)` returns `SELECT id FROM identity.people WHERE user_id = p_user_id` (`supabase/migrations/20260811000100_identity_onboarding_baseline.sql:276`). One auth user maps to one person row.
- The admitted fixture creates four independent GoTrue signups with four distinct person identifiers (`tools/feature-012-harness-probe.cjs`, `fixtures(clinical)` loop, `clinical ? 4 : 2`). None is a second account bound to an existing person, and there is no fixture that links two auth users to one person.

Consequence: a binder that uses the fourth fixture user for `prescriberSecondAccount` produces a **different person**. The expected `403` would then be caused by "no roster designation for that person", not by same-person independence. The case would pass for the wrong reason, which is exactly the kind of false positive the guardrails forbid.

Smallest decision needed: either add an admitted fixture that binds a second auth account to the same synthetic person (if the identity model permits it), or replace this actor with an authorized distinct-person reviewer and author a separate genuine same-person test when the identity model supports it. This is fixture/contract authoring, not route wiring.

## Blocker 3 — native factor age is server time, not fixture time

Test lines 306–312 call `scenario.setNativeFactorAge(300_000)` then `301_000` and expect `200` then `403`. The admitted guard has no fixture-controlled input for this:

- The guard derives its action clock from the server: `action_clock := pg_catalog.clock_timestamp()` (`supabase/migrations/20261112001201_f012_native_guard.sql:151`).
- It then requires the claimed factor to sit inside a 300-second window of that server clock: `AND (p_totp_at > action_seconds OR p_totp_at < action_seconds - 300)` denies (`20261112001201_f012_native_guard.sql:155-156`).
- `p_totp_at` travels from the verified token: `totpAt: latestQualifyingFactorAt(claims.amr) ?? null` (`services/api/src/modules/feature-012/native-authority.ts:49`). The test application builds its own `SupabaseAuthIssuer` inside `buildApp` with no injection point (`services/api/src/app.ts:167-177`), so the binder cannot re-sign `amr` timestamps, and the token comes from the native GoTrue fixture.

The only honest implementations are a real ~301-second wait inside the disposable run, or a fixture-controlled time seam. Note this is the same underlying gap as Blocker 1: three of the 26 authored cases encode "advance the authoritative clock", and no admitted operation accepts a clock.

## One decision covers Blockers 1 and 3

`requestExpiry`, `assignmentExpiry`, and `nativeFactorAge` all assert the same missing capability: deterministic advancement of authoritative time inside the retained synthetic deployment. The smallest coherent decision is therefore one of:

1. Add a synthetic-only action-clock seam to the admitted disposable deployment (for example a session setting consumed only while the retained synthetic admission is active), which lets all three cases run against the real guards without weakening them; or
2. Amend the three cases to assert post-expiry / post-freshness denials with the deviation recorded, accepting that exact equality and the 300/301 boundary stay unproven.

Option 1 keeps the authored assertions intact and is the only option that produces installed evidence at the exact boundaries. Both options are authority decisions because they change either an admitted guard's inputs or a contracted negative.

## Cases that are implementable

For completeness, the other reviewed hooks are expressible with existing primitives:

- `invalidateEvidence()` can advance each producer generation through `retainSourceWriter(...).lockGeneration/advance` (`services/api/src/adapters/postgres/feature-012-source-fence.ts`), which is the contracted API-role path.
- `revokeHolder()` can use the offline roster provisioner exactly as the T034/T035 fixture does (`tools/provision-feature-012-roster.mjs` with a `revoke` manifest), producing a new roster revision that `f012_current_roster_for_actor_v1` recognises as revoked.
- Reviewer facility binding can use a single active `identity.facility_memberships` row; note the membership licence guard (`identity.facility_membership_license_guard`) requires a verified professional licence for non-`owner` roles, so the binder must use the `owner` role or seed a pharmacist licence. This is a fixture choice, not a contract change.
- One shared fixture facility is sufficient for the remaining cases. Discovery is the only case that asserts cardinality (`data` has length 1, test lines 159–166), and it runs after cases that create no override request (the acknowledgement cases) or leave a decided request, because `clinical.f012_discover_review_cases_v1` only lists `request.state = 'live'` with `lane.decision_state = 'pending'` for the `eligible` scope (`supabase/migrations/20261112001227_f012_review_discovery.sql:454-456`). Everything else addresses its own case by explicit `overrideId`.
- The decision `signatureDigest` is not exposed by the detail readback (`packages/contracts/src/feature-012.ts`, `Feature012DetailResultSchema`), so the binder must compute `relianceDigest(...)` from independent SQL readback of the assignment, designation and payload digest — exactly the readback the authored helper already requires.

## Status

- T036 remains open in `tasks.md`.
- No installed case has been executed; no result is claimed.
- The route wiring is complete and verified at the type and unit level only ([t036-wiring.md](t036-wiring.md)).
- The binder itself is not written. Its request/readback body is independent of the decision above, but `setActionClock` and `setNativeFactorAge` are the two hooks whose implementation depends on it, so the decision is requested before those are fixed.
