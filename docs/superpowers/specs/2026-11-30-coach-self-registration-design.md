# Coach Self-Registration + Self-Service Password Reset — Design

**Date:** 2026-11-30
**Author:** Scott Young (with Claude)
**Status:** v3 — approved (builder-check revisions §10; R3 + prod origin confirmed 2026-11-30)

---

## 1. Intent & Why

Streamline coach onboarding and recovery for both coaches and admins. Today a coach can
only register if an admin has already approved them in Monday.com (the `verify-coach`
gate), and password resets are **admin-initiated only** (an admin generates a temp
password and hands it over). We are replacing both with self-service:

- A new **Register** option on the login screen that recreates the IEMCC coach
  registration form (`https://syned.fillout.com/iemcc-coach`), confirms the coach's email,
  then has them set a password — after which they're an active coach.
- This registration becomes the **new coach profile** and is **pushed to Monday**
  (create a new record or update an existing one), inverting Monday from a gate into a
  sync target.
- **Standard self-service password reset** ("Forgot password?") so existing coaches can
  reclaim their accounts. This is an explicit **policy change** from "admin-initiated
  only"; the auth source-of-truth doc is updated as part of the work.

## 2. Goals

- New **Register** flow on the login screen recreating the Fillout form's fields.
- **Verify email → set password → active coach**, instant access (`is_approved = true`),
  no separate admin approval step.
- **Monday upsert** (create or update the coach record) on registration; remove the
  `verify-coach` approval gate.
- **Self-service password reset** via the sanctioned Supabase recovery flow, reusing one
  set-password page for both first-set and reset.
- Persist the full form: identity fields on `profiles`, application extras in a
  `registration_meta jsonb` column; mirror to Monday.
- Update the auth SOT doc to the new policy.

## 3. Non-Goals

- Admin approval / moderation queue for new coaches (explicitly instant access).
- Changing competitor, student, or admin auth; changing the `must_change_password`
  force-reset mechanism (it stays for the admin-reset fallback).
- Collecting payment for the registration fee in-app (the fee **option** is captured;
  actual payment is out of scope).
- Replacing the in-app logged-in password change in `dashboard/settings`.
- SMTP provisioning — the user has already configured SMTP in Supabase Auth; this work
  only wires the flows and verifies templates/redirect URLs.

## 4. Anti-Goals (failure even if it "works")

- A registration path that grants dashboard access **without** a verified email.
- Leaking Supabase env var names or infra details in client errors.
- Using `getSession()` for any authorization decision (lint-banned).
- A Monday sync failure that blocks or breaks account creation (Monday upsert must be
  resilient / non-blocking, matching today's best-effort side effects).
- A reset flow that logs the user into the dashboard without them setting a new password.

## 5. Constraints

- Next.js 15 App Router + `@supabase/ssr`; middleware gates `/dashboard/*` via `getUser()`;
  `getSession()` is ESLint-banned in `app/api/**`, `route.ts`, `middleware.ts`.
- Email confirmation is currently OFF in `supabase/config.toml`; SMTP is configured in the
  hosted Supabase Auth project (per the user). The flows rely on Supabase Auth email
  (magic-link / recovery templates), not the app-level SendGrid used elsewhere.
- Profile rows are created by a DB trigger `handle_new_user` (reads
  `auth.users.raw_user_meta_data`, defaults `is_approved = true`) **and** by
  `/api/coaches/register`; any change must keep these two consistent (no PK-collision
  breakage).
- `must_change_password` lives only in `auth.users.app_metadata` (JWT), not a column.
- Migrations are idempotent SQL applied by hand in the Supabase SQL editor.
- FERPA: no PII in logs or error messages.

## 6. Approaches Considered

There is essentially one sound approach given the repo and Supabase's sanctioned flows;
the alternatives were rejected:

- **Verify-then-set-password via email OTP signup (CHOSEN).** The register form calls
  `signInWithOtp({ email, options: { shouldCreateUser: true, data: <form fields>,
  emailRedirectTo: /auth/callback?next=/auth/set-password } })`. This creates the (email-
  unconfirmed) user with the form data in `user_metadata`, emails a verification link; on
  click, the existing `/auth/callback` exchanges the code and the coach lands on a
  **set-password** page (`updateUser({ password })`). Matches "confirm email, *then*
  prompt for password" exactly, and reuses `/auth/callback`.
- **`signUp({email, password})` with confirmations ON** — rejected: requires the password
  *before* email confirmation, contradicting the requested order.
- **`admin.inviteUserByEmail` / `generateLink`** — rejected: admin-initiated semantics and
  more moving parts than needed for self-service.

**Password reset:** `resetPasswordForEmail(email, { redirectTo:
/auth/callback?next=/auth/set-password })` → recovery email → `/auth/callback` → the same
set-password page. One `/auth/set-password` serves both first-set and reset.

## Prior Art and Sanctioned Primitives

_Prior Art & Sanctioned Primitives._

Capabilities audited: (a) create a coach account whose email is verified before access;
(b) let the coach set a password after verification; (c) logged-out self-service password
reset; (d) send auth emails; (e) persist rich form data + mirror to Monday.

Leveraged components: Supabase Auth (`@supabase/ssr`, `signInWithOtp`,
`resetPasswordForEmail`, `updateUser`, `exchangeCodeForSession`, email templates, SMTP),
Postgres (`handle_new_user` trigger, jsonb), the repo's existing `/auth/callback` route and
`MondayClient`.

Current official docs and sanctioned primitives (verified 2026-11-30 via Supabase docs):

- **Passwordless / email OTP sign-in** (`/docs/guides/auth/auth-email-passwordless`):
  `signInWithOtp({ email, options: { shouldCreateUser, data, emailRedirectTo } })` is the
  sanctioned way to create-and-verify a user by email without a password up front. → the
  registration verify step.
- **Password-based auth** (`/docs/guides/auth/passwords`) + **`resetPasswordForEmail`**
  (`/docs/reference/javascript/auth-resetpasswordforemail`): the sanctioned recovery flow
  is `resetPasswordForEmail(email, { redirectTo })` → recovery email → session on the
  redirect → `updateUser({ password })`. → both the first-set and the reset.
- **Customizing email templates** (`/docs/guides/local-development/customizing-email-templates`)
  + redirect URLs: confirm the magic-link and recovery templates and the production
  redirect allow-list include `/auth/callback`.
- **`@supabase/ssr` SSR client + `getUser()` middleware**: the repo standard (per its auth
  SOT and the supabase-auth skill); we do **not** switch middleware to `getClaims()` —
  the SOT mandates `getUser()`.

Repository precedent: `app/auth/callback/route.ts` already does
`exchangeCodeForSession`/`setSession` (dormant, ready); `app/auth/force-reset` +
`/api/auth/clear-must-change` show the `updateUser({password})` + `refreshSession` pattern;
`app/auth/register` + `/api/coaches/register` show signUp + profile-create + Monday/MetaCTF
side effects; `handle_new_user` builds `profiles` from `user_metadata`.

Custom mechanisms approved: none beyond composing the above. The only new logic is a
`MondayClient` **upsert** (create-or-update) — an addition alongside the existing
`getCoachByEmail`, not a new integration.

Prohibited reinventions: no hand-rolled token/verification scheme (use Supabase OTP +
recovery); no magic-link-based *forced* reset (the SOT's caution stands — recovery uses
`resetPasswordForEmail`, not sign-in magic links); no `getSession()` authorization; no
inline `createClient` (use the repo's `@/lib/supabase/*` factories); no new email transport
(reuse Supabase Auth SMTP).

## 7. The Design (decided)

### 7.1 Registration flow
1. **Register** link on `app/auth/login`. New `app/auth/register` (replacing the Monday-
   gated flow) renders the Fillout fields: identity (first/last/email/mobile), school
   (org type, shipping-address choice, participated-before, experience multi-select),
   verification checkboxes (all-18, Live Scan, Mandated Reporter), fee option, comments.
2. Submit → client `signInWithOtp({ email, options: { shouldCreateUser: true,
   emailRedirectTo: <origin>/auth/callback?next=/auth/set-password, data: { role:'coach',
   first_name, last_name, school_name, mobile_number, registration_meta:{…},
   live_scan_completed, mandated_reporter_completed } } })`. Email-uniqueness pre-check via
   the existing `/api/validation/email`.
3. `handle_new_user` trigger creates the `profiles` row from `user_metadata`
   (`is_approved = true`), including the new columns + `registration_meta` jsonb.
4. Coach clicks the emailed link → `/auth/callback` exchanges code → redirect to
   `/auth/set-password`.
5. `/auth/set-password` (authenticated via the recovery/OTP session) → `updateUser({
   password })` → `POST /api/coaches/register` finalizes: **Monday upsert** (create/update)
   + MetaCTF side effects + `activity_logs` → redirect to `/dashboard`.

### 7.2 Password reset flow
- "Forgot password?" on `app/auth/login` → new `app/auth/forgot-password` →
  `resetPasswordForEmail(email, { redirectTo: <origin>/auth/callback?next=/auth/set-password })`.
- Email → `/auth/callback` → `/auth/set-password` → `updateUser({ password })` → dashboard.
- Existing coaches reclaim accounts this way. Admin-reset route + force-reset stay as a
  fallback.

### 7.3 Data model (migration)
- Add to `public.profiles`: `organization_type text`, `registration_meta jsonb` (holds
  experience[], participated_before, fee_option, shipping_address_choice, comments,
  all_students_over_18, and any Fillout extras), plus any missing identity column.
  Attestations map to existing `live_scan_completed` / `mandated_reporter_completed`.
- Update `handle_new_user` to copy the new fields from `raw_user_meta_data` (idempotent
  `CREATE OR REPLACE`).

### 7.4 Monday sync
- Add `MondayClient.upsertCoach(profile)` — create a record or update the existing one
  (matched by email / `monday_coach_id`). Called from `/api/coaches/register` finalize,
  best-effort (failure logs + warns, never blocks account creation). The `verify-coach`
  gate is removed from the registration path.

### 7.5 Config / hosted project
- Confirm Supabase Auth: magic-link + recovery email templates enabled; `enable_signup`
  on; redirect allow-list includes the production domain `/auth/callback` (+ localhost).
  `supabase/config.toml` updated to mirror (email confirmations/templates), though the
  hosted project settings are authoritative (SMTP already set by the user).

### 7.6 SOT update
- Rewrite `docs/source-of-truth/architecture/authentication-standards.md` "Password reset
  flows": document self-service registration (OTP verify → set password) and self-service
  reset (`resetPasswordForEmail`), keep `getUser()`/RLS/`must_change_password` invariants,
  note admin-reset as fallback.

## 8. What's Left to the Builder

- The set-password page UX (shared component), form validation (Zod), and the exact
  Fillout field widgets (incl. the "Registration Fee Option" values + any conditional
  address fields — capture from the live form at build time).
- Exact `registration_meta` shape and the `MondayClient.upsertCoach` field mapping /
  Monday column ids.
- Whether to keep `/api/coaches/register`'s hardcoded `region:'IE'` or derive it.

## 9. Open Questions for Scott

1. **Fee option values + conditional address fields:** the live Fillout form's
   "Registration Fee Option" choices and any address sub-fields weren't fully enumerable;
   confirm or I capture them from the form at build time. (Default: capture at build time.)
2. **MetaCTF coach provisioning:** today registration also creates a MetaCTF user. Keep
   that in the new finalize step? (Default: keep, best-effort.)

## 10. Builder-check revisions — must-fix before build (verified vs live 2026-11-30)

A builder-check review found correctness/security holes in §7's happy path; all verified
against the live trigger + `profiles` constraints (PK(id), UNIQUE(email),
UNIQUE(monday_coach_id)). Resolutions:

- **R1 — Profile ownership (collision).** The `on_auth_user_created` trigger creates the
  `profiles` row at OTP user-creation (form submit), so `/api/coaches/register`'s `.insert`
  + `assertEmailsUnique` collide every time. Fix: the trigger **owns** profile creation;
  the finalize step **updates** (or no-ops) the existing row and skips the uniqueness check
  for the caller's own `user.id`.
- **R2 — `monday_coach_id` breaks coach #2.** Trigger coalesces it to `''` under
  UNIQUE(monday_coach_id); the 2nd self-registrant collides and the trigger's
  `EXCEPTION WHEN OTHERS` swallows it → an auth user with **no profile**. Fix: trigger
  coalesces `monday_coach_id` to **NULL** (Postgres UNIQUE allows multiple NULLs — no
  constraint change); self-reg omits it; id is written back in R7.
- **R3 — Privileged-field spoofing (SECURITY).** Trigger reads `role`/`is_approved` from
  client `user_metadata`; OTP metadata is client-controlled → `role:'admin'` mints an
  admin. Fix: **trigger hardcodes `role='coach'` and ignores client `role`/`is_approved`**
  (approval set by policy server-side); self-reg metadata carries only identity +
  `registration_meta`. Blast radius: `/api/admin/create-admin` must then set role via its
  own explicit upsert (`ON CONFLICT (id) DO UPDATE SET role='admin'`) since the trigger no
  longer honors metadata role — included in scope. **(Confirmed by Scott 2026-11-30.)**
- **R4 — Set-password not enforced.** The OTP/recovery session is a full session and
  `/auth/set-password` is outside the `/dashboard` matcher → a coach can reach the
  dashboard without setting a password, and reset becomes passwordless login with the old
  password still valid. Fix: set `app_metadata.must_change_password=true` on the
  OTP/recovery-originated account and **reuse the existing middleware force-reset gate**,
  pointing it at `/auth/set-password`; clear the flag on completion. Set-password handles
  "no session" (→ login); callback must not redirect to `next` when the code/token
  exchange fails.
- **R5 — Callback link style.** `/auth/callback` only handles `?code=`. Make it handle
  **both** `?code` (`exchangeCodeForSession`) and `?token_hash&type` (`verifyOtp`), so it
  works regardless of the hosted email-template style (removes that dependency).
- **R6 — Redirect allow-list.** `redirectTo` values outside the hosted allow-list are
  silently replaced by Site URL, dropping `?next=/auth/set-password`. **Production origin:
  `https://coach.cyber-guild.org`** (confirmed by Scott 2026-11-30). Deploy prereq:
  Supabase Auth → URL Configuration must list `https://coach.cyber-guild.org/auth/callback`
  (+ `http://localhost:3000/auth/callback`); Site URL = `https://coach.cyber-guild.org`.
  The callback handles both link styles (R5), but the allow-list must still include these.
- **R7 — Monday upsert.** `getCoachByEmail` returns null unless status "Completed", there's
  no create-item mutation, and nothing writes the new item id back → "upsert" would
  duplicate on every finalize. Fix: add a create mutation, match existing records by a
  reliable key, and **write the Monday item id back to `profiles.monday_coach_id`** so
  re-runs update rather than duplicate. Best-effort; never blocks account creation.
- **R8 — Flag-clear must prove the password write (SECURITY; added 2026-12-01, Scott's ruling).**
  `/api/auth/clear-must-change` clears `must_change_password` on any valid session without
  verifying a password was written. For OTP/recovery self-service users the flag is the
  **sole** enforcement, so it could be cleared while the account stays passwordless (old
  password still valid). Fix: a server-side `POST /api/auth/set-password` that verifies the
  session (`getUser()`), then writes the password **and** clears the flag atomically via the
  service role `admin.updateUserById(user.id, { password, app_metadata:{…, must_change_password:false} })`.
  The `set-password` page **and** `force-reset` call it; remove `/api/auth/clear-must-change`
  (its only callers are those two pages) so the flag can never be cleared without the password
  landing. Implemented as Task 3.5 (before Task 4 wires the flag).
  - **Flag-gate (added in 3.5):** `set-password` additionally requires `must_change_password=true`
    (403 otherwise), so an ordinary unflagged session can't use it to bypass provider reauth.
    Therefore the flag MUST be set **server-side before** the user reaches set-password:
    admin reset already does (`reset-coach-password`); **Task 4 (registration) and Task 6
    (reset issue) must set it too** — but only from a signal an ordinary session cannot forge:
    a **server-owned signup marker** (registration) and a verified `verifyOtp({type:'recovery',token_hash})`
    (reset). **NOT** from the user-controlled callback `next`/destination and **not** from a PKCE
    code-exchange (Codex's Task 4 catch, 2026-12-01). Recovery/signup email templates must use
    `token_hash`+`type` links (Task 7 deploy prereq). Also: the admin password update can revoke sessions, so the route
    refreshes / re-signs-in and may return `requiresSignIn:true` (pages route such users to login).

- **R9 — Signed recovery purpose removed (2026-12-01, Scott's ruling).** Task 6 added an HMAC-signed, origin- and email-bound purpose (`AUTH_RECOVERY_SIGNING_KEY`) that the callback required before setting `must_change_password` on recovery. Review found it defends only a user converting their own emailed sign-in link into a password set. Possession of the emailed link is already the boundary for any reset, and anyone holding it can verify it against Supabase directly. A stolen key grants nothing by itself, but the key added a secret to manage and a silent failure mode (an unset or mismatched key disables resets). Removed: recovery is authorized by a successful `verifyOtp({ type: 'recovery', token_hash })` alone. R8's rule stands: the flag is never set from the callback destination or a PKCE code exchange.

§7 is superseded by these where they conflict; the implementation plan builds from §10.
