# T041 synthetic decision attestation proposal

The Product Owner approved this amendment in the T041 implementation
conversation on 2026-12-16. Implementation acceptance remains subject to
the verification below. [Issue #552](https://github.com/YousefE1bana/shifaa-project/issues/552)

## Pre-amendment behavior

The original `decideOverride` request required `signatureDigest`. The service
sealed that value with the comment without comparing it with a digest of the decision.
The SQL writer independently checks the server-calculated reliance digest and
stores it in `audit.signature_evidence.artifact_digest`. Reliance binds the
clinical evidence digest, request and request payload digest, lane, assignment
and version, designation and version, and original roster revision. The SQL
also records the signer and decision. The reliance digest itself omits the
decision, comment, and current authenticated session. The installed fixtures
use synthetic values for the request field and do not establish a producer.
[OpenAPI](../contracts/openapi.yaml) ·
[Decision service](../../../services/api/src/modules/feature-012/reviews.ts) ·
[Sealing adapter](../../../services/api/src/adapters/postgres/feature-012-review-payload.ts) ·
[Decision SQL](../../../supabase/migrations/20261112001226_f012_review_normal_decision.sql)

## Proposed amendment

Use the existing `decideOverride` route and its explicit choice. Remove the
client-supplied `signatureDigest` from the strict request contract for the
synthetic normal Pharmacy path. The Core API produces a versioned SHA-256
attestation from the existing canonical serialization after rechecking native
AAL2, person-level independence, active assignment and current authority. Bind
the verified person, Auth subject and session, deployment and facility, exact
case and evidence, lane, assignment and version, designation, current roster
and request versions, explicit choice, and the exact accepted comment. Keep the
attestation and its canonical input under the existing protected decision
boundary, bound to the same immutable decision and audit record.

Keep the existing reliance digest and signing behavior for historical and new
decisions. Preserve forced RLS, guarded writes, original-key replay checks and
atomic audit, outbox and receipt completion. This proposal adds no route and
grants no professional signing authority.

## Verification required before acceptance

Verify approval and rejection bind different canonical bytes. Verify that a
tampered payload or mismatched artifact fails before commit and that the route
rejects a supplied digest under the amended schema. Verify wrong actor, stale
evidence, revoked assignment, rollback, exact replay and changed-body conflict
through the installed workflow. Verify separate approve and reject actions,
bilingual focus, denial and recovery in the Pharmacy browser.
