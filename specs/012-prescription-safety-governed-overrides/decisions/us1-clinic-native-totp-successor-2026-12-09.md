# US1 Clinic native authentication successor

On 2026-12-09, Product Owner Yousef Osama authorized the bounded
native TOTP successor for US1 Batch 3 in the assignment conversation.
The scope covers already enrolled synthetic prescribers in the admitted
F012 synthetic environment and retains the standing US1 integration
authorization. Clinical and production readiness remain NOT_APPROVED.
Independent specialist assurance remains open under #658.

The Clinic uses the existing F007 login and OTP verification operations.
Both continue to carry the approved requests and responses under F007
AC-19. The Core API may select native TOTP for an explicitly bound provider
subject in the admitted F012 US1 synthetic profile. The server-side
F012_US1_TOTP_FACTOR_BINDINGS setting uses a comma-separated list of
subject UUID and factor UUID pairs, separated by a colon. The provider
must confirm the selected factor is a verified TOTP factor owned by
that subject. A configured binding does not grant a role or prescribing
authority. Keep actual bindings and all session material in restricted
deployment custody.

The API consumes the native challenge on verification and checks the
provider signature, the original subject and session, AAL2 and fresh
TOTP AMR. Prescribing retains its separate current-authority check.
Clinic sign-out uses the existing identity-continuity logout operation.
The successor introduces no public operation or enrollment flow.

The installed browser harness runs the Clinic and Core API against the
pinned disposable native Auth and PostgreSQL topology. It relays the
actual API responses to Chromium on loopback and reports only case
labels, response status, non-sensitive claims properties and effect
counts. The standard responsive browser suite continues to test
intercepted boundary cases separately. The exact execution evidence
belongs in the T028 and T029 implementation records.
