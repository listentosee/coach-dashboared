# Coach Self-Registration — Task 3.5: atomic server-side set-password (close the flag-clear gap)

Task 5 approved (`f3b72cff`). Branch: **`feat/coach-self-registration`**. This task is an **inserted security hardening** from Scott's ruling — it supersedes the client `updateUser` + `clear-must-change` two-step. One task at a time; report in `coachreg-task3.5-report.md`; wait for `coachreg-task3.5-review.md`. Do not start Task 4.

**Read first:** design §10 **R8** (added today) and the prior art: `app/api/auth/clear-must-change/route.ts` (the `getUser()` + service-role `admin.updateUserById` merge-and-set pattern), `app/auth/set-password/page.tsx`, `app/auth/force-reset/page.tsx`.

## Why (R8)
`/api/auth/clear-must-change` clears `must_change_password` on any valid session **without proof a password was written**. For OTP/recovery users the flag is the sole enforcement → it could be cleared while the account stays passwordless. Fix: write the password and clear the flag **atomically, server-side**, and remove the bypassable route.

## Deliverables

### 1. Create `app/api/auth/set-password/route.ts` (`POST`)
- `getUser()` on the authed server client; **401** if no session. (Never trust a client-supplied user id — use `user.id` only.)
- Parse `{ password }` from the body; validate server-side (min length **6**, matching the current UI); **400** on invalid. Never log the password or any PII.
- Service role: fetch current `app_metadata` (as `clear-must-change` does via `admin.getUserById`), then **one** `admin.updateUserById(user.id, { password, app_metadata: { ...current, must_change_password: false } })` — password write + flag clear atomically. **400** on error (generic message).
- `await authed.auth.refreshSession()` so the cleared flag is embedded in the JWT cookie. Return `{ success: true }`.

### 2. Rewire `app/auth/set-password/page.tsx`
- Replace the `updateUser({password})` → `clear-must-change` two-step with a single `POST /api/auth/set-password` carrying `{ password }`, then `supabase.auth.refreshSession()` client-side, then `router.replace('/dashboard')`. Keep the min-length + confirm checks and the retry path (on a failed finish, retry the POST without forcing re-entry). The password is still collected on the client and sent to our own route over HTTPS — do not call `updateUser` directly anymore.

### 3. Rewire `app/auth/force-reset/page.tsx`
- Same migration: `POST /api/auth/set-password` with `{ password }` instead of `updateUser` + `clear-must-change`. Preserve its existing copy/UX.

### 4. Remove `app/api/auth/clear-must-change/route.ts`
- Delete it (its only callers are the two pages above, now migrated). Grep to confirm no remaining references before deleting. Update `app/auth/set-password/page.test.tsx` (it currently asserts a `clear-must-change` fetch) to assert the `set-password` POST instead.

## Tests (Vitest; `pnpm test:unit`)
- **`app/api/auth/set-password/route.test.ts`** (new; model on `archive/run-season/route.test.ts`): no session → 401 (no service-role call); invalid/short password → 400; happy path → one `admin.updateUserById(user.id, { password, app_metadata: { …, must_change_password:false } })` **with the password present and the flag false**, then `refreshSession`, 200; `updateUserById` error → 400. Assert the password is never passed to a logger.
- **`app/auth/set-password/page.test.tsx`** (update): assert it POSTs to `/api/auth/set-password` (not `clear-must-change`), then refreshes + redirects; keep the no-session → `/auth/login` case.
- Confirm no test still references `clear-must-change`.

## Guardrails
- `getUser()` only; service role server-side only; `@supabase/ssr`. The route sets the password **only** for the caller's own `user.id`. No PII / no password / no env-var names in logs. Atomicity is the point — never clear the flag on a path that didn't also write the password.

## Verification split
Codex authors + runs `pnpm test:unit` (new/updated tests green; full-suite delta only the known 9 baseline mocks) **and** `pnpm lint` (changed files clean). No dev branch. Claude audits the diff + tests on commit.

## Reporting
Write `coachreg-task3.5-report.md` (STATUS / Files / Commit / Verification / Notes), commit on `feat/coach-self-registration` with `fix(auth): atomic set-password route; remove bypassable clear-must-change`, put the hash in the report, then wait for `coachreg-task3.5-review.md`. Do not start Task 4.
