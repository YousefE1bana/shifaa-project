# F012 academic presentation workspace

The December 2, 2026 directive from Yousef Osama authorizes a synthetic
academic increment. This workspace uses the Clinic development toolchain
outside its application routes. The unsigned draft exists only in browser
memory. The workspace has no authenticated sessions, API calls, database
writes, real medication values, evaluator, review actions or signing.

The [January 15 graduation scope decision](decisions/graduation-demo-scope-2026-12-07.md)
identifies this workspace as the F012 graduation deliverable. Its synthetic
walkthrough is independent of the protected T010–T013 checkpoints.

The [F012 graduation scope restoration](decisions/f012-graduation-scope-restoration-2026-12-07.md)
supersedes that delivery-scope disposition: F012 live development is restored
to active graduation scope, and this workspace remains integrated without
being the sole deliverable or the redirected development target.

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

- Choose one or more approved synthetic medications and an explicit
  substitution value. Save an unsigned draft, then open a correction.
  The preview shows the saved revision, saved and proposed substitution choices,
  and added, removed and unchanged medications. Before editing, it reports
  that the medications and substitution choice are the same. Clearing all items
  shows the empty selection and the removals. Choose **Save correction** to save
  a valid edit, then inspect earlier revisions.
- Load a newer fixture revision during a correction. Compare the unsaved
  edit with the current saved draft, including empty selections. Try saving
  the stale edit. Discard it to view the current revision, or restart from that
  revision with the earlier edit visible as a read-only reference. The preview
  resumes against the current saved revision. Reapply the changes you want and
  save them explicitly. Use the producer failure control to see creation and
  correction fail without adding history.
- View unavailable, partial, stale, missing and verified-empty source examples
  and the separate check-result producer failure. The assessment remains
  `not_fully_checked`.
- Practice acknowledgement with the approved W-M and W-NA inputs. Show the
  changed-source example to observe that the prior acknowledgement is
  historical.
- Open the read-only Pharmacy workspace and inspect the normal review
  lifecycle from discovery to assigned, approved, rejected, held, conflict
  and expired examples. These states do not change a draft or sign it.
- Switch between Arabic RTL and English LTR in the same draft session.

The medication codes come from the
[immutable engineering fixture snapshot](readiness/engineering-fixture-approval-2026-10-14.md).
The source, warning and review examples are bound to the
[PR #648 preparation catalogs](test-preparation/README.md).
The warning placeholders come from the
[approved T003 controls](decisions/t003-reusable-nonclinical-acceptance-2026-11-22.md).
The generated F012 client types bound the draft field subset and assessment
literal. The wire operation still requires a full request and is never
called by this workspace.

## Verify and accept this scope

```powershell
pnpm --filter @shifaa/clinic exec node --test test/feature-012-academic.test.ts
pnpm --filter @shifaa/clinic typecheck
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
