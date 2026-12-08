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
| `getServiceRoleSupabaseClient()` | `@/lib/supabase/server` | Shared server workload client. Resolves the verified caller’s workload role per data request and uses the publishable key. |

**Key resolution (handled inside the wrappers, not at call sites):**
- Browser-side / session-context: `NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY` preferred, `NEXT_PUBLIC_DB_SUPABASE_ANON_KEY` legacy fallback.
- Server workloads use the publishable key with a short-lived scoped token through `lib/supabase/server.ts`. The helper keeps the name `getServiceRoleSupabaseClient()` and its synchronous call shape. The underlying data request resolves the workload role through its `accessToken` callback.

The legacy browser and session fallback remains after the 2026-05-03 key revocation. The central workload client requires the publishable key.

## Server-side rules (Routes, Middleware, RSC)

- Authenticate each handler before reading or modifying protected data, invoking a paid integration, or starting expensive work. For user routes, call `supabase.auth.getUser()` first and enforce record ownership or the required role. Use 401 when authentication is missing, 403 when the verified caller lacks permission, and error bodies that contain no personal data.
- Use `supabase.auth.getUser()` for authenticated user data.
  - Do not use `supabase.auth.getSession()` to drive authorization decisions. It reads from storage (cookies) and is not authenticated by the Auth server.
  - The ESLint override rejects both `auth.getSession()` and `supabase.auth.getSession()` in `app/api/**/*.{ts,tsx}`, `app/**/route.ts`, and `middleware.ts`.
- Use the `user.id` returned by `getUser()` for queries and functions that act on an established session.
- Keep RLS enabled and write queries to respect RLS. RLS remains the last line of defense.
- Use the cookie-bound `createServerClient()` for human requests covered by existing RLS. Use the central helper for application data access after the operation’s admission check. The Vault adapter uses the explicit-role `createScopedServerClient(role)` factory.
  - The scoped client is bound to the production Supabase project. The `coach_app`, `coach_admin` and `coach_student` roles have separate Vercel KMS issuers and pinned subjects. The runtime verifies ES256, issuer, subject, role, audience, and an active lifetime of at most five minutes before sending a bearer. It refreshes during the last minute and shares concurrent mints only within the same role.
  - Unavailable identity returns a typed error with a fixed message. Callers map it to a fixed 503 or a retryable job outcome. Development and preview fail closed. The scoped client has no credential fallback.
  - `coach_ingress` has its own Production issuer and reads only its named verifier operations. The Phase C migration removes the retired per-route ingress routines and their grants. Application workload identities use their named readers after the operation’s admission check. [Scoped token verification](../../../lib/supabase/scoped-token.ts) · [Vault reader manifest](../../../deploy/db-roles/vault-readers.json)
- Middleware gating:
  - Gate `/dashboard/*` with verified `getUser()`.
  - Route a verified student requesting `/dashboard/*` to `/student` before any coach-profile lookup. Gate `/student/*` to verified students. Signed-out visitors go to `/auth/login`, and verified coaches and administrators go to `/dashboard`. [Middleware](../../../middleware.ts)
  - Enforce administrative access by checking `profiles.role` for `admin`.
  - Read the verified coach or administrator’s own profile under RLS. Send users whose `profiles.must_change_password` is set to `/auth/set-password` before serving `/dashboard/*`. [Middleware](../../../middleware.ts)

### Team-image admin metadata

The team-image preload and status routes use the cookie-bound session that verified the caller and their admin profile. Existing admin RLS policies cover cross-coach teams, memberships, candidates, and queue counts. Preload creates pending placeholders only for imageless teams missing a pending candidate. Status keeps the existing filters for populated imageless teams, pending candidates, and active image jobs. A failed database operation returns a fixed error.

### Routes that operate without a user session

| Route or flow | Required check |
|---|---|
| `/auth/callback` | The Auth provider verifies the OTP or exchanges the sign-in code. Only provider-verified recovery can set the password-change flag. |
| `POST /api/auth/forgot-password` and registration-purpose `POST /api/validation/email` | Accept one formatted email to start recovery or registration. Recovery returns a generic confirmation. The registration precheck returns availability only. Registration finalization requires the verified Auth user. |
| `/api/competitors/profile/[token]`, its update and participation endpoints, and `POST /api/validate-parent-email` | Verify the profile-link token and use the explicit `coach_app` client. The shared lookup requires a matching token with a future expiry. The participation route checks its matching token and rejects elapsed expirations when one is present. The route checks coach approval after resolving the token and before serving data, saving the profile, sending participation, or calling the parent-email provider. [Shared token gate](../../../lib/competitors/profile-update-token.ts) · [Participation send](../../../app/api/competitors/profile/%5Btoken%5D/send-participation/route.ts) · [Parent-email route](../../../app/api/validate-parent-email/route.ts) |
| `GET /api/public/schools` | Allows signed-out access to the California school directory through an exact Monday board and field allowlist. Requires the public IP rate limit and a trimmed 3–60 character query before using the existing server-side credential reader. [School lookup contract](../integrations/monday-integration.md#public-school-lookup) |
| `POST /api/student/activate` | Checks the public rate limit and the `student-activate` Turnstile action before redeeming the single-use activation token. It checks the linked competitor's coach approval before setting the password. [Activation route](../../../app/api/student/activate/route.ts) |
| Certificate claim and download, shared analytics, and coach survey links | Require a valid claim token or active share token. The coach survey page checks that the supplied profile identifier belongs to a coach before rendering the survey or its completion state. |
| `POST /api/monday/webhook` | Applies the public IP rate limit at 120 requests per minute (Monday shares egress addresses), then checks a constant-time URL key against the `coach_ingress` Vault reader before reading the body. An authorized challenge echoes its string. A fresh read of the expected board and completed item authorizes an approval write for a matched enabled coach before the welcome receipt is checked. [Monday webhook contract](../integrations/monday-integration.md#welcome-webhook) |
| Zoho and Fillout webhooks | Check the provider HMAC or configured webhook secret before changing records. Zoho's unsigned verification request only receives an acknowledgment. |
| Scheduled job worker | Vercel Schedules invokes the private `api/jobs/run` function. `handleSchedule` parses schedule metadata before the worker starts. |
| Internal notifications and integration routes | Verify the route’s configured internal credential before loading protected data. Admin requests use the verified `trigger-sync` endpoint to enqueue the Game Platform worker. |
| `POST /api/admin/create-admin` | Compare the presented bootstrap key with the configured hash before account creation. |

The general `/api/validation/email` branch verifies the user and checks uniqueness across profiles and competitors through the server client. For a coach, ignore IDs must name their own profile or competitors visible to their session. An admin can use ignore IDs across coaches. A conflict identifies positions in the submitted list. Zoho agreement downloads and report-card PDFs require a verified caller with access to the owning roster or an authorized admin. The release downloader accepts an agreement ID and a signed or manual file selector. It reads the file path from the authorized agreement and uses a generic response filename. The browser assigns the download name from data it already holds.

### Server-owned profile columns

- The `guard_profile_privileged_columns` trigger protects `profiles.role`, `profiles.is_approved`, `profiles.disabled_at`, and `profiles.monday_coach_id`. After creation, changes to these fields go through trusted service-role workflows. The database also permits trusted Auth triggers and migrations to write them.
- Verified authenticated API callers can update fields allowed by RLS and retain existing values for the protected fields. Any change to a protected value is rejected with SQLSTATE `42501`. API-created profiles must have role `coach`, approval unset or false, a NULL disabled timestamp, and a NULL Monday association. The `profiles_disabled_not_approved` constraint rejects approval while `disabled_at` is set.
- User-scoped profile upserts must omit the server-owned columns. PostgreSQL checks the proposed insert row before applying the update on a conflict.
- Application account removal deletes the Auth user through the server. Signed-in and anonymous callers lack permission to delete or truncate `public.profiles` because profile deletion cascades to competitors, teams, and their related records. Retained assistant links prevent removal of a referenced profile, including through the trusted Auth delete path. [Assistant link foreign keys](../../../supabase/migrations/20261208100000_coach_assistants_and_roster_owner.sql)

### Server-owned agreements

Direct API writes to `public.agreements` require a trusted server route or job. The database withdraws `INSERT`, `UPDATE`, `DELETE`, and `TRUNCATE` from `PUBLIC`, `anon`, and `authenticated`. Existing `SELECT` grants and owner/admin RLS policies govern reads. Signed files in the private `signatures` bucket are served through the authorized download route. Apply schema changes through the tracked migration ledger so legacy SQL scripts cannot restore removed grants.

### Central workload client

The central client resolves the workload after it verifies the project session with `auth.getUser()`. Verified Auth metadata `account_type = 'student'` yields `coach_student` before any query to `profiles`. For other verified sessions, `profiles.role = 'admin'` yields `coach_admin`. The resolver falls back to `coach_app` for the remaining cases. Verified role results are cached for up to 60 seconds under a digest of the project session cookies. Each protected route checks the caller and row ownership before using the workload client. The SAML launch uses that client for game handles. Coaches allocate under their resolved `coach_app` identity and administrators allocate under their resolved `coach_admin` identity. [Workload role resolver](../../../lib/supabase/workload-role.ts) · [Server client](../../../lib/supabase/server.ts) · [SAML launch](../../../app/api/game-platform/saml/launch/route.ts) · [Administrator registry migration](../../../supabase/migrations/20261205120700_admin_game_handles.sql)

The `coach_student` database role has SELECT on six competitor columns and six announcement columns, SELECT on `profiles.id` and `profiles.is_approved`, plus INSERT on `activity_logs`. It can execute the Data API guard and use the Vault reader for the two SAML entries. The student lookup is bound in application code to the verified Auth UUID. Dashboard announcement RLS requires publication, and the app filters the audience by the student's coach. [Student grants](../../../supabase/migrations/20261205120350_coach_student_role.sql) · [SAML reader grant](../../../supabase/migrations/20261205120400_saml_vault_readers.sql) · [Announcement grants and policy](../../../supabase/migrations/20261205120500_dashboard_announcements.sql) · [Student page](../../../app/student/page.tsx) · [Announcement reader](../../../lib/students/announcements.ts)

The server-only Auth Admin wrapper exposes `listUsers`, `createUser`, `deleteUser`, `getUserById` and `updateUserById`. It reads `authAdminKey` as `coach_auth` and sends the key only to the project's Auth Admin user endpoints. Student account provisioning, password activation and season-end bans and Assist Coach access changes use that wrapper after their own admission checks. [Auth Admin wrapper](../../../lib/supabase/auth-admin.ts) · [Student accounts](../../../lib/students/account.ts) · [Activation route](../../../app/api/student/activate/route.ts) · [Season archive route](../../../app/api/admin/archive/run-season/route.ts)

### Database function exposure

The application uses the Supabase REST and Auth surfaces. B3x disables the unused GraphQL API by dropping `pg_graphql`, which exposes database objects through the request role. The five existing public application views run with their callers' privileges and row policies. [Supabase GraphQL extension documentation](https://supabase.com/docs/guides/database/extensions/pg_graphql).

- The database role `anon` has no application relation or sequence privileges in `public`. Its routine EXECUTE is limited to the Data API hook. [B6 Data API enforcement](../../../supabase/migrations/20261203210000_data_api_service_role_enforcement.sql) Policies in `public` name their admitted roles. Routine execution is granted to specific roles, including the verified roles that use `is_admin_user()` to evaluate policy conditions. Signed-out routes verify their public capabilities before a server identity accesses internal data. NICE reference lookups require a signed-in session.
- User-scoped functions that take an account ID must bind it to the verified caller. The messaging definer functions enforce this through `caller_may_act_as()`, and the API passes the account ID returned by `getUser()`. Trusted service jobs can supply another account ID.

## Client-side rules (Pages/components with "use client")

- `supabase.auth.getSession()` and `onAuthStateChange()` are acceptable for UI refresh and state, but never for authorization.
- Redirects/guards must be enforced by Middleware or server routes, not client code.
- For component-level reads, import the singleton: `import { supabase } from '@/lib/supabase/client'`. For lifecycle-controlled instances, use `createBrowserClient()` from `@/lib/supabase/browser`.

## Coach registration and password reset

The policy adopted on **2026-12-01** enables self-service coach registration and password recovery. Production activation follows the [coach self-registration deploy runbook](../operations/coach-self-registration-deploy-runbook.md).

Coach account state lives in `public.profiles`. Authenticated users can read their own flags under the existing profile RLS. Column privileges and the profile guard keep both flags server-managed. The guard takes the role from the request claims and effective database role, so workload writes can run without access to schema `auth`.

### Self-service registration

1. `/auth/register` opens with an undated greeting ("Welcome, coach!") inviting coaches to set up students and teams to practice for competitions throughout the year, with no event date, location or deadline. Unless the coach checks that all students are over 18, the shared schema refuses the form, on the page and in `POST /api/auth/register`, until both the Live Scan and the Mandated Reporter boxes are checked (Scott's 2026-12-06 ruling). It collects the registration answers and uses the same conditional v2 schema as `POST /api/auth/register`. The route rate-limits requests, checks email availability and forwards Turnstile to `signInWithOtp`. An available address or eligible pending, unconfirmed signup can request confirmation. The signup payload carries the v2 answers in `registration_meta` and the school or organization name selected by the form branch in `school_name`. In CA Education, the school-name lookup fills editable directory details and includes an optional numeric-string `school.monday_school_id` after selection. Editing the name drops the ID. Manual entry uses the same submission path.
2. On `auth.users` insertion, `handle_new_user()` creates the approved `coach` profile and copies the signup fields, including the validated answers. It sets `profiles.coach_registration_pending` and `profiles.must_change_password` for unconfirmed, non-invited email signups carrying registration fields. The server controls role and approval and assigns Monday IDs.
3. After email verification, the return flow checks both profile flags and sends the coach to `/auth/set-password?new=1`. The password page submits to `POST /api/auth/set-password`. If saving the password requires signing in again, sign-in can resume finalization for the pending coach.
4. `POST /api/coaches/register` resolves the Auth user with `getUser()` and loads their profile by user ID. It requires a pending coach profile, a verified email and a cleared password flag. It validates v2 `profiles.registration_meta`, checks uniqueness using the verified email, updates the profile and reserves a game handle when possible. It [upserts Monday by verified email](../integrations/monday-integration.md), and stores the item ID. It does not create a game platform account: a coach gets one through just-in-time creation at their first [SAML launch](../integrations/sso-partner-integration.md) (Scott's 2026-12-05 ruling). The route sends the [registration summary and fee email](../features/coach-email-notification-spec.md#registration-emails) after the Monday upsert succeeds. After successful sends and receipt writes, Auth Admin removes the eight signup keys from `user_metadata` with a merge update that sets each key to `null`. Profile answers and other Auth metadata are retained. The route then clears `coach_registration_pending`. A provider or cleanup failure leaves registration pending for retry.

See [the signup route](../../../app/api/auth/register/route.ts), [the finalization route](../../../app/api/coaches/register/route.ts), and the [deployment checks](../operations/coach-self-registration-deploy-runbook.md#10-release-the-v2-registration-form). The v2 flow was verified locally through `5b8c3cd2`, including finalization and receipt replay at `55051b8f`. Hosted verification is pending.

### Self-service password recovery

1. `/auth/forgot-password` submits to `POST /api/auth/forgot-password`. The server calls `resetPasswordForEmail` with the same-origin callback and `next=/auth/set-password`. Once the CAPTCHA check permits the request, the form gives the same confirmation regardless of account existence or mail request outcome. The reserved game sign-in domain is declined through that same confirmation without requesting recovery mail. [Recovery route](../../../app/api/auth/forgot-password/route.ts)
2. The email opens `/auth/confirm`. After completing the Turnstile challenge, the coach chooses **Continue**. `POST /auth/confirm/verify` checks the challenge and calls `verifyOtp({ type: 'recovery', token_hash })`. The shared return flow applies recovery first, sets `profiles.must_change_password` through the workload client, and redirects to `/auth/set-password`. If setting the flag fails, the handler signs out locally and redirects to the login error.

### Email return routes

- `GET /auth/confirm` opens the confirmation page. Confirm signup and Magic Link use `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&amp;type=email`. Reset password uses `type=recovery`. Opening the link leaves the one-time token available. The page is dynamic, serves without caching, sets a no-referrer policy, and asks search engines to skip indexing.
- The button submits to `POST /auth/confirm/verify`. The handler checks Turnstile action `confirm-email` before contacting Supabase Auth. A failed challenge returns the person to the same link to retry. An accepted challenge allows verification of the existing email OTP types `signup`, `invite`, `magiclink`, `recovery`, `email_change`, and `email`.
- The POST handler uses a request-bound Supabase SSR client. It updates the request cookie jar and applies the verified session cookies and their options to the 303 redirect. The final destination omits `token_hash`, `type`, and `next`. Recovery flag failure discards the staged session cookies and can send cookie deletions.
- `GET /auth/callback` sends already-issued token-hash links to the confirmation page with an eligible same-origin `next`. It still exchanges a PKCE `code` or restores a supplied access and refresh token pair on the existing paths. The return rules prioritize verified recovery and pending registration, then honor a valid internal destination or fall back to `/dashboard`.
- A malformed, rejected, or spent link returns to `/auth/login?error=auth_callback_failed`. The login page displays “That link expired or was already used. Request a new one.” and links to `/auth/forgot-password`.
- The confirmation page and verifier record safe `auth_confirm` events. The fields are the recognized type (or `pkce`, `session`, or `unknown` on the respective paths), outcome (`presented`, `challenge_failed`, `verified`, `rejected`, `malformed`, or `flag_failed`), and the format-checked Vercel country and subdivision codes. Token, email, user ID, IP address, user agent, and provider error text are excluded. [Vercel request headers](https://vercel.com/docs/headers/request-headers#x-vercel-ip-country)

### Password authorization and admin fallback

- The flag is server-owned. The supported writers are the registration trigger, the verified self-service recovery return, and the admin reset endpoint. A client-supplied callback destination or an ordinary PKCE sign-in cannot authorize a flag write.
- `POST /api/auth/set-password` verifies the caller with `getUser()`, reads the trusted profile flag, and saves the password through Auth Admin before clearing the profile flag through the workload client. A failed profile write keeps the gate in place. It refreshes the session or re-establishes it with the saved password. When a session must be established manually, the page redirects to sign-in. After refreshing an active session, the set-password page opens the dashboard as a new document so middleware reads the updated cookies.
- `POST /api/admin/reset-coach-password` sets the profile flag before it supplies a temporary password to an authorized admin. `/auth/force-reset` uses the same password setup endpoint. `/api/auth/clear-must-change` has been removed.

## Coach approval and disable

Self-registered coaches can sign in, add or import students, and launch SkillBit while approval is pending. The Monday welcome webhook approves an enabled coach after a verified `Completed` event. Invited accounts start approved. Approval unlocks both coach-issued student links and student dashboard and SkillBit access. SkillBit accounts are created just in time at SAML launch. [Approval migration](../../../supabase/migrations/20261207000000_coach_approval_gate.sql) · [Monday webhook](../integrations/monday-integration.md#welcome-webhook)

Assist Coach defines a disabled coach by a non-null `profiles.disabled_at`. An enabled coach with revoked approval can sign in and remains eligible for coach messaging. Roster selectors and counts include the coach when their account has no open assistant link as the assistant. To block student access during the season while the coach still has a roster, use **Revoke approval**. Assist Coach lists disabled coaches so an administrator can enable them. Historical records retain the coach’s existing entries. [Coach access route](../../../app/api/admin/coach-access/route.ts) · [Assist Coach controls](../../../components/dashboard/coach-assist-tool.tsx)

**Disable** requires an empty roster of competitors and teams. The admin route counts both before it applies the Auth ban with `ban_duration: '876000h'`, then sets `disabled_at` and clears approval. A non-empty roster returns HTTP 409 with archive and revoke guidance. A profile trigger also rejects disabling a coach who owns a competitor or team. An enabled owner’s open assistant link ends with `head_disabled` when the owner is disabled. Disabling the linked assistant ends the link with `admin`. Ownership triggers lock the owner’s profile and refuse ownership writes to an open assistant or a disabled coach. [Roster guards](../../../supabase/migrations/20261207210000_disabled_coach_guards.sql) · [Assistant guard](../../../supabase/migrations/20261208100000_coach_assistants_and_roster_owner.sql) · [Access transaction](../../../supabase/migrations/20261208110000_fix_coach_access_unassigned_record.sql)

**Enable** lifts the ban with `ban_duration: 'none'` and clears `disabled_at`. Approval remains revoked until **Restore approval** or a verified Monday `Completed` event approves the enabled coach. A failed initial Auth write leaves profile state intact. Revoke, Restore, Disable and Enable commit the profile change and its audit row together. A definite database failure after changing Auth triggers restoration of the prior ban. An ambiguous RPC response triggers one profile reread. When the reread shows the opposite state, the route restores the prior ban. A failed reread records a fixed warning. An uncertain outcome returns a fixed error. [Coach access route](../../../app/api/admin/coach-access/route.ts) · [Access transaction](../../../supabase/migrations/20261208110000_fix_coach_access_unassigned_record.sql)

Use `public.coach_is_disabled` for explicit SQL messaging recipient checks and the `lib/coaches/disabled.ts` module for application filters and fail-closed lookups by ID. The CI check `pnpm lint:disabled-coaches` requires a shared-module import or a documented inclusion reason in files that query coach roles. [Disabled-coach helper](../../../lib/coaches/disabled.ts) · [CI check](../../../scripts/lint-disabled-coaches.ts)

Fable confirmed that the hosted Auth health endpoint reported GoTrue `v2.199.0` on 2026-12-06. In that version, the `GET /user` bearer check returns 403 for an existing access token while its user is banned. Supabase introduced this check in `v2.195.0`. The dashboard middleware verifies the session with `getUser()` and redirects a failed verification to `/auth/login`. After an approved merge, Fable verifies the signed-in lockout in production with a synthetic coach. The scoped workload signer requires a production environment. [GoTrue v2.199.0 bearer check](https://github.com/supabase/auth/blob/v2.199.0/internal/api/auth.go#L30-L55) · [GET /user registration](https://github.com/supabase/auth/blob/v2.199.0/internal/api/api.go#L260-L272) · [GoTrue changelog](https://github.com/supabase/auth/blob/v2.199.0/CHANGELOG.md#21950-2026-07-30) · [Dashboard middleware](../../../middleware.ts)

The migration revokes approval for v2 coaches without a welcome receipt, clears those students' profile tokens and deletes their unused activations. An approved coach's existing links retain their expiry. The student approval helper denies access if the competitor's coach record is missing, unreadable, or unapproved. Blocked surfaces return a generic HTTP 401. The `student_access_blocked` row keyed by competitor and surface is the access log. The helper calls Sentry with a surface-only warning, and delivery requires Sentry initialization. [Migration assertion](../../../supabase/migrations/__tests__/20261207000000_coach_approval_gate.assert.sql) · [Student approval helper](../../../lib/students/coach-approval.ts)

## Assistant coach and roster transfer

Each head coach can designate one assistant. A coach account can be attached to one head coach at a time. During registration, a confirmed Auth email must match the invitation to activate the link. For direct designation of an existing registration, the route verifies the candidate’s confirmed Auth email before asking PostgreSQL to create an active link. Settings displays the current link and permits removal. [Designation route](../../../app/api/coaches/assistant/route.ts) · [Registration finalizer](../../../app/api/coaches/register/route.ts) · [Assistant settings](../../../components/dashboard/assistant-coach-card.tsx)

The head coach owns competitor and team rows. For an active assistant, `public.roster_owner_id()` resolves the head coach for roster RLS and `resolveActingRoster` resolves the same owner at the route boundary. Changing or ending a link takes effect on the next verified roster request. Profile, personal account and coach Game Platform records use their existing person-scoped authorization. The assistant banner identifies the head coach and school. Student-link approval follows the roster owner. [Roster predicate](../../../supabase/migrations/20261208100000_coach_assistants_and_roster_owner.sql) · [Route scope](../../../lib/coaches/acting-roster.ts) · [Dashboard roster endpoint](../../../app/api/coaches/acting-roster/route.ts)

Assist Coach lets a verified admin end the exact displayed link or transfer all competitors and teams to an eligible coach. The transfer locks the source and recipient, moves the rows, revokes the outgoing coach’s approval and ends any open outgoing link. Promotion approves the active assistant in the same transaction. Team image references stay at their stored paths and authorization follows the team’s current owner. An external Monday update follows a promotion. The promotion record and current eligibility authorize a Monday-only retry. [Roster actions](../../../supabase/migrations/20261208100100_roster_actions.sql) · [Transfer route](../../../app/api/admin/roster-transfer/route.ts)

Designation, activation, ending and transfer each write their required audit records inside the database transaction. Browser sessions cannot insert the four reserved action names. The existing server workload roles write those actions. Delegated application audit rows identify the real actor and record `roster_owner_id` when the actor differs from the owner. [Action grants and audit policy](../../../supabase/migrations/20261208100100_roster_actions.sql) · [Application audit logger](../../../lib/audit/audit-logger.ts)

## Student account activation and recovery

An approved coach mints a seven-day, single-use profile link from the competitor row action. Saving the profile consumes the link. After a successful status update to a non-pending state, the server allocates or reuses the immutable game handle and a passwordless Auth account. The Auth trigger skips coach-profile creation for the trusted `app_metadata.account_type = 'student'`. The Auth account has a synthetic sign-in address under `cyber-guild.org`. A provisioning error leaves the profile saved. [Profile save route](../../../app/api/competitors/profile/%5Btoken%5D/update/route.ts) · [Student account migration](../../../supabase/migrations/20261205120300_student_accounts.sql)

For a non-pending profile, an approved coach uses **Account link** to issue a separate seven-day activation. The central client selects `coach_app` for a coach or `coach_admin` for an administrator acting for a coach. The database applies the same approval check to each role’s activation INSERT. The admin role has INSERT-only access to activations. The database stores a SHA-256 hash of the token and records redemption atomically. The activation page takes a password of at least 12 characters. The handler verifies Turnstile, redeems the link, checks coach approval and student eligibility, and sets the password through Auth Admin. The handle travels to login in a browser fragment, which login clears after using it. [Account-link route](../../../app/api/competitors/%5Bid%5D/account-link/route.ts) · [Account token logic](../../../lib/students/account.ts) · [Activation route](../../../app/api/student/activate/route.ts)

If the student loses their password or the activation is spent and Auth cannot set it, their coach issues another account link. The hosted end-to-end check verifies that the Auth password policy matches the activation page. [Activation page](../../../app/auth/activate/page.tsx) · [Student dashboard](../features/student-dashboard.md)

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
| Student account activation | App before redeeming the activation token | `student-activate` |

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
| `NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY` | `createServerClient`, `createBrowserClient`, `createMiddlewareSupabase`, `createScopedServerClient`, `getServiceRoleSupabaseClient`, `/auth/confirm/verify` | **Modern, preferred.** Inline literal access — Next.js inlines at build. |
| `NEXT_PUBLIC_DB_SUPABASE_ANON_KEY` | Same as above (legacy fallback) | Revoked in Supabase 2026-05-03; fallback is no-op safety net. |
| `DB_SUPABASE_URL` | Remaining operator and integration paths | The central helper uses the public Supabase URL. |
| `DB_SUPABASE_SECRET_KEY` | Legacy operations pending their separate cutover | Server-only. The central workload client does not read this key. |
| `DB_SUPABASE_SERVICE_ROLE_KEY` | Same as above (legacy fallback) | Revoked in Supabase 2026-05-03; fallback is no-op safety net. |

The Vercel integration uses the `DB_` prefix. See the [deployment target matrix](../operations/db-migration-runbook.md#2-configure-vercel). Supabase Edge Functions receive their built-in variable names from Supabase.

Keep credential values, signed tokens, and raw SDK errors out of logs and responses. `pnpm db:roles:check` enforces the [legacy credential allowlist](../../../deploy/db-roles/legacy-credential-allowlist.json) for direct service-key construction and reads of the service-role and JWT-secret variables. Reduce the corresponding counts as callers migrate.

## Data API pre-request guard

PostgREST runs `public.data_api_guard()` after selecting the request role. A legacy `service_role` claim or database role receives HTTP 403 with `CD403`. A browser student session using `authenticated` and the trusted student metadata also receives HTTP 403 with `CD403`. The workload branch checks role equality, the pinned issuer and a token lifetime of at most 300 seconds for `coach_app`, `coach_admin`, `coach_ingress`, `coach_auth` and `coach_student`. A mismatched workload identity receives HTTP 401 with `CD401`. `X-CD-Guard` carries the denial reason. [Current guard function](../../../supabase/migrations/20261205120350_coach_student_role.sql) · [PostgREST pre-request configuration](https://docs.postgrest.org/en/stable/references/configuration.html#db-pre-request)

Storage has a separate restrictive policy that denies authenticated student access to `storage.objects`. The Coach Library table and bucket read policies require a matching profile. [Student Data API and Storage boundary](../../../supabase/migrations/20261205120100_student_data_boundary.sql)

### Realtime authorization

The Data API guard does not cover Realtime. The published application tables are `public.messages`, `public.conversation_members` and `public.survey_results`. Their authenticated SELECT policies key on `auth.uid()` through conversation membership, administrator status or coach ownership. Student accounts match none of those predicates, so they receive no INSERT or UPDATE events on those tables. New authenticated policies on published tables must preserve that boundary. [Message and membership policies and publication](../../../supabase/migrations/20251020011615_remote_schema.sql) · [Survey policies](../../../supabase/migrations/20260423032607_certificate_survey_rls.sql) · [Survey publication](../../../supabase/migrations/20260423161515_survey_results_realtime_and_drop_webhook_debug.sql)

Fable's read-only production metadata review on 2026-12-05 confirmed INSERT, UPDATE and DELETE on those three RLS-enabled tables, with default replica identity and SELECT granted to `authenticated`. Supabase Realtime skips row-policy checks for DELETE events. A signed-in student subscriber can therefore receive the deleted row's primary-key fields. The composite membership key contains the conversation and user UUIDs. This is existing Realtime behavior. The separate `realtime.messages` publication emits INSERT only, and the catalog review found zero policies on that table. [Supabase Postgres Changes](https://supabase.com/docs/guides/realtime/postgres-changes#receive-old-records) · [Message and membership key definitions](../../../supabase/migrations/20251020011615_remote_schema.sql)

## Vault credentials

The server-only `lib/secrets` adapter reads a fixed operation through the matching workload role. Its source is the [Vault reader manifest](../../../deploy/db-roles/vault-readers.json). Request input cannot select a role, RPC, or secret name. The adapter uses one five-second budget for identity and Vault. Plaintext is kept in server memory for the admitted operation. Identical in-flight calls can share a lookup within one invocation.

The Data API exposes `public.get_coach_secret(p_name text)` to the five workload roles. The security definer checks the authenticator session, the gateway-selected role, the exact issuer, subject and audience, and a token lifetime of up to 300 seconds. It reads a Vault entry only when the role and name appear together in the RLS-enabled `public.coach_secret_allowlist`. API and workload roles have no direct table access. Anonymous, ordinary authenticated, and legacy service-key callers cannot execute the function. `coach_auth` is allowed only `DB_SUPABASE_AUTH_ADMIN_KEY`. `coach_student` is allowed only `GAME_PLATFORM_SAML_PRIVATE_KEY` and `GAME_PLATFORM_SAML_CERTIFICATE`. Keep `vault` out of the Data API schema list. [Vault reader manifest](../../../deploy/db-roles/vault-readers.json) · [SAML reader migration](../../../supabase/migrations/20261205120400_saml_vault_readers.sql)

An unavailable reader gives a fixed service error or a retryable job result. Public inputs and existing proof checks still gate business operations. Keep plaintext, token-bearing URLs and provider response details out of logs. This change does not modify Supabase Auth's CAPTCHA configuration.

## Cookies and sessions

- HTTPS only in production; cookies must be `Secure`.
- Next 15 made `cookies()` async — the wrappers handle this internally via async cookie callbacks. **Consumers do not call `cookies()` themselves**; just call `createServerClient()`.
- For dynamic routes, destructure params via `context: { params: Promise<...> }` and `await context.params` before use.
- Refresh the session after an Auth Admin password change. Middleware reads the password requirement directly from the verified user’s profile.

## API route patterns

The [API route inventory](api-route-inventory.md) records each exported method under `app/api` and `app/auth`. Review the admission, validation, response, rate limit and logging for each method when changing a route.

- **PAT-AUTH-01** requires verified admission before protected data, external calls or expensive work. Call `supabase.auth.getUser()` for a human session and enforce the required role or ownership. Private Vercel schedules use `handleSchedule`. Internal and provider calls verify proof through `matchesProof` or the provider's documented signature check. Public routes verify their capability and use Turnstile as required by the flow. Document an approved alternate capability in the exact method entry in the pattern gate. Session reads through `auth.getSession()` remain prohibited by ESLint.
- **PAT-VAL-01** validates request data where it enters the route. Use Zod to parse input to POST, PUT and PATCH before performing the operation. Validate query, path and multipart input in the shape the handler reads. Record any approved validation exemption by exact route and method with its reason.
- **PAT-API-01** wraps JSON REST handlers with `apiHandler` from `lib/api/handler.ts`. Return `success(data)` or `paginated(data, page, pageSize, total)` from `lib/api/response.ts`. Clients consume `{ data, error, meta? }`. A successful response has `error: null`. An error response has `data: null` and an error with a stable code, a public message and, when appropriate, safe structured details. The inventory names response exemptions and the client or provider contract each preserves.
- **PAT-ERR-01** maps typed errors to their public status and response. `AuthError` produces 401 or 403. `NotFoundError` names the resource without an identifier. An unavailable workload credential produces 503 `CREDENTIAL_UNAVAILABLE`. A Zod error produces 422 `VALIDATION_ERROR` with only issue code strings in `error.details`. Use fixed public messages and safe structured details. Keep input values, names, emails, tokens, SQL, provider messages and stacks out of the response. The wrapper logs unexpected failures as a fixed event through the safe logger and returns generic HTTP 500.
- **Rate limiting** uses the LearningNuggets `checkRateLimit` sliding window in `lib/rate-limit.ts`. Registration, password recovery, student activation, profile link reads and writes, participation sends, parent-email verification, and certificate downloads use `RATE_LIMITS.auth` at 10 requests per minute per IP. The certificate status route uses 600 requests per minute per IP for four-second survey polling from up to 40 students on one school IP. The coach registration finalizer and email validation route verify a session. The wrapper uses the forwarded client IP supplied by Vercel and shares an unknown-address bucket if that header cannot be used. Counters are local to the running process. An exhausted window returns 429 with `Retry-After`. Each route still verifies its existing session, challenge, or capability. [Vercel request headers](https://vercel.com/docs/headers/request-headers)

Run `pnpm lint:patterns --check` in CI. PAT-AUTH-01 and PAT-VAL-01 findings and a stale inventory each fail the check. Run `pnpm lint:patterns --write` after changing a route, then review the generated inventory.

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
- Verify certificate, team-image and job data actions with the central workload token. Verify Auth Admin separately after its migration.

---

Earlier verification on 2026-12-01 covered the secret-only game-platform sync gate, the team-image admin metadata session boundary, the profile deletion boundary on `fix/profiles-no-api-delete`, the caller checks on `fix/unauthenticated-routes`, and the registration and recovery flows on `feat/coach-self-registration`. Wrapper and legacy-key rotation verification was recorded on 2026-05-03 at `1c60208a`. Authentication environment names and factory behavior verified on 2026-12-01 with local tests. The route and middleware lint tests verified both session call forms and the browser scope on 2026-12-01. The email return routes, cookie handoff, and login error state were verified locally on 2026-12-02. Hosted email delivery and redemption are checked after the template cutover. The Turnstile widget, route checks, and token forwarding were verified locally on 2026-12-02. Supabase’s production CAPTCHA setting and production browser flows are verified during rollout. The confirmation page and POST handoff were verified locally on 2026-12-02. Hosted recovery and registration authentication succeeded after the confirmation-button deployment. The scoped token validation, separate caches, and client request headers were verified locally on 2026-12-02 in B1. The signed-out database lockout (B3x: no `anon` object privilege in `public`, explicit policy roles, no implicit `PUBLIC` routine execution, GraphQL disabled) was verified on PostgreSQL 17 replays and against the production catalog on 2026-12-02: all 85 role-free policies and all 17 `PUBLIC`-executable routines matched the reviewed lists by definition. On 2026-12-02 the retirement replay verified that the scoped workloads cannot execute the 17 legacy routines reviewed in B3x and that the migration role no longer gives new routines implicit PUBLIC EXECUTE. 2026-12-02: the per-route conversion was rolled back (see docs/superpowers/specs/2026-12-02-central-data-access-and-rollback-design.md). 2026-12-02: Phase B verifies role resolution, cache isolation and workload SDK requests with synthetic sessions and tests the generated database grants by local replay. The Phase C replay verified the per-route ingress grant removal and preserved the named Vault readers and central workload grants. On 2026-12-03, local SDK tests and disposable PostgreSQL 17 replays verified the Auth Admin module and isolated reader. On 2026-12-03, tracked and production-shaped PostgreSQL 17 replays verified the single Vault reader and the 24 role/name entries. On 2026-12-03 the Vercel build and local SDK tests verified the private job worker and the retired sync route. On 2026-12-03 disposable PostgreSQL replays verified B6 hook responses, the service-role revokes and the retained workload and human privileges. Hosted issuer, Data API, scheduler and recovery-flow verification remain release checks.

B7a verification on 2026-12-03. Local tests verified the API envelope, status mapping and code-only validation details. The per-method gate matched the generated inventory and detected a new method that lacked an admission check and an inventory row.

B7b verification on 2026-12-03. Local checks verified the admin and user API envelopes, request validation, the file and form contracts, and database ingress tracing for the shared wrapper.

B7c verification on 2026-12-03. Local checks verified the coach data envelopes, sanitized validation and email conflicts, covered team ownership filters and kept file and provider contracts.

B7d verification on 2026-12-03. Local validation covered the public rate budgets, code-only errors, the confirmation form redirect, the messaging attachment response, and the enforcing pattern gate.

The 2026-12-03 B8 fix 2 browser check verified the dashboard document handoff after the password route recovered from a rejected session refresh.

**Last verified:** 2026-12-07 for Revoke, Restore, Enable and Disable as the first coach-access call of a database session, in disposable PostgreSQL 17 (the production check after PR #219 found the first three failing; fixed by migration `20261208110000`, production recheck pending). 2026-12-07 for assistant roster authorization, roster transfer, required audit rows and Auth compensation in mocked route tests and disposable PostgreSQL 17. The synthetic browser session verified the assistant’s roster pages, banner and next-request revocation. The earlier Disable roster checks and acting-coach behavior passed mocked route tests on 2026-12-07. Disposable PostgreSQL 17 verified the roster guards and messaging filters. The disabled-coach production acceptance check is pending. 2026-12-06 for coach approval, student access, and account-link issuance in local tests and disposable PostgreSQL. The Assist Coach action order passed mocked Auth tests. The hosted signed-in lockout passed in production with a synthetic coach (disable, refused session and sign-in, enable, restore). 2026-12-05 for the registration finish step without MetaCTF provisioning, in route tests. 2026-12-05 against Phase 1 baseline `a9c4562c` and the subsequent administrator-role migration. Student role and activation used unit tests and disposable PostgreSQL. Dashboard navigation used fixture sessions. Hosted password policy and SkillBit sign-in remain release checks. The school lookup and the v2 optional field passed locally on 2026-12-05. Hosted school lookup is pending. On 2026-12-06, mocked requests verified the Monday webhook gate before the body and the provider challenge response. On 2026-12-06 a page test verified the undated registration copy and the year-round greeting. On 2026-12-06 schema, page and route tests verified the required Live Scan and Mandated Reporter answers.
