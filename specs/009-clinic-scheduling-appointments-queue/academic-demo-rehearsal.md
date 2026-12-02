# F009 synthetic booking rehearsal

## Headed patient browser

Use Node 24.22.1 and pnpm 11.13.1 from the repository pins. From the repository
root, prepare the locked workspace dependencies and the Chromium build selected
by Playwright 1.63.0. The patient app uses the locked Expo SDK 57.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm exec playwright install chromium
pnpm test:clinic-scheduling:patient-browser --headed
```

Keep port 18089 free. Playwright starts the existing patient web app on
`http://127.0.0.1:18089`, opens Chromium, and stops the server when the run ends.
Use `Ctrl+C` to end an in-progress run. The first bundle may take longer to load.
The `F009 captures` line gives the absolute temporary directory containing the
PNG files and `capture-manifest.json`. Keep any copies outside tracked source and
the existing acceptance evidence directories.

The [browser suite](../../tests/e2e/clinic-scheduling-patient.browser.spec.ts)
fulfills patient API requests with its deterministic synthetic fixtures. It
uses the actual discovery, doctor detail, and booking routes. The demo disables
the development API proxy and requires no API server, database, account, or
external service. Chromium denies geolocation for the fixture pages and shows
the existing fallback without using the workstation's location. Use the
Playwright command so Chromium receives the fixtures.

The suite runs discovery, doctor availability, and booking in both `ar-EG` RTL
and `en-EG` LTR at 360×800 and 412×915. Show doctor search and selection, slot
selection, review and confirmation, and the loading, stale, offline, conflict,
and retry states. It exercises keyboard focus, text reflow, and Chromium forced
colors. These patient routes use the existing light presentation. The captures
support a synthetic academic walkthrough. Installed integration, human visual
acceptance, and native device and accessibility checks remain separate.

## Staff application entry screens

The five staff apps use the locked Next.js 16.4.5 version. From the same
checkout, run one row at a time in PowerShell, substituting its package and port.
Use a fresh Chromium browser context with no retained staff session.

```powershell
$app = '@shifaa/clinic'
$port = 18111
$env:NEXT_TELEMETRY_DISABLED = '1'
$env:NEXT_PUBLIC_API_BASE_URL = "http://127.0.0.1:$port"
pnpm --filter $app exec next dev --hostname 127.0.0.1 --port $port
```

| Application    | Package            | Browser URL                                  | Available synthetic demonstration    |
| -------------- | ------------------ | -------------------------------------------- | ------------------------------------ |
| Clinic         | `@shifaa/clinic`   | `http://127.0.0.1:18111/today`               | Staff sign-in entry                  |
| Pharmacy       | `@shifaa/pharmacy` | `http://127.0.0.1:18112/facility/onboarding` | Bilingual local onboarding states    |
| Diagnostic Lab | `@shifaa/lab`      | `http://127.0.0.1:18114/facility/onboarding` | Bilingual local onboarding states    |
| Hospital       | `@shifaa/hospital` | `http://127.0.0.1:18113/capacity`            | Capacity shell and unavailable state |
| Administration | `@shifaa/admin`    | `http://127.0.0.1:18115/dashboard`           | Administration sign-in entry         |

In Pharmacy and Diagnostic Lab, open the synthetic state selector and show the
draft, quarantined, and pending states. Use the language control to switch
between RTL and LTR. Those states come from the existing
[staff facility workspace](../../packages/design-system/src/StaffFacilityWorkspace.tsx)
and remain in browser memory. For Clinic and Administration, demonstrate the
sign-in screen. For Hospital, show how the capacity panel handles an unavailable
service. Staff authentication, real document uploads, installed capacity reads,
and protected operations are outside this runbook.

Use `Ctrl+C` in each server terminal and close its demo tab. Clear the temporary
PowerShell environment overrides with `Remove-Item Env:NEXT_PUBLIC_API_BASE_URL,
Env:NEXT_TELEMETRY_DISABLED` or close that shell. Starting Next.js on a fresh
worktree may rewrite its generated `next-env.d.ts` files. Leave those generated
changes out of demo commits.

## Standalone client rehearsal

Run this rehearsal to demonstrate the patient client's doctor discovery, slot
selection, and appointment confirmation with deterministic synthetic responses.
From the repository root, with the pinned Node and pnpm versions and the workspace
dependencies already installed, run:

```sh
pnpm exec tsx --test tests/e2e/clinic-scheduling-discovery-booking-demo.spec.ts
```

The five cases cover:

- Arabic RTL and English LTR presentation data, fresh availability, and an
  appointment result with an EGP fee payable on arrival.
- Stale availability and a disconnected mutation, including the absence of an
  offline mutation queue.
- Rejection of a booking when the fixture returns a slot conflict.
- Client handling of concurrent requests when the fixture returns one
  confirmation and one conflict.
- The presence of the three patient routes in the discovery-to-booking journey.

The patient client uses an in-process HTTP fixture. The rehearsal starts no
application server and requires no database, Auth provider, vendor, or F012
capability. A passing run shows the behavior above. Browser rendering, native
accessibility, database concurrency, and production acceptance require their own
evidence.

The existing installed discovery-and-booking suite still includes these cases.
Keep its database evidence separate from the rehearsal result. See the
[F009 discovery-and-booking checkpoint](evidence/patient/discovery-booking-checkpoint.md)
and the [owning specification](spec.md#journey-j-01--discover-and-book-a-doctor).
