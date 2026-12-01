# Coach Self-Registration — Task 6: forgot-password page + login links

Task 4 approved (`506e778a`, verified on a dev branch). Branch: **`feat/coach-self-registration`**. One task at a time; report in `coachreg-task6-report.md`; wait for `coachreg-task6-review.md`. Do not start Task 7.

**Read first:** plan **Task 6** (lines 132–146), design **§7.2**. Prior art: `app/auth/login/page.tsx` (already has the Register link from Task 4 — match its style/`Link` pattern), `app/auth/register/page.tsx` / `app/auth/set-password/page.tsx` (client-page + `@/lib/supabase/client` pattern), the Task 3 callback (recovery path) + Task 3.5 set-password route.

## Deliverables

### 1. Create `app/auth/forgot-password/page.tsx` (client)
- Email input → `supabase.auth.resetPasswordForEmail(email, { redirectTo: `${window.location.origin}/auth/callback?next=/auth/set-password` })`.
- **No account-existence disclosure:** always show the same generic success ("If an account exists for that email, we've sent a reset link") regardless of whether the email exists or the call errors on an unknown address. Don't reveal validity. Basic email-format validation only.
- Match the login page's visual style.

### 2. Modify `app/auth/login/page.tsx`
- Add a **"Forgot password?"** `Link` → `/auth/forgot-password`, alongside the existing Register link, matching the existing style.

## How it ties in (no flag code needed here)
The recovery flow already works end-to-end via earlier tasks: recovery link → `/auth/callback` `verifyOtp({type:'recovery'})` sets `must_change_password` (Task 4) → `/auth/set-password` → atomic set + clear (Task 3.5). **Deploy prereq (Task 7, do not apply):** the **recovery email template must send `token_hash`+`type=recovery`** (not a `?code=` PKCE link) — otherwise the callback can't attest recovery and the set-password gate will 403. Add this to the Task 7 notes.

## Optional hardening (your signed recovery-purpose idea) — your call, not required
Your proposed server-issued, account-bound, expiring **signed purpose** marker (never returned to the caller) defends against GoTrue's shared magic-link/recovery token class. **In this app we issue no magic-link sign-ins**, so there's no magic-link token to abuse and the practical risk is low. Treat it as optional: implement it only if it stays simple; otherwise note it in the report as a documented future hardening and skip it. Don't block Task 6 on it.

## Tests (Vitest; `pnpm test:unit`)
- **forgot-password page:** calls `resetPasswordForEmail` with the correct `redirectTo`; renders the generic success and does not disclose account existence on an unknown/errored email. (Happy DOM + Testing Library, as in `set-password/page.test.tsx`.)
- **login page:** renders both the "Forgot password?" and Register links to the right hrefs. (Extend the existing `app/auth/login/page.test.tsx`.)

## Guardrails
- `@supabase/ssr` client pattern; no `getSession()` authz; no PII / no env-var names in logs or errors. Generic, non-disclosing messaging.

## Verification split
Codex authors + `pnpm test:unit` (new/updated green; full-suite delta only the known 9 baseline mocks) + `pnpm lint` (changed files clean). No dev branch. Claude audits the diff + tests on commit.

## Reporting
Write `coachreg-task6-report.md` (STATUS / Files / Commit / Verification / Notes — incl. whether you did the optional hardening). Commit on `feat/coach-self-registration` with `feat(auth): self-service forgot-password + login links`, hash in the report, then wait for `coachreg-task6-review.md`. Do not start Task 7.
