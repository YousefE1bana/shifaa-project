# F012 functional test preparation

The catalogs describe future test inputs, steps and expected observations for
accepted F012 journeys. Every behavioral assertion is **UNEXECUTED**. These files
have no application imports or test-runner registration. The task ledger governs
when to author and execute the owning tests.

## Reuse

1. Check the current [task ledger](../tasks.md) and the owning task's prerequisites.
2. Use the catalog IDs as test names in that task's listed files. Bind requests to
   the [accepted API contract](../contracts/openapi.yaml) and generated client.
   Keep source-state and result-producer failures separate.
3. Reuse the original [T003 approved inputs](../decisions/t003-reusable-nonclinical-acceptance-2026-11-22.md)
   only with their exact bindings and admitted synthetic environment. The catalogs
   carry no medical values, executable rules or patient information.
4. For UI assertions, use the exact approved composition for the journey, both
   locale directions and the contracted viewports. Record native accessibility
   and human visual evidence at their owning checkpoints.
5. Record actual results under each owning task at the tested revision.
   The catalog validation below establishes preparation integrity only.

| Task | Catalog and scope                                                                                                                                     | Accepted prerequisites before authoring |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| T022 | [US1](us1.json) contains Q1 source-state rows, draft and check transitions, version conflicts and Q1-U2 atomic failure cases.                         | T003, T005, T021                        |
| T029 | [US1](us1.json) covers Clinic prepare, check, edit and refresh, with truthful source limits and bilingual accessible presentation.                    | T028                                    |
| T031 | [Later journeys](later-journeys.json) covers normal warning fields and review states.                                                                 | T003, T005, T021, T030                  |
| T043 | [Later journeys](later-journeys.json) covers normal Clinic and Pharmacy review controls and recovery.                                                 | T041, T042                              |
| T045 | [Later journeys](later-journeys.json) defines the emergency timing inputs. Apply the first matching row in the approved Q2 table to each combination. | T003, T037, T044                        |
| T052 | [Later journeys](later-journeys.json) covers emergency lane presentation, expiry, history and delivery recovery.                                      | T051                                    |
| T062 | [Later journeys](later-journeys.json) covers Patient and Clinic release, withdrawal, history and source-state presentation.                           | T060, T061                              |
| T066 | [Later journeys](later-journeys.json) covers truthful uncertain-response handling and reconciliation.                                                 | T051, T060, T061, T065                  |

The scope is functional preparation. Consult the owning tasks for their full
required behavioral, independent review and installed verification coverage.
The C2/C3 design records, protected function gates and assessment
`not_fully_checked` apply as documented in the owning feature artifacts.

## Check preparation integrity

Run with the repository's pinned Node version from the repository root.

```powershell
node specs/012-prescription-safety-governed-overrides/test-preparation/validate.mjs
```

The command checks the Q1 row identities against the specification, case
references and IDs, accepted T003 byte bindings, OpenAPI operation IDs, Clinic
locale and viewport data, and the cardinality of the emergency design.
