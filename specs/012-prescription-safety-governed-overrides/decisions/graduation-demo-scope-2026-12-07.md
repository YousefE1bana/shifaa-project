# F012 scope for the January 15 graduation submission

Yousef Osama, Product Owner, directed on 2026-12-07 that the F012 graduation
deliverable is the academic demo. The team will remove the live F012 implementation
and T010–T013 from its delivery scope. This is a permanent exclusion from this
submission and its project plan. There is no assigned post-graduation handoff.
Apply this delivery scope after the governing PR is reviewed, integrated and
verified on remote main. The decision narrows the deliverable covered by
[ADAS](../../../docs/governance/adas-v1/academic-delivery-assurance-separation.md#3-academic-isolation-and-protected-activation).

## Included in the submission

Present the [isolated F012 academic workspace](../academic-mvp.md) integrated
through [PR #670](https://github.com/YousefE1bana/shifaa-project/pull/670).
Demonstrate synthetic unsigned drafting and correction, stale-edit handling,
warning acknowledgement examples and read-only review states in Arabic and
English. Drafts live in browser memory. The assessment remains
`not_fully_checked`.

## Excluded from the submission

- Live F012 routes and persistent prescription operations, including live safety
  evaluation, warning acknowledgement, override execution, signing,
  cancellation and patient medication projections from the live F012 chain.
- The protected F012 foundation, including [T010 #521](https://github.com/YousefE1bana/shifaa-project/issues/521),
  [T011 #522](https://github.com/YousefE1bana/shifaa-project/issues/522),
  [T012 #523](https://github.com/YousefE1bana/shifaa-project/issues/523) and
  [T013 #524](https://github.com/YousefE1bana/shifaa-project/issues/524), and all
  F012 product-runtime work that depends on those checkpoints.

The delivery disposition for the four tasks is **CANCELLED FROM GRADUATION
SCOPE**. Their protected checklist entries reflect the actual engineering and
acceptance evidence. Retain the original requirements, contract IDs, evidence,
private candidates and the [draft T011 PR #618](https://github.com/YousefE1bana/shifaa-project/pull/618).
The parent governance record [#493](https://github.com/YousefE1bana/shifaa-project/issues/493)
and the existing protected gates retain their established status. F003
[#642](https://github.com/YousefE1bana/shifaa-project/issues/642) remains its own
predecessor defect outside the F012 demo delivery plan.
The submission creates no new runtime, application routes, database access,
qualification, assumption of risk or change to protection of live operations.

## Downstream delivery

| Roadmap area                                                                 | Consequence for the submission                                                                                                                                                             |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F001–F011                                                                    | Existing accepted engineering and authorized independent development remain available within their approved boundaries. The F012 demo introduces no prerequisite for those areas.          |
| F013 pharmacy receiving and catalog                                          | Keep the existing signed-prescription dependency in the full product plan. Any separately scoped catalog, receiving or EPTTS demonstration needs its own authorized boundary and evidence. |
| F014 pharmacy fulfilment, F015 hospital pathways and F019 medication history | Exclude journeys that consume live F012 signed prescriptions or medication statements. A fixture cannot supply an accepted F012 prescription to a downstream runtime.                      |
| F026 integrated release                                                      | Describe the actual graduation demo scope. A claim of the full integrated product still requires the complete contractual dependency chain.                                                |

The [frozen roadmap](../../../docs/governance/SHIFAA-Remaining-Specs-Roadmap.md#012--prescription-safety-and-governed-overrides)
continues to record the full product dependencies. Apply the same dependency
rule transitively to later journeys. Existing authorizations govern any
independent implementation, checkpoint or lifecycle step.
