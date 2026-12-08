# Coach Replacement and Assistant Coach Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use lts-superpowers:subagent-driven-development (recommended) or lts-superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An admin can move a whole roster to a replacement coach, a head coach can designate one assistant who works on that roster, and every assignment, deactivation and transfer writes an audit row that cannot be skipped.

**Architecture:** A new table `coach_assistants` links one assistant to one head coach. One SQL predicate, `public.roster_owner_id()`, replaces `auth.uid()` in the roster RLS policies, and one TypeScript helper, `lib/coaches/acting-roster.ts`, replaces the inline "who is the acting coach" rule in the routes and dashboard pages. Four invoker functions make each change and its `activity_logs` row in one transaction. Team images are authorized by the team's current owner, so stored paths survive a transfer.

**Tech Stack:** Next.js 15.5 App Router, Supabase Postgres (RLS, triggers, functions), PostgREST `.rpc()`, Monday API client, SendGrid, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-07-coach-replacement-and-assistant-coach-design.md` (revision 3, approved by Scott 2026-12-07). Executors read both.

## Global Constraints

- Branch: `feat/coach-replace-and-assistant` from `main`. Never push to `main`.
- Two migration files, in this order: `supabase/migrations/20261208100000_coach_assistants_and_roster_owner.sql`, then `20261208100100_roster_actions.sql`. Both sort after production's latest, `20261207210000`. Never apply them by hand; merging applies them to production.
- Workload tokens carry no user claims (`lib/supabase/scoped-token.ts` signs `claims: {}`), so `auth.uid()` is null under `coach_app` and `coach_admin`. Every action function takes the actor's profile ID as a parameter; the route verifies the caller with `supabase.auth.getUser()` first and passes `user.id`.
- Action functions are `SECURITY INVOKER` with `SET search_path = ''`. EXECUTE is revoked from `PUBLIC`, `anon` and `authenticated` and granted only to the workload role named in the task. `roster_owner_id()` is the one definer function added; it is granted to `authenticated` only.
- Every replaced policy keeps its name, command and roles. Every replaced function keeps its signature, return type, definer setting and `search_path`. Take each body from the latest migration that defines it and change only what the task names.
- The feature migrations grant the workload roles only the named table columns and action functions they use. Keep historical role artifacts unchanged and verify with `pnpm db:roles:check`.
- Nothing reaches `anon` or `PUBLIC`.
- Rules: an assistant is a `profiles` row with `role = 'coach'` and a `coach_assistants` row with `status = 'active'`. An "open" link is `status in ('invited','active')`. An assistant's own `is_approved` is never consulted for roster access (D13).
- Statuses: `invited`, `active`, `ended`. End reasons: `head_coach`, `admin`, `transfer`, `promoted`, `head_disabled`.
- Audit actions, verbatim: `coach_assistant_designated`, `coach_assistant_activated`, `coach_assistant_ended`, `admin_roster_transferred`. Metadata holds IDs and counts only.
- Error codes: a refused precondition raises SQLSTATE `23514`; a refused actor raises `42501`. Messages carry no name, email or ID.
- Monday Status labels, verbatim (verified on board `9846525471`, column `status5`, 2026-12-07): `Ast. Coach`, `Completed`. Form State for an assistant: `Submitted`.
- Copy, verbatim:
  - Designate refused, already has one: "You already have an assistant coach. Remove them before adding another."
  - Designate refused, target unavailable: "That person cannot be added as an assistant coach."
  - Assistant banner: "Assisting {head coach name}, {school}".
  - Remove confirm: "Remove this assistant coach? They will lose access to your students and teams right away."
  - Transfer confirm: "Move {n} students and {m} teams to {coach name}? {old coach name} will lose approval and access to this roster. Type TRANSFER to confirm."
  - Transfer refused, recipient: "Choose a coach who has finished registration and has no students or teams."
  - Monday update owed after a promotion: "The roster moved. The Monday status update did not go through. Retry."
- No PII in logs, errors or audit metadata.
- The transfer makes no game platform call (D7).
- Local replay per `docs/source-of-truth/operations/db-migration-runbook.md` §2, or the disposable PostgreSQL replay used for PR #218. Never create a hosted Supabase branch.
- Run `vercel build` in a worktree with its own install before the PR is marked ready.
- Commits end with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`; never commit `docs/superpowers/codex/codex-status.md`. Commits before Task 9 carry `SOT: none — SOT lands in Task 9`.

## Review Focus

1. **An ended assistant with a live session.** Their next read and write must reach no row of the former roster, through RLS and through every route. Tests in Tasks 1 and 3.
2. **A transfer of a team that has an image.** The move must succeed and the new owner must be able to read the image at its stored path. Tests in Tasks 1 and 2.
3. **Two admins transferring the same roster at once, or a transfer racing a Disable of the recipient.** One wins, the other is refused, no row is left with a disabled or missing owner. Test in Task 2.
4. **A forced audit failure.** With the `activity_logs` insert made to fail, the designation, the ending and the transfer must each leave no change. Test in Task 2. The same for Revoke, Restore, Disable and Enable in Task 6.
5. **An invited person who registers with different capitalization or surrounding spaces in the email.** The link must still match. Test in Task 5.

## Source-of-Truth Contract

- Canonical documents consulted: `docs/source-of-truth/architecture/authentication-standards.md`, `coaches-dashboard-architecture.md`, `api-route-inventory.md`; `docs/source-of-truth/integrations/monday-integration.md`, `game-platform-integration.md`, `zoho-sign-integration.md`; `docs/source-of-truth/features/coach-email-notification-spec.md`; `docs/source-of-truth/security-and-compliance/ferpa-compliance-audit-2025.md`; `docs/source-of-truth/operations/db-migration-runbook.md`; the specs of 2026-12-07 (disabled coaches), 2026-12-06 (approval gate) and 2026-12-02 (central data access).
- Binding invariants: a coach sees only their own roster and an assistant exactly one; a disabled coach and an assistant own no competitors or teams; `is_approved`, `disabled_at` and the registration flags stay server-owned; anon never gets internal data and no routine is executable by `PUBLIC`; no PII in logs or audit metadata; login errors stay generic; migrations reach production only by merge.
- Required final updates: Task 9 (eight documents, bucket README rows, footers).

## Prior-Art Contract

- Capabilities audited: delegated row access in RLS, one acting-roster rule in application code, an atomic multi-table change with its audit row, a one-per-owner constraint, role exclusivity, invitation through existing registration, team image authorization, a regression gate.
- Selected primitives:
  - A `STABLE SECURITY DEFINER` helper with empty `search_path` called from policies (precedents `is_admin`, `coach_is_disabled`).
  - One Postgres function per action, called with `.rpc()`, so the change and the audit row share a transaction (precedents `run_season_archive`, `regenerate_competitor_profile_link`).
  - Partial unique indexes for "one open link".
  - `BEFORE INSERT OR UPDATE` triggers that raise (precedents `guard_owner_coach_enabled`, `guard_disable_requires_empty_roster`).
  - `SELECT … FOR UPDATE` on both profiles, in ID order, to serialize transfers.
  - The existing registration finish route, `lib/integrations/monday/coach-columns.ts` and `lib/coach-registration/emails.ts`.
  - The `admin_coach_id` cookie and `app/api/admin/context/route.ts` for admins.
  - `scripts/lint-patterns.ts` in CI.
- Repository precedents: `supabase/migrations/20261207210000_disabled_coach_guards.sql` and its assertion file; `app/api/admin/coach-access/route.ts` and its test; `lib/coaches/disabled.ts`; `lib/admin/useAdminCoachContext.ts`.
- Approved custom mechanisms: `public.coach_assistants`; `public.roster_owner_id()`; `lib/coaches/acting-roster.ts`; the four action functions.
- Prohibited reinventions: no second invitation or account system; no second cookie or roster switcher for coaches; no new log table; no storage object moves at transfer; no game platform call at transfer; no per-route copy of the acting-coach rule; no definer function where an invoker function with existing grants works.

## Risk Contract

- High-risk surfaces: both migrations (Tasks 1–2), the route conversion (Task 3), the registration finish route (Task 5), the coach-access route (Task 6).
- Required evidence: the assertion files pass on a replay applied twice; the negative tests in Review Focus pass; `pnpm db:roles:check` passes; a catalog query on the replay shows no new routine executable by `PUBLIC`, `anon` or (except `roster_owner_id`) `authenticated`; Fable compares every replaced policy and function with the production catalog before the PR opens; `vercel build` passes; the production check in Task 9.

## Standards Manifest

- Registry: none — repo has not opted in (no `pat-registry.json`).
- Applicable standards: no PAT IDs exist; these rules are quoted from `CLAUDE.md`, which points to the SOT:
  - "Server-side: Always use `supabase.auth.getUser()` — never `getSession()` for authorization" · `authentication-standards.md`
  - "Data isolation: Coaches see only their own competitors (enforced by RLS `coach_id = auth.uid()`)" · `CLAUDE.md#FERPA Compliance` — this plan changes the predicate to `public.roster_owner_id()` and Task 9 updates the sentence.
  - "No PII in logs: Never log student names, emails, grades, or parent info" · `CLAUDE.md#FERPA Compliance`
  - "Activity logging: All data access and modifications are logged to `activity_logs`" · `CLAUDE.md#FERPA Compliance`
  - "Never apply a repo migration to production by hand" · `operations/db-migration-runbook.md`
  - "Write idempotent SQL (`IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`)" · `operations/db-migration-runbook.md`
  - "Each version must be unique, sort after production's latest applied version, and never be a prefix of another version" · `operations/db-migration-runbook.md`
- Un-minted standards: the acting-roster rule (spec §4.1, §4.3, §4.4), recorded in `authentication-standards.md` by Task 9.

---

### Task 1: Migration — link table, roster predicate, policies, team images

**Files:**
- Create: `supabase/migrations/20261208100000_coach_assistants_and_roster_owner.sql`
- Create: `supabase/migrations/__tests__/20261208100000_coach_assistants_and_roster_owner.assert.sql`

**Interfaces:**
- Produces: table `public.coach_assistants` (columns in spec §4.2); `public.roster_owner_id() returns uuid`; trigger function `public.guard_assistant_link()`; the extended `public.guard_owner_coach_enabled()`.

**Risk:** high — RLS on every roster table.

**Prior-art use:** definer helper in policies; partial unique indexes; guard triggers.

**PAT markers:** none — no registry.

**Verification contract:** the assertion file passes on a replay applied twice; `pnpm db:roles:check` passes; the catalog query in the Risk Contract returns no row.

**Contract preservation:** for a caller who is not an active assistant, every policy and function returns exactly what it returns today; PR #218's refusal of a disabled owner is unchanged.

- [x] **Task complete:** commit `Add assistant links and the roster-owner predicate`

- [ ] **Step 1: Write the assertion file first.** One transaction that rolls back, synthetic rows only. It asserts, by setting `request.jwt.claims` and `SET LOCAL ROLE authenticated`:
  - `roster_owner_id()` returns the caller for a head coach, the head coach for an active assistant, the caller for an `invited` link, an `ended` link, and an assistant whose own `disabled_at` is set.
  - An active assistant can select, insert, update and delete in `competitors`, `teams` and `team_members` for the head coach's rows, and select in `agreements`, `competitor_certificates`, `game_platform_stats`, `game_platform_teams`, `game_platform_profiles`, `game_platform_sync_events` and competitor `survey_results`. Rows inserted carry the head coach's `coach_id`; an insert with the assistant's own ID as `coach_id` is refused.
  - An unrelated coach and an ended assistant get zero rows from each of those tables.
  - The assistant does not see the head coach's `alert_log` rows, own survey results or own game platform profile.
  - A second open link for the same head coach, the same assistant, or the same `invited_email` violates a unique index.
  - A link whose assistant owns a competitor or team, or whose assistant is a head coach with an open link, or whose head coach is an open assistant, raises `23514`.
  - Inserting or reassigning a competitor or a team to an open assistant raises `42501`.
  - Team images: with a team whose `image_url` is under `_team_uploads/<old coach>/<team>/`, changing only `coach_id` succeeds; afterwards `team_image_security.can_access_object` is true for the new owner and for the new owner's active assistant, and false for the old owner.
- [ ] **Step 2: Run it against a replay without the migration; confirm it fails.**
- [ ] **Step 3: Write the migration**, in this order inside one `BEGIN … COMMIT` with `SET LOCAL lock_timeout = '5s'`:
  1. `CREATE TABLE IF NOT EXISTS public.coach_assistants` with the columns, checks and the three partial unique indexes of spec §4.2; `invited_email` has `CHECK (invited_email = lower(btrim(invited_email)))`. Enable RLS. One policy for `authenticated`: SELECT where `auth.uid() in (head_coach_id, assistant_id)`. No write policy for `authenticated`.
  2. `public.roster_owner_id()` per spec §4.3 as revised by D13: return `head_coach_id` of the caller's `active` link when the caller's own `disabled_at` is null; otherwise `auth.uid()`.
  3. `public.guard_assistant_link()` and its `BEFORE INSERT OR UPDATE` trigger on `coach_assistants`, taking `FOR UPDATE` locks on both profiles in ascending ID order.
  4. Replace `public.guard_owner_coach_enabled()`: keep the PR #218 body and add, after the disabled check, a refusal when `NEW.coach_id` is the `assistant_id` of an open link.
  5. Replace the 17 policies listed in spec §4.3, swapping `auth.uid()` for `public.roster_owner_id()` in the roster comparison only. In `gp_profiles_coach_read` and `gp_sync_events_profile_link` swap only the competitor branch.
  6. Replace `readable_game_activity_synced_user_ids`, `recompute_owned_competitor_status` and `regenerate_competitor_profile_link` with the same swap. Where a function is reached through a workload role (null `auth.uid()`), leave its parameter-based branch as it is.
  7. Replace `team_image_security.can_access_object` and `team_image_security.guard_team_image_pointer`: authorize by the team's current owner. In `can_access_object`, the caller passes when admin or when `public.roster_owner_id()` equals `teams.coach_id` of the team named in the path; the coach segment of the path is no longer compared with the caller or with `teams.coach_id`. In the guard, an UPDATE that changes `coach_id` and leaves `image_url` and `id` unchanged returns `NEW`; for a new `image_url`, the upload prefix is checked against `NEW.coach_id` as today and the actor check accepts `public.roster_owner_id() = NEW.coach_id`.
  8. Grants for `coach_app` and `coach_admin` on `coach_assistants` (SELECT, INSERT, UPDATE on the columns the action functions and routes use) and their `central_*` policies in this migration.
- [ ] **Step 4: Replay twice; run the assertion file; pass. Run `pnpm db:roles:check`.**
- [ ] **Step 5: Commit** `Add assistant links and the roster-owner predicate`.

### Task 2: Migration — the four actions with their audit rows

**Files:**
- Create: `supabase/migrations/20261208100100_roster_actions.sql`
- Create: `supabase/migrations/__tests__/20261208100100_roster_actions.assert.sql`

**Interfaces:**
- Consumes: Task 1.
- Produces (all `SECURITY INVOKER`, `RETURNS jsonb`):
  - `public.designate_assistant(p_actor uuid, p_email text, p_verified_profile_id uuid DEFAULT NULL)` → `{ link_id, status }` · EXECUTE `coach_app`
  - `public.activate_assistant_link(p_profile_id uuid, p_verified_email text)` → `{ link_id, head_coach_id } | null` · EXECUTE `coach_app`
  - `public.end_assistant(p_actor uuid, p_link_id uuid, p_reason text)` → `{ link_id }` · EXECUTE `coach_app`, `coach_admin`
  - `public.admin_transfer_roster(p_actor uuid, p_from uuid, p_to uuid)` → `{ competitors_moved, teams_moved, assistant_outcome, promoted }` · EXECUTE `coach_admin`

**Risk:** high — moves ownership of student records.

**Prior-art use:** one function per action; `FOR UPDATE` profile locks in ID order.

**PAT markers:** none — no registry.

**Verification contract:** the assertion file passes on a replay applied twice, including the race and the forced audit failure; `pnpm db:roles:check` passes.

**Contract preservation:** `guard_competitor_server_owned_writes`, `guard_profile_privileged_columns` and the PR #218 guards stay as they are. Before writing the transfer, read both functions' current bodies in `supabase/migrations/` and confirm a `coach_admin` update of `competitors.coach_id` and `profiles.is_approved` passes them. If either refuses, stop and ask; do not weaken a guard.

- [x] **Task complete:** commit `Add assistant and roster-transfer actions with audit rows`

- [ ] **Step 1: Write the assertion file first**, run as `coach_app` or `coach_admin` with null `auth.uid()`:
  - `designate_assistant`: unknown email → `invited`; email of an enabled, registered, roster-free coach → `active` with `assistant_id` set; mixed-case and padded email matches; a second designation → `23514`; actor is an open assistant → `42501`; target is a head coach with a roster → `23514`; target is the actor → `23514`. Each success writes one `coach_assistant_designated` row, plus one `coach_assistant_activated` row when it lands `active`.
  - `activate_assistant_link`: a profile whose verified email matches an `invited` link → `active`, one audit row; no matching link → null and no row; calling it twice writes one row.
  - `end_assistant`: by the head coach with `head_coach`, by an admin with `admin`; by an unrelated coach → `42501`; an already ended link → `23514`. One `coach_assistant_ended` row with `end_reason`.
  - `admin_transfer_roster`: moves every competitor and team; counts in the result match; `p_from.is_approved` false afterwards; with `p_to` the active assistant, the link ends `promoted` and `p_to.is_approved` is true; with another recipient, an open link ends `transfer`; exactly one `admin_roster_transferred` row whose metadata has the five keys of spec §4.7 and no other.
  - Refusals (`23514`, nothing changed): `p_to` disabled; `p_to` with a competitor or a team; `p_to` unapproved and not `p_from`'s assistant; `p_to` an open assistant of a different coach; `p_from = p_to`; `p_to.coach_registration_pending` true. Actor not an admin → `42501`.
  - Race: two sessions transfer the same `p_from` to different recipients; the second is refused after the first commits. A session disabling `p_to` while a transfer holds its lock is refused by the PR #218 trigger once the transfer commits.
  - Forced audit failure: with a `BEFORE INSERT` trigger on `activity_logs` that raises (created and dropped inside the test transaction), each of the four functions raises and leaves `coach_assistants`, `competitors`, `teams` and `profiles` unchanged.
- [ ] **Step 2: Run; confirm it fails.**
- [ ] **Step 3: Write the four functions.** Each checks its actor from `profiles` (`role`, `disabled_at`), makes its change, then inserts into `activity_logs` (`user_id = p_actor`, the action name, `entity_type`, `entity_id`, metadata). `admin_transfer_roster` locks `p_from` and `p_to` with `FOR UPDATE` in ascending ID order before its checks and follows the five steps of spec §4.6. Revoke EXECUTE from `PUBLIC`, `anon`, `authenticated`; grant per the Interfaces block.
- [ ] **Step 4: Replay twice; run both assertion files; pass.**
- [ ] **Step 5: Commit** `Add assistant and roster-transfer actions with audit rows`.

### Task 3: The acting-roster helper and the route conversion

**Files:**
- Create: `lib/coaches/acting-roster.ts`, `lib/coaches/acting-roster.test.ts`
- Modify: the 24 routes that read `admin_coach_id` (list: `grep -rl admin_coach_id app/api`, excluding `app/api/admin/context/route.ts`) and their tests
- Modify: every other file under `app/api` that compares or filters `coach_id` with `user.id` (start from `grep -rlE "coach_id" app/api`; 46 files at `f561d9a`)
- Modify: `scripts/lint-patterns.ts` and its test; `docs/source-of-truth/architecture/api-route-inventory.md` (regenerated)

**Interfaces:**
- Consumes: `coach_assistants` from Task 1.
- Produces:
  ```ts
  export type ActingRoster =
    | { ok: true; ownerId: string; actor: 'coach' | 'assistant' | 'admin' }
    | { ok: false; reason: 'admin_needs_context' | 'not_a_coach' }
  export async function resolveActingRoster(
    supabase: AnySupabaseClient, userId: string, adminCoachCookie: string | null,
  ): Promise<ActingRoster>
  ```

**Risk:** high — this is the access boundary for workload-role writes.

**Prior-art use:** `lib/coaches/disabled.ts` (same module family, fail closed); the `admin_coach_id` cookie.

**PAT markers:** none — no registry.

**Verification contract:** `pnpm vitest run lib/coaches app/api` passes; `pnpm lint:patterns --check` passes; a grep shows no route under `app/api` reading `admin_coach_id` outside `lib/coaches/acting-roster.ts` and `app/api/admin/context/route.ts`.

**Contract preservation:** for a head coach and for an admin with a coach selected, every route answers exactly as today, including the 403 "Select a coach context to edit" for an admin without one. Response shapes do not change.

- [x] **Task complete:** commit `Resolve the acting roster through one helper`

- [ ] **Step 1: Write the helper's failing tests:** admin with cookie → that ID, `admin`; admin without → `admin_needs_context`; head coach → own ID, `coach`; active assistant → head coach's ID, `assistant`; `invited` or `ended` link → own ID; link lookup error → own ID (fail closed, never another roster); profile lookup error or a non-coach, non-admin role → `not_a_coach`; an admin's cookie is ignored for a coach.
- [ ] **Step 2: Implement the helper.** One `profiles` read and, for a coach, one `coach_assistants` read with `.eq('assistant_id', userId).eq('status', 'active').maybeSingle()`. No server-only import, so client code can share the type.
- [ ] **Step 3: Classify the 46 files** and record the table in the PR description: (a) resolves the acting coach inline → switch to the helper; (b) compares `coach_id` with `user.id` without the admin branch → switch to the helper; (c) reads `coach_id` as data only (admin lists, webhooks, jobs) → no change. Anything unclear goes to Fable as a question, not a guess.
- [ ] **Step 4: Convert group (a) and (b), one route at a time, test first.** For each: add a test that an active assistant gets the head coach's rows and that an ended assistant is refused or gets none; then replace the inline rule with `resolveActingRoster`. Inserts use `ownerId` for `coach_id`. `activity_logs` rows keep `user_id = user.id` and add `roster_owner_id` to metadata when `actor !== 'coach'`.
- [ ] **Step 5: Add the lint rule** `ruleActingRoster` to `scripts/lint-patterns.ts`: a route file that contains the string literal `'admin_coach_id'` and does not import `@/lib/coaches/acting-roster` is a finding (the context route is exempt by path). Test it both ways.
- [ ] **Step 6: Run the suite and both lints; pass. Commit** `Resolve the acting roster through one helper`.

### Task 4: Dashboard for the assistant

**Files:**
- Create: `app/api/coaches/acting-roster/route.ts` (+ test), `lib/coaches/useActingRoster.tsx`
- Modify: `app/dashboard/layout.tsx`, `app/dashboard/page.tsx`, `app/dashboard/teams/page.tsx`, `app/dashboard/releases/page.tsx`, `app/dashboard/game-platform/page.tsx`, `components/dashboard/competitor-columns.tsx`, and any other dashboard file that filters by the signed-in user's ID as `coach_id`. The existing Disclosures page remains admin-only. Check delegated disclosure access through the API.

**Interfaces:**
- Consumes: `resolveActingRoster`.
- Produces: `GET /api/coaches/acting-roster` → `{ ownerId, actor, ownerName, school, ownerApproved }` for the signed-in user; `useActingRoster(): { ownerId: string | null; actor: 'coach' | 'assistant' | 'admin' | null; ownerName: string | null; school: string | null; ownerApproved: boolean; loading: boolean }`.

**Risk:** normal.

**Prior-art use:** `lib/admin/useAdminCoachContext.ts` as the hook pattern.

**PAT markers:** none — no registry.

**Verification contract:** `pnpm vitest run app/dashboard app/api/coaches` passes; signed in as a synthetic assistant on a local stack, the Competitors, Teams, Releases and Game Platform pages list the head coach's rows and the banner shows.

**Contract preservation:** a head coach and an admin see exactly today's pages. `useAdminCoachContext` keeps its shape.

- [x] **Task complete:** commit `Show the head coach's roster to an assistant`

- [ ] **Step 1: Failing tests:** the route returns the head coach for an assistant and the caller for a head coach, 401 signed out; each page queries with `ownerId`, not the signed-in user's ID.
- [ ] **Step 2: Implement the route and the hook; switch each page's `coach_id` filter to `ownerId`.**
- [ ] **Step 3: Banner.** In `app/dashboard/layout.tsx`, when `actor === 'assistant'`, show the banner copy on every dashboard page. The student-link UI and approval banner use the roster owner’s approval. The server still enforces approval.
- [ ] **Step 4: Run; pass. Commit** `Show the head coach's roster to an assistant`.

### Task 5: Designating, registering and removing an assistant

**Files:**
- Create: `app/api/coaches/assistant/route.ts` (+ test) — `GET` current link, `POST` designate, `DELETE` remove
- Create: `components/dashboard/assistant-coach-card.tsx` (+ test)
- Modify: `app/dashboard/settings/page.tsx`
- Modify: `app/api/coaches/register/route.ts` (+ test), `lib/integrations/monday/coach-columns.ts` (+ test), `lib/coach-registration/emails.ts` (+ test)

**Interfaces:**
- Consumes: `designate_assistant`, `activate_assistant_link`, `end_assistant` from Task 2.
- Produces: `POST /api/coaches/assistant` body `{ email: string }` → `{ status: 'invited' | 'active', notice?: 'invitation_email_failed' | 'monday_update_failed' }`; `DELETE` → `{ ended: true }`; `buildCoachColumns(…, { assistant: true })` writing `status5: { label: 'Ast. Coach' }` and Form State `Submitted`; `renderAssistantInvitation({ headCoachName, school, registerUrl })`.

**Risk:** high — registration finish route and outbound email.

**Prior-art use:** the registration finish route's Monday upsert and receipt pattern; `lib/coach-registration/emails.ts` rendering with escaped values.

**PAT markers:** none — no registry.

**Verification contract:** `pnpm vitest run app/api/coaches lib/integrations/monday lib/coach-registration components/dashboard` passes with Monday and SendGrid mocked.

**Contract preservation:** a registration with no matching `invited` link behaves exactly as today on all three fee paths. A Monday or email failure during registration still leaves `coach_registration_pending` set for retry. At designation, an invitation email or Monday status failure leaves the link and its audit rows committed and returns the corresponding fixed notice. The head coach can remove the link and designate again. No automatic retry.

- [x] **Task complete:** commit `Let a head coach designate and remove an assistant`

- [ ] **Step 1: Failing tests:**
  - `POST` signed out → 401; as an assistant → 403; invalid email → 400; function `23514` → 409 with the matching copy; success sends one invitation email whose body has the head coach's name, school and the register link and no student data.
  - `DELETE` by the head coach ends the link; with no open link → 409.
  - Register finish, verified email matches an `invited` link (also with different case and padding): Monday columns carry `Ast. Coach` and `Submitted`; only the fee-waived confirmation is sent, no fee email; `activate_assistant_link` is called once; pending flag cleared.
  - Register finish, Monday fails for an invited assistant → link stays `invited`, pending flag stays set.
  - Designating an existing registered coach → their Monday item is updated to `Ast. Coach`.
- [ ] **Step 2: Implement the route, the card, the Monday option and the email.** The card shows nothing to an assistant.
- [ ] **Step 3: Run; pass. Commit** `Let a head coach designate and remove an assistant`.

### Task 6: Admin transfer, and audit rows that cannot be skipped

**Files:**
- Create: `app/api/admin/roster-transfer/route.ts` (+ test) — `GET ?from=` eligible recipients and counts, `POST` transfer, `POST ?retry=monday`, and `DELETE` to end the displayed assistant link
- Modify: `app/api/admin/coach-access/route.ts` (+ test)
- Modify: `components/dashboard/coach-assist-tool.tsx` (+ test)
- Modify: `app/api/admin/context/route.ts` and `components/admin/AdminContextSwitcher.tsx` (hide open assistants)
- Modify: `app/api/admin/analytics/route.ts`, `app/dashboard/admin-tools/analytics/page.tsx`, `lib/analytics/shared-report.ts` (coach count leaves out open assistants, D9)

**Interfaces:**
- Consumes: `admin_transfer_roster`, `end_assistant`.
- Produces: `POST /api/admin/roster-transfer` body `{ fromCoachId, toCoachId, confirm: 'TRANSFER' }` → `{ competitorsMoved, teamsMoved, promoted, mondayPending }`. `DELETE /api/admin/roster-transfer` takes `{ headCoachId, linkId }` and returns `{ ended: true }` after verifying that exact open link.

**Risk:** high — admin action on student ownership; changes failure behavior of an existing route.

**Prior-art use:** the coach-access route's admin check and response envelope; `excludeDisabledCoaches` for the recipient list.

**PAT markers:** none — no registry.

**Verification contract:** `pnpm vitest run app/api/admin components/dashboard lib/analytics` passes.

**Contract preservation:** Revoke, Restore, Disable and Enable keep their order and responses when the audit row is written. The only change: a failed audit insert now returns 500 "Could not record this change." and, for Disable and Enable, a definite database failure restores the prior Auth ban. If the RPC response is lost, reread the profile and restore the ban only when the requested state did not commit. A failed reread returns a fixed error and records a reconciliation warning.

- [x] **Task complete:** commit `Add admin roster transfer and make coach-access audit rows mandatory`

- [ ] **Step 1: Failing tests:**
  - Transfer: non-admin → 403; missing `confirm` → 400; function `23514` → 409 with the recipient copy; success returns the counts; a promotion calls the Monday update with `Completed` after the function returns; Monday failure → 200 with `mondayPending: true` and one `logger.warn` without IDs; `?retry=monday` repeats only the Monday call.
  - Recipient list: only enabled coaches who finished registration, own nothing, and are either approved or the outgoing coach's active assistant; the assistant is first.
  - Coach-access: for each of the four actions, a failing audit insert → 500 and the profile unchanged (the audit insert and the profile write move into one invoker function `public.admin_set_coach_access(p_actor, p_coach, p_action)` added to migration `20261208100100`; add its assertions to that file).
  - Disabling a head coach with an open link ends it with `head_disabled`; disabling an assistant ends theirs with `admin`.
  - Switcher and coach count exclude a coach with an open link.
- [ ] **Step 2: Implement.** Add `admin_set_coach_access` to the Task 2 migration file and re-run its replay.
- [ ] **Step 3: Assist Coach screen:** show each coach's assistant link and state, **End assistant**, and **Transfer roster** with the recipient picker, counts and the typed confirm.
- [ ] **Step 4: Run; pass. Commit** `Add admin roster transfer and make coach-access audit rows mandatory`.

### Task 7: Game platform after a transfer

**Files:**
- Modify: `lib/integrations/game-platform/service.ts` (+ test), `app/api/game-platform/teams/[id]/sync/route.ts` (+ test), and the team creation, update and member change routes with their tests.

**Interfaces:**
- Produces: `SyncTeamResult.status` gains `'skipped_coach_reassignment_pending'`.

**Risk:** normal — an external call is withheld, none is added.

**Prior-art use:** the existing `skipped_missing_coach_mapping` result.

**PAT markers:** none — no registry.

**Verification contract:** `pnpm vitest run lib/integrations/game-platform app/api/game-platform` passes with the client mocked.

**Contract preservation:** a team that was never transferred syncs for its head coach or an admin as before. Scott’s D14 decision keeps assistant edits local and directs an assistant who requests sync to the head coach or an admin.

- [x] **Task complete:** commit `Hold game platform sync for transferred teams`

- [ ] **Step 1: Failing test:** a team whose stored `syned_coach_user_id` differs from its current owner's game platform ID is not sent to the platform; the result is the new skip status and the job's `skipped` count rises by one.
- [ ] **Step 2: Implement the check before the client call. Run; pass. Commit** `Hold game platform sync for transferred teams`.

### Task 8: Full verification

**Files:** verification and compatibility fixes, including the approved D15 team deletion guard and D16 audit action reservation. The new deletion route and dashboard regressions cover the existing legacy session permissions and the fixed assistant response.

**Risk:** normal.

**Prior-art use:** N/A — no capability decision in this task.

**PAT markers:** none — no registry.

**Verification contract:** all of the following pass and their output is pasted into the report: `pnpm test:unit` (only the seven known `resolveRecipients` failures), `pnpm lint`, `pnpm lint:patterns --check`, `pnpm lint:disabled-coaches`, `pnpm db:roles:check`, both assertion files on a fresh replay, `vercel build`.

**Contract preservation:** N/A.

- [x] **Task complete:** commit `Verify coach replacement and assistant access`

- [ ] **Step 1: Run each command; fix what this branch broke; commit fixes separately.**

### Task 9: Source-of-Truth and production check

**Files:**
- Modify: `docs/source-of-truth/architecture/authentication-standards.md` (new section "Assistant coach and roster transfer"; "Coach approval and disable" for the audit rule), `coaches-dashboard-architecture.md`, `api-route-inventory.md`
- Modify: `docs/source-of-truth/integrations/monday-integration.md`, `game-platform-integration.md`
- Modify: `docs/source-of-truth/features/coach-email-notification-spec.md`
- Modify: `docs/source-of-truth/security-and-compliance/ferpa-compliance-audit-2025.md` (status section; correct the §99.32 statement per §99.32(d)) and `README.md`
- Modify: `CLAUDE.md` (the data-isolation sentence and one pointer line)
- Move: `docs/features/historical-assistant-coach-delegation.md` → mark superseded with a pointer to the spec

**Risk:** normal.

**Prior-art use:** N/A — no capability decision in this task.

**PAT markers:** none — no registry.

**Verification contract:** every changed statement cites the file that makes it true; `grep -rn "coach_id = auth.uid()" docs/source-of-truth CLAUDE.md` returns only historical or person-scoped mentions; each touched document's `Last verified` footer and its bucket README row carry today's date.

**Contract preservation:** N/A.

- [x] **Task complete:** commit `SOT: assistant coach and roster transfer`

- [ ] **Step 1: Edit each document; verify each claim against the final code.**
- [ ] **Step 2: Commit** `SOT: assistant coach and roster transfer`.
- [ ] **Step 3 (after Scott merges; Fable and Scott):** in production with synthetic accounts — designate an assistant by email; register that person; confirm Monday shows `Ast. Coach`; as the assistant, edit a student and confirm the row keeps the head coach's ID; remove the assistant and confirm the roster is gone for them; designate again; transfer to the assistant and confirm promotion, Monday `Completed`, the old coach's lost approval and the five audit rows; transfer a roster with a team image to a second empty coach and open the image. Scott drives every sign-in.
