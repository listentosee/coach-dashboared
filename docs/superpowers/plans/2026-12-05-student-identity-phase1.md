# Student Identity, SAML Sign-On and Student Dashboard — Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use lts-superpowers:subagent-driven-development (recommended) or lts-superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every 2027 student and coach a name-free `cg-` game handle, a student sign-in confined to a student dashboard, and a one-click signed SAML launch into SkillBit, while no student data goes to MetaCTF.

**Architecture:** Students are Supabase Auth users marked `app_metadata.account_type = 'student'`. Every server data read goes through the existing central helper `getServiceRoleSupabaseClient()`. Its resolver maps a student session to a new `coach_student` workload role with narrow grants. The Data API guard refuses student tokens outright, so a student's own token reaches no table, view or function. A fixed-template SAML Response is signed with `xml-crypto` using a key read from Vault through `lib/secrets`.

**Tech Stack:** Next.js 15.5 App Router, Supabase Auth and Postgres 17, Vercel KMS scoped tokens, Supabase Vault, `xml-crypto` 6.4.0, `react-markdown` 9, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-04-student-identity-saml-dashboard-design.md` (approved 2026-12-05; D19 records the data-boundary amendment).

## Global Constraints

- Handle format: `cg-` + 6 characters from `abcdefghjkmnpqrstuvwxyz23456789`, generated with `crypto.randomInt`, retried on collision. Game id: `<handle>@cyber-guild.org`. Immutable and never reused.
- Student auth user: email `<handle>@cyber-guild.org`, `email_confirm: true`, no password at creation, `app_metadata.account_type = 'student'`, created through `lib/supabase/auth-admin.ts` only.
- Activation token: 32 random bytes, stored only as SHA-256 hex, expires after 7 days, single use.
- SAML: IdP entity ID `https://coach.cyber-guild.org/saml/idp`. SP entity/audience `https://app.metactf.com/`. ACS `https://app.metactf.com/saml/module.php/saml/sp/saml2-acs.php/iesyned-g7wq1k`. RelayState `https://app.metactf.com/authroute.php?p=iesyned-g7wq1k`. NameID format `urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress`. Validity: NotBefore now − 1 min, NotOnOrAfter now + 5 min. Sign the **Response** with RSA-SHA256, SHA-256 digest, enveloped-signature + exclusive C14N; the Signature goes immediately after the Response's `Issuer`.
- Attributes: `firstName` = real first name, `lastName` = handle, `email` = handle email, `syned_user_id` = competitor id (students) or profile id (coaches). Nothing else.
- Approved names (Scott, 2026-12-05): Vault `GAME_PLATFORM_SAML_PRIVATE_KEY`, `GAME_PLATFORM_SAML_CERTIFICATE`; workload role `coach_student`.
- No game API calls in Phase 1. No student name, email, handle or token in logs, error bodies, fixtures or commit messages.
- Every migration version is 14 digits, unique, sorts after `20261204033500`, and is applied only by merging (never by hand or MCP).
- All database access goes through the central helpers (`getServiceRoleSupabaseClient`, `createScopedServerClient` via `lib/secrets`, `lib/supabase/auth-admin.ts`). The user-session client (`createServerClient`) is used only for `auth.getUser()` in student code.

- Student session scope (Scott, 2026-12-05 10:08 PST, spec D20): "If their dashboard access is compromised it should only allow the attacker into the gaming platform. Never into the Coach Dashboard system." The one-time profile link is the only path to demographic data and is never reachable from the student dashboard. `coach_student` holds no INSERT, UPDATE or DELETE except `activity_logs` INSERT.
- Profile completion is the gate to the dashboard (Scott, 2026-12-05 10:08 PST): "Completing that data is the gate to access their dashboard." The account and activation token are issued only by a completing save on the one-time link; `/student` and the launch route also refuse a student whose competitor `status` is `pending`.

## Review Focus

1. **A signed-in student opens a coach page or calls a coach API.** Expected: middleware redirects pages to `/student`; any coach route that reads data gets `coach_student` grants and fails closed. Pinned by Task 3 and Task 7 tests.
2. **A student re-opens a regenerated profile link while signed in.** The public profile route then resolves `coach_student` (cookie present) and cannot write `competitors`. Expected: the save still works. Task 6 makes the public profile and activation routes use `createScopedServerClient('coach_app')` explicitly, with a test that sets student cookies.
3. **First name with XML metacharacters or non-ASCII** (`O'Brien & <Co>`, `Zoë`). Expected: valid, verifiable XML. Pinned in Task 8.
4. **Typed sign-in names.** `CG-AB2CD3`, `cg-ab2cd3 ` with a trailing space, or the full `cg-ab2cd3@cyber-guild.org`. Expected: all sign in as the same account. Pinned in Task 7.
5. **Activation token replay or race.** Two concurrent activations with one token. Expected: exactly one succeeds. Task 5 uses a conditional `UPDATE ... WHERE used_at IS NULL AND expires_at > now() RETURNING`, with a test.

## Source-of-Truth Contract

- Canonical documents consulted: `docs/source-of-truth/architecture/authentication-standards.md`, `integrations/sso-partner-integration.md`, `integrations/game-platform-integration.md`, `operations/student-archive-runbook.md`, `operations/db-migration-runbook.md`, and the SkillBit SSO PDF.
- Binding invariants: `getUser()` for authorization. Central workload client only (`authentication-standards.md:16`, `:20`). PostgREST runs `public.data_api_guard()` before every query. Vault reads only through `get_coach_secret` with the allowlist. `anon` gets nothing new. Turnstile on public forms. A Turnstile token is single-use. `must_change_password` and `coach_registration_pending` are server-owned. Migrations apply by merge only. No PII in logs.
- Required final updates: Task 13 (authentication-standards, sso-partner-integration, game-platform-integration, student-archive-runbook, new `features/student-dashboard.md`, bucket READMEs and footers).

## Prior-Art Contract

- Capabilities audited: SAML signing; key custody; student authentication; account creation; role gating; data isolation; announcement storage and rendering; season ban.
- Selected primitives:
  - `xml-crypto` `SignedXml` (`addReference`, `computeSignature`, `getSignedXml`; verify with `checkSignature`).
  - Supabase Auth Admin `createUser` / `updateUserById` (`password`, `ban_duration`) through `lib/supabase/auth-admin.ts`.
  - Vault through `lib/secrets` `readCredential`.
  - Vercel KMS scoped tokens through `lib/supabase/scoped-token.ts`.
  - PostgREST `db_pre_request` (`public.data_api_guard`).
  - Postgres `AS RESTRICTIVE` policies.
  - `react-markdown` (no `rehype-raw`), as in `components/coach-messaging/message-viewer.tsx`.
  - Node `crypto.randomInt`, `crypto.randomBytes`, `createHash('sha256')`.
- Repository precedents:
  - PR #172 / `600f607`: adding a workload role, Vault reader, guard pin and assert file.
  - `20261201201400_guard_competitor_server_owned_writes.sql`: server-owned competitor columns.
  - `app/api/auth/set-password/route.ts`: password through Auth Admin.
  - `lib/auth/turnstile.ts`.
- Approved custom mechanisms: the SAML Response template and signer (D15); the handle generator and activation tokens.
- Prohibited reinventions:
  - No per-route Supabase clients or bespoke definer RPCs for student reads.
  - No HTML sanitizer: render `body_markdown` with `react-markdown` instead.
  - No inbound SAML parsing.
  - No environment-variable fallback for SAML keys.
  - No new job type for account retries (Task 6 retries on the next profile save).

## Risk Contract

- High-risk surfaces:
  - the new workload role and guard (T1, T2)
  - the resolver (T3)
  - server-owned columns (T4)
  - auth account creation and activation (T5, T6)
  - middleware and sign-in (T7)
  - SAML signing and key custody (T8, T9)
  - the archive ban (T12)
- Required evidence:
  - Each migration has an `__tests__/<version>_*.assert.sql` run on a disposable PostgreSQL 17 replay, plus the Supabase Preview check.
  - After merge, read-only catalog queries in production show:
    - `coach_student` exists with the expected grants;
    - the guard denies `account_type = student`;
    - `coach_library_select` is restricted;
    - `anon` has no new privilege.
  - Negative tests for every denial named in the tasks.

## Standards Manifest

- Registry: none. The repo has not opted in (no `pat-registry.json`).
- Applicable standards: (no PAT IDs; quoted rules with citations)
  - `docs/source-of-truth/architecture/authentication-standards.md:20`: "Server workloads use the publishable key with a short-lived scoped token through `lib/supabase/server.ts`."
  - `authentication-standards.md:166`: "PostgREST runs `public.data_api_guard()` after selecting the request role and before evaluating the query."
  - `authentication-standards.md:172`: "Request input cannot select a role, RPC, or secret name."
  - `CLAUDE.md` (Database & Migrations): "Never apply a repo migration to production by hand."
- Un-minted standards: none.

## Owner steps (Scott, before Task 1 merges)

- **O1. KMS issuer for `coach_student`.** Create a Production Vercel KMS issuer whose token claims `role: coach_student`, audience `authenticated`, matching the four existing issuers. I can create it through the Vercel tools with your go-ahead. Record its issuer id and subject for Task 1.
- **O2. SAML key pair into Vault.** Run this locally, then store each file's contents in Vault under its approved name. The private key never enters chat, the repo or logs.

  ```bash
  openssl req -x509 -newkey rsa:3072 -sha256 -days 1095 -nodes -keyout saml.key -out saml.crt -subj "/CN=coach.cyber-guild.org SAML IdP"
  ```

  Store `saml.key` as `GAME_PLATFORM_SAML_PRIVATE_KEY` and `saml.crt` as `GAME_PLATFORM_SAML_CERTIFICATE`. I check by name and blank/non-blank only.

## Calls for Scott — approved 2026-12-05 10:10 PST ("Yes, both": the five calls and Codex execution with Claude auditing)

- **C1. Report card stays in Phase 2.** The report card reads Game Platform activity, which only exists after Phase 2 linking. The student dashboard shows "Report card coming soon". (Spec §6.2 put student access in Phase 1.)
- **C2. Archive restore is not built here.** No restore feature exists today, and the first restore is needed for the 2028 season. Phase 1 bans archived students' accounts (Task 12). The restore goes to `post-lockdown-list.md` on your yes.
- **C3. Account retry without a job.** A failed account creation is retried on the next profile save (the coach's regenerate link). The roster shows "sign-in pending". (Spec §7.4 said "a queued job retries".)
- **C4. Metadata route is admin-only.** You download the IdP metadata and send it to SkillBit, so Vault is never read for an anonymous caller.
- **C5. End-to-end runs in production.** Scoped tokens mint only when `VERCEL_ENV === 'production'` (`lib/supabase/scoped-token.ts:83`), so a preview deployment cannot exercise this flow. It needs SkillBit's test-org ACS/RelayState (spec §9 open item 1).

---

### Task 1: `coach_student` workload role

**Files:**
- Create: `supabase/migrations/20261205120000_coach_student_workload.sql`, `supabase/migrations/__tests__/20261205120000_coach_student_workload.assert.sql`
- Modify:
  - `deploy/db-roles/vault-readers.json` (issuers, migrationVersion)
  - `deploy/db-roles/coach-role-grants.json`
  - `scripts/db-roles/render-vault.ts` (`vaultWorkloadRoles`)
  - `scripts/db-roles/render-central-workload.ts`
  - `scripts/db-roles/scan.ts` and `drift.ts`, wherever role lists are enumerated
- Test: `scripts/db-roles/*.test.ts`

**Interfaces:**
- Produces:
  - DB role `coach_student` (NOLOGIN NOINHERIT NOBYPASSRLS, granted to `authenticator` SET TRUE).
  - `ScopedDatabaseRole` now includes `'coach_student'` (derived from `issuers`).
  - Guard pin for `coach_student` → `https://kms.vercel.com/<O1 issuer id>`.
- Grants (column-level, plus `central_student_select_<table>` `USING (true)` policies):
  - `competitors (id, first_name, game_handle, coach_id, auth_user_id, status)`: SELECT.
  - `competitor_announcement_campaigns (id, subject, body_markdown, post_to_dashboard, audience_coach_id, published_at)`: SELECT.
  - `activity_logs`: INSERT.

**Risk:** high — a new database identity.

**Prior-art use:** follow PR #172 (`600f607`) file-for-file. `data_api_guard` gains `coach_student` in its role list and CASE; `get_coach_secret` gains the pinned issuer.

**PAT markers:** none — the repo has no registry.

**Verification contract:**
- `pnpm db:roles:check` passes.
- `pnpm exec vitest run scripts/db-roles` passes.
- The assert file passes on a disposable PG17 replay. It must show:
  - a `coach_student` token with the wrong issuer, or a lifetime over 300 s, gets CD401;
  - `coach_student` cannot SELECT `competitors.last_name`, `email_personal` or `parent_email`;
  - `coach_student` cannot SELECT `profiles` or `teams`;
  - `coach_student` cannot EXECUTE any of the 57 definer functions;
  - `anon` gains nothing;
  - `coach_student` holds no INSERT, UPDATE or DELETE privilege on any object except `activity_logs` INSERT (D20).

**Contract preservation:** the existing four roles, their pins and grants are unchanged (the assert compares them before and after).

- [x] **Task complete:** commit `feat(db): add the coach_student workload role` (SHA recorded in `student-p1-task1-report.md`).
- [ ] **Step 1:** Write the assert file with the denials above, plus positive checks for each granted column.
- [ ] **Step 2:** Run it on a disposable replay of `main`. Expected: FAIL (role missing).
- [ ] **Step 3:** Write the migration and manifest changes, using O1's issuer id and subject.
- [ ] **Step 4:** Re-run the replay, `pnpm db:roles:check` and the db-roles vitest. Expected: PASS.
- [ ] **Step 5:** Commit `feat(db): add the coach_student workload role`.

### Task 2: Student data boundary in the database

**Files:**
- Create: `supabase/migrations/20261205120100_student_data_boundary.sql`, `supabase/migrations/__tests__/20261205120100_student_data_boundary.assert.sql`

**Interfaces:**
- Produces:
  - `public.data_api_guard()` raises CD403 (`X-CD-Guard: student`) when the selected role is `authenticated` and `request.jwt.claims -> 'app_metadata' ->> 'account_type' = 'student'`.
  - Restrictive policy `student_no_storage` on `storage.objects`, `FOR ALL TO authenticated`, USING and WITH CHECK `coalesce(auth.jwt() -> 'app_metadata' ->> 'account_type', '') <> 'student'`.
  - `coach_library_documents.coach_library_select` becomes `USING (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid()))`.
  - `storage` policy `coach_library_read` gets the same `EXISTS` condition.

**Risk:** high — changes the request guard for every Data API call.

**Prior-art use:** `pgrst.db_pre_request` guard (already installed on `authenticator`); Postgres restrictive policies.

**PAT markers:** none — no registry.

**Verification contract:** the assert file proves:
- a student-claims request is denied on a table, a view (`comp_team_view`) and a definer RPC (`list_coaches_minimal`);
- a coach-claims request still passes;
- workload-role requests are unaffected;
- a student cannot SELECT or INSERT into `storage.objects` in `coach-library` or `messages`;
- a coach still reads `coach-library`.

**Contract preservation:** service_role and workload-pin branches of the guard are byte-identical apart from the added branch. Coach and admin storage behavior is unchanged.

- [x] **Task complete:** commit `feat(db): refuse student tokens at the Data API and in Storage` (SHA recorded in `student-p1-task2-report.md`).
- [ ] **Step 1:** Write the assert file. It starts from the latest guard definition in `20261203210000_data_api_service_role_enforcement.sql`.
- [ ] **Step 2:** Replay. Expected: FAIL (student allowed).
- [ ] **Step 3:** Write the migration (`CREATE OR REPLACE FUNCTION public.data_api_guard()`, the policies).
- [ ] **Step 4:** Replay. Expected: PASS.
- [ ] **Step 5:** Commit `feat(db): refuse student tokens at the Data API and in Storage`.

### Task 3: Resolver maps students to `coach_student`

**Files:**
- Modify: `lib/supabase/workload-role.ts`
- Test: `lib/supabase/workload-role.test.ts`

**Interfaces:**
- Consumes: Task 1 role.
- Produces: `resolveWorkloadRole(url, createSessionClient): Promise<'coach_app' | 'coach_admin' | 'coach_student'>`. After `getUser()` succeeds, a user whose `app_metadata.account_type === 'student'` returns `'coach_student'` without reading `profiles`. All other branches are unchanged. The cache stores the student role under the same cookie hash.

**Risk:** high — the single choke point for workload identity.

**Prior-art use:** the existing central resolver.

**PAT markers:** none — no registry.

**Verification contract:** `pnpm exec vitest run lib/supabase/workload-role.test.ts` passes.

**Contract preservation:** no cookie → `coach_app`; `getUser` error → `coach_app`; admin profile → `coach_admin`; coach → `coach_app`.

- [x] **Task complete:** commit `feat(auth): resolve student sessions to coach_student` (SHA recorded in `student-p1-task3-report.md`).
- [ ] **Step 1:** Add tests:
  - `it('resolves a student session to coach_student and never reads profiles')` asserts the result is `'coach_student'` and the `from` mock was not called;
  - `it('keeps coach and admin resolution unchanged')`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement the student branch.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat(auth): resolve student sessions to coach_student`.

### Task 4: Game handles

**Files:**
- Create:
  - `supabase/migrations/20261205120200_game_handles.sql` and its assert file
  - `lib/identity/game-handle.ts`
  - `lib/identity/game-handle.test.ts`
- Modify: `deploy/db-roles/coach-role-grants.json`

**Interfaces:**
- Produces (SQL):
  - Table `public.game_handles (handle text PRIMARY KEY CHECK (handle ~ '^cg-[abcdefghjkmnpqrstuvwxyz23456789]{6}$'), owner_kind text NOT NULL CHECK (owner_kind IN ('competitor','coach')), owner_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (owner_kind, owner_id))`, with RLS on.
  - A trigger rejects UPDATE and DELETE on it.
  - Columns `competitors.game_handle text UNIQUE REFERENCES game_handles(handle)` and `profiles.game_handle text UNIQUE REFERENCES game_handles(handle)`.
  - A `BEFORE UPDATE` trigger on both tables rejects changing a non-null `game_handle`.
  - `guard_competitor_server_owned_writes()` adds `game_handle` and `auth_user_id` to its server-owned columns.
  - `coach_app`: INSERT and SELECT on `game_handles`; UPDATE (`game_handle`) on both tables.
- Produces (TS):
  - `GAME_HANDLE_ALPHABET`, `GAME_HANDLE_PATTERN: RegExp`, `GAME_HANDLE_DOMAIN = 'cyber-guild.org'`.
  - `generateGameHandle(): string`.
  - `gameHandleEmail(handle: string): string`.
  - `ensureGameHandle(supabase: AnySupabaseClient, owner: { kind: 'competitor' | 'coach'; id: string }): Promise<string>`. It returns the existing handle; otherwise it inserts into `game_handles`, retrying up to 5 times on 23505, then sets the owner column.

**Risk:** high — server-owned identity columns.

**Prior-art use:** `crypto.randomInt`; `20261201201400` write-guard precedent.

**PAT markers:** none — no registry.

**Verification contract:**
- Vitest for `game-handle.test.ts` passes.
- The assert file proves:
  - a coach session cannot set `competitors.game_handle` or `auth_user_id`;
  - a set handle cannot change;
  - `game_handles` rows cannot be deleted;
  - the pattern check rejects `cg-ab1cd0`.

**Contract preservation:** existing server-owned columns stay guarded.

- [x] **Task complete:** commit `feat(identity): immutable cg- game handles` (SHA recorded in `student-p1-task4-report.md`).
- [ ] **Step 1:** Tests:
  - `generateGameHandle()` matches `/^cg-[abcdefghjkmnpqrstuvwxyz23456789]{6}$/` across 1,000 draws;
  - `ensureGameHandle` returns the existing handle without inserting;
  - it retries on a mocked 23505 and fails after 5;
  - `gameHandleEmail('cg-ab2cd3') === 'cg-ab2cd3@cyber-guild.org'`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Write the migration and assert file, then implement `lib/identity/game-handle.ts`.
- [ ] **Step 4:** Run vitest and replay. Expected: PASS.
- [ ] **Step 5:** Commit `feat(identity): immutable cg- game handles`.

### Task 5: Student auth accounts and activation tokens

**Files:**
- Create:
  - `supabase/migrations/20261205120300_student_accounts.sql` and its assert file
  - `lib/students/account.ts`
  - `lib/students/account.test.ts`

**Interfaces:**
- Produces (SQL):
  - `handle_new_user()` (replace from `20261204033500_profile_account_state.sql`) returns NEW early when `NEW.raw_app_meta_data ->> 'account_type' = 'student'`.
  - Column `competitors.auth_user_id uuid UNIQUE`.
  - Table `public.student_activations (id uuid PK DEFAULT gen_random_uuid(), competitor_id uuid NOT NULL REFERENCES competitors(id) ON DELETE CASCADE, token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'), expires_at timestamptz NOT NULL, used_at timestamptz, created_at timestamptz NOT NULL DEFAULT now())`, with RLS on.
  - `coach_app`: INSERT, SELECT and UPDATE(`used_at`) on it, plus `central_app_*` policies.
- Produces (TS):
  - `provisionStudentAccount(supabase: AnySupabaseClient, competitorId: string): Promise<{ authUserId: string; handle: string }>`. It is idempotent: it calls `ensureGameHandle`, then `createUser` with the Global Constraints values, then sets `auth_user_id`. On "email already registered" it looks up the user by email with `listUsers` and links it only when `app_metadata.account_type === 'student'`; otherwise it throws `StudentAccountConflictError`.
  - `issueActivationToken(supabase, competitorId): Promise<string>`. It returns the raw base64url token and stores only its hash, expiring in 7 days.
  - `redeemActivationToken(supabase, rawToken): Promise<{ competitorId: string; authUserId: string } | null>`. It hashes the token, then runs a single conditional `UPDATE ... SET used_at = now() WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING competitor_id`.

**Risk:** high — creates Auth users.

**Prior-art use:** `lib/supabase/auth-admin.ts` `createUser`/`listUsers`; `crypto.randomBytes(32)`; `createHash('sha256')`.

**PAT markers:** none — no registry.

**Verification contract:**
- Vitest passes.
- The assert file proves:
  - inserting an `auth.users` row with student metadata creates no `profiles` row, while one without it still does;
  - plain tokens are never stored (CHECK);
  - `coach_student` cannot read `student_activations`.

**Contract preservation:** coach registration through `handle_new_user` is unchanged (existing `app/api/auth/register` tests still pass).

- [x] **Task complete:** commit `feat(students): student auth accounts and hashed activation tokens` (SHA recorded in `student-p1-task5-report.md`).
- [ ] **Step 1:** Tests:
  - `provisionStudentAccount` calls `createUser` with `{ email: 'cg-…@cyber-guild.org', email_confirm: true, app_metadata: { account_type: 'student' } }` and no `password`;
  - a second call does not call `createUser`;
  - a conflict with a non-student user throws `StudentAccountConflictError`;
  - the token is 43 base64url characters and the stored value is its SHA-256 hex;
  - redeem returns null for expired, used or unknown tokens;
  - two concurrent redeems produce one success.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Migration, assert file, implementation.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat(students): student auth accounts and hashed activation tokens`.

### Task 6: Profile completion, activation route and page

**Files:**
- Modify:
  - `lib/integrations/game-platform/service.ts` (`onboardCompetitorToGamePlatform`)
  - `lib/integrations/game-platform/auto-onboard.ts`
  - `app/api/competitors/profile/[token]/update/route.ts`
  - `app/update-profile/[token]/page.tsx`
  - `lib/auth/turnstile-actions.ts`
  - `app/api/competitors/paged/route.ts` and `app/dashboard/page.tsx` (roster)
- Create:
  - `app/api/student/activate/route.ts`
  - `app/api/student/activate/route.test.ts`
  - `app/auth/activate/page.tsx`
- Test: `app/api/competitors/profile/[token]/update/route.test.ts`

**Interfaces:**
- Consumes: Task 4 `ensureGameHandle`; Task 5 `provisionStudentAccount`, `issueActivationToken`, `redeemActivationToken`; `updateUserById`.
- Produces:
  - `onboardCompetitorToGamePlatform` returns `{ status: 'skipped_sso_jit', competitor }` right after loading the competitor, before any client call (add it to `OnboardResult`). Every existing enqueue site becomes harmless.
  - The legacy automatic competitor onboarding helper and its three call sites are removed (profile update, `zoho/webhook`, `zoho/upload-manual`).
  - The profile update route uses `createScopedServerClient('coach_app')` instead of `getServiceRoleSupabaseClient()`. It is a token-authorized public route, so its identity must not follow a visitor's cookies.
  - When the new status is not `pending`, the route calls `provisionStudentAccount`, then `issueActivationToken`, and adds `activation: { token, handle }` to the response. On failure it logs `'Student account provisioning failed'` (no identifiers) and returns the save as successful without `activation`.
  - `TURNSTILE_ACTIONS.studentActivate = 'student-activate'`.
  - `POST /api/student/activate` takes `{ token: string, password: string (min 12), captchaToken }`. It runs `rejectPublicRateLimit`, then Turnstile, then `redeemActivationToken`, then `updateUserById(authUserId, { password })`, and writes `activity_logs` (`action: 'student_account_activated'`, no PII). Responses:
    - 200 `{ handle }`;
    - 400 validation;
    - 403 captcha;
    - 410 `'This link has expired or was already used. Ask your coach for a new link.'`;
    - 503 credential unavailable.
  - Page `/auth/activate` reads the token from `location.hash` (`#t=`), shows the handle, and collects the password with the Turnstile widget. On success it routes to `/auth/login?handle=<handle>`.
  - The profile page navigates to `/auth/activate#t=<token>` when the save response carries `activation`.
  - The paged roster route adds `game_handle` and `student_sign_in: 'ready' | 'pending' | null` (`ready` when `auth_user_id` is set; `pending` when status is not `pending` and `auth_user_id` is null). The roster shows the handle and a "sign-in pending" badge.

**Risk:** high — public routes and the switch-off of MetaCTF onboarding.

**Prior-art use:** `app/api/auth/set-password/route.ts`; `lib/auth/turnstile.ts`; `rejectPublicRateLimit`.

**PAT markers:** none — no registry.

**Verification contract:** the route tests pass, including:
- a request carrying student auth cookies still saves the profile (Review Focus 2);
- `createUser` on the game client is never called (spy);
- an activation replay returns 410;
- no response or log contains the handle, name or token.

**Contract preservation:** profile validation, email-uniqueness, parent-email deliverability and token invalidation are unchanged. Coach-side status values are unchanged; `game_platform_id` is left null in Phase 1.

- [x] **Task complete:** commit `feat(students): activation at profile complete; stop MetaCTF onboarding` (SHA recorded in `student-p1-task6-report.md`).
- [ ] **Step 1:** Tests:
  - `it('does not call the game platform on profile complete')`;
  - `it('returns an activation token once when the profile completes')`;
  - `it('saves the profile when provisioning fails, without activation')`;
  - `it('saves when the visitor carries student cookies')`;
  - activate: success, 410 on reuse, 403 on bad captcha, password under 12 → 400.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement the service switch, route changes, activate route and both pages.
- [ ] **Step 4:** Run `pnpm test:unit` for the touched files. Expected: PASS.
- [ ] **Step 5:** Commit `feat(students): activation at profile complete; stop MetaCTF onboarding`.

### Task 7: Middleware confinement, handle sign-in, recovery refusal

**Files:**
- Modify:
  - `middleware.ts`
  - `middleware.test.ts`
  - `app/auth/login/page.tsx`
  - `app/api/auth/forgot-password/route.ts` and its test
- Create:
  - `lib/identity/sign-in-name.ts`
  - `lib/identity/sign-in-name.test.ts`

**Interfaces:**
- Produces:
  - `normalizeSignInName(input: string): string`. It trims and lowercases; when the result matches `GAME_HANDLE_PATTERN` it returns `gameHandleEmail(result)`; otherwise it returns the trimmed input.
  - `isGameHandleEmail(email: string): boolean`.
  - Middleware matcher `['/dashboard/:path*', '/student/:path*']`, with these rules:
    - a student on `/dashboard*` → redirect `/student`;
    - no user on `/student*` → `/auth/login`;
    - a non-student on `/student*` → `/dashboard`;
    - the existing `/dashboard` rules are unchanged for non-students.
  - The login form field label becomes "Email or game handle". Validation is `z.string().min(1)`, with `normalizeSignInName` applied before `signInWithPassword`. After sign-in, `app_metadata.account_type === 'student'` routes to `/student`.
  - Forgot-password returns the same generic success response and sends nothing when `isGameHandleEmail(email)`.

**Risk:** high — authentication.

**Prior-art use:** existing middleware `getUser()`; existing Turnstile login.

**PAT markers:** none — no registry.

**Verification contract:** middleware, login and forgot-password tests pass, including the Review Focus 4 cases (`CG-AB2CD3`, a trailing space, the full email).

**Contract preservation:** coach and admin redirects, the `must_change_password` gate and Turnstile on login are unchanged. Recovery does not reveal whether an account exists.

- [x] **Task complete:** commit `feat(auth): confine students to /student; handle sign-in` (SHA recorded in `student-p1-task7-report.md`).
- [ ] **Step 1:** Tests for each rule above.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat(auth): confine students to /student; handle sign-in`.

### Task 8: SAML Response builder and signer

**Files:**
- Create:
  - `lib/integrations/game-platform/saml/constants.ts`
  - `lib/integrations/game-platform/saml/response.ts`
  - `lib/integrations/game-platform/saml/response.test.ts`
- Modify: `package.json`, `pnpm-lock.yaml` (`xml-crypto@6.4.0`)

**Interfaces:**
- Produces:
  - `SAML_IDP_ENTITY_ID`, `SKILLBIT_SP_ENTITY_ID`, `SKILLBIT_ACS_URL`, `SKILLBIT_RELAY_STATE` (Global Constraints values; the only place they appear).
  - `type SamlSubject = { handle: string; firstName: string; synedUserId: string }`.
  - `buildSamlResponse(subject: SamlSubject, now: Date): { xml: string; responseId: string }`. It uses a fixed template, and every substituted value passes through `escapeXml` (`& < > " '`).
  - `signSamlResponse(xml: string, keys: { privateKeyPem: string; certificatePem: string }): string`. It uses `SignedXml` with `signatureAlgorithm` `http://www.w3.org/2001/04/xmldsig-more#rsa-sha256`, `canonicalizationAlgorithm` `http://www.w3.org/2001/10/xml-exc-c14n#`, and a reference to the Response `ID` with transforms enveloped-signature + exc-c14n and SHA-256 digest. Location: after `/*[local-name()='Response']/*[local-name()='Issuer']`.

**Risk:** high — the signature is SkillBit's only trust anchor.

**Prior-art use:** `xml-crypto` `SignedXml` (docs: https://github.com/node-saml/xml-crypto#signing-xml-documents).

**PAT markers:** none — no registry.

**Verification contract:**
- `pnpm exec vitest run lib/integrations/game-platform/saml` passes.
- The test generates a throwaway RSA-3072 pair in-process (`crypto.generateKeyPairSync` plus a self-signed cert fixture under `tests/fixtures/saml/`, synthetic only).
- The signature verifies with `checkSignature`.
- The Signature element is the second child of Response.
- NameID, Audience, Recipient, Destination and the times equal the expected values.
- Attributes are exactly the four names.
- First names `O'Brien & <Co>` and `Zoë` round-trip (Review Focus 3).
- Tampering with `lastName` breaks verification.

**Contract preservation:** N/A (new module).

- [x] **Task complete:** commit `feat(saml): signed SkillBit SAML Response` (SHA recorded in `student-p1-task8-report.md`).
- [ ] **Step 1:** Write the tests above.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** `pnpm add xml-crypto@6.4.0`; implement both functions.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat(saml): signed SkillBit SAML Response`.

### Task 9: SAML launch and metadata routes; coach handle at setup

**Files:**
- Create:
  - `app/api/game-platform/saml/launch/route.ts` and its test
  - `app/api/game-platform/saml/metadata/route.ts` and its test
  - `supabase/migrations/20261205120400_saml_vault_readers.sql` and its assert file
- Modify:
  - `deploy/db-roles/vault-readers.json`
  - `app/api/coaches/register/route.ts` (finalizer)

**Interfaces:**
- Consumes: Task 3 resolver; Task 4 `ensureGameHandle`; Task 8.
- Produces:
  - Vault readers `gamePlatformSamlKey` → `GAME_PLATFORM_SAML_PRIVATE_KEY` and `gamePlatformSamlCertificate` → `GAME_PLATFORM_SAML_CERTIFICATE`, each with `environmentVariable` equal to `secretName` and roles `["coach_admin","coach_app","coach_student"]`. Allowlist rows go in the migration.
  - `GET /api/game-platform/saml/launch`:
    1. Calls `getUser()` (401 if signed out).
    2. Gets `role` from `resolveWorkloadRole(...)`.
    3. Gets the subject:
       - student: competitor `.eq('auth_user_id', user.id)` → `{ handle: game_handle, firstName: first_name, synedUserId: id }`; 403 `'Finish your profile first.'` when `status = 'pending'`;
       - coach/admin: profile `.eq('id', user.id)` → `ensureGameHandle({kind:'coach'})`, with `synedUserId` = profile id.
    4. Returns 409 `'Your game account is not ready yet.'` without a handle.
    5. Reads both credentials with `readCredential(op, role)` (503 on `CredentialUnavailableError`).
    6. Builds and signs (500 with a generic body; logs the error name only).
    7. Returns `text/html`, `Cache-Control: no-store`: a POST form to `SKILLBIT_ACS_URL` with `SAMLResponse` (base64) and `RelayState`, auto-submitted by an inline script, with a `<noscript>` submit button.
    8. Writes `activity_logs` `game_platform_saml_launch` (no PII).
  - `GET /api/game-platform/saml/metadata`: admin only (403 otherwise). Returns `application/samlmetadata+xml` with entity ID, `SingleSignOnService` Location `https://coach.cyber-guild.org/api/game-platform/saml/launch` (HTTP-Redirect and HTTP-POST) and the certificate.
  - The coach finalizer calls `ensureGameHandle({ kind: 'coach', id: user.id })` after the profile update. Failure is logged and does not fail registration; the launch route assigns the handle lazily.

**Risk:** high — key custody and an outward-facing assertion.

**Prior-art use:** `lib/secrets` `readCredential`; Task 8 module.

**PAT markers:** none — no registry.

**Verification contract:**
- Route tests pass: signed out → 401, student without a handle → 409, Vault unavailable → 503, the student path reads with `coach_student`, a coach's path reads with `coach_app`, and the body contains no handle or name outside the base64 field.
- `pnpm db:roles:check` passes.
- The assert file passes.

**Contract preservation:** coach registration behavior is unchanged (existing tests). The MetaCTF coach `createUser` stays until Phase 2.

- [x] **Task complete:** commit `feat(saml): launch and metadata routes` (SHA recorded in `student-p1-task9-report.md`).
- [ ] **Step 1:** Write the route tests.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Readers, migration, routes, finalizer call.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat(saml): launch and metadata routes`.

### Task 10: Student dashboard and coach "Enter the game"

**Files:**
- Create:
  - `app/student/layout.tsx`
  - `app/student/page.tsx`
  - `components/student/scores-card.tsx`
  - `components/student/enter-game-button.tsx`
  - `app/student/page.test.tsx`
- Modify: the coach dashboard header (`app/dashboard/layout.tsx`)

**Interfaces:**
- Consumes: Task 3, Task 11 `AnnouncementsPanel`.
- Produces: `/student`, a server component that:
  - calls `getUser()`;
  - reads its own competitor row (`first_name, game_handle, coach_id, status`) and shows only "Finish your profile with the link from your coach" when `status = 'pending'` with `getServiceRoleSupabaseClient()` and `.eq('auth_user_id', user.id).single()`;
  - shows a header with first name and handle;
  - shows `ScoresCard` with the text "Scores coming soon";
  - shows the report card placeholder "Report card coming soon" (C1);
  - shows `EnterGameButton` (`<a href="/api/game-platform/saml/launch">Enter the game</a>`), hidden without a handle;
  - shows `AnnouncementsPanel` in a fixed-height box with `overflow-y-auto`;
  - has a sign-out control;
  - uses the slate palette and stacks on mobile.

  The coach layout gains the same "Enter the game" link.

**Risk:** normal.

**Prior-art use:** the central client; shadcn/ui `Card`.

**PAT markers:** none — no registry.

**Verification contract:**
- The page test passes: it renders the handle and first name, has no last name or email in the output, hides the button without a handle, and contains no link to `/update-profile` or any `/api/competitors` path (D20).
- Browser preview at 375 px and desktop widths.

**Contract preservation:** the coach dashboard is unchanged apart from the link.

- [x] **Task complete:** commit `feat(students): student dashboard shell` (SHA recorded in `student-p1-task10-report.md`).
- [ ] **Step 1:** Tests.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run, then check it in the browser preview. Expected: PASS.
- [ ] **Step 5:** Commit `feat(students): student dashboard shell`.

### Task 11: Dashboard announcements

**Files:**
- Create:
  - `supabase/migrations/20261205120500_dashboard_announcements.sql` and its assert file
  - `components/student/announcements-panel.tsx`
  - `lib/students/announcements.ts` and its test
- Modify:
  - `components/dashboard/admin/mailer-composer.tsx`
  - `app/api/messaging/announcements/competitors/send/route.ts`
  - `app/api/messaging/announcements/competitors/drafts/route.ts`
  - the corresponding tests

**Interfaces:**
- Produces:
  - Columns `post_to_dashboard boolean NOT NULL DEFAULT false`, `audience_coach_id uuid NULL REFERENCES profiles(id)` and `published_at timestamptz NULL` on `competitor_announcement_campaigns`. `coach_admin` gets INSERT/UPDATE on them.
  - `listStudentAnnouncements(supabase, coachId: string): Promise<Array<{ id: string; subject: string; body_markdown: string; published_at: string }>>`. It filters `post_to_dashboard = true`, `published_at IS NOT NULL` and `.or('audience_coach_id.is.null,audience_coach_id.eq.<coachId>')`, newest first, with a limit of 50.
  - The send route accepts `{ postToDashboard: boolean, sendEmail: boolean }` (at least one true; 400 otherwise). When `postToDashboard` is set, it stores `audience_coach_id = coachId ?? null` and `published_at = now()`. It enqueues email dispatch only when `sendEmail` is set.
  - The composer gains two checkboxes, "Send email" (default on) and "Post to student dashboards".
  - `AnnouncementsPanel({ items })` renders each `body_markdown` with `ReactMarkdown` + `remark-gfm` + `remark-breaks` and no `rehype-raw`.

**Risk:** normal.

**Prior-art use:** `react-markdown` as in `components/coach-messaging/message-viewer.tsx`. Existing mailer routes.

**PAT markers:** none — no registry.

**Verification contract:**
- Tests: audience filtering (all students, one coach, other coach excluded), drafts excluded, `<script>` in markdown renders as text, and the email-only path is unchanged.
- The assert file passes.

**Contract preservation:** existing email campaigns, drafts and history behave as before. `body_html` is still produced for email.

- [x] **Task complete:** commit `feat(announcements): post announcements to student dashboards` (SHA recorded in `student-p1-task11-report.md`).
- [ ] **Step 1:** Tests.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat(announcements): post announcements to student dashboards`.

### Task 12: Season archive bans student accounts

**Files:**
- Modify:
  - `app/api/admin/archive/run-season/route.ts` and its test
  - the archive snapshot columns, if `run_season_archive` copies an explicit column list. Check `student_archive` first; if so, add `supabase/migrations/20261205120600_archive_student_identity.sql` and its assert file, carrying `game_handle` and `auth_user_id`.

**Interfaces:**
- Produces: for a non-dry run, the route reads the live competitors' non-null `auth_user_id`s before calling the RPC. After the RPC succeeds, it calls `updateUserById(id, { ban_duration: '876000h' })` for each, then records `{ bannedStudentAccounts: n, banFailures: m }` in the audit metadata. Ban failures do not undo the archive; the response reports `banFailures`.

**Risk:** high — production auth state at season end.

**Prior-art use:** Auth Admin `updateUserById` `ban_duration`.

**PAT markers:** none — no registry.

**Verification contract:** route tests cover:
- a dry run bans nothing;
- a success bans every collected id;
- a partial ban failure is reported;
- the response contains ids but no names.

**Contract preservation:** archive key proof, pause requirement and snapshot counts are unchanged.

- [x] **Task complete:** commit `feat(archive): ban archived student accounts` (SHA recorded in `student-p1-task12-report.md`).
- [ ] **Step 1:** Tests.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement (plus the snapshot migration if needed).
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat(archive): ban archived student accounts`.

### Task 13: Source-of-truth synchronization

**Files:**
- Modify:
  - `docs/source-of-truth/architecture/authentication-standards.md`: student accounts, `coach_student`, the guard's student branch, Storage restriction, middleware confinement, activation.
  - `integrations/sso-partner-integration.md`: SAML launch, constants, key custody, rotation, metadata; HS256 marked "retired after the production SkillBit check".
  - `integrations/game-platform-integration.md`: onboarding switched off; JIT at first SSO sign-in; handles.
  - `operations/student-archive-runbook.md`: ban step.
  - bucket READMEs and `Last verified` footers.
  - `docs/superpowers/codex/post-lockdown-list.md` (C2, if approved).
- Create: `docs/source-of-truth/features/student-dashboard.md`

**Risk:** normal.

**Prior-art use:** N/A — documentation only.

**PAT markers:** none — no registry.

**Verification contract:**
- Every factual claim is checked against the merged code with a grep cited in the commit.
- `git grep -n "maybeAutoOnboard[C]ompetitor\|getServiceRoleSupabaseClient().*student" -- app components lib middleware.ts scripts supabase/functions docs/source-of-truth` returns nothing stale.
- No SOT text says students are absent from the platform.

**Contract preservation:** unrelated SOT sections are untouched.

- [x] **Task complete:** commit `docs(sot): student identity Phase 1` (SHA recorded in `student-p1-task13-report.md`).
- [ ] **Step 1:** Edit each document.
- [ ] **Step 2:** Run the stale-reference greps.
- [ ] **Step 3:** Commit `docs(sot): student identity Phase 1`.

## Release check (after all tasks merge; production)

1. Read-only catalog queries:
   - `coach_student` grants equal Task 1's list;
   - the guard source contains the student branch;
   - `coach_library_select` is restricted;
   - no new `anon` privilege;
   - both SAML Vault names are non-blank.
2. Scott, signed in as a synthetic test student in production: profile complete → activation → sign-in → `/student` → Enter the game → SkillBit test org. Then repeat starting at SkillBit (SP-initiated). This waits for SkillBit's test-org ACS/RelayState (C5).
3. After step 2 passes:
   - retire `app/api/metactf/sso/route.ts`, its `gamePlatformSso` reader and the `GAME_PLATFORM_SSO_KEY` entry (separate PR);
   - update `sso-partner-integration.md`.
