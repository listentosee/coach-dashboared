# Disabled Coach Bulk Filter Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use lts-superpowers:subagent-driven-development (recommended) or lts-superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A disabled coach owns no students or teams, and nothing messages, emails, lists, counts or runs work for them.

**Architecture:** One migration makes "a disabled coach owns no competitors or teams" a database invariant (three guard triggers) and filters disabled coaches out of the messaging RPCs. One helper, `lib/coaches/disabled.ts`, is the only spelling of the rule in application code; every coach selector, count and coach-targeted job uses it. A lint script in CI fails any coach query that skips it.

**Tech Stack:** Next.js 15.5 App Router, Supabase Postgres (triggers, definer functions), Supabase Auth Admin, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-07-disabled-coach-bulk-filter-design.md` (revision 4). Executors read both.

## Global Constraints

- Branch: `feat/disabled-coach-bulk-filter` from `main`. Never push to `main`.
- One migration file: `supabase/migrations/20261207210000_disabled_coach_guards.sql`. It sorts after production's latest, `20261207000000`. Never apply it by hand; merging applies it to production.
- The migration adds no grant to any role and changes no table privilege. `pnpm db:roles:check` must pass unchanged.
- Every replaced function keeps its exact signature, return type, `SECURITY DEFINER` setting and `search_path`. Take each body from production (`pg_get_functiondef`, read-only) and change only what the task names.
- Rule: disabled means `profiles.disabled_at IS NOT NULL`. Never key on `is_approved`.
- Error codes: trigger refusing Disable raises SQLSTATE `23514`; trigger refusing an owner write and RPCs refusing a disabled member raise `42501`. Messages carry no name, email or ID.
- Copy, verbatim:
  - Disable refused (409): "Archive this coach's students and teams before disabling. Revoke approval to block access now."
  - Job skip reason: `coach_disabled`.
  - Lint marker: `// disabled-coaches: included — <reason>`.
- No PII in logs, errors or skip reports: counts and IDs only.
- Local replay per `docs/source-of-truth/operations/db-migration-runbook.md` §2 (`supabase start`, `supabase db reset`). Another project's local stack holds the default ports. Do not stop it; ask Scott. Never create a hosted Supabase branch.
- Run `vercel build` in a worktree with its own install (CLI 68.5.0 or later) before the PR is marked ready.
- Commits end with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`; never commit `docs/superpowers/codex/codex-status.md`. Commits before Task 7 carry `SOT: none — SOT lands in Task 7`.

## Review Focus

1. **Disable racing a new student.** A competitor inserted between the route's count and its profile write must leave the coach enabled with the Auth ban lifted. Test in Tasks 1 and 3.
2. **A group conversation with several members, one disabled.** The whole create must fail and leave no conversation row. Test in Task 1.
3. **An admin whose acting-coach cookie names a coach who is then disabled.** The next context read must clear it. Test in Task 5.
4. **An unreadable profile in `isCoachDisabled`.** It must report disabled (fail closed), never enabled. Test in Task 2.
5. **A coach query added later without the helper.** The lint must fail on it. Test in Task 6.

## Source-of-Truth Contract

- Canonical documents consulted: `docs/source-of-truth/architecture/authentication-standards.md`, `messaging-architecture.md`, `coaches-dashboard-architecture.md`, `api-route-inventory.md`, `docs/source-of-truth/operations/db-migration-runbook.md`, `docs/source-of-truth/integrations/game-platform-integration.md`, and the specs of 2026-12-06 (approval gate), 2026-12-02 (central data access) and 2026-11-30 (student archive).
- Binding invariants: `disabled_at` stays server-owned and a disabled coach is never approved; anon never gets internal data and no routine is executable by `PUBLIC`; central data access by grants and policies, no per-route definer routines; login errors stay generic; no PII in logs; `list_conversations_enriched` and `list_conversations_summary` are not touched; merging the migration applies it to production.
- Required final updates: Task 7 (five documents, bucket README rows, footers).

## Prior-Art Contract

- Capabilities audited: one SQL predicate, one application helper, recipient filtering in definer RPCs, an ownership invariant, a precondition on Disable with compensation, a CI regression gate, job skip reporting.
- Selected primitives:
  - `CREATE OR REPLACE FUNCTION` with unchanged signatures (precedent `20261207000000_coach_approval_gate.sql`).
  - `BEFORE INSERT OR UPDATE OF <column>` row triggers that `RAISE EXCEPTION` (precedents `guard_profile_privileged_columns`, `guard_competitor_server_owned_writes`).
  - `SELECT … FOR SHARE` on the owning profile row to serialize against Disable.
  - `updateUserById(id, { ban_duration: 'none' })` from `lib/supabase/auth-admin.ts` to lift a ban.
  - PostgREST `.is('disabled_at', null)` (precedent `app/api/monday/webhook/route.ts:84`).
  - The `lint-patterns` GitHub workflow as the CI gate.
  - `skipped` counters in job output (precedent `gamePlatformOnboardCompetitors.ts`).
- Repository precedents: `app/api/admin/coach-access/route.ts` and its test; `supabase/migrations/__tests__/20261207000000_coach_approval_gate.assert.sql`; `scripts/lint-auth-session.test.ts`.
- Approved custom mechanisms: `public.coach_is_disabled(uuid)`; the two guard trigger functions; `lib/coaches/disabled.ts`; `scripts/lint-disabled-coaches.ts`.
- Prohibited reinventions: no owner-side filters in the student, parent, Game Platform or team-image paths (the invariant covers them); no new grant, policy or per-route RPC; no custom session handling; no change to how Disable bans in Auth.

## Risk Contract

- High-risk surfaces: the migration (Task 1) and the Disable route (Task 3).
- Required evidence: the assertion file passes on a local replay; the route tests show no Auth call on a refused Disable and a lifted ban on a trigger refusal; `pnpm db:roles:check` passes; a read-only production query before merge shows no disabled coach owning a competitor or team; `vercel build` passes; the production check in Task 7.

## Standards Manifest

- Registry: none — repo has not opted in (no `pat-registry.json`).
- Applicable standards: no PAT IDs exist; these rules are quoted from `CLAUDE.md`, which points to the SOT:
  - "Server-side: Always use `supabase.auth.getUser()` — never `getSession()` for authorization" · `authentication-standards.md`
  - "No PII in logs: Never log student names, emails, grades, or parent info" · `CLAUDE.md#FERPA Compliance`
  - "Never apply a repo migration to production by hand" · `operations/db-migration-runbook.md`
  - "Write idempotent SQL (`IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`)" · `operations/db-migration-runbook.md`
  - "Each version must be unique, sort after production's latest applied version, and never be a prefix of another version" · `operations/db-migration-runbook.md`
- Un-minted standards: the rule in spec §3.1, recorded in `authentication-standards.md` by Task 7.

---

### Task 1: Migration — invariant triggers and messaging RPC filters

**Files:**
- Create: `supabase/migrations/20261207210000_disabled_coach_guards.sql`
- Create: `supabase/migrations/__tests__/20261207210000_disabled_coach_guards.assert.sql`

**Interfaces:**
- Produces:
  - `public.coach_is_disabled(p_profile_id uuid) RETURNS boolean` — executable by no API role.
  - Trigger `guard_disable_requires_empty_roster` on `profiles`: SQLSTATE `23514` when `disabled_at` goes NULL → value and the coach owns a competitor or team.
  - Triggers `guard_owner_coach_enabled` on `competitors` and `teams`: SQLSTATE `42501` when the new `coach_id` is a disabled coach.
  - `list_users_minimal()` and `list_coaches_minimal()` omit disabled coaches. Broadcast, digest, DM and group RPCs per spec §4.1.

**Risk:** high — production schema, triggers on three core tables, six messaging functions.

**Prior-art use:** `CREATE OR REPLACE FUNCTION`; guard-trigger precedent; `FOR SHARE`.

**PAT markers:** none — no registry.

**Verification contract:** the assertion file passes on a local replay; it fails before the migration is written; `pnpm db:roles:check` passes; read-only production query `SELECT count(*) FROM profiles p WHERE disabled_at IS NOT NULL AND (EXISTS (SELECT 1 FROM competitors c WHERE c.coach_id = p.id) OR EXISTS (SELECT 1 FROM teams t WHERE t.coach_id = p.id))` returns 0, recorded in the PR.

**Contract preservation:** every replaced function keeps signature, return columns, definer setting, `search_path` and grants; admins are never filtered; an enabled coach's inserts, team writes, DMs and digests behave as before; `guard_profile_privileged_columns` is not replaced.

- [x] **Task complete:** commit `Guard disabled coaches in the database`

- [ ] **Step 1: Write the assertion file** (pattern: `20261207000000_coach_approval_gate.assert.sql`; `BEGIN … ROLLBACK`; fixtures are an enabled coach, a disabled coach with no records, and an admin, created through `auth.users`). Assertions:
  - As the admin, `create_announcement_and_broadcast('t','b')` and the one-argument overload each create a conversation whose members are exactly the enabled coach and the admin among the fixtures.
  - `list_users_minimal()` and `list_coaches_minimal()` return the enabled coach and not the disabled one; `list_users_minimal()` returns the admin.
  - With an unread message for both coaches, `fetch_unread_alert_candidates(1440, NULL, true, ARRAY['coach'])` returns the enabled coach only.
  - As the enabled coach, `create_dm_conversation`, `create_or_get_dm` and `create_group_conversation` raise `42501` when the other member (or one of three group members) is the disabled coach, and the `conversations` row count is unchanged; each succeeds for the admin as the other member.
  - `UPDATE profiles SET disabled_at = now(), is_approved = false` on a coach with one competitor raises `23514`; the same with one team and no competitor raises `23514`; with neither it succeeds.
  - `INSERT INTO competitors` and `INSERT INTO teams` with the disabled coach's ID raise `42501`; `UPDATE … SET coach_id = <disabled>` on an enabled coach's competitor and team raises `42501`; an update that leaves `coach_id` unchanged succeeds.
  - Clearing `disabled_at` (Enable) succeeds.
  - `has_function_privilege` is false for `anon`, `authenticated`, `coach_app` and `coach_admin` on `public.coach_is_disabled(uuid)`.

- [ ] **Step 2: Run it on the local replay; confirm it fails** on the first broadcast assertion.

- [ ] **Step 3: Write the migration**, one transaction, `SET LOCAL lock_timeout = '5s'`:
  1. `DO` block: raise if any profile with `disabled_at IS NOT NULL` owns a competitor or team.
  2. `CREATE OR REPLACE FUNCTION public.coach_is_disabled(p_profile_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''` returning `EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_profile_id AND p.disabled_at IS NOT NULL)`; then `REVOKE ALL ON FUNCTION … FROM PUBLIC, anon, authenticated`.
  3. `public.guard_disable_requires_empty_roster()` — `plpgsql`, `SECURITY DEFINER`, `search_path = ''`; raises `23514` if a competitor or team has `coach_id = NEW.id`. Trigger `BEFORE UPDATE OF disabled_at ON public.profiles FOR EACH ROW WHEN (OLD.disabled_at IS NULL AND NEW.disabled_at IS NOT NULL)`. `DROP TRIGGER IF EXISTS` first.
  4. `public.guard_owner_coach_enabled()` — `plpgsql`, `SECURITY DEFINER`, `search_path = ''`; returns `NEW` when `NEW.coach_id IS NULL` or (on UPDATE) unchanged; otherwise `SELECT disabled_at … FROM public.profiles WHERE id = NEW.coach_id FOR SHARE` and raises `42501` when set. Triggers `BEFORE INSERT OR UPDATE OF coach_id` on `public.competitors` and `public.teams`.
  5. Revoke EXECUTE on both trigger functions from `PUBLIC, anon, authenticated`.
  6. Replace both `create_announcement_and_broadcast` overloads: the coach member insert gains `AND p.disabled_at IS NULL`.
  7. Replace `list_users_minimal` and `list_coaches_minimal`: add `AND p.disabled_at IS NULL`.
  8. Replace `fetch_unread_alert_candidates`: the `recipients` CTE gains `AND p.disabled_at IS NULL`.
  9. Replace `create_dm_conversation` and `create_or_get_dm`: after the self check, `IF public.coach_is_disabled(p_other_user_id) THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Recipient unavailable'`. In `create_or_get_dm` the check precedes the existing-conversation lookup.
  10. Replace `create_group_conversation`: before the conversation insert, raise the same error if any element of `p_user_ids` other than `auth.uid()` is disabled.

- [ ] **Step 4: Run the assertion file on the replay; all pass.** Run the migration a second time; it applies cleanly.
- [ ] **Step 5: `pnpm db:roles:check`** passes with no file changes.
- [ ] **Step 6: Commit** `Guard disabled coaches in the database`.

### Task 2: The helper

**Files:**
- Create: `lib/coaches/disabled.ts`
- Test: `lib/coaches/disabled.test.ts`

**Interfaces:**
- Produces:
  - `excludeDisabledCoaches<Q extends { is(column: string, value: null): Q }>(query: Q): Q`
  - `isCoachDisabled(supabase: AnySupabaseClient, coachId: string): Promise<boolean>` (`AnySupabaseClient` from `@/lib/integrations/game-platform/repository`)
  - `COACH_DISABLED_SKIP = 'coach_disabled'`

**Risk:** normal.

**Prior-art use:** PostgREST `.is('disabled_at', null)`.

**PAT markers:** none — no registry.

**Verification contract:** `pnpm vitest run lib/coaches/disabled.test.ts` passes.

**Contract preservation:** N/A — new module.

- [x] **Task complete:** commit `Add the disabled-coach helper`

- [ ] **Step 1: Write the failing tests:**
  - `excludeDisabledCoaches` calls `.is('disabled_at', null)` once and returns the builder's result.
  - `isCoachDisabled` returns `false` for `{ disabled_at: null }`, `true` for a timestamp, and `true` for a query error, a missing row, and a thrown client.
  - It selects only `disabled_at` and filters by `id`.
- [ ] **Step 2: Run; confirm they fail** (module not found).
- [ ] **Step 3: Implement** the three exports. `isCoachDisabled` uses `.select('disabled_at').eq('id', coachId).maybeSingle()` inside `try/catch`.
- [ ] **Step 4: Run; pass.**
- [ ] **Step 5: Commit** `Add the disabled-coach helper`.

### Task 3: Disable requires an empty roster

**Files:**
- Modify: `app/api/admin/coach-access/route.ts`
- Modify: `app/api/admin/coach-access/route.test.ts`
- Modify: `components/dashboard/coach-assist-tool.tsx` (Disable description text only)

**Interfaces:**
- Consumes: trigger SQLSTATE `23514` from Task 1.
- Produces: `POST /api/admin/coach-access` with `action: 'disable'` answers 409 `CONFLICT` with the constraint copy when the coach owns a competitor or team.

**Risk:** high — Auth ban ordering and compensation.

**Prior-art use:** `updateUserById(id, { ban_duration })`.

**PAT markers:** none — no registry.

**Verification contract:** `pnpm vitest run app/api/admin/coach-access/route.test.ts` passes, including the nine existing tests unchanged in intent.

**Contract preservation:** revoke, restore and enable behave exactly as today; Disable for a coach with no records keeps its order (ban, then profile write, then one audit row); responses keep the `{ isApproved, disabled }` shape; no audit row on a refusal.

- [x] **Task complete:** commit `Refuse Disable while a coach has students or teams`

- [ ] **Step 1: Write the failing tests:**
  - Disable with one competitor → 409, constraint copy, `updateUserById` not called, no profile update, no audit insert.
  - Disable with zero competitors and one team → the same.
  - Disable when either count query errors → 500 "Could not load coach access.", no Auth call.
  - Disable with zero of each but the profile update returns an error with `code: '23514'` → `updateUserById` called a second time with `{ ban_duration: 'none' }`, response 409 with the constraint copy, no audit insert.
  - The same, with the second `updateUserById` failing → 500 "Could not update coach sign-in.", one `logger.warn` with no ID in its message.
- [ ] **Step 2: Run; confirm they fail.**
- [ ] **Step 3: Implement.** For `disable` only, before the Auth call, run two head counts through the workload client (`competitors` and `teams`, `.select('id', { count: 'exact', head: true }).eq('coach_id', coachId)`). After the profile write, treat `saveError.code === '23514'` as the trigger refusal and compensate.
- [ ] **Step 4: Replace the Disable description** in `coach-assist-tool.tsx:31` (today "The coach will lose sign-in access and their approval. Students will lose dashboard and game access.") with: "The coach will lose sign-in access and their approval, and will no longer appear in messaging, selectors or counts. Available once the coach has no students or teams."
- [ ] **Step 5: Run; pass. Commit** `Refuse Disable while a coach has students or teams`.

### Task 4: Coach-targeted sends and jobs

**Files:**
- Modify: `app/api/admin/certificates/send/route.ts:214-222` and its `route.test.ts`
- Modify: `lib/jobs/handlers/gamePlatformOnboardCoaches.ts`
- Create: `lib/jobs/handlers/gamePlatformOnboardCoaches.test.ts`
- Modify: `lib/integrations/game-platform/service.ts:280-292` (`onboardCoachToGamePlatform`)

**Interfaces:**
- Consumes: `excludeDisabledCoaches`, `COACH_DISABLED_SKIP` (Task 2).
- Produces: certificate send response gains `skippedDisabled: number` for audience `coach`; job output gains `skippedDisabled: number`; `onboardCoachToGamePlatform` returns a new result variant `{ status: 'skipped', coachId, reason: 'coach_disabled' }` for a disabled coach (today it returns only `dry_run` or `synced`; the job already counts any non-`synced` status as skipped).

**Risk:** normal.

**Prior-art use:** helper; job `skipped` counters.

**PAT markers:** none — no registry.

**Verification contract:** the two test files pass; `pnpm vitest run lib/integrations/game-platform` passes.

**Contract preservation:** an enabled coach is sent to and onboarded exactly as before; audience `competitor` is untouched; `onboardCoachToGamePlatform` still throws for a missing profile or a non-coach.

- [x] **Task complete:** commit `Skip disabled coaches in coach sends and onboarding`

- [ ] **Step 1: Failing tests:**
  - Certificate send, audience `coach`, no `ids`: the profiles query receives `.is('disabled_at', null)`.
  - With `ids` naming one enabled and one disabled coach: one recipient, `skippedDisabled: 1`.
  - Onboard-coaches backfill: the profiles query receives `.is('disabled_at', null)`.
  - Onboard-coaches with `coachIds` naming a disabled coach: `onboardCoachToGamePlatform` returns skipped, job `status: 'succeeded'`, `skipped: 1`.
  - `onboardCoachToGamePlatform` makes no Game Platform client call for a disabled coach.
- [ ] **Step 2: Run; fail.**
- [ ] **Step 3: Implement.** In `onboardCoachToGamePlatform`, add `disabled_at` to the existing profile select and return the skip before any client call. In the route, compute `skippedDisabled` as requested IDs minus returned rows.
- [ ] **Step 4: Run; pass. Commit** `Skip disabled coaches in coach sends and onboarding`.

### Task 5: Selectors and counts

**Files:**
- Modify: `app/api/admin/context/route.ts`; create `app/api/admin/context/route.test.ts`
- Modify: `app/api/admin/analytics/route.ts:24-28,42`
- Modify: `lib/analytics/shared-report.ts:229,233-235`
- Modify: `app/api/admin/school-geo/[id]/route.ts:42-48`
- Modify: `app/dashboard/admin-tools/analytics/page.tsx:200,214,249`
- Modify: `app/dashboard/admin-tools/mailer/page.tsx:33`
- Modify: `app/dashboard/admin-tools/game-platform-roster/page.tsx:80`
- Modify: `app/dashboard/admin-tools/school-geo/page.tsx:32`
- Modify: `components/dashboard/admin/create-job-dialog.tsx:91`
- Modify: `app/coach-survey/[id]/page.tsx:58-63`

**Interfaces:**
- Consumes: `excludeDisabledCoaches`, `isCoachDisabled` (Task 2).
- Produces: `POST /api/admin/context` answers 404 "Coach not found" for a disabled coach; `GET` returns `{ coach_id: null, coach_name: null }` and clears the `admin_coach_id` cookie when the stored coach is disabled.

**Risk:** normal.

**Prior-art use:** helper.

**PAT markers:** none — no registry.

**Verification contract:** `pnpm vitest run app/api/admin/context` passes; `pnpm lint` passes; `pnpm test:unit` shows no new failures against the baseline taken before Task 1.

**Contract preservation:** every list keeps its columns, ordering and response shape; admin and `gm` targets in the context route behave as before; student and team totals are untouched.

- [x] **Task complete:** commit `Hide disabled coaches from selectors and counts`

- [ ] **Step 1: Failing tests for the context route:**
  - POST with a disabled coach → 404, no cookie set.
  - POST with an enabled coach → 200, cookie set.
  - GET with a cookie naming a disabled coach → `coach_id: null`, cookie cleared (`maxAge: 0`).
  - GET with an enabled coach → unchanged.
- [ ] **Step 2: Run; fail.**
- [ ] **Step 3: Implement the context route.** Add `disabled_at` to both profile selects; no second query.
- [ ] **Step 4: Apply `excludeDisabledCoaches`** to each listed `profiles` query. In `school-geo/[id]/route.ts` add `.is('disabled_at', null)` through the helper to the update, so a disabled coach matches no row and gets the existing 404. In `coach-survey/[id]/page.tsx` add it to the lookup, so a disabled coach gets the existing "Coach Survey Link Not Found" page.
- [ ] **Step 5: Run; pass. `pnpm lint`. Commit** `Hide disabled coaches from selectors and counts`.

### Task 6: The regression gate

**Files:**
- Create: `scripts/lint-disabled-coaches.ts`
- Create: `scripts/lint-disabled-coaches.test.ts`
- Modify: `package.json` (script `"lint:disabled-coaches": "tsx scripts/lint-disabled-coaches.ts"`)
- Modify: `.github/workflows/lint-patterns.yml` (one step after `pnpm lint:patterns --check`)
- Modify (marker comments only): `components/dashboard/coach-assist-tool.tsx`, `app/api/admin/coach-access/route.ts`, `app/api/monday/webhook/route.ts`, `app/dashboard/page.tsx`

**Interfaces:**
- Produces: `findUnfilteredCoachQueries(file: string, source: string): string[]` (one message per finding); the script exits 1 on any finding.

**Risk:** normal.

**Prior-art use:** the `lint-patterns` workflow; `scripts/lint-auth-session.test.ts` as the test pattern.

**PAT markers:** none — no registry.

**Verification contract:** `pnpm vitest run scripts/lint-disabled-coaches.test.ts` passes; `pnpm lint:disabled-coaches` exits 0 on the branch and exits 1 after temporarily removing the helper from one Task 5 file (revert afterward).

**Contract preservation:** `scripts/lint-patterns.ts` and the generated route inventory are untouched.

- [x] **Task complete:** commit `Fail CI on coach queries that skip the disabled rule`

- [ ] **Step 1: Failing tests** for `findUnfilteredCoachQueries`:
  - A source containing `.eq('role', 'coach')` (either quote style, any spacing) with no helper import and no marker → one finding naming the file.
  - The same with `from '@/lib/coaches/disabled'` → none.
  - The same with `// disabled-coaches: included — reason` → none; a marker with an empty reason → one finding.
  - A source without the pattern → none.
- [ ] **Step 2: Run; fail.**
- [ ] **Step 3: Implement.** The script walks `app/`, `lib/` and `components/` for `.ts` and `.tsx`, skipping `*.test.*`.
- [ ] **Step 4: Add markers** with these reasons: Assist Coach "lists disabled coaches so an admin can enable them"; coach-access route "changes one coach by ID, including a disabled one"; Monday webhook "single lookup that already refuses a disabled coach"; dashboard page "reads one coach's approval".
- [ ] **Step 5: Run the script; exit 0. Add the package script and the workflow step. Commit** `Fail CI on coach queries that skip the disabled rule`.

### Task 7: Source-of-Truth and final verification

**Files:**
- Modify: `docs/source-of-truth/architecture/authentication-standards.md` ("Coach approval and disable", footer)
- Modify: `docs/source-of-truth/architecture/messaging-architecture.md`
- Modify: `docs/source-of-truth/architecture/coaches-dashboard-architecture.md`
- Modify: `docs/source-of-truth/architecture/api-route-inventory.md` (regenerate with `pnpm lint:patterns --write` only if it reports a difference; otherwise add the 409 and 404 notes where the document lists responses)
- Modify: `docs/source-of-truth/integrations/game-platform-integration.md`
- Modify: `docs/source-of-truth/architecture/README.md`, `docs/source-of-truth/integrations/README.md` (status rows)

**Interfaces:** none.

**Risk:** normal.

**Prior-art use:** N/A — no capability decision in this task.

**PAT markers:** none — no registry.

**Verification contract:** `pnpm test:unit` (no new failures against the baseline), `pnpm lint`, `pnpm lint:patterns --check`, `pnpm lint:disabled-coaches`, `pnpm db:roles:check`, `vercel build`; `grep -rn "Disable" docs/source-of-truth` shows no statement that Disable is available at any time or is the way to cut off students.

**Contract preservation:** every factual sentence added is checked against the merged code and the migration.

- [x] **Task complete:** commit `SOT: disabled coaches`

- [ ] **Step 1: `authentication-standards.md`:** state the rule (spec §3.1); Disable requires no competitors and no teams, with the three enforcement points; Revoke is the mid-season action; `coach_is_disabled` and `lib/coaches/disabled.ts` are the only spellings; Assist Coach is the only place a disabled coach is listed; the lint gate.
- [ ] **Step 2: `messaging-architecture.md`:** broadcasts, the recipient picker and the unread digest omit disabled coaches; DM and group creation refuse one; past memberships are kept.
- [ ] **Step 3: `coaches-dashboard-architecture.md`:** the coach switcher, admin context, mailer filter, job dialog and analytics lists and counts omit disabled coaches.
- [ ] **Step 4: `game-platform-integration.md`:** coach onboarding skips disabled coaches; competitor and team sync need no filter because of the invariant.
- [ ] **Step 5: README rows and Last verified footers** (2026-12-07, what was verified and how).
- [ ] **Step 6: Run the verification contract. Commit** `SOT: disabled coaches`. Open the PR; its body states that merging applies migration `20261207210000` to production.
- [ ] **Step 7: After Scott merges, production check** with synthetic accounts (Scott drives sign-ins in Chrome): Disable on the coach with three students is refused with the constraint copy and Revoke works; a synthetic coach with no students is disabled, then a broadcast creates no membership row for them, `fetch_unread_alert_candidates` omits them, and the coach switcher does not list them; Enable restores all three. Record the results in the PR and the `authentication-standards.md` footer.
