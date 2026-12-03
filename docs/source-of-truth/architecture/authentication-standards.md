# Authentication Standards

This project uses Supabase Auth with Next.js (App Router) on top of [`@supabase/ssr`](https://www.npmjs.com/package/@supabase/ssr). All Supabase-client construction goes through a thin project-internal wrapper layer at `lib/supabase/{server,browser,middleware,scoped-server}.ts` so future env or package changes are a one-file edit instead of a repo-wide sweep. The following rules are mandatory for security (FERPA) and consistency.

## Wrapper layer (canonical entry points)

All Supabase clients are built via these factories. Do not call `@supabase/ssr` or `@supabase/supabase-js` directly outside the wrapper layer.

| Factory | Import from | Purpose |
|---|---|---|
| `createServerClient()` | `@/lib/supabase/server` | Session-context client for Server Components and Route Handlers. Reads cookies via `next/headers`. |
| `createBrowserClient()` | `@/lib/supabase/browser` | Browser-side client for `'use client'` components. Reads cookies via `document.cookie`. |
| `supabase` (singleton) | `@/lib/supabase/client` | Pre-built `createBrowserClient()` instance. Use for typical client-component reads. |
| `createMiddlewareSupabase(request)` | `@/lib/supabase/middleware` | Middleware client. Returns `{ supabase, response(), redirect(url) }`; the `redirect` helper preserves auth cookies set during session refresh. |
| `createScopedServerClient(role)` | `@/lib/supabase/scoped-server` | Server-only, production-bound workload client. Uses the publishable key and a verified KMS bearer. No cookies or session persistence. |
| `getServiceRoleSupabaseClient()` | `@/lib/supabase/server` | Cached legacy service-role client. Existing allowlisted flows use it during cutover. It bypasses RLS. |

**Key resolution (handled inside the wrappers, not at call sites):**
- Browser-side / session-context: `NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY` preferred, `NEXT_PUBLIC_DB_SUPABASE_ANON_KEY` legacy fallback.
- Service-role: `DB_SUPABASE_SECRET_KEY` preferred, `DB_SUPABASE_SERVICE_ROLE_KEY` and `SERVICE_ROLE_KEY` legacy fallbacks. Read via `lib/jobs/env::readEnv` so the helper works in both Node (Next.js) and Deno (Edge functions).

The legacy fallbacks in both chains are no-ops as of the 2026-05-03 rotation revoke; they remain only as safety nets in case the modern key isn't yet present in some environment.

## Server-side rules (Routes, Middleware, RSC)

- Authenticate each handler before reading or modifying protected data, invoking a paid integration, or starting expensive work. For user routes, call `supabase.auth.getUser()` first and enforce record ownership or the required role. Use 401 when authentication is missing, 403 when the verified caller lacks permission, and error bodies that contain no personal data.
- Use `supabase.auth.getUser()` for authenticated user data.
  - Do not use `supabase.auth.getSession()` to drive authorization decisions. It reads from storage (cookies) and is not authenticated by the Auth server.
  - The ESLint override rejects both `auth.getSession()` and `supabase.auth.getSession()` in `app/api/**/*.{ts,tsx}`, `app/**/route.ts`, and `middleware.ts`.
- Use the `user.id` returned by `getUser()` for queries and functions that act on an established session.
- Keep RLS enabled and write queries to respect RLS. RLS remains the last line of defense.
- Use the cookie-bound `createServerClient()` for human requests covered by existing RLS. Use `createScopedServerClient(role)` for scoped workload operations. Resolve the role in trusted server code after the operation's admission check.
  - The scoped client is bound to the production Supabase project. The `coach_app` and `coach_admin` roles have separate Vercel KMS issuers and pinned subjects. The runtime verifies ES256, issuer, subject, role, audience, and an active lifetime of at most five minutes before sending a bearer. It refreshes during the last minute and shares concurrent mints only within the same role.
  - Unavailable identity returns a typed error with a fixed message. Callers map it to a fixed 503 or a retryable job outcome. Development and preview fail closed. The scoped client has no credential fallback.
  - `coach_ingress` has its own Production issuer and reads only its named inbound verifiers. After the corresponding proof passes, it executes the fixed SendGrid, Zoho Sign and Fillout event routines. The Zoho callback queues completion. The Fillout callback records survey admission and queues enrichment when answers are missing. The claimed `coach_app` worker has USAGE on `storage` and insert-only access to `storage.objects` under the live claim reservation policy for the exact private `signatures` bucket object. The two application workload identities use readers after the operation's admission check. Later batches move application data callers. The legacy client bypasses RLS and its uses may only decrease under the credential allowlist.
- Middleware gating:
  - Gate `/dashboard/*` with verified `getUser()`.
  - Enforce administrative access by checking `profiles.role` for `admin`.
  - Send users whose `user.app_metadata.must_change_password` is set to `/auth/set-password` before serving `/dashboard/*`.

### Team-image admin metadata

The team-image preload and status routes use the cookie-bound session that verified the caller and their admin profile. Existing admin RLS policies cover cross-coach teams, memberships, candidates, and queue counts. Preload creates pending placeholders only for imageless teams missing a pending candidate. Status keeps the existing filters for populated imageless teams, pending candidates, and active image jobs. A failed database operation returns a fixed error.

### Routes that operate without a user session

| Route or flow | Required check |
|---|---|
| `/auth/callback` | The Auth provider verifies the OTP or exchanges the sign-in code. Only provider-verified recovery can set the password-change flag. |
| `POST /api/auth/forgot-password` and registration-purpose `POST /api/validation/email` | Accept one formatted email to start recovery or registration. Recovery returns a generic confirmation. The registration precheck returns availability only. Registration finalization requires the verified Auth user. |
| `GET /api/competitors/profile/[token]` | The server-only `coach_app` routine verifies an exact 64-character lowercase hexadecimal token with a future expiration and reads the twelve form fields in one statement. The response uses `Cache-Control: no-store`. Missing, malformed and expired links return the same 404. |
| `PUT /api/competitors/profile/[token]/update` | Verify Turnstile before the scoped profile lookup. The `coach_app` save routine locks the active link, checks the observed parent address and normalized personal-email conflicts, and atomically saves editable fields, derives status, clears the link and queues eligible onboarding. The response contains a success message or a fixed error and uses `Cache-Control: no-store`. |
| `POST /api/validate-parent-email` | The server-only `coach_app` lookup verifies the same token shape and expiry and returns the competitor ID to the calling server. Parent-email validation accepts the token in the POST body and calls the provider only after verification. |
| Competitor profile participation endpoint | Verify Turnstile before the server-only `coach_app` admission call. That call locks the exact unexpired adult link and reserves one send. The backend uses the reservation handle to record a successful provider send or release a failed attempt. The browser receives only success or an error with `Cache-Control: no-store`. |
| Certificate claim and download, shared analytics, and coach survey links | Require a valid claim token or active share token. The coach survey page checks that the supplied profile identifier belongs to a coach before rendering the survey or its completion state. |
| Zoho Sign webhook | Verify the provider HMAC before changing records. The unsigned verification request only receives an acknowledgment. |
| Fillout certificates webhook | Verify the configured secret before the single `coach_ingress` survey admission call. The callback returns fixed counts or a fixed error. |
| `/api/jobs/run` and internal integration routes | Check the configured scheduler bearer credential or the route's internal shared credential before loading jobs or protected data. |
| `GET /api/internal/sync` and `POST /api/internal/sync` | Require the configured `INTERNAL_SYNC_SECRET` as a bearer credential or in `x-internal-sync-secret`. Admin requests use the verified `trigger-sync` endpoint to enqueue the existing worker. |
| `POST /api/admin/create-admin` | Compare the presented bootstrap key with the configured hash before account creation. |

The general `/api/validation/email` route verifies the user before minting a scoped `coach_app` token. The lookup rechecks that the actor is a current coach or admin. It compares up to two submitted addresses of at most 254 characters with `profiles.email`, `competitors.email_personal`, and `competitors.email_school` after lowercasing and trimming both sides. A conflict returns only the zero-based positions in the submitted list. Each actor may exclude their own profile. A coach may exclude their own competitors, and an admin may exclude any competitor.

Zoho agreement downloads and report-card PDFs require the record's owning coach or an admin. The release downloader accepts an agreement ID and a signed or manual file selector. It reads the file path from the authorized agreement and uses a generic response filename. The browser assigns the download name from data it already holds.

### Server-owned profile columns

- The `guard_profile_privileged_columns` trigger protects `profiles.role`, `profiles.is_approved`, and `profiles.monday_coach_id`. After creation, changes to these fields go through trusted service-role workflows. The database also permits trusted Auth triggers and migrations to write them.
- Verified authenticated API callers can update fields allowed by RLS and retain existing values for the protected fields. Any change to a protected value is rejected with SQLSTATE `42501`. API-created profiles must have role `coach`, approval unset or false, and a NULL Monday association.
- User-scoped profile upserts must omit the server-owned columns. PostgreSQL checks the proposed insert row before applying the update on a conflict.
- Application account removal deletes the Auth user through the server. Signed-in and anonymous callers lack permission to delete or truncate `public.profiles` because profile deletion cascades to competitors, teams, and their related records.

### Server-owned agreements

Direct API writes to `public.agreements` require a trusted server route or job. The database withdraws `INSERT`, `UPDATE`, `DELETE`, and `TRUNCATE` from `PUBLIC`, `anon`, and `authenticated`. Existing `SELECT` grants and owner/admin RLS policies govern reads. Signed files in the private `signatures` bucket are served through the authorized download route. Apply schema changes through the tracked migration ledger so legacy SQL scripts cannot restore removed grants.

### Database function exposure

The application uses the Supabase REST and Auth surfaces. B3x disables the unused GraphQL API by dropping `pg_graphql`, which exposes database objects through the request role. The five existing public application views run with their callers' privileges and row policies. [Supabase GraphQL extension documentation](https://supabase.com/docs/guides/database/extensions/pg_graphql).

- The database role `anon` has no object privileges on relations, sequences or routines in `public`. Policies in `public` name their admitted roles. Routine execution is granted to specific roles, including the verified roles that use `is_admin_user()` to evaluate policy conditions. Signed-out routes verify their public capabilities before a server identity accesses internal data. NICE reference lookups require a signed-in session.
- User-scoped functions that take an account ID must bind it to the verified caller. The messaging definer functions enforce this through `caller_may_act_as()`, and the API passes the account ID returned by `getUser()`. Trusted service jobs can supply another account ID.
- Queue claim, settlement, and completed-job pruning use the fixed `coach_app` worker RPCs. Scheduled run diagnostics use `coach_app` after bearer verification. Manual run diagnostics use `coach_admin` after the verified session and admin check. The Mailer Dashboard uses `coach_admin` for fixed history counters, and verified admins use that role for draft writes. Recurring-job scheduling and thread maintenance retain their current admission until their cutover.

## Client-side rules (Pages/components with "use client")

- `supabase.auth.getSession()` and `onAuthStateChange()` are acceptable for UI refresh and state, but never for authorization.
- Redirects/guards must be enforced by Middleware or server routes, not client code.
- For component-level reads, import the singleton: `import { supabase } from '@/lib/supabase/client'`. For lifecycle-controlled instances, use `createBrowserClient()` from `@/lib/supabase/browser`.

## Coach registration and password reset

The policy adopted on **2026-12-01** enables self-service coach registration and password recovery. Production activation follows the [coach self-registration deploy runbook](../operations/coach-self-registration-deploy-runbook.md).

### Self-service registration

1. `/auth/register` validates the form and posts it to `/api/auth/register`, which checks email availability. The route calls `signInWithOtp` with `shouldCreateUser: true` and the coach’s identity and registration fields for an available address or eligible resend. A pending, unconfirmed signup can request another confirmation email.
2. On `auth.users` insertion, `mark_coach_registration_pending()` sets `coach_registration_pending` and `must_change_password` in server-owned Auth app metadata for unconfirmed, non-invited email signups carrying registration fields. `handle_new_user()` creates the approved `coach` profile. The server controls the role and approval and assigns Monday IDs from the integration.
3. After the coach verifies their email, the return flow sends them to `/auth/set-password?new=1` when the email is confirmed and the trusted `coach_registration_pending` and `must_change_password` flags are both set. The page submits the password to `POST /api/auth/set-password`.
4. With an established session, the page calls `POST /api/coaches/register`. The route checks the verified email, coach role, pending marker, and cleared password flag. It updates the trigger-created profile, upserts Monday by verified email and saves the returned ID, and provisions MetaCTF when enabled. Provider work is best-effort and the pending marker clears once the enabled integrations succeed. If the password save requires a separate sign-in, the sign-in page can resume finalization for the marked registration.

### Self-service password recovery

1. `/auth/forgot-password` submits to `POST /api/auth/forgot-password`. The server calls `resetPasswordForEmail` with the same-origin callback and `next=/auth/set-password`. Once the CAPTCHA check permits the request, the form gives the same confirmation regardless of account existence or mail request outcome.
2. The email opens `/auth/confirm`. After completing the Turnstile challenge, the coach chooses **Continue**. `POST /auth/confirm/verify` checks the challenge and calls `verifyOtp({ type: 'recovery', token_hash })`. The shared return flow applies recovery first, sets `must_change_password` through the service-role client, and redirects to `/auth/set-password`. If setting the flag fails, the handler signs out locally and redirects to the login error.

### Email return routes

- `GET /auth/confirm` opens the confirmation page. Confirm signup and Magic Link use `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&amp;type=email`. Reset password uses `type=recovery`. Opening the link leaves the one-time token available. The page is dynamic, serves without caching, sets a no-referrer policy, and asks search engines to skip indexing.
- The button submits to `POST /auth/confirm/verify`. The handler checks Turnstile action `confirm-email` before contacting Supabase Auth. A failed challenge returns the person to the same link to retry. An accepted challenge allows verification of the existing email OTP types `signup`, `invite`, `magiclink`, `recovery`, `email_change`, and `email`.
- The POST handler uses a request-bound Supabase SSR client. It updates the request cookie jar and applies the verified session cookies and their options to the 303 redirect. The final destination omits `token_hash`, `type`, and `next`. Recovery flag failure discards the staged session cookies and can send cookie deletions.
- `GET /auth/callback` sends already-issued token-hash links to the confirmation page with an eligible same-origin `next`. It still exchanges a PKCE `code` or restores a supplied access and refresh token pair on the existing paths. The return rules prioritize verified recovery and pending registration, then honor a valid internal destination or fall back to `/dashboard`.
- A malformed, rejected, or spent link returns to `/auth/login?error=auth_callback_failed`. The login page displays “That link expired or was already used. Request a new one.” and links to `/auth/forgot-password`.
- The confirmation page and verifier record safe `auth_confirm` events. The fields are the recognized type (or `pkce`, `session`, or `unknown` on the respective paths), outcome (`presented`, `challenge_failed`, `verified`, `rejected`, `malformed`, or `flag_failed`), and the format-checked Vercel country and subdivision codes. Token, email, user ID, IP address, user agent, and provider error text are excluded. [Vercel request headers](https://vercel.com/docs/headers/request-headers#x-vercel-ip-country)

### Password authorization and admin fallback

- The flag is server-owned. The supported writers are the registration trigger, the verified self-service recovery return, and the admin reset endpoint. A client-supplied callback destination or an ordinary PKCE sign-in cannot authorize a flag write.
- `POST /api/auth/set-password` verifies the caller with `getUser()`, reads the trusted flag, and writes the new password and clears the flag in one Auth `admin.updateUserById` call. It refreshes the session or re-establishes it with the saved password. When a session must be established manually, the page redirects to sign-in.
- `POST /api/admin/reset-coach-password` remains available to admins to set a temporary password and set the flag. `/auth/force-reset` remains available and uses the same atomic password endpoint. `/api/auth/clear-must-change` has been removed.

## Bot protection

| Form | Where the Turnstile token is verified | Action |
|---|---|---|
| Sign-in | Supabase Auth password sign-in | `login` |
| Coach registration | Supabase Auth OTP for new registrations and eligible resends. The app verifies on the existing-account conflict path. | `register` |
| Forgot password | Supabase Auth recovery | `forgot-password` |
| Email confirmation | App before the one-time link is redeemed | `confirm-email` |
| Set password and forced reset | Supabase Auth if the saved password is used to establish a session | `set-password` |
| Settings password change | Supabase Auth when checking the current password. Assisted password changes use the existing verified session. | `change-password` |
| Admin setup | App before checking the admin key | `admin-setup` |
| Student profile save and participation agreement | App before profile or integration access | `profile-update` or `send-participation` |

Each covered form waits for a token and clears it on expiry or error. A submission consumes the challenge for that attempt, and a retry starts with a fresh challenge. Profile agreement submission and profile save each spend a fresh token. A successful save consumes the profile link.

The browser submits the token directly to Supabase Auth for password sign-in. The registration and recovery routes forward their tokens from the app server to Supabase Auth. A request that reaches Supabase Auth for verification spends its token there. Registration conflicts spend their tokens in the app and return the same CAPTCHA error body as a Supabase CAPTCHA rejection. The recovery endpoint distinguishes a CAPTCHA rejection and keeps its accepted response independent of account existence.

The app Siteverify helper requires a configured secret, successful validation, the request hostname, and the expected action. Preview and local development can use Cloudflare’s published test secret, which skips the hostname and action checks outside production. Production rejects that test secret. The helper logs only documented provider codes and the widget hostname with its fixed event. The app uses the token as a bot check alongside the existing account and link authorization. [Cloudflare token validation](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/) · [Supabase bot protection](https://supabase.com/docs/guides/auth/auth-captcha)

## Redirects and origins

- When generating links server-side, prefer `request.nextUrl.origin` or an explicit canonical URL for production.
- Set the Auth Site URL to the application origin for the email templates. Preserve the callback allow-list for Auth clients and legacy flows. See the [deploy runbook](../operations/coach-self-registration-deploy-runbook.md#3-configure-supabase-auth-urls).

## Environment keys

| Var | Where read | Notes |
|---|---|---|
| `NEXT_PUBLIC_DB_SUPABASE_URL` | Wrappers (client + server), `/auth/confirm/verify` | Public URL — required everywhere. |
| `NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY` | `createServerClient`, `createBrowserClient`, `createMiddlewareSupabase`, `createScopedServerClient`, `/auth/confirm/verify` | **Modern, preferred.** Inline literal access — Next.js inlines at build. |
| `NEXT_PUBLIC_DB_SUPABASE_ANON_KEY` | Same as above (legacy fallback) | Revoked in Supabase 2026-05-03; fallback is no-op safety net. |
| `DB_SUPABASE_URL` | `getServiceRoleSupabaseClient` | Server-only URL, read via `readEnv`. |
| `DB_SUPABASE_SECRET_KEY` | `getServiceRoleSupabaseClient` | **Modern, preferred.** Server-only — never expose to the client. |
| `DB_SUPABASE_SERVICE_ROLE_KEY` | Same as above (legacy fallback) | Revoked in Supabase 2026-05-03; fallback is no-op safety net. |

The Vercel integration uses the `DB_` prefix. See the [deployment target matrix](../operations/db-migration-runbook.md#2-configure-vercel). Supabase Edge Functions receive their built-in variable names from Supabase.

Keep credential values, signed tokens, and raw SDK errors out of logs and responses. `pnpm db:roles:check` enforces the [legacy credential allowlist](../../../deploy/db-roles/legacy-credential-allowlist.json) for factory references, direct service-key client construction, and reads of the service-role and JWT-secret variables. Reduce the corresponding counts as callers migrate.

## Vault credentials

The server-only `lib/secrets` adapter reads a fixed operation through the matching workload role. Its source is the [named reader manifest](../../../deploy/db-roles/vault-readers.json). Request input cannot select a role, RPC, or secret name. The adapter uses one five-second budget for identity and Vault. Plaintext is kept in server memory for the admitted operation. Identical in-flight calls can share a lookup within one invocation.

The Data API exposes `coach_secrets`. Its zero-argument readers check the gateway-selected role and the exact verified issuer, subject, audience and active lifetime before a private definer reads one Vault entry. Anonymous, ordinary authenticated, legacy service-key, and unrelated scoped role callers cannot invoke a reader. Keep `coach_vault_private` and `vault` out of the exposed schema list.

An unavailable reader gives a fixed service error or a retryable job result. Public inputs and existing proof checks still gate business operations. Keep plaintext, token-bearing URLs and provider response details out of logs. This change does not modify Supabase Auth's CAPTCHA configuration.

## Cookies and sessions

- HTTPS only in production; cookies must be `Secure`.
- Next 15 made `cookies()` async — the wrappers handle this internally via async cookie callbacks. **Consumers do not call `cookies()` themselves**; just call `createServerClient()`.
- For dynamic routes, destructure params via `context: { params: Promise<...> }` and `await context.params` before use.
- After server-side metadata changes that affect middleware decisions, refresh the session so the JWT in cookies reflects the update.

## Lint enforcement

- `.eslintrc.json` uses `no-restricted-properties` for `auth.getSession()` and `no-restricted-syntax` for calls such as `supabase.auth.getSession()`. Use `getUser()` to verify the user in server routes and middleware.
- A route that needs a cookie access token must verify it with `getUser(token)` before using it. Record the approved exception in its PR and annotate the exact lint suppression.

## Testing checklist (canary)

- Sign-in/out as admin and coach; unauthorized routes redirect.
- Admin Tools accessible only to admins; Analytics loads and filters by coach.
- Confirm a new self-registered coach by email, set a password, and reach the dashboard after finalization.
- Request a self-service recovery email. Open its link, solve the challenge, and choose **Continue**. Verify password setup succeeds without invoking registration finalization. Reuse the link, submit the form, and confirm sign-in shows the recovery action.
- Sign in with an admin-issued temporary password, verify middleware redirects the flagged account to `/auth/set-password`, and confirm that a saved password clears the gate. Check the `/auth/force-reset` fallback uses the same endpoint.
- API routes return 401 when unauthenticated and behave as expected when authenticated.
- Service-role-backed admin endpoints (certificates, team-images, jobs queue) succeed without `Legacy API keys are disabled` errors — proves `DB_SUPABASE_SECRET_KEY` is in play.

---

**Last verified** on 2026-12-01 against the secret-only game-platform sync gate, the team-image admin metadata session boundary, the profile deletion boundary on `fix/profiles-no-api-delete`, the caller checks on `fix/unauthenticated-routes`, and the registration and recovery flows on `feat/coach-self-registration`. Wrapper and legacy-key rotation verification was recorded on 2026-05-03 at `1c60208a`. Authentication environment names and factory behavior verified on 2026-12-01 with local tests. The route and middleware lint tests verified both session call forms and the browser scope on 2026-12-01. The email return routes, cookie handoff, and login error state were verified locally on 2026-12-02. Hosted email delivery and redemption are checked after the template cutover. The Turnstile widget, route checks, and token forwarding were verified locally on 2026-12-02. Supabase’s production CAPTCHA setting and production browser flows are verified during rollout. The confirmation page and POST handoff were verified locally on 2026-12-02. Hosted recovery and registration authentication succeeded after the confirmation-button deployment. The scoped token validation, separate caches, and client request headers were verified locally on 2026-12-02 in B1. The signed-out database lockout (B3x: no `anon` object privilege in `public`, explicit policy roles, no implicit `PUBLIC` routine execution, GraphQL disabled) was verified on PostgreSQL 17 replays and against the production catalog on 2026-12-02: all 85 role-free policies and all 17 `PUBLIC`-executable routines matched the reviewed lists by definition. On 2026-12-02 the retirement replay verified that the scoped workloads cannot execute the 17 legacy routines reviewed in B3x and that the migration role no longer gives new routines implicit PUBLIC EXECUTE. B3f verified the session and current admin check before minting the mailer workload token, and the database independently enforced that role on local PostgreSQL 17 fixtures on 2026-12-02. B3l verified the bounded email conflict lookup, index-only response, and actor-specific exclusions in route tests and PostgreSQL 17 replays. B3o verified the profile link shape, expiry, scalar return and workload grant with the three calling routes and PostgreSQL 17 fixtures. B3p verified the public form projection, cache header and generic failures with route and form tests and PostgreSQL 17 fixtures. B3q verified Turnstile-first admission, normalized email conflicts, link consumption and rollback on enqueue failure. B3r verified the participation reservation and completion boundary with route tests and PostgreSQL 17 fixtures. B3t verified the ingress-only SendGrid event routine, its fixed failure wording and its database row counts with route tests and PostgreSQL 17 fixtures on 2026-12-02; the hosted webhook is verified after the ingress issuer is registered in Supabase. B3u verified the Zoho ingress admission routine and claim-bound worker Storage policy in local PostgreSQL. On 2026-12-02, B3v verified Fillout proof admission and the fixed ingress and worker grants with synthetic route tests and local PostgreSQL replay.
