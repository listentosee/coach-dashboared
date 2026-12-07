# Coach Approval Gate and Student Links Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use lts-superpowers:subagent-driven-development (recommended) or lts-superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** No student of an unapproved, revoked or disabled coach can hold a link or reach any student surface; links become coach-minted, single-purpose and single-use; admins can revoke, restore, disable and enable coaches from Assist Coach.

**Architecture:** One migration makes approval and disable state database-enforced (`profiles.is_approved`, new `profiles.disabled_at`, check constraint, gated minting, a `coach_student` read grant, backfill). One server helper, `assertStudentCoachApproved`, guards every student-side surface and audits each block. The Monday webhook approves; an admin route revokes, restores, disables (Supabase Auth ban) and enables.

**Tech Stack:** Next.js 15.5 App Router, Supabase Postgres (RLS, column grants), Supabase Auth Admin, Sentry, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-06-coach-approval-gate-and-student-links-design.md` (commits `e924e4a`, `ef9891a`, `d0c5d76`). Executors read both.

## Global Constraints

- Branch: `feat/coach-approval-gate` from `main`. Never push to `main`.
- One migration file, `supabase/migrations/20261207000000_coach_approval_gate.sql` (sorts after production's latest `20261206180000`). Never apply it by hand; merging applies it to production.
- Link lifetimes stay 7 days; activation tokens stay hashed (`sha256`), 43-char base64url.
- Blocked access: HTTP 401, code `UNAUTHORIZED`, no detail; `activity_logs` row `{ action: 'student_access_blocked', entity_type: 'competitor', entity_id, metadata: { surface } }`; `Sentry.captureMessage('Student access blocked', { level: 'warning', tags: { surface } })`. No name, email, handle or token anywhere.
- Copy, verbatim:
  - Banner: "Your registration is being reviewed. You can add students now. Profile and account links unlock when your registration is approved."
  - Disabled action reason: "Available after your registration is approved."
  - Student pending message: "Ask your coach for your profile link."
  - Profile save end state: "Your profile is saved"
- Disable uses `ban_duration: '876000h'`; enable uses `ban_duration: 'none'`.
- Admin audit actions: `admin_coach_revoke`, `admin_coach_restore`, `admin_coach_disable`, `admin_coach_enable`, each with `metadata.coach_id`.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`; never commit `docs/superpowers/codex/codex-status.md`.

## Review Focus

1. **A competitor whose coach row is missing or unreadable.** The gate must fail closed (401 and audit), never open.
2. **An admin acting as an unapproved coach.** Regenerate and the account-link route must refuse even for an admin; the database is the gate, not the admin check.
3. **Disable while the coach is signed in.** The next request to any dashboard route must fail `getUser()` and land on `/auth/login`.
4. **A repeat Monday `Completed` for a disabled coach.** The webhook must not approve, and must not error (ignored, 200).
5. **Profile save for an unapproved coach's student holding a pre-migration link.** The backfill clears these, but the update route must still 401 if one survives.

Tests pinning each line are named in Tasks 2, 5, 6, 8 and 3.

## Source-of-Truth Contract

- Canonical documents consulted: `docs/source-of-truth/architecture/authentication-standards.md`, `docs/source-of-truth/features/student-dashboard.md`, `docs/source-of-truth/features/coach-email-notification-spec.md`, `docs/source-of-truth/integrations/monday-integration.md`, `docs/superpowers/specs/2026-12-04-student-identity-saml-dashboard-design.md`.
- Binding invariants: `is_approved` and `disabled_at` are server-managed; anon never gets internal data; central data access by grants and policies, no per-route definer routines; no PII in logs; tokens opaque or hashed, single-use, 7-day; SkillBit accounts JIT at SAML launch.
- Required final updates: Task 9 (all four documents, both bucket README rows, footers).

## Prior-Art Contract

- Capabilities audited: approval flag, server-owned write, one-use link minting, database gate on minting, role-scoped approval read, access-denied audit and alert, coach disable, 401 from a server component.
- Selected primitives:
  - Column grants plus `central_*` policies (precedent `20261205120300_student_accounts.sql`).
  - `guard_profile_privileged_columns` (extend, do not replace).
  - `regenerate_competitor_profile_link` and `student_activations` (gate, do not replace).
  - `updateUserById(id, { ban_duration })` from `lib/supabase/auth-admin.ts`.
  - `activity_logs` insert and `Sentry.captureMessage`.
  - `unauthorized()` from `next/navigation` with `experimental.authInterrupts: true`.
- Repository precedents: `app/api/admin/reset-coach-password/route.ts`, `app/api/competitors/[id]/regenerate-link/route.ts`, `lib/students/account.ts`.
- Approved custom mechanisms: `assertStudentCoachApproved` (a helper over existing grants; no token, signing or session logic).
- Prohibited reinventions: no new token tables or signing; no definer RPC to read approval; no custom session revocation (the Auth ban plus `getUser()` is the lockout); no middleware widening of `authenticated`.

## Risk Contract

- High-risk surfaces: the migration (Task 1), the gate on student surfaces (Tasks 2–4), the admin disable route (Task 8).
- Required evidence: the migration assertion file passes on the PR's Supabase preview branch; route tests for every blocked surface assert status, audit row shape and absence of PII; the production catalog check in Task 1 step 7 shows no `anon`/`PUBLIC` privilege on `profiles`; `vercel build` passes.

## Standards Manifest

- Registry: none — repo has not opted in (no `pat-registry.json`).
- Applicable standards: no PAT IDs exist; these rules are quoted from `CLAUDE.md`, which points to the SOT:
  - "Server-side: Always use `supabase.auth.getUser()` — never `getSession()` for authorization" · `authentication-standards.md`
  - "No PII in logs: Never log student names, emails, grades, or parent info" · `CLAUDE.md#FERPA Compliance`
  - "Never apply a repo migration to production by hand" · `operations/db-migration-runbook.md`
  - "Write idempotent SQL (`IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`)" · `operations/db-migration-runbook.md`
- Un-minted standards: none.

---

### Task 1: Migration — approval state, gated minting, student read, backfill

**Files:**
- Create: `supabase/migrations/20261207000000_coach_approval_gate.sql`
- Create: `supabase/migrations/__tests__/20261207000000_coach_approval_gate.assert.sql`

**Interfaces:**
- Produces: `profiles.disabled_at timestamptz`; constraint `profiles_disabled_not_approved`; policy `central_student_select_profiles`; `regenerate_competitor_profile_link` returns no row for an unapproved coach; `student_activations` insert refused for an unapproved coach.

**Risk:** high — production schema, auth trigger, RLS.

**Prior-art use:** column grants and `central_*` policies; profile guard; existing RPC.

**PAT markers:** none — no registry.

**Verification contract:** assertion file passes on a disposable replay and on the PR preview branch; Supabase Preview check green.

**Contract preservation:** admin-created coaches and admins stay approved; regenerate keeps its signature and admin acting-coach path; `coach_app` keeps SELECT/UPDATE on `student_activations`; no grant reaches `anon`/`PUBLIC`.

- [x] **Task complete:** commit `Gate student link minting on coach approval`, follow-up `Keep account-link minting on verified workload roles`

- [x] **Step 1: Write the assertion file** (pattern: `__tests__/20261205120300_student_accounts.assert.sql`, `BEGIN … ROLLBACK`). Assertions:
  - Inserting a `competitors` row as its authenticated coach owner leaves `profile_update_token` and `profile_update_token_expires` null.
  - `regenerate_competitor_profile_link` returns 0 rows when the coach has `is_approved = false` (both direct and admin acting-coach), 1 row when true.
  - `handle_new_user` on a self-registration-shaped `auth.users` insert yields `is_approved = false`; on an invited user, `true`.
  - `UPDATE profiles SET is_approved = true, disabled_at = now()` raises `check_violation`.
  - As `authenticated`, updating own `disabled_at` raises `42501`.
  - As `coach_app`, inserting `student_activations` for a competitor of an unapproved coach violates RLS; of an approved coach succeeds. Repeat both cases as `coach_admin`, verifying existing game-handle and Auth-link writes and the new INSERT-only activation grant.
  - `has_column_privilege('coach_student','public.profiles','is_approved','SELECT')` and `…'id'…` true; any other `profiles` column false; `has_table_privilege('anon'|'PUBLIC', 'public.profiles', 'SELECT')` false.
  - After backfill: no `role = 'coach'` profile with `registration_meta->>'version' = '2'`, `is_approved = true` and no `activity_logs` row `action = 'coach_registration_email_sent' AND metadata->>'kind' = 'welcome'`.

- [x] **Step 2: Run it against a disposable replay; confirm it fails** on the first assertion (trigger still mints).

- [x] **Step 3: Write the migration**, one transaction, `SET LOCAL lock_timeout = '5s'`:
  1. `ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS disabled_at timestamptz;`
  2. `ALTER TABLE public.profiles ADD CONSTRAINT profiles_disabled_not_approved CHECK (NOT (is_approved AND disabled_at IS NOT NULL));`
  3. Replace `guard_profile_privileged_columns` with the `20261204033500` body plus `OR NEW.disabled_at IS NOT NULL` (INSERT) and `OR NEW.disabled_at IS DISTINCT FROM OLD.disabled_at` (UPDATE).
  4. Replace `handle_new_user` with the `20261205120300` body, changing the `is_approved` value from `true` to `NOT is_self_registration`.
  5. `DROP TRIGGER IF EXISTS set_profile_update_token ON public.competitors; DROP FUNCTION IF EXISTS public.set_profile_update_token_with_expiry();`
  6. Replace `regenerate_competitor_profile_link` with the production body plus `AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = c.coach_id AND p.is_approved)`.
  7. `DROP POLICY central_app_insert_student_activations …; CREATE POLICY central_app_insert_student_activations ON public.student_activations FOR INSERT TO coach_app WITH CHECK (EXISTS (SELECT 1 FROM public.competitors c JOIN public.profiles p ON p.id = c.coach_id WHERE c.id = competitor_id AND p.is_approved));`
  8. `GRANT SELECT (id, is_approved) ON public.profiles TO coach_student; CREATE POLICY central_student_select_profiles ON public.profiles FOR SELECT TO coach_student USING (true);`
  9. Backfill, in this order: clear `profile_update_token`/`_expires` on competitors of the target coaches; delete unused `student_activations` (`used_at IS NULL`) of their competitors; set `is_approved = false` on the target coaches. Target coaches: `role = 'coach' AND registration_meta->>'version' = '2' AND NOT EXISTS (activity_logs welcome receipt for p.id)`.

- [x] **Step 4: Run the assertion file on the replay; all pass.**
- [x] **Step 5: `pnpm db:roles:check`**; refresh only tracked files' fingerprints if it flags this file.
- [x] **Step 6: Commit** (`SOT: none — SOT lands in Task 9`).
- [ ] **Step 7: After the PR preview branch replays,** run the assertion file there, then query the production catalog read-only for `anon`/`PUBLIC` privileges on `profiles` (expect none). Record both outputs in the PR.

### Task 2: The gate helper

**Files:**
- Create: `lib/students/coach-approval.ts`
- Test: `lib/students/coach-approval.test.ts`

**Interfaces:**
- Produces:
  - `type StudentSurface = 'profile_read' | 'profile_update' | 'send_participation' | 'parent_email_check' | 'activate' | 'student_dashboard' | 'saml_launch'`
  - `isCoachApproved(supabase: AnySupabaseClient, competitorId: string): Promise<boolean>` — reads `competitors.coach_id`, then `profiles.is_approved`; any error, missing row or `false` → `false`.
  - `recordStudentAccessBlocked(supabase: AnySupabaseClient, surface: StudentSurface, competitorId: string): Promise<void>` — audit insert and Sentry warning; swallows and logs (no PII) an audit failure.
  - `assertStudentCoachApproved(supabase, surface, competitorId): Promise<void>` — resolves when approved; otherwise records and throws via `apiError('UNAUTHORIZED', 'Unauthorized', 401)`.

**Risk:** high — security gate.

**Prior-art use:** `activity_logs`, `Sentry.captureMessage`, `apiError` from `lib/api/response`.

**PAT markers:** none — no registry.

**Verification contract:** `pnpm test:unit lib/students/coach-approval.test.ts` passes.

**Contract preservation:** N/A — new file.

- [x] **Task complete:** commit `Add the shared student coach approval gate`
- [x] **Step 1: Write failing tests:**
  - `passes when the coach is approved`
  - `returns 401 UNAUTHORIZED and writes one student_access_blocked row with metadata { surface } when unapproved`
  - `fails closed when the competitor or profile read errors` (Review Focus 1)
  - `still returns 401 when the audit insert fails, and logs without PII`
  - `sends a Sentry warning tagged with the surface only` — assert the serialized audit row and Sentry call contain no name, email or token fixture strings.
- [x] **Step 2: Run; expect failures (module missing).**
- [x] **Step 3: Implement the three functions.**
- [x] **Step 4: Run; pass.**
- [x] **Step 5: Commit.**

### Task 3: Gate the signed-out student surfaces; stop activation on profile save

**Files:**
- Modify: `app/api/competitors/profile/[token]/route.ts`, `…/update/route.ts`, `…/send-participation/route.ts`, `app/api/student/activate/route.ts`, `app/api/validate-parent-email/route.ts`, `app/update-profile/[token]/page.tsx`
- Test: each route's co-located `route.test.ts`, `app/update-profile/[token]/page.test.tsx`

**Interfaces:**
- Consumes: `assertStudentCoachApproved` (Task 2).
- Produces: update route response no longer contains `activation`.

**Risk:** high — student data surfaces.

**Prior-art use:** `assertStudentCoachApproved`.

**PAT markers:** none — no registry.

**Verification contract:** the five route test files and the page test pass.

**Contract preservation:** an approved coach's flow is unchanged except no activation; the token is still consumed on save; `provisionStudentAccount` still runs when status leaves `pending`; Turnstile and rate limiting unchanged.

- [x] **Task complete:** commit `Enforce coach approval on signed-out student routes`
- [x] **Step 1: Failing tests.** For each of GET profile (`profile_read`), update (`profile_update`), send-participation (`send_participation`), activate (`activate`), and parent email check (`parent_email_check`): `returns 401 and audits when the coach is unapproved`. Update route: `does not issue an activation and still provisions the account` (assert `issueActivationToken` not called, `provisionStudentAccount` called, no `activation` key); `returns 401 for a surviving link of an unapproved coach` (Review Focus 5). Page test: after a successful save the page shows "Your profile is saved" and no password step.
- [x] **Step 2: Run; confirm failures.**
- [x] **Step 3: Implement.** Call the gate right after the competitor id is resolved (GET/update: after `findActiveProfileUpdateToken`; send-participation: after the token lookup; activate: after `redeemActivationToken`, before `updateUserById`; parent email check: after token resolution, before deliverability). Remove `issueActivationToken` and the `activation` branch from the update route. In the page, delete the activation redirect (`page.tsx:275-277` area) and show "Your profile is saved".
- [x] **Step 4: Run; pass.**
- [x] **Step 5: Commit.**

### Task 4: Gate `/student` and the SAML launch

**Files:**
- Modify: `next.config.*` (`experimental.authInterrupts: true`), `app/student/page.tsx`, `app/api/game-platform/saml/launch/route.ts`
- Create: `app/student/unauthorized.tsx` only if the default 401 page renders PII or app chrome (it should not; check)
- Test: `app/student/page.test.tsx` (create if absent), `app/api/game-platform/saml/launch/route.test.ts`

**Interfaces:**
- Consumes: `isCoachApproved`, `recordStudentAccessBlocked` (page), `assertStudentCoachApproved` (launch).

**Risk:** high — student auth surface; experimental Next flag.

**Prior-art use:** `unauthorized()` from `next/navigation`.

**PAT markers:** none — no registry.

**Verification contract:** tests pass; `vercel build` passes with the flag.

**Contract preservation:** coaches launching the game are not gated (G3); approved students see the same dashboard.

- [x] **Task complete:** commit `Gate the student dashboard and SkillBit launch`
- [x] **Step 1: Failing tests.** Page: `calls unauthorized() and records student_dashboard when the coach is unapproved`; `shows "Ask your coach for your profile link." when pending`. Launch: `student of an unapproved coach gets 401 and a saml_launch audit row`; `coach launch is not gated`.
- [x] **Step 2: Run; confirm failures.**
- [x] **Step 3: Implement.** Page: include `id` in the existing competitor projection then `isCoachApproved`; on false, record and call `unauthorized()`. Replace the pending heading text. Launch: in the `coach_student` branch, gate with the competitor id before building the SAML response.
- [x] **Step 4: Run; pass. Run `vercel build`.**
- [x] **Step 5: Commit.**

### Task 5: Coach-minted links

**Files:**
- Create: `app/api/competitors/[id]/account-link/route.ts`, `app/api/competitors/[id]/account-link/route.test.ts`
- Modify: `app/api/competitors/[id]/regenerate-link/route.ts`, `app/api/competitors/create/route.ts`, `components/dashboard/competitor-form.tsx`
- Test: `app/api/competitors/[id]/regenerate-link/route.test.ts`, `app/api/competitors/create/route.test.ts`, `lib/students/account.test.ts`
- Modify: `lib/students/account.ts`

**Interfaces:**
- Consumes: `issueActivationToken`, `provisionStudentAccount` (`lib/students/account.ts`).
- Produces: `POST /api/competitors/[id]/account-link` → `{ accountUrl: string, expiresAt: string }`, URL `${baseUrl}/auth/activate#t=<token>&h=<handle>` (matches the fragment format `app/auth/activate/page.tsx` reads). `issueActivationToken` returns the stored expiry with the token and throws `StudentActivationDeniedError` on a `42501` insert denial.

**Risk:** high — mints credentials.

**Prior-art use:** regenerate-link route structure; `student_activations` insert policy (Task 1) as the gate.

**PAT markers:** none — no registry.

**Verification contract:** route tests pass.

**Contract preservation:** regenerate keeps its response shape for approved coaches; admin acting-coach cookie path unchanged.

- [x] **Task complete:** commit `Mint separate coach-issued student account links`, follow-ups `Check coach approval before provisioning a student account` and `Keep account-link minting on verified workload roles`
- [x] **Step 1: Failing tests.** Account link: `403 for a pending profile`; `403 COACH_NOT_APPROVED when the insert policy refuses`; `admin acting as an unapproved coach is refused` (Review Focus 2); `returns accountUrl for an approved coach's complete profile`; one `account_link_issued` audit row with no PII. Regenerate: `returns 403 COACH_NOT_APPROVED when the RPC returns no row for an owned competitor`. Create: `response has no profileUpdateUrl`.
- [x] **Step 2: Run; confirm failures.**
- [x] **Step 3: Implement.** Account-link route mirrors regenerate's auth and ownership checks, refuses `status = 'pending'`, checks coach approval, uses the central workload role, and calls `provisionStudentAccount` then `issueActivationToken`; map the insert-policy failure to 403 `COACH_NOT_APPROVED` "Available after your registration is approved." Regenerate: when the ownership check passed but the RPC returns no row, return that 403. Create route: drop `profileUpdateUrl`; form: remove the post-create link display.
- [x] **Step 4: Run; pass.**
- [x] **Step 5: Commit.**

### Task 6: Monday webhook approval

**Files:**
- Modify: `app/api/monday/webhook/route.ts`
- Test: `app/api/monday/webhook/route.test.ts`

**Interfaces:**
- Consumes: `profiles.is_approved`, `profiles.disabled_at`.

**Risk:** high — external trigger writes authorization state.

**Prior-art use:** existing `coach_app` UPDATE grant and `central_app_update_profiles`.

**PAT markers:** none — no registry.

**Verification contract:** webhook tests pass.

**Contract preservation:** signature check, Monday re-read, receipt idempotency, 502-on-failure semantics.

- [x] **Task complete:** commit `Approve enabled coaches before the Monday welcome`
- [x] **Step 1: Failing tests:** `Completed sets is_approved before sending the welcome`; `approval write failure returns 502 and sends nothing`; `repeat Completed with an existing receipt still approves and does not resend`; `disabled coach is ignored with 200 and not approved` (Review Focus 4).
- [x] **Step 2: Run; confirm failures.**
- [x] **Step 3: Implement.** Add `disabled_at` to the profile select; if set, `ignored()`. Then `update({ is_approved: true }).eq('id', profile.id)`; on error, warn `{ reason: 'approval_write_failed' }` and 502. The update also filters `disabled_at IS NULL` and treats zero rows as ignored, including when the coach is concurrently disabled. This happens before the receipt check.
- [x] **Step 4: Run; pass.**
- [x] **Step 5: Commit.**

### Task 7: Coach dashboard banner and gated actions

**Files:**
- Create: `components/dashboard/approval-banner.tsx`
- Modify: `app/dashboard/layout.tsx` (select `is_approved`, render banner for `role = 'coach'`), `app/dashboard/page.tsx` (pass `isApproved`; add account-link handler), `components/dashboard/competitor-columns.tsx` (disable profile-link and new "Account link" actions with the reason when unapproved; hide "Account link" for `pending`)
- Test: `components/dashboard/approval-banner.test.tsx`, `components/dashboard/competitor-columns.test.tsx` (create if absent)

**Interfaces:**
- Consumes: Task 5 route.

**Risk:** normal — UI; server enforces.

**Prior-art use:** shadcn/ui, existing row action menu.

**PAT markers:** none — no registry.

**Verification contract:** component tests pass.

**Contract preservation:** admin context switcher behavior unchanged.

- [x] **Task complete:** commit `Show coach approval and gate dashboard link actions`
- [x] **Step 1: Failing tests:** banner renders the exact copy when unapproved and nothing when approved; both actions disabled with "Available after your registration is approved." when unapproved; "Account link" absent for a `pending` competitor.
- [x] **Step 2–4: Run, implement, pass.**
- [x] **Step 5: Commit.**

### Task 8: Admin revoke, restore, disable, enable

**Files:**
- Create: `app/api/admin/coach-access/route.ts`, `app/api/admin/coach-access/route.test.ts`
- Modify: `components/dashboard/coach-assist-tool.tsx` (select `is_approved, disabled_at`; show state; four buttons with confirm dialogs)

**Interfaces:**
- Consumes: `updateUserById` (`lib/supabase/auth-admin.ts`).
- Produces: `POST /api/admin/coach-access` body `{ coachId: uuid, action: 'revoke' | 'restore' | 'disable' | 'enable' }` → `{ isApproved: boolean, disabled: boolean }`.

**Risk:** high — account lockout and authorization state.

**Prior-art use:** `app/api/admin/reset-coach-password/route.ts`; Auth `ban_duration`.

**PAT markers:** none — no registry.

**Verification contract:** route tests pass.

**Contract preservation:** reset-password action unchanged.

- [x] **Task complete:** commit `Manage coach approval and sign-in from Assist Coach`, follow-up `Preserve Auth bans outside Assist Coach`
- [x] **Step 1: Failing tests:**
  - `401 when signed out; 403 for a non-admin`
  - `refuses an admin target and the caller`
  - `revoke sets is_approved false; restore sets true; restore on a disabled coach is 409`
  - `disable bans with 876000h, then sets disabled_at and is_approved false`
  - `disable: ban failure changes no profile field`
  - `disable: profile write failure after ban returns 500 and a repeat succeeds`
  - `enable lifts the ban with 'none' and clears disabled_at; is_approved stays false`
  - `enable returns 409 before Auth when disabled_at is null`
  - `writes one admin_coach_<action> row with metadata.coach_id`
- [x] **Step 2: Run; confirm failures.**
- [x] **Step 3: Implement** the route on the reset-password pattern (`getUser()`, admin check, Zod), then the tool UI.
- [x] **Step 4: Run; pass.**
- [x] **Step 5: Commit.**
- [ ] **Step 6: Review Focus 3 (Fable)** — after a Scott-approved merge, use a synthetic coach and synthetic students in production. Confirm the next signed-in dashboard request lands on `/auth/login` after disable. The scoped workload signer requires the production environment. Record the result in the PR.

### Task 9: Source-of-Truth and final verification

**Files:**
- Modify: `docs/source-of-truth/architecture/authentication-standards.md`, `docs/source-of-truth/features/student-dashboard.md`, `docs/source-of-truth/integrations/monday-integration.md`, `docs/source-of-truth/features/coach-email-notification-spec.md`, the bucket READMEs, `Last verified` footers, the generated API inventory, the reviewed database reachability and pending dispositions, and the outdated competitor-create examples in `architecture/coaches-dashboard-architecture.md`.

**Risk:** normal.

**Prior-art use:** N/A — no capability decision in this task.

**PAT markers:** none — no registry.

**Verification contract:** Database roles, pattern lint, and the local Vercel build pass. Compare full ESLint and unit results against `main` and report the existing findings accepted by Fable. Confirm the create route and form no longer refer to `profileUpdateUrl`, the profile update route has no activation response, and the old pending message is absent from the application and SOT.

**Contract preservation:** SOT statements match shipped code.

- [x] **Task complete:** commit `Document coach approval and separate student links`
- [x] **Step 1:** Update each document: approval gate and states; the two links; recovery via the account link; webhook approval ordering; revoke/restore/disable/enable with the verified ban behavior; `disabled_at` and the constraint.
- [x] **Step 2:** Verify each claim against the code; run the stale-reference greps.
- [x] **Step 3:** Run the full gate list.
- [x] **Step 4:** Commit and hand off to Fable. Fable opens the PR and records that merging applies the migration to production, including the four-coach backfill.
