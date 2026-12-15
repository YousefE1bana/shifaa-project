# SHIFAA operational guide v1

Candidate current navigation, observed at main `e7e606532c97568fa17d1e98c4160b84390db9d5`. This supplements dated setup observations without changing frozen onboarding/checklist bytes or authorizing an install, lifecycle, reset or deployment.

## Read before execution

Use [AGENTS](../AGENTS.md), the [authority map](governance/SHIFAA-Current-Authority-Map-v1.md) and assigned feature records. Verify the selected canonical repository and worktree; read tracked/untracked/relevant ignored state and active-feature pointer independently. On Windows long worktree paths, use `git -c core.longpaths=true status` for truthful inventory. A default Git invocation may falsely report inaccessible F011 long-path files as deleted. Do not restore or delete them to repair that observation.

Keep existing worktrees, private originals and archives in place. An isolated checkout does not isolate Docker daemons, ports or database volumes. A missing local feature pointer or ignored tool runtime is not authority to create/reinitialize a feature.

## Automatic session resume

Use the [root instructions](../AGENTS.md#automatic-session-resume) from the
synchronized primary checkout or a worktree that contains them. Discover state
before editing or invoking a SpecKit stage.

1. Verify the canonical repository and actual remote `main` with
   `git ls-remote origin refs/heads/main`. Check local root, HEAD, upstream
   and status. Use `git worktree list --porcelain` and `git branch --list` to
   inventory checkouts and branches. Inspect tracked, staged, unstaged and
   untracked state in accessible worktrees. Report missing or inaccessible
   candidates as unknown. Preserve all local work.
2. Obtain live open Issues and PRs through the configured GitHub integration.
   Match the relevant task Issue, PR, base, exact head and branch to local
   work. Read current checks, metadata, review requirements and unresolved
   threads. Confirm any claimed squash against remote main and the integrated
   tree. Read the last reconciliation and acceptance records to identify
   completed integration with local or ledger work still pending.
3. Resolve the approved feature from the authority map, approved artifacts and
   canonical Issue handoff. Read `.specify/feature.json` in candidate worktrees
   as a locator and check it against branch, HEAD and the feature. Resolve a
   mismatch through the approved issue-scoped SpecKit procedure. Use
   `node tools/project-intelligence.mjs` to read the verified remote-main
   ledger, dependencies and evidence locators. The tool requires the remote
   main object locally and needs a revision-bound `--github` input for GitHub
   observations. Query GitHub directly when no current snapshot is available.
4. Read the selected task's latest evidence at its actual source revision.
   Verify reported results, skips, blockers and remaining acceptance against
   the current candidate. Use closure reasons, attributable decisions,
   ancestry and exact diff contents to distinguish active work from completed,
   rejected, abandoned or historical candidates. An uncommitted diff or a
   dependency-ready row alone establishes neither authorization nor ownership.
   Apply the resume priority in [AGENTS](../AGENTS.md#automatic-session-resume).

Maintain one local recovery aid named `shifaa-session-resume.json` in the
directory returned by `git rev-parse --path-format=absolute --git-common-dir`.
Every worktree of the same repository shares this location. Record the feature
and task, Issue and PR references, worktree and branch, exact HEAD, unfinished
work, verification status and evidence references, blockers and the next
executable action. Refresh it at meaningful transitions, before intentional
pauses and after integration. Keep it outside version control and omit secrets,
credentials and private evidence contents. Revalidate the record against live
state before acting. If it is missing or stale, recover from the repository and
GitHub. It supplies no authorization or acceptance, and any command recorded
there must be checked against the verified state and approved workflow.

## Setup, development and contracts

[Package scripts](../package.json) and tracked version files define runtime commands. The [SpecKit integration](../.specify/integration.json) declares the operational version and the [workflow registry](../.specify/workflows/workflow-registry.json) pins the custom workflow. Resolve lifecycle and integration authority through the [current authority map](governance/SHIFAA-Current-Authority-Map-v1.md). The [maintained onboarding draft](TEAM-ONBOARDING-DRAFT.md) has procedures and dated machine observations. Check installed tooling as required for the task.

The [owned skills guide](agent-skills/README.md) distinguishes repository sources from ignored local runtimes. An authorized sync copies only four policy skills, not official SpecKit or third-party packages. Read each applicable skill; no automatic supplementary-document loading is claimed.

For implemented API claims inspect [route composition](../services/api/src/app.ts), owning feature OpenAPI/contracts, generated clients and adapter tests together. Fresh structural parsing observes 122 unique operation declarations across ten owning-feature OpenAPI snapshots. This is a declaration inventory, not live endpoint parity. The existing verifier's hard-coded success text says97; its selective checks do not establish a global runtime count. The active Catalog assignment is 244 and F026 must reconcile its parity target at its assigned stage. F012 twelve are contract assignments; no F012 endpoints are implemented by these documentation amendments.

## Testing and deployment

`pnpm verify` runs ordinary checks inside a disposable offline container. Prepare its lock-bound dependencies explicitly with `pnpm verify:prepare`; use `pnpm verify:isolated` for comprehensive checks on a fresh GitHub-hosted VM. See the [safe verification guide](testing/SHIFAA-Safe-Verification.md) for scope, omissions, image preparation and recovery. Individual legacy database/restore commands remain unsafe on retained resources. Never reset retained Supabase databases or volumes. Follow the change-aware verification policy in [AGENTS](../AGENTS.md), retain all six current-head CI contexts and report unexecuted checks honestly.

Read-only preparation commands for this candidate are listed in [validation results](governance/repository-modernization-v1/validation-results.json). They establish documentary/configuration integrity only. Human visual/live Arabic/English acceptance is required at applicable product/design milestones and feature gates, not universally before each PR. Affected automated locale/RTL/LTR/accessibility checks, all six current-head CI contexts, code review and squash integration under effective AGENTS merge authority remain required. Native NVDA/TalkBack/device, runtime RLS/race/rollback, and clinical acceptance remain distinct evidence; F012 C1/C2/C3/U1 and OPEN-UX-001 are unchanged.

Do not treat development runbooks or Docker startup as production enablement. Preserve clinical/legal/vendor/privacy/facility/security release gates and their designated authorities. No deployment or real-PHI processing is authorized by this guide.

For current tooling installation and upgrades, use the [tooling maintenance policy](governance/SHIFAA-Tooling-Maintenance-Policy.md). Older onboarding version observations are historical; do not copy their version literal.

## Mandatory post-merge primary-checkout reconciliation

After every human or agent squash merge, independently verify the PR's merged state, integrated contents and exact current remote `main` SHA. Inspect the primary repository at `D:\ECU\Gradution-Project` rather than substituting a feature worktree. Check its root, branch, HEAD, upstream, tracked/untracked changes, relevant ignored state and active Git hooks before any checkout change. Record preservation hashes for especially important local evidence. This requirement changes no merge authority or feature lifecycle.

Use PowerShell 7 and Git; no dependency installation is required. From the checkout containing the reviewed helper, replace the SHA below with the independently verified full commit:

```powershell
& ./tools/reconcile-primary-repository.ps1 `
  -PrimaryRepository 'D:\ECU\Gradution-Project' `
  -VerifiedMainCommit '<verified-40-character-lowercase-main-SHA>'
```

The [helper](../tools/reconcile-primary-repository.ps1) fetches only `origin/main`, refuses linked-worktree substitutes, and requires clean `main` tracking `origin/main`. It checks ancestry and incoming local-only path collisions, then uses `git merge --ff-only --no-overwrite-ignore`. It never switches branches, stashes, resets, cleans, installs dependencies or operates Docker/databases. Existing hooks remain enabled: inspect their resource impact first. Pause other writers to the primary checkout during reconciliation; inspection and filesystem hashing are not an atomic filesystem transaction.

JSON stdout records before/after branch, HEAD, upstream, fetched `origin/main`, status, preservation inventory/hash and diagnostics. Exit `0` means `SYNCED` or `ALREADY_SYNCED`; `2` means `LOCAL_ROOT_SYNC_BLOCKED`; `3` means `LOCAL_ROOT_SYNC_NOT_VERIFIED`. Dirty, wrong-branch, detached, locked, divergent, remote-SHA-drift or collision states are preserved for investigation. A hook failure can occur after HEAD advances: inspect `after` before any retry; the helper never rolls back. Without filesystem access, report `LOCAL_ROOT_SYNC_NOT_VERIFIED` directly.

Ignored directories are inventoried without recursive traversal; ignored file leaves and the existing `.specify/feature.json` are hashed, and links are recorded without following them. Supply `-PreservePath @('relative/path/to/important-file')` for additional individual files inside the primary repository. Nested dependency/evidence directories are not claimed to be recursively byte-verified. Keep private inventories and hashes local; do not publish file contents or private paths unnecessarily.

Record the verified PR/main SHA, primary path, before/after branch/HEAD/upstream, final status, preservation scope and outcome in the post-merge report. Exact local HEAD / `origin/main` / verified-main equality and preservation checks are required for completion. A valid remote merge with blocked local sync remains a valid merge with incomplete local reconciliation. Preserve the blocker and resume safely; never use destructive shortcuts. Run focused offline fixtures with `python -m unittest tools/test_primary_repository_sync.py -v` when changing this helper.
