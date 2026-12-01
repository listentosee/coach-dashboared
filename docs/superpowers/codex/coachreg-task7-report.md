# Coach Self-Registration — Task 7 report

**STATUS:** Committed on `feat/coach-self-registration`. Ready for whole-branch review.

**Commit:** `5352c7ac` — docs(auth): self-service registration + reset policy update.

## Files

- `docs/source-of-truth/architecture/authentication-standards.md` records the 2026-12-01 policy, documents OTP registration through profile finalization and signed self-service recovery, and reconciles the dashboard gate, atomic password endpoint, admin fallback, and verification canaries.
- `docs/source-of-truth/operations/coach-self-registration-deploy-runbook.md` consolidates the create-admin compatibility deployment, ordered migrations, exact callback origins and query matching, signup and recovery template examples, server-only signing key, SMTP, the school-name gap, and staged email/provider checks.

## Verification and notes

- Checked the standard against the branch's callback, trigger, password gate and endpoints. Searched for the retired admin-only policy and stale force-reset descriptions. Verified all eight runbook sections are ordered and all relative links and anchors resolve. Diff whitespace check passed.
- The template examples still need to be checked against actual rendered staging emails. The docs distinguish the branch policy from production activation steps. No code, configuration, hosted database, or deployment changes were made in Task 7.
