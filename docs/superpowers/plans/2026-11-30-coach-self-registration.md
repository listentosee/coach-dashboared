# Coach Self-Registration + Self-Service Password Reset — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Replace the Monday-gated coach signup with a self-service registration (recreates the IEMCC Fillout form) that verifies email then sets a password, pushes the coach to Monday (upsert), and add self-service password reset so existing coaches can reclaim accounts.

**Architecture:** Client `signInWithOtp({shouldCreateUser})` creates an email-unconfirmed user carrying identity metadata; the hardened `handle_new_user` trigger owns the `profiles` row (role forced to `coach`); the coach clicks the emailed link → `/auth/callback` (code **or** token_hash) → `/auth/set-password` (`updateUser`) → finalize (`/api/coaches/register` UPDATE + Monday upsert). Reset reuses `resetPasswordForEmail` → same callback → same set-password page. A `must_change_password` gate forces password-set before dashboard access.

**Tech Stack:** Next.js 15 App Router, `@supabase/ssr`, Supabase Auth (OTP/recovery/`updateUser`), Postgres trigger + jsonb, Monday.com GraphQL, Vitest.

**Spec:** `docs/superpowers/specs/2026-11-30-coach-self-registration-design.md` — **§10 supersedes §7 where they conflict; build from §10.**

## Global Constraints

- `supabase.auth.getUser()` for authz (middleware + routes); `getSession()` is ESLint-banned in `app/api/**`, `route.ts`, `middleware.ts`.
- `@supabase/ssr` only; never `@supabase/auth-helpers-nextjs`.
- Idempotent SQL migrations (`IF NOT EXISTS`, `CREATE OR REPLACE`), applied by hand in the SQL editor; Claude runs dev-branch verification + prod migration.
- No PII / no env var names in logs or client errors.
- Production origin `https://coach.cyber-guild.org`; redirect allow-list is a deploy prereq (design §10 R6).
- Never trust client `user_metadata` for `role`/`is_approved`/`monday_coach_id` (design §10 R3).

## Review Focus

- **Client submits `role:'admin'`** in OTP metadata → must NOT mint an admin (trigger forces `coach`). Pinned: Task 1 test.
- **Second self-registrant with no `monday_coach_id`** → must not collide on the UNIQUE constraint / lose the profile. Pinned: Task 1 test.
- **User reaches `/dashboard` without setting a password** (OTP/recovery session is a full session) → must be forced to set-password. Pinned: Task 3 test.
- **Expired/failed callback code** → must not land authenticated with no session on set-password. Pinned: Task 3 test.
- **Finalize re-run / collision with the trigger row** → must UPDATE not insert, and Monday upsert must not duplicate. Pinned: Tasks 4 + 5 tests.

---

## Prior-Art Contract

- Capabilities audited: email-verified account creation; set-password-after-verify; logged-out reset; auth email; rich-form persistence + Monday mirror.
- Selected primitives: Supabase `signInWithOtp({shouldCreateUser})`, `resetPasswordForEmail`, `updateUser`, `exchangeCodeForSession`/`verifyOtp` in `/auth/callback`; `@supabase/ssr`; Postgres trigger + jsonb; `app_metadata.must_change_password` + existing middleware force-reset gate; `MondayClient`.
- Repository precedents: `app/auth/callback/route.ts` (code exchange), `app/auth/force-reset` + `/api/auth/clear-must-change` (`updateUser`+`refreshSession`+must_change), `app/api/coaches/register` + `handle_new_user` (profile creation), `app/api/admin/reset-coach-password` (admin-reset fallback), `lib/integrations/monday.ts` (`getCoachByEmail`, `updateCoachStatus`).
- Approved custom mechanisms: `MondayClient.upsertCoach` (create-or-update + id write-back) — an addition, not a new integration. Nothing else.
- Prohibited reinventions: no hand-rolled verification/token scheme (use Supabase OTP/recovery); no magic-link forced-reset; no `getSession()` authz; no inline `createClient`; no new email transport (Supabase Auth SMTP, already configured).

## Standards Manifest

- Registry: none — repo has not opted in (no `pat-registry.json`).
- Applicable standards: binding rules, quoted verbatim —
  - "Use `supabase.auth.getUser()` … never `getSession()` to drive authorization."
  - "Enforce 'must change password' with `user.app_metadata.must_change_password`."
  - "Service role … use only after auth verification in trusted server flows."
  - "Write idempotent SQL (`IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`)."
  - "No PII in logs" / "No PII in error messages."
- Un-minted standards: none.

---

### Task 1: Migration — `profiles` columns + harden `handle_new_user`

**Prior-art use:** Postgres trigger + jsonb; idempotent-SQL standard; the live `handle_new_user` as the base to `CREATE OR REPLACE`.
**PAT markers:** none — repo has no pat-registry.json.

**Files:** Create `supabase/migrations/<ts>_coach_self_registration.sql`; Test `supabase/migrations/__tests__/<ts>_coach_self_registration.assert.sql`.

- `ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS organization_type text, ADD COLUMN IF NOT EXISTS registration_meta jsonb;`
- `CREATE OR REPLACE FUNCTION public.handle_new_user()` — same body as live (verified §10) **except**: `role` hardcoded `'coach'` (ignore `raw_user_meta_data->>'role'`); `is_approved` set by policy (`true`), not from client; `monday_coach_id = NULLIF(NEW.raw_user_meta_data->>'monday_coach_id','')` (→ NULL, so multiple self-registrants don't collide on the UNIQUE); copy `organization_type` + `registration_meta` from metadata. Keep the `ON CONFLICT (id) DO UPDATE` and the coaches-link block and the outer exception handler.

- [ ] **Step 1: assertion (fails first)** — on a branch: inserting an `auth.users` row with `raw_user_meta_data` `{role:'admin', is_approved:true}` yields `profiles.role='coach'`; two inserts with no `monday_coach_id` both produce profile rows (no unique violation, both `monday_coach_id IS NULL`); `organization_type`/`registration_meta` populate from metadata.
- [ ] **Step 2: run on dev branch → FAIL.** (Claude)
- [ ] **Step 3: write the migration.**
- [ ] **Step 4: apply on dev branch → assertion PASS.** (Claude)
- [ ] **Step 5: commit.** `feat(auth): profiles reg fields + harden handle_new_user (no client role/approval)`

### Task 2: `create-admin` survives the hardened trigger

**Prior-art use:** `app/api/admin/create-admin/route.ts` as the base; the trigger's `ON CONFLICT` upsert pattern.
**PAT markers:** none — repo has no pat-registry.json.

**Files:** Modify `app/api/admin/create-admin/route.ts`; Test `app/api/admin/create-admin/route.test.ts`.

Because Task 1 makes the trigger force `role='coach'`, the admin's profile must be set to `admin` explicitly. Change the profile write to an **upsert** (`.upsert({...role:'admin'}, { onConflict:'id' })`) so it overrides the trigger row, keeping the existing key-hash gate + rollback.

- [ ] **Step 1: failing test** — after create-admin, the profile `role='admin'` even though the trigger ran first.
- [ ] **Step 2: run → FAIL.** (`pnpm test:routes`)
- [ ] **Step 3: implement upsert.**
- [ ] **Step 4: run → PASS + `pnpm lint`.**
- [ ] **Step 5: commit.** `fix(admin): create-admin upserts role after hardened trigger`

### Task 3: `/auth/callback` dual-mode + `/auth/set-password` + must-change gate

**Prior-art use:** existing `/auth/callback` (`exchangeCodeForSession`), `force-reset` + `/api/auth/clear-must-change` (`updateUser`+`refreshSession`), middleware must_change gate.
**PAT markers:** none — repo has no pat-registry.json.

**Files:** Modify `app/auth/callback/route.ts`, `middleware.ts`; Create `app/auth/set-password/page.tsx`; Tests alongside.

- Callback handles **both** `?code` (`exchangeCodeForSession`) and `?token_hash&type` (`verifyOtp`); on exchange failure redirect to `/auth/login` (never to `next`). Honor `?next` (default `/dashboard`), routing OTP/recovery to `/auth/set-password`.
- `/auth/set-password`: requires a session (else → login, like force-reset); `updateUser({password})` → `POST /api/auth/clear-must-change` → `refreshSession` → `/dashboard`.
- Enforcement: the OTP/recovery-originated account carries `app_metadata.must_change_password=true` (set server-side at account creation / reset issue); reuse the middleware gate to force `/auth/set-password`. (`Interfaces`: set-password reuses `clear-must-change`.)

- [ ] **Step 1: failing tests** — callback with bad code → `/auth/login`; callback with `token_hash&type=recovery` → set-password with session; a user with `must_change_password` hitting `/dashboard` → redirected to set-password; set-password with no session → login.
- [ ] **Step 2: run → FAIL.**
- [ ] **Step 3: implement.**
- [ ] **Step 4: run → PASS + lint.**
- [ ] **Step 5: commit.** `feat(auth): dual-mode callback + set-password page + must-change gate`

### Task 4: Registration form (OTP) + finalize route rewrite

**Prior-art use:** current `app/auth/register` + `/api/coaches/register` (signUp→profile→side effects) reshaped to OTP + UPDATE; `assertEmailsUnique` with self-id tolerance.
**PAT markers:** none — repo has no pat-registry.json.

**Files:** Rewrite `app/auth/register/page.tsx`, `app/api/coaches/register/route.ts`; remove the `verify-coach` gate usage; Tests alongside. (Capture the live Fillout field widgets incl. Registration Fee Option values + conditional address fields at build time — design §8/§9.)

- Register page renders the Fillout fields; submit → `/api/validation/email` (tolerant of the user's own in-flight signup) → `signInWithOtp({ email, options:{ shouldCreateUser:true, emailRedirectTo: https://<origin>/auth/callback?next=/auth/set-password, data:{ first_name,last_name,school_name,mobile_number,organization_type, registration_meta:{experience,participated_before,fee_option,shipping_address_choice,comments,all_students_over_18}, live_scan_completed, mandated_reporter_completed } } })`. **No role/is_approved/monday_coach_id in metadata.**
- `/api/coaches/register` finalize: called from set-password completion; `getUser()`; **UPDATE** the existing (trigger-created) profile (not insert); skip/tolerate the uniqueness check for `user.id`; call `MondayClient.upsertCoach` (Task 5); keep MetaCTF provisioning best-effort; `activity_logs`.

- [ ] **Step 1: failing tests** — submit calls `signInWithOtp` with identity-only metadata (no `role`); finalize UPDATEs the existing profile and does not 409/500 on the trigger row; finalize calls `upsertCoach`.
- [ ] **Step 2: run → FAIL.**
- [ ] **Step 3: implement.**
- [ ] **Step 4: run → PASS + lint.**
- [ ] **Step 5: commit.** `feat(auth): OTP coach self-registration + finalize via update + monday upsert`

### Task 5: `MondayClient.upsertCoach` + id write-back

**Prior-art use:** `lib/integrations/monday.ts` (`getCoachByEmail`, `updateCoachStatus`, `change_simple_column_value`); add a create-item mutation.
**PAT markers:** none — repo has no pat-registry.json.

**Files:** Modify `lib/integrations/monday.ts`; Test `lib/integrations/monday.test.ts` (mocked GraphQL).

- `upsertCoach(profile)`: match an existing item by a reliable key (email/`monday_coach_id`, not status-filtered like `getCoachByEmail`); create via a `create_item` mutation when absent; set identity/email/phone columns; **return the Monday item id** so the caller writes it to `profiles.monday_coach_id` (preventing duplicate creation on re-run). Best-effort; throws are caught by the finalize caller (never block account creation).

- [ ] **Step 1: failing tests** — no existing record → create + returns id; existing match → update, no duplicate; id is written back.
- [ ] **Step 2: run → FAIL.**
- [ ] **Step 3: implement.**
- [ ] **Step 4: run → PASS + lint.**
- [ ] **Step 5: commit.** `feat(monday): upsertCoach create-or-update with id write-back`

### Task 6: Forgot-password page + login links

**Prior-art use:** `resetPasswordForEmail` (Supabase) + the set-password page (Task 3); existing login page.
**PAT markers:** none — repo has no pat-registry.json.

**Files:** Create `app/auth/forgot-password/page.tsx`; Modify `app/auth/login/page.tsx`; Tests alongside.

- `/auth/forgot-password`: `resetPasswordForEmail(email, { redirectTo: https://<origin>/auth/callback?next=/auth/set-password })`; generic success message (no account-existence disclosure).
- Login page: add "Forgot password?" → `/auth/forgot-password` and "Create account / Register" → `/auth/register`.

- [ ] **Step 1: failing tests** — forgot-password calls `resetPasswordForEmail` with the correct `redirectTo`; login renders both links.
- [ ] **Step 2: run → FAIL.**
- [ ] **Step 3: implement.**
- [ ] **Step 4: run → PASS + lint.**
- [ ] **Step 5: commit.** `feat(auth): self-service forgot-password + login links`

### Task 7: SOT doc + deploy/config note

**Prior-art use:** `docs/source-of-truth/architecture/authentication-standards.md` as the doc to amend.
**PAT markers:** none — repo has no pat-registry.json.

**Files:** Modify `docs/source-of-truth/architecture/authentication-standards.md`; add a short deploy note (redirect allow-list) to an ops doc.

- Rewrite "Password reset flows": document self-service registration (OTP verify → set password) and self-service reset (`resetPasswordForEmail`); keep `getUser()`/RLS/`must_change_password` invariants; note admin-reset as fallback. Record the policy change + date.
- Deploy note: Supabase Auth URL config must list `https://coach.cyber-guild.org/auth/callback` + localhost; Site URL = `https://coach.cyber-guild.org`.

- [ ] **Step 1: update the SOT doc + deploy note.**
- [ ] **Step 2: verify** the doc no longer claims "admin-initiated only / no public reset" and states the new flows.
- [ ] **Step 3: commit.** `docs(auth): self-service registration + reset policy update`
