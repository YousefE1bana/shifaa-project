# F012 academic presentation workspace

The December 2, 2026 directive from Yousef Osama authorizes a synthetic
academic increment. This workspace uses the Clinic development toolchain
outside its application routes. The unsigned draft exists only in browser
memory. The workspace has no authenticated sessions, API calls, database
writes, real medication values, evaluator, review actions or signing.

## Run locally

Use Node 24.22.1 and pnpm 11.13.1, with workspace dependencies installed from
the checked-in lockfile. Next 16.4.5 is the Clinic dependency. Chromium is
needed only for the browser tests.

```powershell
$env:NEXT_TELEMETRY_DISABLED = '1'
pnpm --filter @shifaa/clinic exec next dev test/feature-012-academic --webpack --hostname 127.0.0.1 --port 18112
```

Open [127.0.0.1:18112](http://127.0.0.1:18112). Stop the server with Ctrl+C.
Reloading or closing the page clears the local draft.

## Demonstrate

- Choose an approved synthetic medication and an explicit substitution value.
  Try saving with each required field missing. Save an unsigned draft,
  correct it, or cancel an edit.
- View unavailable, partial, stale, missing and verified-empty source examples
  and the read-only warning. Redisplay an example while editing to see that
  the draft is preserved. The assessment remains `not_fully_checked`.
- Switch between normal review discovery, held, version conflict and
  rejected examples. All four show preparation references and state
  descriptions only.
- Switch between Arabic RTL and English LTR in the same draft session.

The medication codes come from the
[immutable engineering fixture snapshot](readiness/engineering-fixture-approval-2026-10-14.md).
The source, warning and review examples are bound to the
[PR #648 preparation catalogs](test-preparation/README.md).
The generated F012 client types bound the draft field subset and assessment
literal. The wire operation still requires a full request and is never
called by this workspace.

## Verify and accept this scope

```powershell
pnpm --filter @shifaa/clinic exec node --test test/feature-012-academic.test.ts
pnpm --filter @shifaa/clinic typecheck
pnpm --filter @shifaa/clinic exec tsc --noEmit -p test/feature-012-academic/tsconfig.json
pnpm exec playwright test --config tools/feature-012-academic-playwright.config.ts
node specs/012-prescription-safety-governed-overrides/test-preparation/validate.mjs
```

Stop any manually started workspace before the browser suite. The suite
starts and stops its own loopback server and keeps output in a temporary
directory. Academic acceptance covers this runnable fixture, its localized
behavior and ordinary verification. Use the
[existing verification-by-impact policy](../../docs/governance/SHIFAA-Autonomous-Engineering-Delivery-Policy.md#verification-by-impact)
and one PR record for scope, checks and review. There is no separate
per-demo approval or evidence package.

The [protected task ledger](tasks.md) continues to govern the production
Clinic and Pharmacy paths, installed verification, independent review and
protected operation acceptance. This workspace supplies no execution evidence
for those tasks. [F012 #493](https://github.com/YousefE1bana/shifaa-project/issues/493)
remains open. Clinical and production acceptance require their existing
authorizations and assurance.
