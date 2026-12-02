# Turnstile on public forms — design

Date: 2026-12-02. Status: awaiting Scott's approval. Builder: Codex. Auditor: Claude.

## Intent

Bots can reach every unauthenticated form on the coach dashboard today, and the
Supabase Auth endpoints behind three of them accept requests from anyone holding
the public key. Put a Cloudflare Turnstile check in front of each one, enforced
where a bot cannot route around it.

## Goals

- Every form a signed-out visitor can submit requires a Turnstile token.
- Sign-in, registration and password-reset requests are rejected by Supabase Auth
  itself when the token is missing (Scott's ruling, 2026-12-02: "Supabase enforces").
- Forms that never touch Supabase Auth are checked by the app server.
- Turning the Supabase setting on breaks no existing flow.

## Non-goals

- Rate limiting. Coach has none on these routes; that is separate work.
- The Fillout survey pages (`/certificate/claim/[token]`, `/coach-survey/[id]`).
  The form is Fillout's iframe; Turnstile cannot go inside it.
- Upgrading `@supabase/supabase-js` (installed 2.49.4).
- Moving the Turnstile secret to Vault. It follows the other secrets later.

## Anti-goals

- A widget that only decorates: any route that accepts the request without a
  verified token is a failure.
- Spending one token twice. Tokens are single-use; a second check fails the
  request (Cloudflare: `timeout-or-duplicate`).
- Student names, emails or tokens in logs or error bodies.

## Approaches considered

1. **Supabase enforces, app checks the rest (chosen).** Supabase Auth's Turnstile
   protection covers `/token`, `/otp`, `/recover`, `/signup`, `/resend`. The app
   server runs `siteverify` only for requests that do not reach those endpoints.
   Cannot be bypassed by posting to Supabase directly. Cost: every caller of
   those endpoints needs a token, including two signed-in password steps.
2. **Match LearningNuggets exactly.** App server routes verify; Supabase's setting
   stays off. Same code in both projects, but direct posts to Supabase Auth skip
   the check. Rejected for that gap.

## Surfaces

| Form | Request | Action stamp | Verified by |
|---|---|---|---|
| `/auth/login` | browser `signInWithPassword` | `login` | Supabase |
| `/auth/register` | new `POST /api/auth/register` | `register` | Supabase, or app on the conflict path |
| `/auth/forgot-password` | `POST /api/auth/forgot-password` | `forgot-password` | Supabase |
| `/auth/set-password`, `/auth/force-reset` (signed in) | `POST /api/auth/set-password` | `set-password` | Supabase, only if the sign-in fallback runs |
| `/dashboard/settings` change password (signed in) | browser `signInWithPassword` | `change-password` | Supabase |
| `/admin-setup` | `POST /api/admin/create-admin` | `admin-setup` | app |
| `/update-profile/[token]` | `PUT …/update`, `POST …/send-participation` | `profile-update`, `send-participation` | app |

The two signed-in rows are in scope only because they call the same Supabase
sign-in endpoint and would break when the setting is turned on.

### Behavior each form shares

- The submit control is disabled until the widget returns a token.
- After every attempt, success or failure, the widget is reset and the token
  cleared. Expiry and error callbacks clear the token.
- The widget shows a retry control if it has not answered in 20 seconds
  (LearningNuggets' `TurnstileWidget`).
- A missing site key renders a visible "verification unavailable" state. The form
  never submits without a token.

### Registration

Today the browser calls `/api/validation/email` (unauthenticated, answers whether
an email exists) and then `signInWithOtp`. One token cannot cover two checks.

New `POST /api/auth/register` takes the form fields and the token, then:

1. Validates the body with the registration Zod schema (moved to `lib/validation`).
2. Runs the existing coach-registration conflict check.
3. Conflict: the app verifies the token; invalid → 403, valid → 409.
4. No conflict: calls `signInWithOtp` with `options.captchaToken` on a
   publishable-key server client. Supabase redeems the token.
   `captcha_failed` → 403.

Both 403 responses carry the same body. The `coach_registration` branch of
`/api/validation/email` is removed; its signed-in branch is unchanged.

### Forgot password

The page sends the token; the route forwards it as `captchaToken` to
`resetPasswordForEmail`. Missing token → 400. `captcha_failed` → 403. Every other
outcome stays 202 so the response never shows whether the account exists.

### Set password

The page sends a token; the route uses it only for its existing
`signInWithPassword` fallback. With no token the fallback is skipped and the
route returns its existing `requiresSignIn: true`.

### Admin setup and profile link

The app verifies the token first, before the admin key or any database work:
success, hostname equal to the request host, and the expected action. Failure →
403. `verify-access` and `validate-parent-email` are not gated: the first only
compares a hash, the second runs on blur and already requires an active profile
token. The profile page uses one widget; each of its two submit actions takes a
fresh token. A successful save clears the link token, so the reachable order is
send the agreement, then save. The link lifecycle does not change.

## Configuration

- `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` (LearningNuggets' names).
- Production: a new coach widget, Managed mode, hostname `coach.cyber-guild.org`.
  The same secret goes in Vercel (Production only, sensitive) and in Supabase.
- Preview and Development: Cloudflare's published always-pass test keys.
  Supabase preview branches keep CAPTCHA off, so they ignore the token.
- The server helper rejects every request when the secret is unset.
- Cloudflare's test secret always answers `hostname: "example.com"` with no
  `action` (documented under Testing; observed 2026-12-02). The helper skips the
  hostname and action checks only when `VERCEL_ENV` is not `production` and the
  configured secret is that published test secret. Production always enforces
  both, so a test secret set there by mistake fails closed.
- Production site key (public): `0x4AAAAAAGc3nTPbnJk3I0pR`, created by Scott
  2026-12-02. Scott enters the secret in Vercel and Supabase himself; it never
  passes through chat or the repository.

## Rollout

1. Scott creates the widget and stores the keys. Claude sets the test keys.
2. Merge. Forms send tokens; app-verified routes enforce at once; Supabase still
   ignores the token.
3. Claude checks production: widgets render; app-verified routes return 403
   without a token.
4. Scott enables Turnstile under Supabase → Authentication → Bot and Abuse
   Protection.
5. Claude checks that Supabase rejects sign-in, OTP and reset requests without a
   token; Scott signs in, requests a reset and registers through the forms.
6. Rollback at any point after step 4: turn the Supabase setting off.

**Unproven until step 5:** two routes forward the browser's token to Supabase
from the server, so Supabase reports the server's address to Cloudflare as
`remoteip`. Cloudflare documents `remoteip` as optional and does not say a
mismatch fails validation. If it does fail, those two calls move to the browser.

## Source-of-Truth Impact

- Canonical documents consulted: `architecture/authentication-standards.md`,
  `operations/coach-self-registration-deploy-runbook.md`,
  `security-and-compliance/README.md`.
- Binding invariants: server authorization uses `getUser()`; no PII in logs or
  errors; `must_change_password` stays server-owned; reset responses do not
  reveal whether an account exists.
- Conflicts discovered: none.
- Required documentation updates:
  - `authentication-standards.md`: new bot-protection section (surface table,
    who verifies, single-use and forward rules, fail-closed rule); footer.
  - `coach-self-registration-deploy-runbook.md`: Supabase CAPTCHA setting, the two
    variables, widget hostname, rollout and rollback.
  - `security-and-compliance/README.md`: Cloudflare Turnstile runs on the public
    student profile page and receives the visitor's address and browser signals,
    no student record fields.
  - Bucket README status tables. `CLAUDE.md` is git-ignored and local; Claude
    adds its pointer line there after the merge, outside the pull request.

## Prior Art and Sanctioned Primitives

Capabilities audited: widget rendering, token verification, Auth-endpoint
enforcement, current-password check, test keys.
Leveraged components: Cloudflare Turnstile, `@marsidev/react-turnstile`, Supabase
Auth, LearningNuggets.

- **Cloudflare Turnstile:** Official docs:
  developers.cloudflare.com/turnstile/get-started/server-side-validation,
  …/troubleshooting/testing. Sanctioned primitive: `POST
  challenges.cloudflare.com/turnstile/v0/siteverify`; check `success`, `hostname`,
  `action`; published test keys. Repository precedent: none. Deviation: none.
- **`@marsidev/react-turnstile`:** Official docs: Cloudflare community resources
  ("Cloudflare recommends") and Supabase's CAPTCHA guide. Sanctioned primitive:
  `<Turnstile siteKey onSuccess onExpire onError options={{ action }} />` with
  `ref.reset()`. Repository precedent: none. Deviation: none.
- **Supabase Auth:** Official docs: supabase.com/docs/guides/auth/auth-captcha;
  source `supabase/auth` `internal/api/api.go`, `middleware.go`. Sanctioned
  primitive: project CAPTCHA setting plus `options.captchaToken` on
  `signInWithPassword`, `signInWithOtp`, `resetPasswordForEmail` (present in
  installed auth-js 2.69.1). Supabase checks `success` only, skips the check for
  service-role callers and for refresh and PKCE grants. Deviation: none.
- **Supabase `updateUser({ current_password })`:** Official docs:
  supabase.com/docs/guides/auth/passwords. Would remove the settings page's
  sign-in call. Deviation: not used; it needs supabase-js 2.102.0+, and the
  upgrade is out of scope. The settings form gets a widget instead.
- **LearningNuggets (`ce9b6f6ed`):** `src/components/auth/TurnstileWidget.tsx`,
  `src/lib/auth/turnstile.ts`, `src/lib/auth/turnstile-actions.ts`. Port these
  three. Deviation: tokens bound for Supabase are not verified by the app.

Custom mechanisms approved:
- none

## Left to the builder

- Widget placement and styling on each form (slate palette, dark theme).
- Whether the profile page resets one widget or mounts two.
- Test layout. Required coverage: the helper (success, hostname, action, missing
  secret, network failure); each app-verified route rejects a missing or wrong
  token; the register route redeems the token once on each path and returns the
  same 403 body; forwarded tokens are never also verified by the app.
- Any test or script that signs in with a password against a project where
  CAPTCHA will be on.
