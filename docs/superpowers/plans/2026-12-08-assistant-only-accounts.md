# Assistant-Only Accounts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use lts-superpowers:subagent-driven-development (recommended) or lts-superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An account created as an assistant coach never becomes anything else: ending its link disables it and frees its email address, and nobody can promote it or turn an existing coach into an assistant.

**Architecture:** Ending an active assistant link "retires" the assistant in two halves. The route moves the Auth user to a retired address and bans it (one Auth Admin call); the SQL function that ends the link moves the profile to the same address, keeps the original in `profiles.released_email`, and disables the profile in the same transaction as the audit row. One TypeScript helper owns the Auth half and its rollback for the three routes that end links. Direct designation and promotion are removed.

**Tech Stack:** Next.js 15.5 App Router, Supabase Auth Admin (`@supabase/auth-js` 2.69.1 through `lib/supabase/auth-admin.ts`), Supabase Postgres functions called with `.rpc()`, Vitest, psql assertion scripts.

**Spec:** `docs/superpowers/specs/2026-12-07-assistant-only-accounts-design.md` (approved by Scott 2026-12-08). Executors read both.

## Global Constraints

- Branch `feat/assistant-only-accounts`, cut from `spec/assistant-only-accounts` so the spec and this plan travel with the code. Never push to `main`.
- One migration: `supabase/migrations/20261208120000_assistant_only_accounts.sql`. Production's latest applied version is `20261208110000` (checked 2026-12-08). Never apply it by hand; **merging applies it to production**.
- The app deploy and the migration land together on merge. For the minutes between them, designation and transfer can fail because the route and function signatures differ. Accepted: the system is offline to users.
- Names approved by Scott: `profiles.released_email`, `retired-<profile id>@cyber-guild.org`, `lib/coaches/retire-assistant.ts`. Also approved with this plan (2026-12-08): `public.retire_assistant_profile(uuid)` and the roster lookup field `isAssistant`. Use no other new table, column, function, route or environment name.
- Workload tokens carry no user claims, so `auth.uid()` is null under `coach_app` and `coach_admin`. Each action function takes the actor's profile ID; the route verifies the caller with `supabase.auth.getUser()` first.
- Every function is `SECURITY INVOKER` with `SET search_path = ''`. EXECUTE is revoked from `PUBLIC`, `anon`, `authenticated` and `service_role`, and granted only to the role named in Task 2. Nothing reaches `anon` or `PUBLIC`.
- Each replaced function keeps its name, argument list, return type and grants unless Task 2 says otherwise. Take each body from the latest migration that defines it (`admin_set_coach_access` from `20261208110000`, the others from `20261208100100`) and change only what the task names. `admin_set_coach_access` keeps scalar variables for the ended link: an unassigned `record` raises SQLSTATE 55000 (the #220 defect).
- A refused precondition raises `23514`; a refused actor raises `42501`; a failed audit write in `admin_set_coach_access` raises `PCA01`. Messages carry no name, email or ID.
- Audit: no new action name. `coach_assistant_ended` metadata gains `assistant_disabled: true` and `released_monday_coach_id` when an account is retired. Metadata holds IDs only.
- Logs carry fixed strings only: no email, ID, provider body or error message.
- Login errors stay generic. No route or page reveals that an account is retired to a signed-out caller.
- Copy, verbatim:
  - Designation refused: "That person cannot be added as an assistant coach." (existing)
  - Remove an active assistant (head coach card and Assist Coach): "Remove {name}? Their account will be disabled and they will lose access."
  - Remove an invitation (no account exists): the existing sentence, unchanged.
  - Enable refused: "This assistant account was retired. Send a new invitation or have them register again."
  - Status label in Assist Coach: "Retired assistant".
  - Transfer dialog, when the outgoing coach has an active assistant, inserted before "Type TRANSFER to confirm.": "Their assistant coach, {assistant name}, will be disabled and lose access."
  - Disable dialog for a head coach with an active assistant, appended to the existing description: "Their assistant coach, {assistant name}, will also be disabled and lose access."
  - Disable dialog for an active assistant, appended to the existing description: "This is an assistant coach account. It cannot be enabled again. To return, the person must be invited or register again."
- Existing rows are not changed by the migration (spec §6).
- Local replay per `docs/source-of-truth/operations/db-migration-runbook.md` §2. Never create a hosted Supabase branch.
- A worktree gets its own `pnpm install` (never a symlinked `node_modules`) and a copy of the main checkout's untracked `vitest.config.ts`. New `.tsx` test files need `import React`.
- Run `vercel build` in that worktree before the PR is marked ready.
- Commits end with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`. Commits before Task 8 carry `SOT: none — SOT lands in Task 8`. Never commit `docs/superpowers/codex/codex-status.md`.

## Review Focus

1. **The link changes between the route's read and the function's write** (an invitation is accepted, or another admin ends the link). The Auth half and the database half must still end up agreeing. Rule and tests: Task 3 `settleAssistantRetirement`; one route test each in Tasks 4, 5 and 6.
2. **A retry after a failed Auth restore.** Auth already holds the retired address while the profile still holds the original. The database half must record the profile's address, never Auth's, and the helper must not send a second Auth update. Tests in Tasks 2 and 3.
3. **A stored profile email with capitals or surrounding spaces.** Designation must still refuse that finished account. Test in Task 2.
4. **Registering again with the same address and the same Monday item.** After retirement a second profile must be able to hold the original email and the original `monday_coach_id`. Test in Task 2.
5. **A forced audit failure.** With the `activity_logs` insert made to fail, each path must leave the link open and the profile's email, `released_email`, `disabled_at` and `monday_coach_id` unchanged. Test in Task 2; the routes then restore Auth (Tasks 4–6).

## Source-of-Truth Contract

- Canonical documents consulted: `docs/source-of-truth/architecture/authentication-standards.md` ("Server-side rules", "Assistant coach and roster transfer", "Bot protection"); `docs/source-of-truth/integrations/monday-integration.md`; `docs/source-of-truth/operations/db-migration-runbook.md` §1, §2, §4; `supabase/migrations/__tests__/README.md`; the #219 spec D1–D16.
- Binding invariants: login errors stay generic; anon gets no internal data; `is_approved`, `disabled_at` and the registration flags stay server-owned; roster data stays with the head coach; audit rows are written inside the transaction; no PII in logs; migrations reach production only by merge.
- Required final updates (Task 8): `authentication-standards.md` "Assistant coach and roster transfer"; `monday-integration.md` (the direct-designation paragraph, the promotion paragraph, the `status5` row, the webhook sentence that names "a roster promotion"); `api-route-inventory.md` regenerated; `deploy/db-roles/*` regenerated; the two bucket README status rows and both `Last verified` footers; the CLAUDE.md pointer line; a superseded note on D6 and D13 in the #219 spec.

## Prior-Art Contract

- Capabilities audited: block sign-in; free an Auth email address; keep the old record and its history; refuse a change of role; refuse enabling a retired account; audit each change; remove promotion from the transfer.
- Selected primitives:
  - `auth.admin.updateUserById(id, { email, ban_duration })` through `lib/supabase/auth-admin.ts` — one call sets the retired address and the 100-year ban; `ban_duration: 'none'` or `'<n>ms'` restores.
  - `CREATE OR REPLACE FUNCTION ... SECURITY INVOKER`, empty `search_path`, run as `coach_app` or `coach_admin`, called with `.rpc()`.
  - The existing `coach_assistant_ended` audit action and its reserved-action policy.
  - The ban, uncertain-outcome re-read and restore sequence already in `app/api/admin/coach-access/route.ts`.
- Repository precedents: `app/api/admin/coach-access/route.ts`; `supabase/migrations/20261208100100_roster_actions.sql`; `supabase/migrations/20261208110000_fix_coach_access_unassigned_record.sql`; `lib/identity/game-handle-format.ts`.
- Approved custom mechanisms: none.
- Prohibited reinventions: no soft or hard delete of the Auth user; no partial unique index on `profiles.email`; no new definer function; no per-route RPC; no direct `fetch` to Auth; no second place that builds the retired address (`retiredEmail()` in TypeScript, `retire_assistant_profile` in SQL, and nowhere else).

## Risk Contract

- High-risk surfaces: Auth account state (email and ban); a production schema migration; four action functions that change authorization state; FERPA audit rows.
- Required evidence: the Task 1 proof note with observed Auth rows; a clean `supabase db reset`; the assertion script passing on the local replay with its output pasted in the PR; `pnpm db:roles:check` clean; route tests that show the order of Auth and database calls; the production check in the last section.

## Standards Manifest

- Registry: none — the repository has no `pat-registry.json`.
- Applicable standards: no PAT IDs exist; these rules are quoted from the canonical documents.
  - "Authenticate each handler before reading or modifying protected data, invoking a paid integration, or starting expensive work. For user routes, call `supabase.auth.getUser()` first and enforce record ownership or the required role. Use 401 when authentication is missing, 403 when the verified caller lacks permission, and error bodies that contain no personal data." — `authentication-standards.md#server-side-rules-routes-middleware-rsc`
  - "Designation, activation, ending and transfer each write their required audit records inside the database transaction. Browser sessions cannot insert the four reserved action names." — `authentication-standards.md#assistant-coach-and-roster-transfer`
  - "Put assertion scripts in `supabase/migrations/__tests__/`. The deployment does not treat files in that subfolder as migrations." and "Commit the file. Do not apply it anywhere by hand." — `db-migration-runbook.md#1-author-a-migration`
  - "Use synthetic fixtures only. Never run an assertion on production." — `supabase/migrations/__tests__/README.md`
- Un-minted standards: none.

---

### Task 1: Prove the Auth behavior on the local stack

Nothing else starts until this passes. If any expectation fails, stop and return to the spec.

**Files:**
- Modify: `docs/superpowers/specs/2026-12-07-assistant-only-accounts-design.md` (append a `### Proof, <date>` note under "Not yet proven")
- Throwaway: one script outside `supabase/` and `app/`; do not commit it.

**Interfaces:**
- Consumes: local stack keys from `supabase status`; `@supabase/supabase-js` `auth.admin.*` and `auth.signInWithOtp` (the call `app/api/auth/register/route.ts:115` uses).
- Produces: the exact attribute object the helper sends in Task 3. Default: `{ email, ban_duration }`.

**Risk:** high — the whole design rests on undocumented Auth behavior.

**Prior-art use:** `auth.admin.updateUserById`.

**PAT markers:** none — no registry.

**Verification contract:** the proof note lists, for each numbered step, the observed value. Every expectation below holds.

**Contract preservation:** N/A — no product code.

- [ ] **Task complete:** commit _pending_

- [ ] **Step 1:** `supabase start`, then `supabase db reset`. Expected: every migration applies.
- [ ] **Step 2:** Create user A with `createUser({ email: 'spike-a@example.test', password, email_confirm: true })`. Call `updateUserById(A, { email: 'retired-<A>@cyber-guild.org', ban_duration: '876000h' })`. Expected: no error; `getUserById(A)` shows the retired email, a `banned_until` about 100 years ahead, and a non-null `email_confirmed_at`. Record the `auth.identities` row for A (its `email` and `identity_data->>'email'`).
- [ ] **Step 3:** Password sign-in as `spike-a@example.test` and as the retired address. Expected: both fail.
- [ ] **Step 4:** Read the local mail catcher. Expected: no message to `spike-a@example.test` after Step 2.
- [ ] **Step 5:** `signInWithOtp({ email: 'spike-a@example.test', options: { shouldCreateUser: true } })`. Expected: a new `auth.users` row with a different ID, a new `public.profiles` row with that email, no unique violation.
- [ ] **Step 6:** Create user B, apply the Step 2 update, then `updateUserById(B, { email: <B original>, ban_duration: 'none' })`. Expected: no error, non-null `email_confirmed_at`, password sign-in works.
- [ ] **Step 7:** Try to restore A's original address while the Step 5 account holds it. Expected: an error. Record its status and code (this is the case E5 forbids).
- [ ] **Step 8 (controller, not the implementer):** In the hosted project's Auth settings, read whether an "email address changed" notice is enabled, and record it in the proof note. Local Step 4 does not prove the hosted setting.
- [ ] **Step 9:** Append the proof note and commit.

```bash
git add docs/superpowers/specs/2026-12-07-assistant-only-accounts-design.md
git commit -m "Record the local Auth proof for assistant retirement" -m "SOT: none — SOT lands in Task 8"
```

### Task 2: Migration and its assertion script

**Files:**
- Create: `supabase/migrations/20261208120000_assistant_only_accounts.sql`
- Create: `supabase/migrations/__tests__/20261208120000_assistant_only_accounts.assert.sql`

**Interfaces:**
- Produces (all `RETURNS jsonb` unless noted):
  - `public.retire_assistant_profile(p_assistant uuid) RETURNS text` — returns the released Monday item ID (may be null).
  - `public.designate_assistant(p_actor uuid, p_email text)` → `{ link_id, status: 'invited' }`.
  - `public.end_assistant(p_actor uuid, p_link_id uuid, p_reason text)` → `{ link_id, retired_assistant_id }`.
  - `public.admin_set_coach_access(p_actor uuid, p_coach uuid, p_action text)` → `{ is_approved, disabled_at, retired_assistant_id }`, or SQL NULL as today.
  - `public.admin_transfer_roster(p_actor uuid, p_from uuid, p_to uuid)` → `{ competitors_moved, teams_moved, assistant_outcome, retired_assistant_id }`. No `promoted` key.
  - `retired_assistant_id` is the retired profile's ID, or JSON null when nothing was retired.

**Risk:** high — production schema change and authorization state.

**Prior-art use:** invoker functions with empty `search_path`; the `coach_assistant_ended` audit action.

**PAT markers:** none — no registry.

**Verification contract:** `supabase db reset` applies cleanly twice; `psql -X -v ON_ERROR_STOP=1 -f supabase/migrations/__tests__/20261208120000_assistant_only_accounts.assert.sql` against the local database ends in `ROLLBACK` with no error; `psql` runs of the two earlier roster assertion scripts (`20261208100100`, `20261208110000`) are updated or noted where this migration deliberately changes their expectations.

**Contract preservation:** `activate_assistant_link`, `guard_assistant_link`, `roster_owner_id`, both RLS policies in `20261208100100`, the `end_reason` check (it keeps `'promoted'`), lock order (profile rows by ID), every existing error code and message.

- [ ] **Task complete:** commit _pending_

- [ ] **Step 1: Write the assertion script.** Follow `20261208110000_fix_coach_access_unassigned_record.assert.sql`: `\set ON_ERROR_STOP on`, `BEGIN`, synthetic `@fixture.invalid` users inserted into `auth.users`, `SET LOCAL ROLE`, `DO` blocks that `RAISE EXCEPTION '<message>'`, final `ROLLBACK`. Assertions, each with its failure message:

| # | Arrange and act | Must hold, else raise |
|---|---|---|
| 1 | `coach_app`: `designate_assistant(head, 'new@fixture.invalid')` | status `invited`, `assistant_id` null — 'An unknown address was not invited' |
| 2 | Finished coach profile stored as `'  Done@Fixture.invalid '`; designate `'done@fixture.invalid'` | raises `23514` 'That person cannot be added as an assistant coach.' — 'A finished account was designated' |
| 3 | Profile with `coach_registration_pending = true`; designate its address | status `invited` — 'A pending registration could not be invited' |
| 4 | `to_regprocedure('public.designate_assistant(uuid,text,uuid)')` | is null — 'The three-argument designation still exists' |
| 5 | `coach_app`: `end_assistant(head, active_link, 'head_coach')` | result `retired_assistant_id` = assistant; link `ended`; assistant profile `email = 'retired-' \|\| id \|\| '@cyber-guild.org'`, `released_email` = the prior stored email, `disabled_at` not null, `is_approved = false`, `monday_coach_id` null — 'Removal did not retire the assistant' |
| 6 | After 5 | exactly one `coach_assistant_ended` row whose metadata has `assistant_disabled = true` and `released_monday_coach_id` = the prior item ID — 'Removal audit row is missing retirement fields' |
| 7 | After 5: set a second fixture profile's `email` and `monday_coach_id` to the released values | succeeds — 'The released email or Monday item could not be reused' |
| 8 | `coach_app`: `end_assistant` on an `invited` link | `retired_assistant_id` is JSON null; no profile changed — 'Ending an invitation retired an account' |
| 9 | `coach_admin`: `end_assistant(admin, active_link, 'admin')` | assistant retired — 'Admin removal did not retire the assistant' |
| 10 | `coach_admin`: `admin_set_coach_access(admin, assistant, 'disable')` with an active link | `retired_assistant_id` = assistant; link ended `admin`; profile retired — 'Disabling an assistant did not release the email' |
| 11 | `coach_admin`: `admin_set_coach_access(admin, head, 'disable')` with an active assistant | head disabled with its email unchanged and `released_email` null; link ended `head_disabled`; assistant retired; `retired_assistant_id` = assistant — 'Disabling a head coach did not retire the assistant' |
| 12 | `coach_admin`: disable a coach with no link | `retired_assistant_id` JSON null, email unchanged — 'An ordinary Disable released an email' |
| 13 | As the first `admin_set_coach_access` call of a fresh session: `revoke`, then `restore`, then `enable` on ordinary coaches | each returns its row — 'A non-Disable action failed' (guards the #220 defect) |
| 14 | `admin_set_coach_access(admin, retired, 'enable')` | raises `23514` — 'A retired account was enabled' |
| 15 | `admin_transfer_roster(admin, head_with_roster, active_assistant)` | raises `23514` with the recipient message — 'An open assistant received the roster' |
| 16 | `admin_transfer_roster(admin, head_with_roster_and_active_assistant, approved_coach)` | roster moved; `assistant_outcome = 'transfer'`; `retired_assistant_id` = assistant; assistant retired; result has no `promoted` key — 'The transfer did not retire the outgoing assistant' |
| 17 | Transfer from a head with only an `invited` link | link ended `transfer`, `retired_assistant_id` JSON null — 'An invitation transfer retired an account' |
| 18 | With a fixture trigger that makes the `activity_logs` insert fail: run 5, 10, 11 and 16 | each raises; link still open; profile email, `released_email`, `disabled_at`, `monday_coach_id` unchanged — 'A retirement survived a failed audit' |
| 19 | `retire_assistant_profile` on an already-retired profile and on an admin profile | raises `23514` — 'A profile was retired twice or outside the coach role' |
| 20 | `has_function_privilege` for each of the five functions | true only for the roles in Step 3, false for `anon`, `authenticated`, `service_role`, `PUBLIC` — 'An action function has an unauthorized execution boundary' |
| 21 | `has_column_privilege` on `profiles.released_email` | `UPDATE` and `INSERT` false for `anon` and `authenticated`; `SELECT` false for `anon` — 'released_email is writable or public' |

- [ ] **Step 2: Run it on the unchanged local database.** Expected: FAIL at assertion 2 or 4 (the old function still exists).

- [ ] **Step 3: Write the migration** (`BEGIN; SET LOCAL lock_timeout = '5s'; ... COMMIT;`, idempotent):
  - `ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS released_email text;` No grant statement (spec §6).
  - `retire_assistant_profile(p_assistant)`: lock the profile row; if it is not `role = 'coach'` or `released_email` is already set, raise `23514` 'Assistant account cannot be retired'. Otherwise set `released_email = email`, `email = 'retired-' || id::text || '@cyber-guild.org'`, `disabled_at = COALESCE(disabled_at, now())`, `is_approved = false`, `monday_coach_id = NULL`, and return the prior `monday_coach_id`. EXECUTE to `coach_app`, `coach_admin`.
  - `designate_assistant(p_actor, p_email)`: the current body without `p_verified_profile_id`. Always inserts `invited` with a null `assistant_id`. Adds one refusal with the existing "cannot be added" message: a profile exists whose `lower(btrim(email))` equals the normalized address and whose `coach_registration_pending` is false. Then `DROP FUNCTION IF EXISTS public.designate_assistant(uuid, text, uuid);`. EXECUTE to `coach_app`.
  - `end_assistant`: read the link's status before ending it. When it was `active` with a non-null `assistant_id`, call `retire_assistant_profile` after the link update and before the audit insert; add the two metadata keys; return `retired_assistant_id`. EXECUTE to `coach_app`, `coach_admin` (unchanged).
  - `admin_set_coach_access`: refuse `enable` with `23514` 'This assistant account was retired' when `released_email` is set. On `disable`, read the open link's prior status before ending it; when it was `active`, retire its `assistant_id` (that is `p_coach` when the assistant is the target, the other profile when the head coach is). Add the two metadata keys to the `coach_assistant_ended` row and `retired_assistant_id` to the result. The retirement sits before the audit block so a `PCA01` rolls it back. EXECUTE to `coach_admin` (unchanged).
  - `admin_transfer_roster`: delete the `promoted` variable and both promotion branches. The recipient must have `is_approved` and no open link as assistant. When the outgoing link was `active`, retire its assistant after ending the link. Return the shape above. EXECUTE to `coach_admin` (unchanged).
  - Repeat the `REVOKE ALL ... FROM PUBLIC, anon, authenticated, service_role` and `GRANT EXECUTE` lines for the new and re-created functions.

- [ ] **Step 4:** `supabase db reset`, then run the assertion script. Expected: no error, final `ROLLBACK`. Run `supabase db reset` a second time. Expected: clean.

- [ ] **Step 5:** Update the expectations in `20261208100100_roster_actions.assert.sql` that this migration reverses (direct designation at line 134, promotion at lines 292–322, the three-argument grant check at line 384). Run all three roster assertion scripts. Expected: each passes.

- [ ] **Step 6:** Commit.

```bash
git add supabase/migrations/20261208120000_assistant_only_accounts.sql supabase/migrations/__tests__/
git commit -m "Retire an assistant's account when its link ends; remove promotion and direct designation" -m "SOT: none — SOT lands in Task 8"
```

### Task 3: The shared Auth helper

**Files:**
- Create: `lib/coaches/retire-assistant.ts`
- Test: `lib/coaches/retire-assistant.test.ts`

**Interfaces:**
- Consumes: `getUserById`, `updateUserById` from `@/lib/supabase/auth-admin`; `logger` from `@/lib/logging/safe-logger`; the attribute object proven in Task 1.
- Produces:

```ts
export function retiredEmail(profileId: string): string
export type PreparedRetirement = { assistantId: string; previousEmail: string | null; previousBanUntil: number }
export async function prepareAssistantRetirement(assistantId: string): Promise<PreparedRetirement>
export async function undoAssistantRetirement(prepared: PreparedRetirement): Promise<boolean>
export async function settleAssistantRetirement(
  prepared: PreparedRetirement | null, retiredAssistantId: string | null,
): Promise<boolean>
export async function assistantIsRetired(
  workload: ReturnType<typeof getServiceRoleSupabaseClient>, assistantId: string,
): Promise<boolean | null>
```

Behavior the signatures do not fix:
- `prepareAssistantRetirement` reads the Auth user. If the read fails it throws and nothing has changed. If the Auth email already equals `retiredEmail(id)` it sends no update and returns `previousEmail: null`. Otherwise it sends one `updateUserById(id, { email: retiredEmail(id), ban_duration: '876000h' })` and throws if that fails. `previousBanUntil` is parsed as `coach-access/route.ts` does today.
- `undoAssistantRetirement` restores `previousEmail` and the remaining ban (`'<ms>ms'` or `'none'`) in one call. With `previousEmail: null` it sends nothing. It returns `false` and logs the fixed string `'Could not restore assistant sign-in after removal failed'` when it cannot restore.
- `settleAssistantRetirement` makes Auth agree with what the database committed. Same ID on both sides, or both null: `true`, no call. Prepared but the database retired nobody (or someone else): undo the prepared one. The database retired someone not prepared: `prepareAssistantRetirement` for that ID; on failure log `'Could not retire assistant sign-in after removal committed'` and return `false`.
- `assistantIsRetired` returns whether `profiles.released_email` is set, or `null` when the read fails.

**Risk:** high — Auth account state.

**Prior-art use:** `auth.admin.updateUserById` through `lib/supabase/auth-admin.ts`; the restore arithmetic in `app/api/admin/coach-access/route.ts:119-131`.

**PAT markers:** none — no registry.

**Verification contract:** `pnpm vitest run lib/coaches/retire-assistant.test.ts` passes; no test or log line contains an address or ID.

**Contract preservation:** `lib/supabase/auth-admin.ts` is unchanged.

- [ ] **Task complete:** commit _pending_

- [ ] **Step 1: Write the failing tests** (mock `@/lib/supabase/auth-admin` and the logger as `coach-access/route.test.ts` does; `id` is a fixture UUID):

```ts
it('builds the retired address from the profile ID', () => {
  expect(retiredEmail(id)).toBe(`retired-${id}@cyber-guild.org`);
});
it('sets the retired address and the ban in one Auth update', async () => {
  getUserById.mockResolvedValue({ data: { user: { id, email: 'a@fixture.invalid', banned_until: null } }, error: null });
  expect(await prepareAssistantRetirement(id)).toEqual({ assistantId: id, previousEmail: 'a@fixture.invalid', previousBanUntil: 0 });
  expect(updateUserById).toHaveBeenCalledExactlyOnceWith(id, { email: retiredEmail(id), ban_duration: '876000h' });
});
it('throws and changes nothing when the Auth user cannot be read', async () => {
  getUserById.mockResolvedValue({ data: { user: null }, error: {} });
  await expect(prepareAssistantRetirement(id)).rejects.toThrow();
  expect(updateUserById).not.toHaveBeenCalled();
});
it('sends no update when Auth already holds the retired address', async () => {
  getUserById.mockResolvedValue({ data: { user: { id, email: retiredEmail(id), banned_until: '2126-01-01T00:00:00Z' } }, error: null });
  expect((await prepareAssistantRetirement(id)).previousEmail).toBeNull();
  expect(updateUserById).not.toHaveBeenCalled();
});
it('restores the address and the remaining ban', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(1_000);
  expect(await undoAssistantRetirement({ assistantId: id, previousEmail: 'a@fixture.invalid', previousBanUntil: 3_601_000 })).toBe(true);
  expect(updateUserById).toHaveBeenCalledExactlyOnceWith(id, { email: 'a@fixture.invalid', ban_duration: '3600000ms' });
});
it('logs a fixed string and returns false when the restore fails', async () => {
  updateUserById.mockResolvedValue({ error: { message: 'a@fixture.invalid' } });
  expect(await undoAssistantRetirement({ assistantId: id, previousEmail: 'a@fixture.invalid', previousBanUntil: 0 })).toBe(false);
  expect(warn).toHaveBeenCalledExactlyOnceWith('Could not restore assistant sign-in after removal failed');
});
it('settles with no call when Auth and the database agree', async () => {
  expect(await settleAssistantRetirement({ assistantId: id, previousEmail: 'a@fixture.invalid', previousBanUntil: 0 }, id)).toBe(true);
  expect(await settleAssistantRetirement(null, null)).toBe(true);
  expect(updateUserById).not.toHaveBeenCalled();
});
it('undoes a prepared retirement the database did not commit', async () => {
  await settleAssistantRetirement({ assistantId: id, previousEmail: 'a@fixture.invalid', previousBanUntil: 0 }, null);
  expect(updateUserById).toHaveBeenCalledExactlyOnceWith(id, { email: 'a@fixture.invalid', ban_duration: 'none' });
});
it('retires in Auth an assistant the database retired without preparation', async () => {
  getUserById.mockResolvedValue({ data: { user: { id, email: 'a@fixture.invalid', banned_until: null } }, error: null });
  expect(await settleAssistantRetirement(null, id)).toBe(true);
  expect(updateUserById).toHaveBeenCalledExactlyOnceWith(id, { email: retiredEmail(id), ban_duration: '876000h' });
});
```

- [ ] **Step 2:** `pnpm vitest run lib/coaches/retire-assistant.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3:** Implement the six exports. Start the file with `import 'server-only'`.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit.

```bash
git add lib/coaches/retire-assistant.ts lib/coaches/retire-assistant.test.ts
git commit -m "Add the shared helper that retires and restores an assistant's sign-in" -m "SOT: none — SOT lands in Task 8"
```

### Task 4: Head coach route — invitation only, removal retires

**Files:**
- Modify: `app/api/coaches/assistant/route.ts`
- Test: `app/api/coaches/assistant/route.test.ts`

**Interfaces:**
- Consumes: Task 2 `designate_assistant(p_actor, p_email)` and `end_assistant` result; Task 3 helper.
- Produces: `POST` responds `{ status: 'invited' }` or `{ status: 'invited', notice: 'invitation_email_failed' }` only. `DELETE` responds `{ ended: true }`.

One sequence, used here and in Tasks 5 and 6 ("the retirement sequence"):
1. If the link the route read is `active` with an `assistant_id`, `prepareAssistantRetirement`. A throw returns 500 "Could not update coach sign-in." with nothing changed.
2. Call the function.
3. Success: `settleAssistantRetirement(prepared, result.retired_assistant_id)`. `false` returns 500 "Could not update coach sign-in."
4. Known failure (an error with a PostgREST status other than 0, 502, 503, 504): `undoAssistantRetirement`. If it returns `false`, return 500 "Could not update coach sign-in." Otherwise use the route's existing mapping for that error code.
5. No response (thrown, or status 0, 502, 503, 504): `assistantIsRetired`. `true` reports success. `false` undoes and returns 500. `null` returns 500 and leaves Auth as it is.

**Risk:** high — Auth account state and authorization.

**Prior-art use:** the Task 3 helper; `.rpc()` to invoker functions.

**PAT markers:** none — no registry.

**Verification contract:** `pnpm vitest run app/api/coaches/assistant/route.test.ts` passes; `grep -n "findVerifiedRegisteredCandidate\|Ast. Coach\|p_verified_profile_id\|MondayClient" app/api/coaches/assistant/route.ts` prints nothing.

**Contract preservation:** `GET`; `requireHeadCoach`; the 409 and 403 mappings; the invitation email, its `#email` fragment and the fixed reason-code log line.

- [ ] **Task complete:** commit _pending_

- [ ] **Step 1: Write the failing tests.** Delete the tests for direct designation and the Monday update. Add:
  - `'invites every address and never passes a profile ID'` — `rpc` called with exactly `{ p_actor, p_email }`; `getUserById` not called.
  - `'returns the fixed refusal when the address has a finished account'` — rpc error `23514` → 409 with the "cannot be added" message.
  - `'retires the assistant before ending an active link'` — `updateUserById` called before `rpc`; rpc result `{ link_id, retired_assistant_id: assistantId }` → 200 `{ ended: true }`; exactly one Auth update.
  - `'ends an invitation with no Auth call'` — link `invited` → rpc only, `getUserById` not called.
  - `'restores sign-in when the database refuses'` — rpc error `23514` → second `updateUserById` with the original email and `'none'`; 409 "There is no open assistant link."
  - `'reports success after a lost response when the profile is retired'` — rpc throws; profile read returns `released_email` set → 200; one Auth update.
  - `'restores sign-in after a lost response when the profile is not retired'` — 500; two Auth updates.
  - `'retires in Auth when an invitation was accepted during removal'` — link read `invited`, rpc result `retired_assistant_id: assistantId` → Auth update follows the rpc; 200.
  - `'returns a sign-in error and makes no database call when Auth is unavailable'` — `getUserById` error → 500, `rpc` not called.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Change `POST` (drop the candidate lookup, the third rpc argument and the `active` branch with its Monday call and imports) and `DELETE` (the retirement sequence).
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit.

```bash
git add app/api/coaches/assistant/
git commit -m "Invite every assistant and retire the account when the head coach removes them" -m "SOT: none — SOT lands in Task 8"
```

### Task 5: Admin roster route — no promotion, end and transfer retire

**Files:**
- Modify: `app/api/admin/roster-transfer/route.ts`
- Test: `app/api/admin/roster-transfer/route.test.ts`

**Interfaces:**
- Consumes: Task 2 `admin_transfer_roster` and `end_assistant` results; Task 3 helper; the retirement sequence from Task 4.
- Produces:
  - `GET` → `{ recipients: { id, name }[], competitorsCount, teamsCount, assistant, isAssistant }`. No `isActiveAssistant` on a recipient. A coach with any open link as assistant is never a recipient. `isAssistant` is true when the coach named by `from` is the assistant in an `active` link; the Disable dialog in Task 7 needs it.
  - `POST` → `{ competitorsMoved, teamsMoved }`. No `promoted`, no `mondayPending`. `?retry=monday` is removed: any `retry` query value returns 400 "Invalid retry action."
  - `DELETE` → `{ ended: true }`.

**Risk:** high — moves a roster and changes Auth state.

**Prior-art use:** the Task 3 helper; `.rpc()` to invoker functions.

**PAT markers:** none — no registry.

**Verification contract:** `pnpm vitest run app/api/admin/roster-transfer/route.test.ts` passes; `grep -n "promot\|mondayPending\|MondayClient\|isActiveAssistant\|retryMonday" app/api/admin/roster-transfer/route.ts` prints nothing.

**Contract preservation:** `requireAdmin`; the `TRANSFER` confirmation; the 409 messages; `occupiedCoachIds` paging; `Cache-Control: private, no-store` on `GET`.

- [ ] **Task complete:** commit _pending_

- [ ] **Step 1: Write the failing tests.** Delete the promotion and Monday retry tests. Add:
  - `'never offers an open assistant as a recipient'` — the outgoing coach's active assistant is absent from `recipients`.
  - `'reports whether the selected coach is an active assistant'` — `isAssistant` is `true` with an `active` link as assistant, `false` with an `invited` link or none.
  - `'retires the outgoing assistant before the transfer'` — POST: link read `active` → `updateUserById` before `rpc`; result `retired_assistant_id` matches → 200 `{ competitorsMoved, teamsMoved }`.
  - `'transfers with no Auth call when there is no active assistant'`.
  - `'restores the assistant when the transfer is refused'` — rpc `23514` → undo; 409 with the recipient message.
  - `'reports the transfer after a lost response when the assistant is retired'` and `'restores after a lost response when it is not'`.
  - `'undoes a prepared retirement when the link ended before the transfer'` — rpc result `retired_assistant_id: null` → undo call; 200.
  - `'rejects the removed Monday retry'` — `?retry=monday` → 400.
  - `'retires the assistant when an admin ends an active link'` and `'ends an invitation with no Auth call'` — DELETE; the link select now also reads `assistant_id, status`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Remove `updateMonday`, `retryMonday`, `approvedRecipient`, the `promotion` parameter and their imports; apply the retirement sequence in `POST` and `DELETE`.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit.

```bash
git add app/api/admin/roster-transfer/
git commit -m "Remove assistant promotion; a transfer or admin removal retires the assistant" -m "SOT: none — SOT lands in Task 8"
```

### Task 6: Admin access route — Disable retires, Enable refuses a retired account

**Files:**
- Modify: `app/api/admin/coach-access/route.ts`
- Test: `app/api/admin/coach-access/route.test.ts`

**Interfaces:**
- Consumes: Task 2 `admin_set_coach_access` result; Task 3 helper.
- Produces: `POST` response body unchanged (`{ isApproved, disabled }`). New 409 for `enable` on a retired account with the copy in Global Constraints.

Rules:
- The profile lookup also selects `released_email`. `enable` with it set returns the 409 before any Auth call; an rpc `23514` on `enable` maps to the same 409.
- On `disable`, read the coach's `active` link as head or assistant before the Auth half.
  - Target is the assistant: the Auth half is `prepareAssistantRetirement(coachId)` in place of the plain ban.
  - Target is a head coach with an active assistant: the plain ban for the head coach as today, then `prepareAssistantRetirement(assistantId)`. If the second fails, restore the first and return 500.
  - No active link: as today.
- After the rpc: success → `settleAssistantRetirement`; any existing failure path that restores the coach's ban also undoes the prepared retirement; the existing "profile agrees after a lost response" path keeps both.

**Risk:** high — Auth account state.

**Prior-art use:** the Task 3 helper; the route's existing ban and restore sequence.

**PAT markers:** none — no registry.

**Verification contract:** `pnpm vitest run app/api/admin/coach-access/route.test.ts` passes with every existing test still present and green.

**Contract preservation:** `revoke` and `restore` make no Auth call; the roster preflight and its 409; `PCA01` → "Could not record this change."; the ordinary Disable sends exactly `{ ban_duration: '876000h' }`.

- [ ] **Task complete:** commit _pending_

- [ ] **Step 1: Write the failing tests.** Extend the workload mock with `coach_assistants`. Add:
  - `'refuses to enable a retired account before touching Auth'` — target has `released_email` → 409 with the copy; `getUserById` and `rpc` not called.
  - `'releases the email when the disabled coach is an active assistant'` — `updateUserById` called once with `{ email: retiredEmail(coachId), ban_duration: '876000h' }` before `rpc`; 200.
  - `'retires the assistant when a head coach is disabled'` — Auth calls in order: head `{ ban_duration: '876000h' }`, assistant `{ email, ban_duration }`, then `rpc`; 200.
  - `'restores the head coach when the assistant cannot be retired'` — second Auth call fails → head ban restored; `rpc` not called; 500.
  - `'restores both accounts when the audit fails'` — rpc `PCA01` → four Auth calls; 500 "Could not record this change."
  - `'retires in Auth an assistant the database retired without preparation'` — no link at read, rpc result names one → Auth update after the rpc.
  - `'keeps an ordinary Disable unchanged'` — no link → the existing single ban call.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement the rules.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit.

```bash
git add app/api/admin/coach-access/
git commit -m "Disable retires an assistant's account; a retired account cannot be enabled" -m "SOT: none — SOT lands in Task 8"
```

### Task 7: Settings card and Assist Coach

**Files:**
- Modify: `components/dashboard/assistant-coach-card.tsx`, `components/dashboard/coach-assist-tool.tsx`
- Test: `components/dashboard/assistant-coach-card.test.tsx`, `components/dashboard/coach-assist-tool.test.tsx`

**Interfaces:**
- Consumes: the response shapes from Tasks 4–6; `profiles.released_email` in the Assist Coach coach list query.
- Produces: no exported API change.

**Risk:** normal — presentation of server-enforced rules.

**Prior-art use:** N/A — no capability decision in this task.

**PAT markers:** none — no registry.

**Verification contract:** `pnpm vitest run components/dashboard/assistant-coach-card.test.tsx components/dashboard/coach-assist-tool.test.tsx` passes; `grep -n "promot\|mondayPending\|monday_update_failed\|active assistant" components/dashboard/assistant-coach-card.tsx components/dashboard/coach-assist-tool.tsx` prints nothing.

**Contract preservation:** the read-only "assistant of" card from #224; the `TRANSFER` confirmation; Revoke, Restore and Disable buttons.

- [ ] **Task complete:** commit _pending_

- [ ] **Step 1: Write the failing tests.**
  - Card: `'warns that removing an active assistant disables their account'` — dialog text is "Remove Ada Fixture? Their account will be disabled and they will lose access."; `'keeps the existing sentence for an invitation'`; `'shows no Monday notice'`.
  - Assist Coach: `'lists a retired assistant under the original email with the Retired assistant label'` — a row with `released_email` shows that address and "Retired assistant", never the `retired-…` address; `'disables Enable for a retired assistant'`; `'offers no assistant as a transfer recipient and no Retry button'`; `'uses the account-disabled sentence when ending an active assistant'`; `'names the assistant who will be disabled in the transfer dialog'` — with an active assistant "Ada Fixture" the description contains "Their assistant coach, Ada Fixture, will be disabled and lose access. Type TRANSFER to confirm.", and with an invitation or no assistant it does not contain "assistant coach"; `'names the assistant in the Disable dialog for a head coach'`; `'says an assistant account cannot be enabled again in the Disable dialog'`; `'keeps Disable unavailable until the roster summary has loaded'`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. In the tool: select `released_email`; show `released_email ?? email`; status label order is Retired assistant, Disabled, Approved, Approval required; `onTransferred(toCoachId)` loses its `promoted` argument; delete the retry state and button. `RosterControls` gains `onSummary(summary: { assistantName: string | null; isAssistant: boolean } | null)`, called with `null` while loading and with the loaded values after (`assistantName` only for an `active` assistant); the parent keeps it in state, builds the Disable description from it, and keeps the Disable button disabled while it is `null`. In the card: delete the `monday_update_failed` notice.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit.

```bash
git add components/dashboard/
git commit -m "Show retirement in the assistant card and Assist Coach; remove promotion controls" -m "SOT: none — SOT lands in Task 8"
```

### Task 8: Source of truth, generated documents and the full check

**Files:**
- Modify: `docs/source-of-truth/architecture/authentication-standards.md`, `docs/source-of-truth/integrations/monday-integration.md`, `docs/source-of-truth/architecture/README.md`, `docs/source-of-truth/integrations/README.md`, `CLAUDE.md`, `docs/superpowers/specs/2026-12-07-coach-replacement-and-assistant-coach-design.md`
- Regenerate: `docs/source-of-truth/architecture/api-route-inventory.md`, `deploy/db-roles/*`

**Interfaces:**
- Consumes: the shipped behavior of Tasks 2–7.
- Produces: documents that match it.

**Risk:** normal.

**Prior-art use:** N/A — no capability decision in this task.

**PAT markers:** none — no registry.

**Verification contract:** `pnpm lint`, `pnpm test:unit`, `pnpm db:roles:check` and `pnpm lint:patterns --check` exit 0; `vercel build` succeeds; `grep -rn "promot\|direct designation\|designated directly" docs/source-of-truth` shows only the `Completed`-by-operator sentence and dated history.

**Contract preservation:** every SOT statement this change does not touch.

- [ ] **Task complete:** commit _pending_

- [ ] **Step 1:** Rewrite "Assistant coach and roster transfer" in `authentication-standards.md`: invitation only; the three reversed statements removed; retirement (both halves, the retired address, `released_email`, no Enable); registering again with the same address; transfer always to an approved coach. Link the migration, the helper and the three routes. Bump `Last verified`.
- [ ] **Step 2:** In `monday-integration.md`: delete the direct-designation paragraph and the promotion paragraph; `status5` loses "or `Completed` after promotion"; the webhook sentence names only a board operator; add that a retired account's item ID is cleared so a new registration with the same email reuses the item by email. Bump `Last verified`.
- [ ] **Step 3:** `pnpm lint:patterns --write` and `pnpm db:roles:render`. Update both bucket README status rows and the CLAUDE.md pointer line ("One assistant coach per head coach… (2026-12-07, PR #219)" gains the invitation-only and retirement rule).
- [ ] **Step 4:** Add under D6 and D13 in the #219 spec: "Superseded 2026-12-08 by E3 in `2026-12-07-assistant-only-accounts-design.md`."
- [ ] **Step 5:** Run the verification contract. Expected: all green. Paste the assertion script output into the PR description.
- [ ] **Step 6:** Commit.

```bash
git add docs/ deploy/db-roles CLAUDE.md
git commit -m "Document assistant-only accounts in the source of truth"
```

---

## After merge (controller and Scott; not an implementer task)

Merging applies the migration to production. Scott's go-ahead is required first.

1. With `scott+p2p4` (head coach) and `scott+ast2` (assistant): remove the assistant; sign-in as `scott+ast2` fails with the generic error; the catalog shows the profile retired and one `coach_assistant_ended` row with `assistant_disabled`.
2. Invite the same address again, register through the short form, confirm the "assistant of" card.
3. Remove again, register the same address as a full coach, approve it, and confirm the Monday item was reused.
4. In Assist Coach, the retired rows show "Retired assistant" with Enable unavailable.
5. List the two older enabled accounts with ended links for Scott; he disables them in Assist Coach (ordinary Disable, email kept).
6. Remove the branch and worktree.

## Not in this plan

- Game Platform records of a retired account; merging old and new records (spec §6, out of scope).
