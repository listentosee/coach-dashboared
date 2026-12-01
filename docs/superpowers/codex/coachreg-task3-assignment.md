# Coach Self-Registration — Task 3: `/auth/callback` dual-mode + `/auth/set-password` + must-change gate

Task 2 approved (`616bc6d6`). Branch: **`feat/coach-self-registration`**. One task at a time; report in `coachreg-task3-report.md`; wait for `coachreg-task3-review.md`. Do not start the next task.

**Read first:** plan `docs/superpowers/plans/2026-11-30-coach-self-registration.md` **Task 3** (lines 84–99) and design §10 **R4, R5, R6**.

## Prior art to reuse (do not reinvent)
- `app/auth/callback/route.ts` (current `?code` exchange via `createServerClient()` — server client already wires the session cookie).
- `app/auth/force-reset/page.tsx` — the set-password page is a near-twin of this: `getUser()` → no session → `/auth/login`; `supabase.auth.updateUser({password})` → `POST /api/auth/clear-must-change` → `refreshSession()` → proceed to `/dashboard`.
- `app/api/auth/clear-must-change/route.ts` — **reuse as-is; do NOT create a new route.** It merges `app_metadata` and clears the flag with the service role, then refreshes the session.
- `middleware.ts` — the existing `must_change_password` gate (currently → `/auth/force-reset`).

## Deliverables

### 1. Modify `app/auth/callback/route.ts` — dual-mode + fail safe (R5, R4)
- Handle **both**: `?code` → `exchangeCodeForSession(code)`; `?token_hash` + `?type` → `verifyOtp({ type, token_hash })`. Keep the existing `access_token`/`refresh_token` → `setSession` fallback.
- **Capture the error** from the exchange/verify (the current code ignores it). On any error, or when no recognized params are present, redirect to **`/auth/login`** — never to `next`.
- `next`: default `/dashboard`. **Validate it is an internal path** (starts with a single `/`, not `//` or a scheme) — otherwise use `/dashboard` (open-redirect guard; FERPA app).
- When `type === 'recovery'` (reset flow), redirect to **`/auth/set-password`** regardless of `next`. Otherwise honor the validated `next`.

### 2. Create `app/auth/set-password/page.tsx` (R4)
- Client page modeled on `force-reset/page.tsx`. Requires a session (`getUser()` else `router.replace('/auth/login')`). `updateUser({ password })` (min-length + confirm match, same as force-reset) → `POST /api/auth/clear-must-change` → `refreshSession()` → proceed to `/dashboard`. Copy should suit both new coaches and resets ("Set your password"). Reuse `clear-must-change`; add no new API route.

### 3. Modify `middleware.ts` — point the gate at set-password (R4)
- Change the `must_change_password` redirect target from `/auth/force-reset` to **`/auth/set-password`**. Leave `force-reset/page.tsx` in place (not deleted). Matcher stays `/dashboard/:path*` (set-password lives under `/auth`, so it stays reachable — no loop). The server-side setting of `must_change_password=true` on OTP/recovery accounts lands in later tasks (4/6); Task 3 only provides the gate + page + callback.

## Tests (Vitest — `**/*.test.ts`, run via `pnpm test:unit`; model mocking on `app/api/admin/archive/run-season/route.test.ts`)
- **`app/auth/callback/route.test.ts`:** bad/failed code → redirect `/auth/login` (assert Location, and NOT `next`); `token_hash` + `type=recovery` success → redirect `/auth/set-password`; a valid `?code` with `?next=/dashboard` → redirect `/dashboard`; a hostile `next` (e.g. `//evil.com` or `https://evil.com`) → redirect `/dashboard`. Mock `@/lib/supabase/server` `createServerClient` to return an `auth` with `exchangeCodeForSession`/`verifyOtp`/`setSession`.
- **`middleware.test.ts`:** mock `@/lib/supabase/middleware` `createMiddlewareSupabase`; a `/dashboard` request with a user carrying `app_metadata.must_change_password=true` → redirect `/auth/set-password`; no user on `/dashboard` → `/auth/login` (existing behavior guard).
- **set-password page:** add a jsdom component test for the no-session → `/auth/login` redirect if practical (mock `@/lib/supabase/client` + `next/navigation`); if a page test is impractical in this harness, say so in the report and note it as manual-verify — do not force a brittle test.

## Guardrails
- `getUser()` only for authz; no `getSession()`. `@supabase/ssr` only; no inline `createClient`. No PII / no env-var names in logs or errors. Internal-path redirect guard on `next`.

## Verification split
Codex authors + runs `pnpm test:unit` (new tests green; full-suite delta only the known 9 baseline announcement/recipient mocks) **and** `pnpm lint` (changed files clean). No dev branch — pure app code. End-to-end (real email link) is deferred until the registration form (Task 4) is wired; note that in the report. Claude audits the diff + tests on commit.

## Reporting
Write `coachreg-task3-report.md` (STATUS / Files / Commit / Verification / Notes), commit on `feat/coach-self-registration` with `feat(auth): dual-mode callback + set-password page + must-change gate`, put the hash in the report, then wait for `coachreg-task3-review.md`. Do not start the next task.
