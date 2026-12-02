# F009 synthetic booking rehearsal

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
