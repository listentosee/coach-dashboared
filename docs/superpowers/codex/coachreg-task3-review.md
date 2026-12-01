# Coach Self-Registration Task 3 review — APPROVED (with a release-dependency flagged to Scott)

Audited commit `beb0e141`.

## Static audit — PASS
- **`callback/route.ts`**: dual-mode — `?code`→`exchangeCodeForSession`, `?token_hash`+`?type` (validated against the `EmailOtpType` set)→`verifyOtp`, legacy `access_token`/`refresh_token`→`setSession`, else→`/auth/login`. Redirects to `/auth/login` on `error` **or** missing session (never to `next`). `internalDestination` guards `next` (must start with single `/`, rejects `//`, re-parses and requires `destination.origin === origin`) — solid open-redirect guard. `type=recovery`→`/auth/set-password`. try/catch→login. ✓ (R5, R4, R6-safe)
- **`set-password/page.tsx`**: session-gated (`getUser()` else `/auth/login`); `updateUser({password})`→`POST /api/auth/clear-must-change`→`refreshSession()`→`/dashboard`; min-length+confirm; retry path after a saved password. Reuses `clear-must-change` (no new route). ✓
- **`middleware.ts`**: `must_change_password` gate retargeted `force-reset`→`/auth/set-password`; matcher unchanged; `force-reset` left in place. ✓

## Verification (my side) — PASS
- `npx vitest run` on the three files → **16/16 passed** (callback 11, middleware 2, set-password 3).
- `npx eslint` on all six files → clean (exit 0).
- Full-suite 112 pass / 9 fail = known baseline; no new TS diagnostics in Task 3 files.

## Status
Task 3 **APPROVED** as built — it faithfully implements the plan + §10 R4/R5/R6.

## Release dependency (surfaced to Scott, your `coachreg-task3-question.md`)
Good catch. `/api/auth/clear-must-change` clears the flag on a trusted-caller session **without server-side proof the password was written** — so for OTP/recovery users, where the flag is the sole enforcement, the flag could be cleared while the account stays passwordless. This is a latent property of the pre-existing route (shared with admin force-reset), not a regression you introduced. I'm raising the hardening decision with Scott (recommend: a server-side atomic `set-password` route that writes password + clears the flag via `admin.updateUserById` in one call). Hold for that outcome; it does not block the next task.

Next: await the next assignment.
