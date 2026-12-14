# SkillBit Partner API Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use lts-superpowers:subagent-driven-development (recommended) or lts-superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Coach Dashboard links students to their SkillBit accounts and reads their scores on its own, reads Flash CTF from the old API with its own key, and shows each student their own totals.

**Architecture:** One job, `game_platform_sync`, links students from SkillBit's member list, then reads Labs activity and Flash CTF for a batch of linked students. Two small clients each hold one fixed address and one key. A second job, `game_platform_totals_sweep`, turns stored solves into totals with one database function. Everything that pushed coaches, students or teams to the old API is removed first.

**Tech Stack:** Next.js 15.5 App Router, TypeScript, Supabase Postgres and Vault through the scoped `coach_app` role, Zod, platform `fetch`, Vitest, psql assertion scripts.

**Spec:** `docs/superpowers/specs/2026-12-14-skillbit-partner-api-design.md` (approved by Scott 2026-12-14). Executors read both.

## Points that go past the approved spec

Scott's approval of this plan covers these four. Task 10 writes them into the spec.

1. **A `403 OUT_OF_SCOPE` on one student's activity marks that student, not the run.** Spec §8 fails the run on any `403`. If one linked student left the organization, every later run would stop at the same student. That answer now gets `skillbit_user_missing`, like a `404`. A `401`, or a `403` with any other code, still fails the run.
2. **Coaches see a sentence, not a code.** The Game Platform page prints the stored error. The stored value stays a fixed code; the page translates it. Codes a coach can do nothing about (`flash_ctf_failed`, `skillbit_unavailable`, `sync_write_failed`) go to the admin roster only.
3. **Three more fixed codes,** for failures the spec describes without naming: `skillbit_member_list`, `skillbit_unavailable`, `sync_write_failed`.
4. **`dryRun: true` is honored by both jobs.** Today the code ignores it and writes. No screen sends it.

## Global Constraints

- Branch `feat/skillbit-partner-api`, cut from `docs/skillbit-api-spec` so the spec and this plan travel with the code. Never push to `main`.
- Two migrations: `20261215010000_skillbit_partner_api.sql` and `20261215010100_flash_ctf_vault_reader.sql`. Production's latest version is `20261212010000` (checked 2026-12-14). Never apply them by hand; **merging applies them to production**.
- Until release step 3, nobody runs a game platform sync or a team Sync in production: the old code would send the SkillBit key to the old host.
- API addresses are constants in code: `https://app.skillbit.com/api/external/v1` (header `X-API-Key`) and `https://api.metactf.com/integrations/syned/v1` (header `Authorization: Bearer`). No environment variable may change them. `GAME_PLATFORM_API_BASE_URL` and `META_CTF_BASE_URL` leave the code and `.env.example`.
- Vault names: `GAME_PLATFORM_API_TOKEN` (operation `gamePlatformApi`) and `GAME_PLATFORM_CTF_API_TOKEN` (operation `gamePlatformCtfApi`), both read by `coach_app` only.
- `GAME_PLATFORM_INTEGRATION_ENABLED` stays the off switch: when it is not `true`, no API call and no student write.
- Fixed numbers: 3 attempts, 300 ms base delay, 2,000 ms maximum delay, 10 s request timeout, `Retry-After` honored up to 10 s, page `limit=1000`, batch 50 by default and 200 at most, 24-hour overlap, 120 s run limit, 3 Flash CTF failures in a row.
- Error fields, job output and logs hold fixed codes, counts and internal IDs only: no email, handle, name, request URL or API text.
- No student name, school name or real email goes to either API. The only student value sent is the SkillBit number (SkillBit) and the handle email (Flash CTF).
- Nothing new reaches `anon`, `authenticated` or `PUBLIC`.
- Columns `metactf_user_id` and `metactf_username` keep their names. Team link columns, coach mapping rows and the assistant's linked-team delete guard stay.
- **No Supabase CLI, no local Supabase stack, no hosted branch.** Replay with `pnpm db:roles:anon:replay`.
- Tests use synthetic values only (`cg-ab2cd3`, `fixture` UUIDs, `example.invalid`). No test calls a live API.
- The worktree gets its own `pnpm install` (never a symlinked `node_modules`) and a copy of the main checkout's untracked `vitest.config.ts`. New `.tsx` tests need `import React`.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Commits before Task 10 carry `SOT: none — SOT lands in Task 10`. Never stage `docs/superpowers/codex/codex-status.md`, any `.env` file or the SkillBit partner PDF.

## Review Focus

1. **A linked student leaves the SkillBit organization.** The rest of the roster keeps syncing. Test in Task 6 (`403 OUT_OF_SCOPE`).
2. **A manual sync whose student count is an exact multiple of the batch size.** It ends; it does not start again from the first student. Test in Task 6.
3. **A `timestamp` without a time zone.** It is read as UTC, not as the server's zone, or the hours report shifts. Test in Task 4.
4. **The activity list changes while its pages are read, so one solve arrives twice.** The write still succeeds. Test in Task 6.
5. **One student's link write fails.** The other students still link, and the run reports one failure. Test in Task 5.

## Source-of-Truth Contract

- Canonical documents consulted: the thirteen listed in the spec's Source-of-Truth Impact section.
- Binding invariants: activity is visible only through the verified mapping (`verifiedSyncedUserId`); roster data stays with its head coach; a handle never changes; `anon` gets no internal data; secrets live in the Vault and are read by scoped roles; no personal data in logs or errors; migrations reach production only by merge. Changed by this work: D20 gains the student's own totals; linking moves into the sync; team push ends.
- Required final updates (Task 10): every document in the spec's list.

## Prior-Art Contract

- Capabilities audited: authenticated HTTP, response validation, retry and rate limits, paging, secret storage, background work, aggregation, idempotent writes, scoped reads.
- Selected primitives: SkillBit `GET /orgs`, `GET /orgs/{org_id}/members`, `GET /users/{user_id}?view=activity` with `page`, `limit` and `Retry-After`; MetaCTF `GET /scores/get_flash_ctf_progress`; `fetch` with `AbortSignal.timeout`; Zod object schemas; Supabase `upsert` with `onConflict`; a `SECURITY INVOKER` function; column grants with policies; `readCredential`; `job_queue` with `settleSyncRunOnFailure`.
- Repository precedents: `lib/integrations/game-platform/client.ts`, `20261206180000_monday_webhook_vault_reader.sql`, `20261212010000_dashboard_announcement_views.sql`, `20261208230000_settle_abandoned_game_platform_sync_runs.sql` with its replay fixture, `get_dashboard_category_totals`.
- Approved custom mechanisms: the retry and `Retry-After` loop in `http.ts`.
- Prohibited reinventions: no second HTTP helper, no second retry loop, no totals added up in JavaScript, no new queue or scheduler, no direct Vault query, no new per-route definer function.

## Risk Contract

- High-risk surfaces: a production schema and data migration; a Vault allowlist entry; a new student read path; two external APIs with separate keys; removal of code paths called by team and roster routes.
- Required evidence: `pnpm db:roles:anon:replay` passing with both migrations; assertion output in the PR; client tests proving each key reaches only its host; the production check in "After merge".

## Standards Manifest

- Registry: none — the repository has no `pat-registry.json`.
- Applicable standards: none — without a registry, no PAT ID applies.
- Un-minted standards: four rules this plan implements, quoted. They are not minted here, because the repository has not opted in to a registry.
  - "Keep credential values, signed tokens, and raw SDK errors out of logs and responses." · `architecture/authentication-standards.md`, line 214
  - "The database role `anon` has no application relation or sequence privileges in `public`." · `architecture/authentication-standards.md`, line 87
  - "Never change production by hand" · `operations/db-migration-runbook.md#4`
  - "Never state that a check passed on a path this section forbids or that was not run." · `operations/db-migration-runbook.md`, line 48

## File Map

| File | After this work |
|---|---|
| `lib/integrations/game-platform/http.ts` (new) | One GET helper and `GamePlatformError` |
| `lib/integrations/game-platform/skillbit-client.ts` (new) | SkillBit calls and shapes |
| `lib/integrations/game-platform/flash-ctf-client.ts` (new) | Flash CTF call and shape |
| `lib/integrations/game-platform/sync-codes.ts` (new) | The fixed codes and the sentences coaches see. Safe to import in the browser |
| `lib/integrations/game-platform/linking.ts` (new) | Spec §4 |
| `lib/integrations/game-platform/service.ts` | Batch, per-student sync, totals |
| `lib/integrations/game-platform/client.ts`, `auto-onboard.ts` | Deleted |
| `lib/students/scores.ts` (new) | Reads one student's totals |

---

### Task 1: A leftover job cannot stop the queue

**Files:**
- Modify: `lib/jobs/runner.ts` (`processJob`), `lib/jobs/queue.ts` (`JobRow`, `toJobRecord`), `lib/jobs/types.ts` (`JobRecord`)
- Test: `lib/jobs/runner.test.ts`, `lib/jobs/queue.test.ts` (new)

**Interfaces:**
- Produces: `JobRecord.isRecurring: boolean`, from `job_queue.is_recurring`.

**Risk:** normal. The change moves one line and adds one field.

**Prior-art use:** the existing `markJobFailed` path.

**PAT markers:** none — no registry.

**Verification contract:** `pnpm vitest run lib/jobs` passes.

**Contract preservation:** pause behavior, the `CredentialUnavailableError` 60-second retry, Sentry reports for failed jobs.

- [x] **Task complete:** commit `a711633`

- [ ] **Step 1: Write the failing tests.** In `runner.test.ts` make the `getJobHandler` mock a `vi.fn` in `mocks` and add:

```ts
it('marks a job of an unknown type failed and still runs the next job', async () => {
  mocks.claimJobs.mockResolvedValue([
    { id: 'old', taskType: 'game_platform_onboard_coaches', attempts: 1, maxAttempts: 5, isRecurring: false },
    { id: 'next', taskType: 'coach_alert_digest', attempts: 1, maxAttempts: 5, isRecurring: true },
  ]);
  mocks.getJobHandler.mockImplementation((type: string) => {
    if (type === 'game_platform_onboard_coaches') throw new Error('No job handler registered');
    return mocks.handler;
  });
  await runJobs();
  expect(mocks.markJobFailed).toHaveBeenCalledWith(expect.objectContaining({ jobId: 'old', retryInMs: undefined }));
  expect(mocks.handler).toHaveBeenCalledOnce();
});
```

  In `queue.test.ts`: `'carries is_recurring into the job record'` — `claimJobs({ client })` with an rpc returning a row with `is_recurring: true` gives `isRecurring === true`; a row without the field gives `false`.
- [ ] **Step 2:** `pnpm vitest run lib/jobs`. Expected: FAIL (the first throws out of `runJobs`; `isRecurring` is undefined).
- [ ] **Step 3:** Move the `getJobHandler` call to the first line inside the `try`. Add the field.
- [ ] **Step 4:** Run again. Expected: PASS.
- [ ] **Step 5:** Commit `Mark jobs of unknown types failed without stopping the batch`.

### Task 2: Remove everything that pushes to the old API

**Files:**
- Delete: `app/api/game-platform/teams/[id]/sync/`, `app/api/game-platform/competitors/[id]/` (routes and tests); `lib/integrations/game-platform/{auto-onboard.ts,competitor-onboarding.test.ts,team-sync.test.ts}`; `lib/jobs/handlers/gamePlatform{OnboardCoaches,OnboardCompetitors,ProfileRefresh,FlashCtfSync}.ts` and their tests; `scripts/game-platform-smoke.js`
- Modify: `lib/integrations/game-platform/{service,repository}.ts`, `lib/jobs/{types.ts,handlers/index.ts,handlers/gamePlatformSync.ts}`, `lib/coaches/disabled.ts` (drop `COACH_DISABLED_SKIP`) and its test
- Modify: `app/api/teams/create/route.ts`, `app/api/teams/[id]/route.ts`, `app/api/teams/[id]/update/route.ts`, `app/api/teams/[id]/members/add/route.ts`, `app/api/teams/[id]/members/[competitor_id]/route.ts`, `app/api/competitors/bulk-import/route.ts`, `app/api/competitors/[id]/update/route.ts`
- Modify: `components/dashboard/admin/{create-job-dialog,job-queue-table}.tsx`
- Test: the co-located tests of those routes, `app/api/teams/[id]/members/onboarding.test.ts` (rename to `membership.test.ts`), `app/api/acting-roster.routes.test.ts`, `components/dashboard/admin/create-job-dialog.test.tsx` (new)

**Interfaces:**
- Produces: `JobTaskType` without the four retired types. `GamePlatformSyncPayload = { dryRun?: boolean; coachId?: string | null; forceFullSync?: boolean; batchSize?: number; cursor?: { createdAt: string; id: string } | null }`. Team responses lose `gamePlatformSync` and `competitorOnboarding`; no component reads either.
- `service.ts` keeps only `syncCompetitorGameStats`, `refreshCompetitorTotals`, `sweepPendingTotalsRefresh`, `syncAllCompetitorGameStats` and their helpers. `repository.ts` loses the three team helpers.

**Risk:** high — the team and roster routes are in daily use and are shared with assistant coaches.

**Prior-art use:** N/A — removal only.

**PAT markers:** none — no registry.

**Verification contract:** `pnpm vitest run app/api lib/jobs lib/coaches components/dashboard` passes. This prints nothing:

```bash
grep -rnE "syncTeamWithGamePlatform|deleteTeamFromGamePlatform|syncAllTeamsWithGamePlatform|refreshGamePlatformProfiles|onboardCo(ach|mpetitor)|game_platform_(onboard_co|profile_refresh|flash_ctf_sync)|COACH_DISABLED_SKIP|syncTeams|forceFlashCtfSync" app components lib --include='*.ts' --include='*.tsx' --exclude='*.test.*'
```

**Contract preservation:** the database writes, audit rows, status codes and messages of every team and roster route; the assistant's 403 on deleting a linked team (`app/api/teams/[id]/route.ts` 49–66); the `game_platform_onboarding_email` column, which certificates and announcements use.

- [x] **Task complete:** commit `5eaf0b0`

- [ ] **Step 1: Change the tests first.**
  - Each team route test: for a head coach and an admin, assert the local write and the audit row, and that the body has no `gamePlatformSync` or `competitorOnboarding` key. Remove the service mocks.
  - `teams/[id]/route.test.ts`: keep the assistant guard cases; a head coach deletes a linked team with one local delete.
  - Member add and remove, bulk import and competitor update: `enqueueJob` is not called when the student has no `game_platform_id`.
  - `acting-roster.routes.test.ts`: drop the two imports and their cases.
  - `create-job-dialog.test.tsx`: the type list holds `game_platform_sync` and `game_platform_totals_sweep` and none of the four retired types; submitting the default form posts `payload` equal to `{ dryRun: false, coachId: null, forceFullSync: false, batchSize: 50 }`.
- [ ] **Step 2:** Run the verification tests. Expected: FAIL.
- [ ] **Step 3:** Remove the code. In the dialog, the sync type keeps a coach filter, a batch size and one "Re-read all solves" switch (`forceFullSync`); sync mode, team mode, the force-scope list and the competitor ID fields go. In `job-queue-table.tsx`, remove the retired labels and the `CTF` and mode parts of the payload summary.
- [ ] **Step 4:** Run the tests and the grep. Expected: PASS, and no output. `syncAllCompetitorGameStats` still uses the old client here; Task 6 replaces it.
- [ ] **Step 5:** Commit `Stop sending coaches, students and teams to the old game platform API`.

### Task 3: Database migration and Vault reader

**Files:**
- Create: `supabase/migrations/20261215010000_skillbit_partner_api.sql`, `supabase/migrations/20261215010100_flash_ctf_vault_reader.sql`, `supabase/migrations/__tests__/20261215010000_skillbit_partner_api_rows.assert.sql` (assertions 1 and 2), `supabase/migrations/__tests__/20261215010000_skillbit_partner_api.assert.sql` (3 to 9), `supabase/migrations/__tests__/fixtures/20261215010000_rows_before.sql`
- Modify: `scripts/db-roles/render-vault.ts`, `scripts/db-roles/render-vault.test.ts`, `deploy/db-roles/vault-readers.json`, `scripts/db-roles/test-anon-lockout-replay.sh`, `supabase/migrations/__tests__/20261201203000_scope_game_platform_activity_tables.assert.sql:115`

**Interfaces:**
- Produces:
  - `game_platform_challenge_solves.event_key text NOT NULL DEFAULT ''`, unique on `(synced_user_id, source, event_key, challenge_solve_id)`, constraint `game_platform_challenge_solves_user_source_event_solve_key`.
  - `public.get_game_platform_totals(p_synced_user_ids text[]) RETURNS TABLE (synced_user_id text, challenges_completed integer, total_score integer, monthly_ctf_challenges integer, last_activity timestamptz)`. One row per distinct input ID, zeros when nothing is stored.
  - `coach_student` SELECT on `game_platform_stats (competitor_id, challenges_completed, total_score, last_activity)`.
  - Credential operation `gamePlatformCtfApi`.

**Risk:** high — production schema, stored rows, grants and a secret's allowlist.

**Prior-art use:** the Monday Vault reader migration; the announcement grants and policy; the settle migration's fixture pattern.

**PAT markers:** none — no registry.

**Verification contract:** `pnpm db:roles:anon:replay`, `pnpm db:roles:check` and `pnpm exec vitest run scripts/db-roles` exit 0. Keep the assertion output for the PR.

**Contract preservation:** every other grant on the five activity tables; `historicalVaultManifest`; the SAML and Monday reader checks; the paused state of `game_platform_sync` and `game_platform_totals_sweep`.

- [x] **Task complete:** commit `7ac458d`

- [ ] **Step 1: Write the fixture and the assertions.** Assertions 1 and 2 need stored rows, so the replay runs fixture, migration and row assertions in one rolled-back transaction before the normal apply, as it does for `20261208230000`. This migration keeps its own `BEGIN;` and `COMMIT;`, so that block pipes it through `grep -vE '^(BEGIN|COMMIT);$'`. Assertions 3 to 9 run after the normal apply, in the `case` block, like `20261212010000`. Each row raises its message on failure:

| # | Arrange and act | Must hold, else raise |
|---|---|---|
| 1 | Fixture: a student mapping with `metactf_user_id` 9001, a username, status `error`; its sync state with a timestamp; a coach mapping | The student's number, username and `sync_error` are null and status is `pending`; `last_odl_synced_at` is null; the coach row is unchanged — 'Old student numbers were not cleared' |
| 2 | Fixture: one `job_queue` row of each of the six game platform types, the two kept types with `expires_at` set | The four retired types are gone; the other two are unchanged — 'Job rows were not settled' |
| 3 | As `coach_app`: insert solve 101 as `odl`/`''`, `flash_ctf`/`'e1'` and `flash_ctf`/`'e2'` for one student | Three rows — 'Solves from different sources collided' |
| 4 | Repeat the `odl` row with `ON CONFLICT (synced_user_id, source, event_key, challenge_solve_id) DO UPDATE` | Still three rows — 'A repeated solve was duplicated' |
| 5 | 1,001 Labs solves of 2 points for a second student, one Flash CTF event with `challenges_solved` 3 | `1001`, `2002`, `3`, and the later of the newest solve and event start — 'Totals are wrong' |
| 6 | An ID with no rows | Zeros and a null date — 'A student without solves has no totals row' |
| 7 | `has_function_privilege` | Execute true for `coach_app` and `coach_admin` (both run jobs); false for `anon`, `authenticated`, `service_role`, `coach_student`, `coach_ingress`, `coach_auth` — 'Unexpected totals grant' |
| 8 | `coach_student` on `game_platform_stats` | The four columns are readable; `id`, `monthly_ctf_challenges`, `synced_at` are not; no write of any kind; a select returns the fixture row — 'Unexpected student score grant' |
| 9 | `anon` | No privilege on any column of either table — 'anon gained access' |

- [ ] **Step 2:** `pnpm db:roles:anon:replay`. Expected: FAIL at assertion 1.
- [ ] **Step 3: Write the migration** inside `BEGIN;` … `COMMIT;`, with `SET LOCAL lock_timeout = '5s'` first. `ADD COLUMN IF NOT EXISTS`, `DROP CONSTRAINT IF EXISTS game_platform_challenge_solves_synced_user_solve_key`, then the new constraint. The function is `LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''` and starts from `unnest(p_synced_user_ids)` with one lateral aggregate per table, so the two tables never multiply each other. Revoke from `PUBLIC, anon, authenticated, service_role`; grant to `coach_app`. Policy `central_student_select_game_platform_stats` FOR SELECT TO `coach_student` USING (true), as the other student policies. The row is bound to the session in the app, as `authentication-standards.md` describes for the student lookup.
- [ ] **Step 4:** Change the old assertion file's conflict target to the new key. The replay does not run that file; say so in the PR. Run the replay. Expected: PASS.
- [ ] **Step 5: Change the generator's tests.** 30 pairs; `GAME_PLATFORM_CTF_API_TOKEN` belongs to `coach_app` only; adding `coach_student` to `gamePlatformCtfApi` throws. The refusal message becomes "…plus the approved SAML, Monday and Flash CTF readers". Run `pnpm exec vitest run scripts/db-roles`. Expected: FAIL.
- [ ] **Step 6:** Add `gamePlatformCtfApi` to the manifest, set `migrationVersion` to `20261215010100`, and let one function render both the Monday and the Flash CTF file. The Monday file must stay byte-identical. Generate the second migration with `pnpm tsx scripts/db-roles/render-vault.ts`.
- [ ] **Step 7:** Run the verification contract. Expected: PASS.
- [ ] **Step 8:** Commit `Add solve keys, totals, student score access and the Flash CTF Vault reader`.

### Task 4: The two API clients

**Files:**
- Create: `lib/integrations/game-platform/{http,skillbit-client,flash-ctf-client}.ts`
- Test: `lib/integrations/game-platform/{http,skillbit-client,flash-ctf-client}.test.ts`

**Interfaces:**
- Produces:

```ts
// http.ts
export type GamePlatformErrorKind =
  | 'unauthorized' | 'forbidden' | 'not_found' | 'rate_limited' | 'unavailable' | 'invalid_response' | 'rejected';
export class GamePlatformError extends Error {
  constructor(readonly kind: GamePlatformErrorKind, readonly status: number | null, readonly code: string | null);
}
export interface HttpDeps { fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void> }
export function getJson<T>(
  request: { url: URL; headers: Record<string, string>; schema: ZodType<T, ZodTypeDef, unknown> }, deps?: HttpDeps,
): Promise<T>;

// skillbit-client.ts
export interface SkillbitMember { userId: number; username: string | null; email: string | null }
export interface SkillbitSolve {
  id: number; points: number | null; timestamp: string; category: string | null;
  challengeId: number | null; challengeName: string | null; raw: Record<string, unknown>;
}
export interface SkillbitActivity { solves: SkillbitSolve[]; latestActivityAt: string | null; unreadable: number }
export interface SkillbitClient {
  listOrgs(): Promise<Array<{ id: number }>>;
  listActiveMembers(orgId: number): Promise<SkillbitMember[]>;
  listActivity(userId: number): Promise<SkillbitActivity>;
}
export function createSkillbitClient(apiKey: string, deps?: HttpDeps): SkillbitClient;

// flash-ctf-client.ts
export interface FlashCtfClient { getProgressByEmail(email: string): Promise<FlashCtfProgress | null> } // null on 404
export function createFlashCtfClient(token: string, deps?: HttpDeps): FlashCtfClient;
```

- `FlashCtfProgress` is the inferred type of the current `FlashCtfProgressResponseSchema`, moved here with `syned_user_id` optional and nullable.

**Risk:** high — two credentials and an address that carries a student identifier.

**Prior-art use:** the retry loop of `client.ts`; the SkillBit paging contract; `AbortSignal.timeout`.

**PAT markers:** none — no registry.

**Verification contract:** `pnpm vitest run lib/integrations/game-platform/http.test.ts lib/integrations/game-platform/skillbit-client.test.ts lib/integrations/game-platform/flash-ctf-client.test.ts` passes.

**Contract preservation:** `client.ts` stays until Task 6.

- [x] **Task complete:** commit `e2375b7`

- [ ] **Step 1: Write the failing tests** with an injected `fetchImpl` and `sleep`.

| File | Test | Assertions |
|---|---|---|
| http | refuses redirects and caching | init has `method: 'GET'`, `redirect: 'error'`, `cache: 'no-store'` and a signal |
| http | retries `500` and network errors | 3 calls, sleeps `[300, 600]`, then kind `unavailable` |
| http | does not retry `401`, `403`, `404`, `422` | 1 call; kinds `unauthorized`, `forbidden`, `not_found`, `rejected` |
| http | reads the error code from `detail.error` | `OUT_OF_SCOPE` → `code`; a value that does not match `/^[A-Z][A-Z0-9_]{0,39}$/` → `null` |
| http | waits for `Retry-After: 7` | sleeps 7,000 ms, then succeeds |
| http | reads `Retry-After` as an HTTP date | sleeps the difference from now |
| http | `Retry-After: 11` | no sleep, 1 call, kind `rate_limited` |
| http | a body that is not JSON or not the schema | 1 call, kind `invalid_response` |
| http | no request detail in the error | for each failure, `JSON.stringify(error) + error.message + String(error.cause)` contains neither `cg-ab2cd3` nor `?` nor the fetch error's text |
| skillbit | fixed host and header | every URL starts with `https://app.skillbit.com/api/external/v1/`, also with `GAME_PLATFORM_API_BASE_URL` set; `X-API-Key` is sent, `Authorization` is not |
| skillbit | reads all pages | `pages: 3` → three calls with `limit=1000`, items joined; `pages: 0` → one call, empty list |
| skillbit | members | asks `status=active`; returns only `userId`, `username`, `email`; extra fields such as `first_name` are dropped |
| skillbit | activity | keeps `solve`, drops `submission`; `latestActivityAt` is the newest of both types; a solve without a numeric `id` or a valid time adds 1 to `unreadable`; null challenge fields stay null |
| skillbit | time zones | `2026-12-01T10:00:00` and `2026-12-01T10:00:00Z` both give `2026-12-01T10:00:00.000Z`; `2026-12-01T10:00:00-08:00` gives `2026-12-01T18:00:00.000Z` |
| flash | fixed host and header | URL is `https://api.metactf.com/integrations/syned/v1/scores/get_flash_ctf_progress?email=cg-ab2cd3%40cyber-guild.org`; `Authorization: Bearer` is sent, `X-API-Key` is not |
| flash | `404` → `null`; a body without `syned_user_id` parses | |

- [ ] **Step 2:** Run. Expected: FAIL, modules not found.
- [ ] **Step 3:** Implement. Both clients start with `import 'server-only'`. Validate page envelopes strictly and activity rows one by one, so one bad row cannot fail a page. `challenge_id`, `challenge_name` and `category` fall back to null when their type is unexpected (Zod `.catch(null)`), because SkillBit has not sent a filled value yet.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `Add the SkillBit and Flash CTF clients`.

### Task 5: Link students from the member list

**Files:**
- Create: `lib/integrations/game-platform/linking.ts`, `lib/integrations/game-platform/sync-codes.ts`
- Test: `lib/integrations/game-platform/linking.test.ts`

**Interfaces:**
- Consumes: Task 4 `SkillbitClient`, `GamePlatformError`; `gameHandleEmail`; `calculateCompetitorStatus`; `verifiedSyncedUserId`, `upsertGamePlatformProfile`.
- Produces:

```ts
// sync-codes.ts
export type SyncCode = 'skillbit_org_scope' | 'skillbit_member_list' | 'skillbit_identity_mismatch'
  | 'skillbit_user_missing' | 'skillbit_unavailable' | 'flash_ctf_failed' | 'flash_ctf_credential' | 'sync_write_failed';
export function describeSyncError(stored: string | null): string | null;

// linking.ts
export interface LinkSummary { linked: number; mismatched: number; duplicateAddresses: number; failed: number }
export function linkStudents(options: { supabase: AnySupabaseClient; client: SkillbitClient }):
  Promise<{ summary: LinkSummary; code: 'skillbit_org_scope' | 'skillbit_member_list' | null }>;
export function setStudentSyncError(supabase: AnySupabaseClient, competitorId: string, code: SyncCode | null): Promise<void>;
```

- `setStudentSyncError` replaces `updateCompetitorSyncError`: it writes `competitors.game_platform_sync_error` and the mapping's `sync_error`.
- `describeSyncError` sentences, verbatim:
  - `skillbit_identity_mismatch`: "This student's SkillBit account has changed. Contact the program team."
  - `skillbit_user_missing`: "SkillBit can't find this student's account. Contact the program team."
  - any other stored value: "The last score update failed. It will try again." Null stays null.

**Risk:** high — it decides which person's scores a student is given.

**Prior-art use:** `GET /orgs`, `GET /orgs/{org_id}/members`; the verified mapping rule.

**PAT markers:** none — no registry.

**Verification contract:** `pnpm vitest run lib/integrations/game-platform/linking.test.ts` passes.

**Contract preservation:** `verifiedSyncedUserId` unchanged; no link is ever removed; coach mapping rows untouched; `game_handle` never written.

- [x] **Task complete:** commit `2c8d153`

- [ ] **Step 1: Write the failing tests** against an in-memory Supabase double that records the order of writes.
  - `'links an exact address match'` — handle `cg-ab2cd3`, member `cg-ab2cd3@cyber-guild.org`, number 501: writes in order `game_platform_profiles` (`synced_user_id` = student ID, role `user`, 501, username, `approved`), `game_platform_stats` (zeros), `competitors` (`game_platform_id` = student ID, `status` from `calculateCompetitorStatus`).
  - `'matches without regard to letter case'`; `'ignores an address with extra characters, another domain or a matching username only'`.
  - `'ignores members who are not students'` — no write, and the address is in no log call and not in the result.
  - `'uses neither of two members with one address'` — `duplicateAddresses: 1`, no write.
  - `'records a changed number and keeps the link'` — student verified with 501, member says 777: the mapping keeps 501, both error fields hold `skillbit_identity_mismatch`, Sentry gets one message per run, with the count only: no ID, address or handle. A second run with the code already stored sends no Sentry message.
  - `'clears a mismatch when the numbers agree again'`.
  - `'finishes a link that stopped half-way'` — mapping present, competitor row not: only the missing rows are written.
  - `'changes nothing on a second run'` — zero writes.
  - `'links the others when one write fails'` — three students, the second upsert rejects: `linked: 2, failed: 1`.
  - `'stops on zero and on two organizations'` — `skillbit_org_scope`, members not read.
  - `'writes nothing when a later member page fails'` — kind `unavailable` → `skillbit_member_list`.
  - `'reports a failed organization list the same way'` — kinds `unavailable`, `not_found`, `rejected` and `invalid_response` → `skillbit_member_list`.
  - `'lets a refused key and a long rate limit stop the run'` — `unauthorized`, `forbidden` and `rate_limited` are rethrown.
  - `'reads more than 1,000 students'` — two pages of competitors are requested.
  - `describeSyncError`: the three sentences and null.
- [ ] **Step 2:** Run. Expected: FAIL, modules not found.
- [ ] **Step 3:** Implement. Read all pages of members, competitors with a handle, and student mappings before the first write. Page with `.range()` ordered by `id`.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `Link students to SkillBit accounts by handle address`.

### Task 6: Read scores and run the batch

**Files:**
- Modify: `lib/integrations/game-platform/{service,dedupe}.ts`, `lib/jobs/handlers/gamePlatformSync.ts`, `.env.example` (remove `GAME_PLATFORM_API_BASE_URL`, add `GAME_PLATFORM_CTF_API_TOKEN=`)
- Delete: `lib/integrations/game-platform/client.ts`, `lib/integrations/game-platform/client.test.ts`
- Test: `lib/integrations/game-platform/{student-sync,batch-sync,dedupe}.test.ts`, `lib/jobs/handlers/gamePlatformSync.test.ts`

**Interfaces:**
- Consumes: Tasks 4 and 5; Task 3's conflict key and `readCredential('gamePlatformCtfApi', 'coach_app')`; Task 1's `isRecurring`.
- Produces:

```ts
export interface SyncStudent {
  id: string; createdAt: string; gameHandle: string | null; skillbitUserId: number; syncError: string | null;
}
export interface StudentSyncResult {
  competitorId: string;
  status: 'synced' | 'skipped_no_new_data' | 'skipped_not_linked' | 'skipped_remote_missing' | 'dry-run' | 'error';
  code: SyncCode | null;
  flash: 'read' | 'failed' | 'rate_limited' | 'off';
  unreadable: number;
}
export function syncStudentScores(options: {
  supabase: AnySupabaseClient; skillbit: SkillbitClient; flash: FlashCtfClient | null;
  student: SyncStudent; forceFullSync: boolean;
}): Promise<StudentSyncResult>;
export function syncAllCompetitorGameStats(options: {
  supabase: AnySupabaseClient; coachId?: string | null; forceFullSync?: boolean; dryRun?: boolean;
  batchSize?: number; cursor?: { createdAt: string; id: string } | null; allowWrap: boolean;
  clients?: { skillbit: SkillbitClient; flash: FlashCtfClient | null }; now?: () => number;
}): Promise<{
  total: number; synced: number; skipped: number; failed: number; unreadable: number;
  links: LinkSummary | null; codes: SyncCode[]; results: StudentSyncResult[];
  nextCursor: { createdAt: string; id: string } | null; remaining: boolean; wrapped: boolean;
}>;
export function dedupeSolveRows<T extends { source: string; event_key: string; challenge_solve_id: number }>(rows: T[]): T[];
```

**Risk:** high — student records, two external systems and a recurring job that must never stall.

**Prior-art use:** `upsert` with `onConflict`; `settleSyncRunOnFailure`; the `job_queue` cursor; `readCredential`.

**PAT markers:** none — no registry.

**Verification contract:** `pnpm vitest run lib/integrations/game-platform lib/jobs` passes. `grep -rnE "GAME_PLATFORM_API_BASE_URL|META_CTF_BASE_URL|syned_user_id" app lib components .env.example` shows only the optional field in `flash-ctf-client.ts` (and its test) and the SAML attribute under `saml/`.

**Contract preservation:** `sync-run.ts`; the cursor order `(created_at, id)`; one student's failure never stops the batch; the category labels of `normalizeChallengeCategoryLabel`; Flash CTF event IDs `<name>:<start seconds>`, so stored events keep their identity.

- [x] **Task complete:** commit `c555544`

- [ ] **Step 1: Write the failing per-student tests** (`student-sync.test.ts`, fixed clock).
  - `'writes Labs solves with the spec's values'` — the stored row equals the §5.1 table: `source: 'odl'`, `event_key: ''`, "Web Exploitation" kept, an empty category stored as `Other`, an empty name stored as null.
  - `'writes solves newer than the last sync minus 24 hours'` — last sync 12:00 on day 2: a solve at 11:59 on day 1 is skipped, one at 12:01 is written. With no earlier sync, or with `forceFullSync`, both are written.
  - `'accepts the same solve number from Labs and two Flash CTF events'` — three rows.
  - `'writes one row when paging returns a solve twice'`.
  - `'advances the Labs timestamp to the start of the read'`; `'keeps the timestamp when a row is unreadable or the write fails'` — `unreadable: 1`, the readable rows are written; a write failure gives `sync_write_failed`.
  - `'sets the totals flag only when rows were written'` — otherwise `needs_totals_refresh` is absent from the upsert, never `false`.
  - `'keeps Labs when Flash CTF fails'` — status `synced`, code `flash_ctf_failed` in the sync state only, `last_flash_ctf_synced_at` absent; `'keeps Flash CTF when Labs fails'` — the reverse, code `skillbit_unavailable`.
  - `'treats no Flash CTF record as a successful read'`.
  - `'marks a missing student and keeps the link'` — for `not_found`, and for `forbidden` with `OUT_OF_SCOPE`: `skipped_remote_missing`, code `skillbit_user_missing` on the student, no deletion.
  - `'stops the run on a refused key'` — `unauthorized`, `forbidden` with another code, and `rate_limited` from SkillBit are rethrown; from Flash CTF they are not.
  - `'a successful read clears an old error but not a mismatch'`.
- [ ] **Step 2: Write the failing batch tests** (`batch-sync.test.ts`).
  - `'links first, then reads the batch'`; `'reads only verified students'` — others give `skipped_not_linked` with no API call.
  - `'stops starting students after 120 seconds and keeps the cursor at the last finished one'` — `remaining: true`; `'always finishes at least one student'` when linking alone used the time.
  - `'stops Flash CTF after three failures in a row'` — six students: three Flash CTF calls, six Labs reads; a success in between resets the count; `rate_limited` stops Flash CTF at once.
  - `'continues without Flash CTF when its key is missing'` — codes include `flash_ctf_credential`.
  - `'fails the run when the SkillBit key is missing or refused'` — the run row is `failed`, no student write, the error leaves the function.
  - `'continues with scores when linking stops'` — codes include `skillbit_org_scope`; the completed run row's `error_message` is the codes joined with `, `, or null.
  - `'does not wrap when allowWrap is false'` — 50 students, batch 50, cursor at the last: zero students, `remaining: false`.
  - `'makes no API call and no student write when the integration is off or dryRun is true'`.
- [ ] **Step 3: Write the failing handler tests.**
  - A recurring job saves `nextCursor` in its own payload and queues nothing; it passes `allowWrap: true`.
  - A one-time job with `remaining: true` queues the same payload with the cursor; with `remaining: false` it queues nothing. It passes `allowWrap: false`.
  - If saving the cursor returns an error, the handler logs a fixed string and still succeeds.
- [ ] **Step 4:** Run all three files. Expected: FAIL.
- [ ] **Step 5:** Implement. A one-time job counts as `remaining` when the time limit cut the batch or the batch was full. Write one `game_platform_sync_state` upsert per student, holding only the columns this run knows. `last_remote_accessed_at` is `latestActivityAt`. A successful Labs read also writes the sync time to `competitors.game_platform_synced_at` and the mapping's `last_synced_at`, as today. Only `skillbit_user_missing` goes to the student through `setStudentSyncError`; `skillbit_unavailable`, `flash_ctf_failed` and `sync_write_failed` go to `game_platform_sync_state.error_message` only. New solve rows leave `synced_team_id` unset. The run row's `sync_type` is always `wave`.
- [ ] **Step 6:** Delete the old client. Run the verification contract. Expected: PASS.
- [ ] **Step 7:** Commit `Read scores from SkillBit and Flash CTF in one batch sync`.

### Task 7: Totals from the database

**Files:**
- Modify: `lib/integrations/game-platform/service.ts`
- Test: `lib/integrations/game-platform/totals.test.ts`

**Interfaces:**
- Consumes: Task 3 `get_game_platform_totals`.
- Produces: `refreshStudentTotals(options: { supabase: AnySupabaseClient; students: Array<{ competitorId: string; syncedUserId: string }> }): Promise<Array<{ syncedUserId: string; status: 'success' | 'failed' }>>`. `sweepPendingTotalsRefresh` keeps its options (less `client`) and its result shape, so its handler is unchanged.

**Risk:** normal — derived numbers, rebuilt on every sweep.

**Prior-art use:** a `SECURITY INVOKER` aggregate called with `.rpc()`.

**PAT markers:** none — no registry.

**Verification contract:** `pnpm vitest run lib/integrations/game-platform/totals.test.ts` passes; assertions 5 and 6 of Task 3 pass.

**Contract preservation:** the meaning of each total; the `forceAll` cursor; only this code clears `needs_totals_refresh`.

- [x] **Task complete:** commit `352bd91`

- [ ] **Step 1: Write the failing tests.** `'asks once for the whole batch'` — one `rpc('get_game_platform_totals', { p_synced_user_ids: [a, b] })`, no select on the solves or events tables. `'updates an existing stats row and inserts a missing one'`. `'clears the flag only after the stats write succeeds'` — the failed student keeps it and the other is cleared. `'marks every student failed and clears no flag when the function fails'`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement and remove `refreshCompetitorTotals`.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `Compute game platform totals in the database`.

### Task 8: Coach and admin screens

**Files:**
- Modify: `lib/utils/competitor-status.ts`, `components/dashboard/competitor-columns.tsx`, `app/dashboard/page.tsx` (44, 675), `app/api/competitors/route.ts`, `app/api/competitors/paged/route.ts`, `app/api/game-platform/dashboard/route.ts`, `app/dashboard/game-platform/page.tsx`, `app/dashboard/admin-tools/game-platform-roster/page.tsx`, `components/dashboard/admin/game-platform-roster-table.tsx`, `app/api/game-platform/report-card/[competitorId]/route.ts` (`normalizeCategoryKey`), `components/game-platform/report-card/challenges-table.tsx:262`
- Test: the co-located tests, `lib/utils/competitor-status.test.ts`, `components/game-platform/report-card/challenges-table.test.tsx` (new), `app/api/game-platform/dashboard/route.test.ts` (new)

**Interfaces:**
- Consumes: Task 5 `describeSyncError`.
- Produces: `GET /api/competitors` and its paged form lose `game_platform_last_login_at`; the dashboard response loses `alerts.actionRequired`.

**Risk:** normal — display only.

**Prior-art use:** N/A — no capability decision in this task.

**PAT markers:** none — no registry.

**Verification contract:** the tests pass. `grep -rnE "last_login_at|actionRequired|Has signed in to MetaCTF|Auto-onboarding|[Aa]waiting [Aa]dd" app components lib --include='*.ts' --include='*.tsx' --exclude='*.test.*'` prints nothing.

**Contract preservation:** roster scoping in both competitor routes; "Last accessed" on the admin roster; every tooltip not named here.

- [x] **Task complete:** commit `41816ce`

Copy, verbatim:

| Place | Text |
|---|---|
| `COMPETITOR_STATUS_HINTS.profile` and `.compliance` | "Profile complete. They join the game platform when they first enter the game." |
| `COMPETITOR_ACTION_HINTS.gameRegistered` | "On the game platform. They have entered the game." |
| `COMPETITOR_ACTION_HINTS.gameWaiting` | "Not on the game platform yet. They join when they first enter the game from their student dashboard." |
| `app/dashboard/page.tsx` alert | "Students join the game platform when they first enter the game from their student dashboard." |
| Game Platform page tab, count and empty state | "Not in the game yet", "{n} not in the game yet", "Every member has entered the game." |

- [ ] **Step 1: Write the failing tests.** The five hints. The roster pill has no signed-in badge. The dashboard route (`syncErrors`, 621) and the report card route (`syncError`, 249): an error code becomes its sentence; a team's `lastSync` is the newest `game_platform_synced_at` of its members. The report card route: "Web Exploitation" counts as `web` and "Reconnaissance" as `osint`, so neither is suggested as unexplored. The challenges table shows "Unknown Challenge" for a null or blank title. The admin roster has no "Last Login" column in the table or the export.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Make the changes. Remove the "Action Required" card with its `approvalConflicts` and `activationNeeded` code, and the last-login query in both competitor routes.
- [ ] **Step 4:** Run the verification contract. Expected: PASS.
- [ ] **Step 5:** Commit `Describe game registration as the student entering the game`.

### Task 9: The student scores card

**Files:**
- Create: `lib/students/scores.ts`, `lib/students/scores.test.ts`
- Modify: `components/student/scores-card.tsx`, `app/student/page.tsx`
- Test: `app/student/page.test.tsx`

**Interfaces:**
- Consumes: Task 3's student grant.
- Produces: `readStudentScores(supabase, competitorId: string): Promise<StudentScores>` where `StudentScores = { state: 'not_linked' } | { state: 'linked'; points: number; challenges: number; lastActivity: string | null } | { state: 'unavailable' }`; `ScoresCard({ scores }: { scores: StudentScores })`.

**Risk:** high — a new read path for student sessions.

**Prior-art use:** the `competitor_id` that the page already resolves from `auth.getUser()`.

**PAT markers:** none — no registry.

**Verification contract:** `pnpm vitest run app/student lib/students components/student` passes; assertion 8 of Task 3 passes.

**Contract preservation:** the approval gate and the pending state run before the read; the report card stays "coming soon"; announcements load when scores fail.

- [x] **Task complete:** commit `bdc384a`

- [ ] **Step 1: Write the failing tests.**
  - The query selects exactly `challenges_completed, total_score, last_activity`, filters `competitor_id` by the ID of the session's own profile, and orders by `last_activity` descending, nulls last, limit 1 (`competitor_id` has no unique rule on this table).
  - No row: "Your scores appear here after you enter the game." · Row with zeros: "0 points", "0 challenges solved", no date · Row with activity: "1,250 points", "14 challenges solved", "Last activity Dec 1, 2026" · Read error: "Scores are temporarily unavailable.", with the announcements still shown and a fixed log string.
  - An unapproved coach's student and a pending student cause no read of `game_platform_stats`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. Format the date as `announcements-panel.tsx` does (`dateStyle: 'medium'`, UTC). Under non-zero totals add "Includes Flash CTF."
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `Show students their own score totals`.

### Task 10: Source of truth, generated files and full verification

**Files:**
- Modify: every document in the spec's "Required documentation updates" list, plus `docs/source-of-truth/integrations/game-platform-report-card-spec.md` where it names the old categories or blank titles; the spec; `CLAUDE.md` (External Integrations line)
- Create: `docs/history/sot/game-platform-integration.md`; move `metactf-api-compliance-certification.md` to `docs/history/sot/`
- Regenerate: `docs/source-of-truth/architecture/api-route-inventory.md`, the `reachability` key of `deploy/db-roles/reachability.json`

**Interfaces:** N/A.

**Risk:** normal.

**Prior-art use:** the existing generators.

**PAT markers:** none — no registry.

**Verification contract:** `pnpm lint`, `pnpm test:unit`, `pnpm lint:patterns --check`, `pnpm lint:disabled-coaches`, `pnpm db:roles:check`, `pnpm db:roles:anon:replay` and `vercel build` exit 0. Report any failure that also exists on `main` as such, with the evidence.

**Contract preservation:** every statement this change does not touch.

- [ ] **Task complete:** commit _pending_

- [ ] **Step 1:** Rewrite `integrations/game-platform-integration.md` for the two APIs, linking, scores, jobs, codes and failures. Move the sentinel, team push, onboarding and §17 to §22 to the history file, with one pointer line each in the form `History: <fact>, retired 2026-12-14 — docs/history/sot/game-platform-integration.md#<anchor>`. Keep the sections on verified access and Work Based Learning hours. Update the other listed documents, their `Last verified` footers and the bucket README rows. State production checks as pending.
- [ ] **Step 2:** Write the four points at the top of this plan into the spec: §8's `403`, `404` and code rows, and one line each for the coach sentences and `dryRun`. In the student identity spec, mark §4.6, §4.7, §7.2 and D20 as amended by this spec.
- [ ] **Step 3:** From a clean nested worktree, refresh the route inventory and the `reachability` key. Never touch `unresolved.json`.
- [ ] **Step 4:** Search the living documents for stale statements. Each remaining hit must be history, the old Flash CTF host, or the SAML address:

```bash
grep -rnE "syned/v1|GAME_PLATFORM_API_BASE_URL|[Ss]entinel|game_platform_(onboard|profile_refresh|flash_ctf_sync)|auto-onboard|MetaCTF API" docs/source-of-truth CLAUDE.md
```

- [ ] **Step 5:** Run the verification contract. Paste the assertion output into the PR description.
- [ ] **Step 6:** Commit `Document the SkillBit integration in the source of truth`. Open the PR. State in it that merging applies two migrations to production.

---

## After merge (controller and Scott; not an implementer task)

Each step needs Scott's go-ahead. Nothing runs before the SkillBit questions it depends on are answered.

1. Merge. Confirm both ledger versions, the four deleted job types, and that the two sync jobs are still paused (read-only queries).
2. Check the production catalog: `anon` and `authenticated` gained nothing, `coach_student` reads four columns, and `GAME_PLATFORM_CTF_API_TOKEN` is readable by `coach_app` only.
3. **After Q1 is answered:** run one manual sync for the test coach, then one totals sweep. Check the link, the solves, one Flash CTF read, the report card, the hours report and the student's card.
4. **After Q2 is answered:** Scott decides whether to resume. Resuming sets `expires_at` to null on the two jobs.
5. Record the production results in the SOT. Remove the branch and the worktree.

**Rollback:** pause the two jobs. Do not restore the old code with jobs running.

## Not in this plan

Spec §14, unchanged.
