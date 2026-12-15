# SkillBit API rewrite: linking, scores and Flash CTF

**Date:** 2026-12-14
**Status:** Approved by Scott on 2026-12-14 ("Yes, approve it", for the design and then for this written spec).
**Amends:** [Student identity spec](2026-12-04-student-identity-saml-dashboard-design.md) §4.6, §4.7, §7.2, the Phase 2 rows of §7.4, and decision D20.

## 1. Outcome

The Coach Dashboard reads student progress from SkillBit again. Students are linked to their SkillBit accounts without any action by a coach. Coaches keep their dashboards, report cards and Work Based Learning hours. Students see their own scores.

Success looks like this:

1. A student who has entered the game once appears as **Registered** on the coach roster after a later sync, with no coach action.
2. Their solves reach the coach dashboard, the report card and the hours report.
3. Their own scores card shows their totals and nobody else's.
4. The dashboard sends SkillBit no student name, school name or real email address through the API.

## 2. Decisions

| # | Decision | Source |
|---|---|---|
| S1 | Replace the old MetaCTF API for everything except Flash CTF. | Scott: "No, we are rewriting the API. Please proceed with the assessment and implementation using the new key." |
| S2 | Each sync reads the organization's member list and matches students by their `cg-` email. This replaces the separate linking job in §4.6. | Approved design, point 1 |
| S3 | Solves go into the existing tables, so the existing screens keep working. The student scores card goes live. | Approved design, point 2 |
| S4 | Stop sending teams to SkillBit. This also drops the school codes in §4.7. | Approved design, point 3; SkillBit (Roman, 2026-12-10) says teams are not needed until the Spring CTF |
| S5 | Retire creating coach accounts and game password resets through the API. | Approved design, point 4 |
| S6 | Flash CTF keeps using the old API at `api.metactf.com`, with the old token in its own Vault entry. It is part of this build. | Scott, 2026-12-14: "We can create a CTF VAULT KEY and use the old API value." Replaces approved point 5, which held Flash CTF for a later step |

### Further calls, approved with the spec

- **Vault name:** `GAME_PLATFORM_CTF_API_TOKEN`. It follows `GAME_PLATFORM_API_TOKEN` and `GAME_PLATFORM_SSO_KEY`.
- **Fixed addresses:** each API address is written in the code, not read from a setting. `GAME_PLATFORM_API_BASE_URL` is removed. A leftover value there could otherwise send the SkillBit key to the old host.
- **Flash CTF runs inside the main sync.** The separate daily Flash CTF job is retired (§5.3).
- **"Last Login" leaves the admin roster.** The activity feed does not supply it. "Last accessed" stays and shows the newest SkillBit activity.

## 3. What the two APIs provide

### SkillBit Partner API

Checked on 2026-12-14 against the [OpenAPI file](https://app.skillbit.com/developers/openapi.json) and with live read-only calls.

- Base `https://app.skillbit.com/api/external/v1`, header `X-API-Key`.
- 800 requests a minute per key. A `429` carries `Retry-After`.
- Lists take `page` and `limit` (at most 1000) and return `items`, `total`, `page` and `pages`.
- `GET /orgs` returns the organizations the key reaches. Today that is one.
- `GET /orgs/{org_id}/members` returns `user_id`, `username`, `email` (unmasked) and `status`.
- `GET /users/{user_id}?view=activity` returns rows with `id`, `type`, `points`, `timestamp`, `category`, `challenge_id`, `challenge_name` and `question_id`. There is no date filter.

Two gaps seen in the live data:

- The organization had 3 members, all administrators. No `cg-` account appeared, although test students have signed in. **Until SkillBit places students in that organization, the sync links nobody.**
- `challenge_id`, `challenge_name` and `question_id` were empty in all 103 activity rows. `category` was empty in 12.

### Flash CTF API

- `GET https://api.metactf.com/integrations/syned/v1/scores/get_flash_ctf_progress?email=…`, `Authorization: Bearer` with the old token.
- The `email` parameter comes from SkillBit (Roman, 2026-12-05). **We have not called it yet.** SkillBit plans an amended document by 2026-12-18.
- The response shape is the one the current client validates. `syned_user_id` becomes optional, because accounts created at sign-in may not have one (hypothesis).

## 4. Linking

Linking runs at the start of every `game_platform_sync` run, before scores.

1. Call `GET /orgs`. Exactly one organization must come back. Otherwise linking stops with `skillbit_org_scope` and no link changes.
2. Read every page of members with `status=active&limit=1000`.
3. Load students whose `game_handle` is set and whose mapping is not verified, plus those already linked, in pages of 1000 rows.
4. Match on the whole address: the member's `email`, lower-cased, equals `gameHandleEmail(game_handle)`. Partial matches and name matches are never used.
5. For a match, write in this order:
   - `game_platform_profiles`: `synced_user_id` = the student's UUID, `metactf_role` = `user`, `metactf_user_id` = the SkillBit `user_id`, `metactf_username`, `status` = `approved`;
   - an initial `game_platform_stats` row;
   - `competitors`: `game_platform_id` = the student's UUID, and `status` from `calculateCompetitorStatus`.

The screens treat a student as linked only when both the mapping and the competitor row agree (`verifiedSyncedUserId`). A run that stops between writes therefore leaves the student unlinked, and the next run finishes the job.

The column names `metactf_user_id` and `metactf_username` stay. Renaming them would touch the archive, reports and policies for no change in behavior.

Members who match no student (coaches and administrators) are ignored. Their addresses are not stored or logged.

**One existing row.** One production student carries an old MetaCTF number. The migration clears `metactf_user_id` and `metactf_username` on every student mapping, sets it to `pending`, and clears the sync timestamp so that earlier solves are read. The next sync links it again.

## 5. Scores

### 5.1 SkillBit Labs solves

For each linked student in the batch:

- Read all activity pages with `limit=1000`. The busiest student last season had 391 solves, so one page is the normal case. The code does not assume an order.
- Keep rows with `type = 'solve'`. Ignore `submission` rows.
- Write rows whose `timestamp` is newer than `last_odl_synced_at` minus 24 hours. `forceFullSync` writes every row, which also fills in challenge names once SkillBit supplies them.
- Advance `last_odl_synced_at` only after the write succeeds and no row was skipped as unreadable. A student with no earlier sync gets every solve written.

| Column | Value |
|---|---|
| `challenge_solve_id` | activity `id` |
| `challenge_id` | `challenge_id`, empty if SkillBit sends none |
| `challenge_title` | `challenge_name`, empty if SkillBit sends none. The coach dashboard already shows **Unknown Challenge**; the report card table gains the same text |
| `challenge_category` | `category` through `normalizeChallengeCategoryLabel`; **Other** when empty, because the report card fails on an empty category today |
| `challenge_points` | `points` |
| `solved_at` | `timestamp` |
| `source` | `odl` |
| `raw_payload` | the row as received |

SkillBit says "Web Exploitation" and "Reconnaissance". The stored label keeps SkillBit's words, because the hours report lists those categories separately. The report card's own category key maps them to `web` and `osint`, as its domain chart already does. Without that, the report card would tell a student that those domains are unexplored.

The report card's NICE work roles stay empty for SkillBit solves, because the activity feed has no such field. Work Based Learning hours need only the category and the time, so they work without challenge names.

### 5.2 Solve numbers from two systems

`game_platform_challenge_solves` is unique on `(synced_user_id, challenge_solve_id)`. SkillBit and MetaCTF number their solves independently, so a Flash CTF solve could overwrite a Labs solve. MetaCTF also repeats a solve number across two Flash CTF events, which `dedupe.ts` records from production; today one of the two solves is lost.

The migration adds `event_key text NOT NULL DEFAULT ''` (the event id for Flash CTF, empty for Labs). The rule becomes unique on `(synced_user_id, source, event_key, challenge_solve_id)`. Both upserts, `dedupe.ts` and the assertion file `20261201203000_scope_game_platform_activity_tables.assert.sql` use it. The archive copies named columns by `id` and is not affected.

### 5.3 Flash CTF

After the Labs read, the same sync calls the Flash CTF API once per linked student with the handle email. Events and solves go into the same tables as today, with `source = 'flash_ctf'`.

- The "sentinel" check is removed. It guessed whether an event had happened from one student's record. The old sync already made one score call per student per cycle to this host, so the call volume does not grow.
- Each API has its own error handling and its own timestamp. A Flash CTF failure does not block Labs scores, and the reverse.
- A `404` means no Flash CTF record and is not an error.
- After three students in a row fail, the run stops calling the Flash CTF API and continues with Labs.

### 5.4 Totals

`refreshCompetitorTotals` adds up rows in JavaScript from a query capped at 1000 rows. A database function replaces it: `get_game_platform_totals(p_synced_user_ids text[])`, `SECURITY INVOKER`, execute granted to the two roles that run jobs: `coach_app` (schedule) and `coach_admin` (the admin worker button; added during the build, because that button would otherwise fail every totals run). The totals job still writes `game_platform_stats`. The meaning of each total does not change: `total_score` and `challenges_completed` cover Labs and Flash CTF solve rows, as now.

The sync may only set `needs_totals_refresh`; only the totals job clears it. Today the next sync can clear the flag before the totals job runs, which would leave a newly linked student at zero.

### 5.5 Run length

The job route has one run to finish its batch, and the cursor is saved only at the end. A slow API could therefore repeat the same batch forever.

- Each request times out after 10 seconds.
- A run starts no new student after 120 seconds. It saves the cursor at the last finished student and ends normally.
- A manual sync uses the same batches. If students remain, it queues the next batch with the cursor.

### 5.6 Student scores card

The student page reads the student's own `game_platform_stats` row by the `competitor_id` it already resolved from the verified session.

| State | Card shows |
|---|---|
| Not linked (no stats row) | "Your scores appear here after you enter the game." |
| Linked, nothing solved | Zeros |
| Linked with activity | Points, challenges solved and last activity date. Both totals include Flash CTF |
| Read failed | "Scores are temporarily unavailable." The rest of the page still loads |

`coach_student` gets `SELECT` on four columns of that table: `competitor_id`, `challenges_completed`, `total_score` and `last_activity`. The policy follows the other `coach_student` policies. No grant goes to `anon` or `authenticated`, and student sessions remain blocked from the Data API.

**D20 becomes:** a student session reaches only the game launch, the student's own first name and handle, announcements, **and the student's own score totals**.

The report card stays "coming soon" for students. It is not part of this work.

## 6. Removed

| Area | Removed |
|---|---|
| API calls | user lookup, user creation, all team calls, password reset, old Labs scores |
| Service functions | coach and competitor onboarding, team sync and delete, sync of all teams, profile refresh |
| Jobs | `game_platform_onboard_coaches`, `game_platform_onboard_competitors`, `game_platform_profile_refresh`, `game_platform_flash_ctf_sync`, with their entries in the admin job dialog and table |
| Job triggers | the calls that queue competitor onboarding in bulk import, competitor update, and team member add and remove |
| Team routes | the calls that push to SkillBit on create, update, delete, and member add and remove. The local change stays exactly as it is |
| Routes | `POST /api/game-platform/teams/[id]/sync` and `POST /api/game-platform/competitors/[id]`. No screen in the repository calls either |
| Dashboard alerts | The "Action Required" card. Its two items, "Activation needed" and "not approved", describe the old account states |
| Job dialog options | Team sync mode and the Flash CTF force option. Every Flash CTF read already returns the full record, so there is nothing to force |
| Script | `scripts/game-platform-smoke.js` |

Text changes: the roster badge "Has signed in to MetaCTF" goes, because **Registered** now means the same thing. The tooltips `gameWaiting`, `gameRegistered`, `profile` and `compliance` say that the student joins by entering the game, not that the system adds them. So do the alert in `app/dashboard/page.tsx` ("Auto-onboarding runs…") and the "Awaiting add" wording on the Game Platform page. The per-team "Last sync" uses the newest member sync.

The runner looks up a job's handler outside its error handling (`lib/jobs/runner.ts`), so one leftover job of a removed type would stop the whole batch, alert emails included. The lookup moves inside, and an unknown type is marked failed.

`acting-roster.routes.test.ts` imports both removed routes and drops those cases.

Kept: the team link columns, the coach mapping rows, and the rule that an assistant cannot delete a linked team. The database enforces that rule, and teams may return for the Spring CTF.

## 7. Code shape

| Unit | Job |
|---|---|
| `lib/integrations/game-platform/http.ts` | One GET helper: timeout, retry, `Retry-After`, errors without personal data |
| `lib/integrations/game-platform/skillbit-client.ts` | `listOrgs`, `listActiveMembers`, `listActivity`. Address and header fixed |
| `lib/integrations/game-platform/flash-ctf-client.ts` | `getProgressByEmail`. Address and header fixed |
| `lib/integrations/game-platform/linking.ts` | §4 |
| `lib/integrations/game-platform/service.ts` | Batch, per-student sync and totals only |

Each client takes only its own key, so one key cannot reach the other host. Redirects are refused, as today.

`GAME_PLATFORM_INTEGRATION_ENABLED` stays as the off switch.

## 8. States and failures

**Student link:** `waiting` (no verified mapping) → `linked`. There is no automatic way back. A student missing from a later member list stays linked, because returning students keep their link (D12).

| Failure | Behavior |
|---|---|
| SkillBit Vault key missing | Run marked failed. Nothing is written |
| Flash CTF Vault key missing | Labs continues. The run reports `flash_ctf_credential` |
| SkillBit `401`, or `403` with any code but `OUT_OF_SCOPE` | Run marked failed, no retry, cursor not advanced |
| `429` | Wait for `Retry-After` up to 10 seconds, then try again. If the wait is longer, stop the run; the next one resumes at the same cursor |
| `5xx`, timeout | Three attempts with growing delay |
| Zero or several organizations | Linking stops with `skillbit_org_scope`. Scores for linked students continue |
| Member list fails part-way | No links this run. The run reports `skillbit_member_list`. Scores continue |
| Two members share one address | Neither is used. Counted and reported |
| Linked student's address now has a different SkillBit number | Nothing changes. `skillbit_identity_mismatch` is recorded on the student and reported to Sentry without personal data. A later successful score read does not clear it |
| Activity read fails for one student | That student is marked failed with `skillbit_unavailable`; the batch continues |
| Activity returns `404`, or `403 OUT_OF_SCOPE` | Marked `skillbit_user_missing`. The link and earlier scores stay. One student who left the organization does not stop the run |
| A database write fails for one student | Marked `sync_write_failed`; the next run repeats that student |
| Flash CTF read fails | Earlier Flash CTF rows stay. Marked `flash_ctf_failed` |
| An unreadable row | Skipped and counted. The rest are written, and the timestamp does not advance, so the row is read again |
| A leftover job of a removed type | Marked failed. Other jobs run |

Coaches read a sentence, not a code. Codes a coach can do nothing about (`flash_ctf_failed`, `skillbit_unavailable`, `sync_write_failed`) show in the admin roster only.

`dryRun: true` is honored by both jobs: no API call, no student write, and the cursor does not move.

These rows for `403`, the three extra codes, the sentences and `dryRun` were added with the plan, which Scott approved on 2026-12-14.

Error fields hold these fixed codes, never text from the API. Logs never contain addresses, handles or full request URLs. The Flash CTF address contains the student's handle email in its query string.

## 9. Personal data

- **Out:** SkillBit numbers to SkillBit, and the `cg-` handle email to the Flash CTF API. That email is already disclosed at launch, and the launch records it.
- **In:** scores and activity. Member names in the list are dropped when the response is parsed.
- **Stopped:** coach names, coach emails, school names and team rosters. Student names were already not sent.

## 10. Database migration

Two migration files, applied to production when the pull request merges.

**Schema and data:**

1. Add `event_key` and replace the unique rule on `game_platform_challenge_solves` (§5.2). The table is empty in production.
2. Add `get_game_platform_totals` (§5.4).
3. Grant and policy for `coach_student` on `game_platform_stats` (§5.6).
4. Clear old MetaCTF numbers from student mappings, and clear `last_odl_synced_at` for the same students (§4).
5. Delete every `job_queue` row of the four removed job types. The other two paused jobs stay paused.

**Vault reader:** allow `coach_app` to read `GAME_PLATFORM_CTF_API_TOKEN`. The file is generated, like `20261206180000_monday_webhook_vault_reader.sql`. `scripts/db-roles/render-vault.ts` fixes the exact reader list and version, so it and its test change too, and `reachability.json` is refreshed from a clean worktree.

## 11. Testing

- Clients against recorded shapes with synthetic values: paging, `429`, `5xx`, unreadable bodies, wrong host refused, no address in errors.
- Linking: exact match, different case, near match refused, coach ignored, duplicate address, mismatch, a stop between writes, and a second run that changes nothing.
- Scores: submissions ignored, empty names and categories, the 24-hour overlap, a full resync filling names, and the same solve number from both systems and from two Flash CTF events.
- One API failing while the other succeeds, a run that reaches its time limit, and a totals flag that survives a second sync.
- A leftover job of a removed type next to a normal job.
- The report card with an empty challenge name and with SkillBit's category names.
- Migration replay with assertions: `coach_student` reads the four columns and nothing more; `anon` and `authenticated` gain nothing; the totals match more than 1000 rows.
- Student page: all four card states, and only the session's own row is requested.

## 12. Release

1. `GAME_PLATFORM_CTF_API_TOKEN` is in the Vault (Scott, 2026-12-14). Nothing reads it until the migration.
2. Merge. The migration runs and the new code deploys. The sync jobs stay paused.
3. Run one manual sync for the test coach's students, then one manual totals sweep. Check the link, the solves, one Flash CTF read, the report card and the student's card.
4. Check permissions against the production catalog.
5. With Scott's go-ahead, resume `game_platform_sync` and `game_platform_totals_sweep` by setting `expires_at` to null.

**Rollback:** pause the two jobs. The old code must not be restored with jobs running: it would send the SkillBit key to the old host.

## 13. Open with SkillBit

| # | Question | Effect |
|---|---|---|
| Q1 | Where do `cg-` accounts created at sign-in land, and can they join the organization the key covers automatically? | **Blocks release step 3.** Nothing links without it, so no scores of either kind |
| Q2 | Why are the challenge name and number empty in the activity feed? Is a "solve" one question or a whole challenge? | Names show as Unknown Challenge until fixed. If a solve is one question, "challenges solved" counts too many; that answer is needed before step 5 |
| Q3 | Does the old Flash CTF token still work, and does the email lookup find accounts created at sign-in? | Checked in step 3. A failure delays Flash CTF only |

None of these stops the build.

## 14. Not in this work

- Teams, groups and private scoreboards in SkillBit.
- The old MetaCTF sign-in route `app/api/metactf/sso` and its Vault entry.
- The SAML addresses, which still use `app.metactf.com`.
- The student report card.
- NICE work roles for SkillBit solves.
- A season cutoff. A returning student keeps their SkillBit account, and the feed has no date filter, so last season's solves would come back. This cannot happen until student restore is built; that work must add the cutoff.

## Prior Art and Sanctioned Primitives

Capabilities audited: authenticated HTTP, response validation, retry and rate limits, paging, secret storage, background work, aggregation, idempotent writes, scoped reads.
Leveraged components: SkillBit Partner API, MetaCTF Flash CTF API, Supabase (Postgres, PostgREST, Vault), Zod, the platform `fetch`.

- **SkillBit Partner API:** Official docs: [developer page](https://app.skillbit.com/developers), [OpenAPI](https://app.skillbit.com/developers/openapi.json). Sanctioned primitive: `GET /orgs`, `GET /orgs/{org_id}/members`, `GET /users/{user_id}?view=activity`, page and limit, `Retry-After`. Repository precedent: `lib/integrations/game-platform/client.ts`. Deviation: none. The documents name no official client library.
- **MetaCTF Flash CTF API:** Official docs: the partner document linked from the SOT integration page §5, with the `email` parameter from SkillBit's 2026-12-05 message. Sanctioned primitive: `GET /scores/get_flash_ctf_progress`. Repository precedent: `getFlashCtfProgress`. Deviation: lookup by `email`, on SkillBit's instruction; verified in release step 3.
- **Supabase:** Official docs: [upsert](https://supabase.com/docs/reference/javascript/upsert), [database functions](https://supabase.com/docs/guides/database/functions), [Vault](https://supabase.com/docs/guides/database/vault), [row level security](https://supabase.com/docs/guides/database/postgres/row-level-security). Sanctioned primitive: `upsert` with `onConflict`, a `SECURITY INVOKER` function for aggregation, column grants with policies, Vault secrets. Repository precedent: `get_dashboard_category_totals`, `lib/secrets/index.ts`, `deploy/db-roles/vault-readers.json`, `20261206180000_monday_webhook_vault_reader.sql`, `20261212010000_dashboard_announcement_views.sql`. Deviation: none.
- **Zod:** Official docs: [zod.dev](https://zod.dev). Sanctioned primitive: object schemas that drop unknown keys. Repository precedent: the current client. Deviation: none.
- **Background work:** Repository primitive: `job_queue` with the wave cursor and `settleSyncRunOnFailure`. Deviation: none.

Custom mechanisms approved:
- Retry and `Retry-After` handling in `http.ts`. `fetch` has none. The existing client already carries this loop; it moves into one file and gains `Retry-After`. Cost: one small tested file.

## Source-of-Truth Impact

- Canonical documents consulted: `integrations/game-platform-integration.md`, `integrations/sso-partner-integration.md`, `integrations/nice-framework-integration-lite.md`, `integrations/README.md`, `features/student-dashboard.md`, `operations/job-processor.md`, `operations/job-queue-playbook.md`, `operations/db-migration-runbook.md`, `security-and-compliance/README.md`, `security-and-compliance/legal/dpa-tracking.md`, `security-and-compliance/metactf-api-compliance-certification.md`, `architecture/authentication-standards.md`, `architecture/coaches-dashboard-architecture.md`.
- Binding invariants: activity is visible only through the verified mapping; roster data stays with its head coach; a handle never changes; `anon` gets no internal data; secrets live in the Vault and are read by scoped roles; no personal data in logs or errors. Changed: D20 gains the student's own totals; linking moves into the sync; team push ends.
- Conflicts discovered: the integration page describes team push, coach onboarding and the Flash CTF sentinel as current behavior, and this work removes them. The identity spec's §4.6, §4.7 and §7.2 are replaced here. The page also carries completed 2025 plans (§17 to §22), which are history rather than present fact.
- Required documentation updates, in the same pull request:
  - `integrations/game-platform-integration.md`: rewrite for the two APIs, linking, scores, jobs and failures. Move the sentinel, team push, onboarding and §17 to §22 to `docs/history/sot/game-platform-integration.md` with pointer lines.
  - `features/student-dashboard.md`: the scores card and the D20 amendment.
  - `operations/job-processor.md` and `operations/job-queue-playbook.md`: retired jobs and what each remaining job does.
  - `integrations/nice-framework-integration-lite.md`: SkillBit solves carry no work roles.
  - `architecture/authentication-standards.md`: the `coach_student` grants.
  - `architecture/coaches-dashboard-architecture.md`: the roster badge, and how a student leaves **Onboarding**.
  - `security-and-compliance/metactf-api-compliance-certification.md`: it certifies endpoints this work removes. Move it to `docs/history/sot/` with a pointer line.
  - `security-and-compliance/ferpa-compliance-audit-2025.md`: pointer note at the create-user payload section.
  - `security-and-compliance/legal/dpa-tracking.md`: the data now sent and received.
  - `architecture/api-route-inventory.md`: the two removed routes.
  - The `Last verified` footers and the bucket README tables.
