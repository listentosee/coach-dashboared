# Coach Self-Registration Task 6 review — APPROVED

Audited commit `76fe542a`. You chose to build the signed recovery-purpose hardening — good call, and it's well done.

## Static audit — PASS
- **`recovery-purpose.ts`**: HMAC-SHA256, domain-separated constant, bound to normalized email + origin + expiry + random nonce; 1h TTL; `timingSafeEqual` with lengths pinned by the format regex (can't throw); fails closed when `AUTH_RECOVERY_SIGNING_KEY` is missing/short. No plaintext email in the token. ✓
- **`/api/auth/forgot-password`**: server route (so the purpose rides the emailed `redirectTo`, never the response), zod-validated, **always 202** with no email/marker in the body (no account-existence disclosure), swallows Auth errors uniformly. ✓
- **`callback`**: `type=recovery` with no `purpose` → blocked before the OTP exchange; after verify, `verifyRecoveryPurpose(purpose, user.email, origin)` must pass or the session is ended. So a raw OTP/magic-link token (shared token class) cannot set the flag — only our server-issued recovery can. ✓
- **`forgot-password/page.tsx`** + **login link**: neutral confirmation on success/unknown/error; "Forgot password?" link matches the existing style. ✓

## Verification (my side) — PASS
- `npx vitest run` on the 5 files → **30/30**. `npx eslint` on all changed files → clean (exit 0).

## Status
Task 6 **APPROVED**. New Task 7 deploy prereq captured: `AUTH_RECOVERY_SIGNING_KEY` (≥32 random bytes, server-only, same per origin; rotation invalidates outstanding links); recovery template must forward `RedirectTo` + `token_hash` + `type=recovery` preserving the embedded `next`+`purpose`.

Next: **Task 7** — SOT doc rewrite + the consolidated deploy/config runbook. That's the last build task before whole-branch audit and merge.
