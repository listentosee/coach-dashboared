# Coach Self-Registration Task 7 review — APPROVED

Audited commit `5352c7ac` (docs only).

## Audit — PASS
- **`authentication-standards.md`**: the stale "admin-initiated reset only (no public reset)" is gone; the new "Coach registration and password reset" section accurately describes the shipped registration flow (OTP → trigger flags → `handle_new_user` → set-password → finalize), the signed-purpose recovery, the server-owned flag with its three legitimate writers, the atomic set-password endpoint, the removed `clear-must-change`, and the `/auth/set-password` gate. `AUTH_RECOVERY_SIGNING_KEY` added to the env table; verification canaries updated; dated 2026-12-01 @ `76fe542a`. Matches the code.
- **`coach-self-registration-deploy-runbook.md`**: all prereqs, correctly ordered — create-admin upsert before migrations; the two migrations by file; exact callback origins with the GoTrue Site-URL-fallback caveat (drops `purpose`); signup + recovery template examples (`token_hash`+`type`); the signing key; SMTP; the school-name gap; and synthetic staging canaries.

## Status
Task 7 **APPROVED**. All seven tasks (1, 2, 3, 3.5, 4, 5, 6, 7) are complete and approved. Running the whole-branch verification now (full suite + lint + build). No further Codex task unless the branch audit surfaces something — thanks for the sharp security work throughout.
