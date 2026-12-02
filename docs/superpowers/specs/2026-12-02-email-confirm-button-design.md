# Email links confirm on a button press — design

Date: 2026-12-02. Status: approved by Scott on 2026-12-02. Builder: Codex. Auditor: Claude.
Evidence: `docs/superpowers/codex/email-link-preopen-evidence.md`.

## Intent

A registration link and a reset link were each opened from Microsoft's network
before Scott could click them. Opening the link spent its one-time token, so the
real click failed. Make opening the link harmless: the token is spent only when a
person presses a button on our page.

## Goals

- `GET /auth/confirm` never verifies a token.
- A person presses one button and lands where they land today (set password,
  dashboard).
- Already-sent emails keep working. The Supabase templates do not change.

## Non-goals

- Typed 6-digit codes.
- Finding out which Microsoft feature opens the links.
- Any change to LearningNuggets.

## Anti-goals

- A page that verifies on load, or from script without a press.
- The token appearing in a log, a referrer or a cached response.

## Approaches considered

1. **Confirm button on our own page (chosen).** Documented by Supabase under
   "Email prefetching". Links and templates stay as they are.
2. **Typed code.** Also documented. Needs new entry screens for registration and
   reset and new templates. Kept as the fallback.
3. **Leave it and investigate the mail side.** Fixes one tenant at best; every
   coach on Microsoft 365 is exposed to the same behavior.

## Design

- `app/auth/confirm/page.tsx` replaces the GET route handler (Next.js does not
  allow a page and a route handler on one path). It reads `token_hash` and `type`.
  Malformed → the existing login error. Otherwise it shows a card in the site's
  dark theme: "Confirm your email" (or "Reset your password" for recovery), one
  button, and the Turnstile widget. It logs `auth_confirm` with
  `outcome: 'presented'` and the same country and region fields as today.
- The page is a public form, so it follows the rule Scott set for Turnstile: the
  button is disabled until the widget returns a token (action `confirm-email`).
- `POST /auth/confirm/verify` does what the GET handler does now: the app checks
  the Turnstile token first, then `verifyOtp`, then the shared return rules, with
  the session cookies set on a 303 redirect. A failed Turnstile check does not
  touch the one-time token; the person returns to the same page to try again.
- `/auth/callback`: a request carrying `token_hash` redirects to `/auth/confirm`
  with the same parameters and verifies nothing. Its `code` and token-pair
  handling is unchanged.
- The page sends `Referrer-Policy: no-referrer` and is never cached.

## Rollout

1. Before merge: one real token through the app's own Turnstile check (still
   unproven). Registering with an address that already has an account does it.
2. Merge and deploy. No Supabase or template change.
3. Scott requests a reset and a registration. Expected log sequence:
   `presented` from wherever the scanner runs, then `presented` and `verified`
   from Scott's location.

**Unproven until step 3:** that the scanner does not press the button. Turnstile
is the guard if it tries. If it still gets through, move to typed codes.

## Source-of-Truth Impact

- Canonical documents consulted: `architecture/authentication-standards.md`,
  `operations/coach-self-registration-deploy-runbook.md`.
- Binding invariants: recovery sets `must_change_password` before any redirect;
  `next` is a same-origin path; failures go to the login error; no token, email
  or address in logs.
- Conflicts discovered: the standard says `GET /auth/confirm` verifies the link.
  This design changes that sentence.
- Required documentation updates: `authentication-standards.md` (return routes,
  bot-protection table row for the confirm page, footer);
  `coach-self-registration-deploy-runbook.md` (step 7: what the coach sees; the
  templates are unchanged); bucket README rows.

## Prior Art and Sanctioned Primitives

Capabilities audited: one-time link verification, scanner-safe confirmation,
bot check on a public form.
Leveraged components: Supabase Auth, Next.js App Router, the Turnstile pieces
shipped in PR #138.

- **Supabase Auth:** Official docs:
  supabase.com/docs/guides/auth/auth-email-templates ("Email prefetching").
  Sanctioned primitive: link to a page in the app; the user confirms with a
  button; `verifyOtp({ type, token_hash })` on the server. Repository precedent:
  `app/auth/confirm/route.ts`, `lib/auth/auth-return.ts`. Deviation: the page
  carries `token_hash` and `type`, as today's links do, in place of the doc's
  `confirmation_url` parameter, so the templates do not change.
- **Next.js:** Official docs: Route Handlers ("there cannot be a `route.js` file
  at the same route segment level as `page.js`"). Sanctioned primitive: a page
  for GET, a route handler on a child path for POST. Deviation: none.
- **Turnstile:** `components/auth/turnstile-widget.tsx`, `lib/auth/turnstile.ts`,
  `lib/auth/turnstile-actions.ts`. Deviation: none.

Custom mechanisms approved:
- none

## Left to the builder

- Card wording and layout within the site's theme.
- Test layout. Required coverage: the page never calls `verifyOtp`; a malformed
  link shows the login error; POST without a valid Turnstile token leaves the
  one-time token unused; POST with one verifies and sets cookies on the redirect;
  recovery still sets the flag first; `/auth/callback` with `token_hash`
  redirects without verifying.
