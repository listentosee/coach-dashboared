# Game platform integration

The dashboard links students to their SkillBit accounts, reads their scores and shows them to coaches and students. Two APIs supply the data. [Design](../../superpowers/specs/2026-12-14-skillbit-partner-api-design.md)

| | SkillBit Partner API | Flash CTF API (MetaCTF) |
|---|---|---|
| Supplies | Organization members and Labs activity | Flash CTF events and solves |
| Address | `https://app.skillbit.com/api/external/v1` | `https://api.metactf.com/integrations/syned/v1` |
| Header | `X-API-Key` | `Authorization: Bearer` |
| Vault entry | `GAME_PLATFORM_API_TOKEN` | `GAME_PLATFORM_CTF_API_TOKEN` |
| Student is found by | SkillBit user number | Handle email (`cg-…@cyber-guild.org`) |
| Client | [skillbit-client.ts](../../../lib/integrations/game-platform/skillbit-client.ts) | [flash-ctf-client.ts](../../../lib/integrations/game-platform/flash-ctf-client.ts) |

Each address is a constant beside its header, and each client receives only its own key. No setting can send one key to the other host. Redirects are refused. Both entries are readable by `coach_app` only. [Vault manifest](../../../deploy/db-roles/vault-readers.json)

`GAME_PLATFORM_INTEGRATION_ENABLED` is the off switch. Unless it is `true`, jobs call neither API and write no student data.

**State on 2026-12-18:** the add step ships with this revision. The `game_platform_sync` and `game_platform_totals_sweep` jobs stay paused in production; one-time syncs run from the admin trigger. Scores still read `view=activity`, which SkillBit says covers only public challenges and depends on student privacy settings; `view=progress` is the recommended read and is not built yet. The Flash CTF lookup by email has not been called. [Open questions](../../superpowers/specs/2026-12-14-skillbit-partner-api-design.md#13-open-with-skillbit)

## Student sign-in and handles

Students and coaches enter the game through SAML, and SkillBit creates the account at the first sign-in. SkillBit said on 2026-12-18 that a SAML sign-in now lands the student directly in SkillBit Labs; before that, a Labs account existed only after the student clicked Access. The dashboard never creates a SkillBit account. The sync adds signed-in students to the organization, as below. [SkillBit SAML](sso-partner-integration.md#skillbit-saml-launch) · [Student dashboard](../features/student-dashboard.md)

Game handles use `cg-` and six characters from the game-handle alphabet. A shared registry makes a handle unique across coaches and competitors. A handle becomes immutable once set. Student profile completion assigns it, and coach registration attempts assignment after updating the coach profile. The launch route can assign a missing handle under the verified session's workload role, `coach_app` for a coach or `coach_admin` for an administrator. [Handle format](../../../lib/identity/game-handle-format.ts) · [Registry and guards](../../../supabase/migrations/20261205120200_game_handles.sql) · [Coach finalizer](../../../app/api/coaches/register/route.ts) · [SAML launch](../../../app/api/game-platform/saml/launch/route.ts) · [Administrator registry migration](../../../supabase/migrations/20261205120700_admin_game_handles.sql)

## Adding students to the organization

Every `game_platform_sync` run sends students who are not members yet to the SkillBit organization, between reading the member list and linking. No coach action is needed. [linking.ts](../../../lib/integrations/game-platform/linking.ts) · [Design](../../superpowers/specs/2026-12-18-skillbit-add-members-design.md)

A student is sent only when every check passes:

1. No active member has the student's handle email, and the student has no verified link.
2. The launch route's own checks pass: the handle matches the handle pattern, the student has a login, the status is not `pending`, `is_active` is not false, and the coach is approved.
3. A `game_platform_saml_launch` row exists for the student. No address goes to SkillBit before the student has entered the game once. The job reads these rows as `coach_app` through a policy limited to student launch rows (migration `20261218233000`).
4. SkillBit holds no pending invite for the address (`GET /orgs/{org_id}/invites`). SkillBit drops an invite from that list when it expires after 90 days, so a lapsed student is sent again.

The call is `POST /members` with up to 100 rows: the handle email, `role: member`, `invite_if_missing: true`. It is made once, never retried. A student with a Labs account becomes a member at once. A student without one gets a ghost invite, which sends no email; SkillBit turns it into membership when the student reaches Labs. SkillBit answers a bulk reply with HTTP 400 when every row fails, and the client reads it. `ALREADY_INVITED` counts as invited, not failed. When any student joined at once, the run reads the member list again before linking. Membership is judged only by the member list.

The job output adds `adds`: `sent`, `invited`, `joined`, `failed`, `pending` (skipped for a pending invite), `pendingOverDay` and `pendingOverWeek`. Counts only; no names or addresses.

## Linking

Every `game_platform_sync` run links students before it reads scores. No coach action is needed. [linking.ts](../../../lib/integrations/game-platform/linking.ts)

1. The key must reach exactly one organization. Otherwise no link changes.
2. The run reads every page of active members.
3. A student matches when a member's whole email, ignoring case, equals the student's handle email. Names and partial matches are never used.
4. A match writes `game_platform_profiles` (`synced_user_id` = the student's UUID, `metactf_role` = `user`, `metactf_user_id` = the SkillBit number, `status` = `approved`), then an initial `game_platform_stats` row, then `competitors.game_platform_id` and the new roster status.

A student counts as linked only when the mapping and the competitor row agree. A run that stops between writes leaves the student unlinked, and the next run finishes the job. Nothing unlinks a student automatically.

The columns `metactf_user_id` and `metactf_username` keep their old names and now hold SkillBit values. Members who match no student are ignored, and their addresses are neither stored nor logged.

A SkillBit number never moves between students. If a linked student's address has a different number, or a number already belongs to another student, nothing changes and `skillbit_identity_mismatch` is recorded. It clears when the numbers agree again.

**Roster status.** `pending` means an incomplete profile. `profile` means a complete profile without a link, so the student has not entered the game or has not been synced since. With a link, release state decides `in_the_game_not_compliant` or `complete`. Legacy `compliance` renders like `profile`. [Status calculation and labels](../../../lib/utils/competitor-status.ts)

## Scores

### SkillBit Labs

The run reads each linked student's activity and keeps rows of type `solve`. Submissions are ignored. It writes solves newer than the last successful read minus 24 hours. `forceFullSync` writes every solve. A student without an earlier read gets every solve. [service.ts](../../../lib/integrations/game-platform/service.ts)

- `challenge_category` is **Other** when SkillBit sends none. On 2026-12-14 the live feed had no challenge names or numbers in any of 103 rows. Screens show **Unknown Challenge** for an empty name.
- SkillBit solves carry no NICE work roles.
- The feed has no date filter, so a returning student's earlier solves would be read again. Student restore must add a cutoff when it is built.

### Flash CTF

After the Labs read, the same run asks the Flash CTF API for that student's whole record, with the handle email. Events go to `game_platform_flash_ctf_events`, and solves go to `game_platform_challenge_solves` with `source = 'flash_ctf'`. `metactf_user_id` stays empty on these rows. A `404` means the student has no Flash CTF record and is not an error. After three failures in a row the run stops calling this API and continues with Labs.

### Solve numbers

SkillBit and MetaCTF number their solves independently, and MetaCTF repeats a number across two events. A solve is therefore unique on `(synced_user_id, source, event_key, challenge_solve_id)`. `event_key` is the Flash CTF event ID, and empty for Labs. [dedupe.ts](../../../lib/integrations/game-platform/dedupe.ts) · [Migration](../../../supabase/migrations/20261215010000_skillbit_partner_api.sql)

### Totals

The sync only sets `game_platform_sync_state.needs_totals_refresh`. The totals job adds up the stored rows with `get_game_platform_totals`, writes `game_platform_stats` and clears the flag. `total_score` and `challenges_completed` cover Labs and Flash CTF. The function runs with the caller's rights and is executable by `coach_app` (schedule) and `coach_admin` (the **Run Worker** button).

## Jobs

| Job | What one run does |
|---|---|
| `game_platform_sync` | Links students, then reads scores for the next 50 linked students (200 at most). A recurring job saves its position and starts again from the first student at the end of the list. A one-time job queues the next batch until none remain |
| `game_platform_totals_sweep` | Refreshes totals for up to 100 flagged students. `forceAll` covers every linked student in batches |

- A run starts no new student after 120 seconds. It saves its position and ends normally.
- `dryRun: true` is honored by both jobs: no API call, no student write, and the position stays where it was.
- Each request times out after 10 seconds and is tried three times. `Retry-After` is honored up to 10 seconds. [http.ts](../../../lib/integrations/game-platform/http.ts)
- Payload fields for the sync: `dryRun`, `coachId`, `forceFullSync`, `batchSize`, `cursor`. `coachId` limits scores, not linking.

Scheduling, retries and manual runs are in the [job processor](../operations/job-processor.md) and the [playbook](../operations/job-queue-playbook.md).

### Sync run records

Each batch writes one `game_platform_sync_runs` row: `running` at the start, then `completed` with its counts and any codes. A failure for one student is counted. Any throw is caught by `settleSyncRunOnFailure` ([sync-run.ts](../../../lib/integrations/game-platform/sync-run.ts)), which marks the row `failed` with "Sync run failed: unexpected error" and the error's class name, then rethrows so the job fails. The error's own message is not stored. Only a row still `running` is settled.

A row can stay `running` if the function is stopped before the handler runs or if the settling update itself fails. A `failed` row with the message "Abandoned: the run never recorded an outcome (settled 2026-12-08)" predates that handler. Migration `20261208230000_settle_abandoned_game_platform_sync_runs.sql` settled 1,411 such rows in production and left `completed_at` null.

## Failures

Error fields hold the fixed codes below, never text from an API. Logs contain no address, handle or request URL. [sync-codes.ts](../../../lib/integrations/game-platform/sync-codes.ts)

| What happens | Result |
|---|---|
| SkillBit Vault entry missing, `401`, or `403` without `OUT_OF_SCOPE` | The run fails and its position does not move |
| Flash CTF Vault entry missing | Labs continues. The run reports `flash_ctf_credential` |
| SkillBit `429` with a wait above 10 seconds | The run fails. The next one starts at the same position |
| No organization, or more than one | `skillbit_org_scope`. No links; scores continue |
| The member list fails | `skillbit_member_list`. No adds and no links; scores continue |
| The invite list or the add fails, or SkillBit rejects a student | `skillbit_member_add` on the run, with the count in `adds.failed`. Linking and scores continue. `401`, `403` and a long `429` stop the run |
| Two members share one address | Neither is linked. The run counts them |
| A linked student's number changed, or another student holds it | `skillbit_identity_mismatch` on the student, and one Sentry message with a count |
| Activity answers `404`, or `403 OUT_OF_SCOPE` | `skillbit_user_missing` on that student. The link and earlier scores stay |
| Activity fails in another way | `skillbit_unavailable` for that student. The batch continues |
| Flash CTF fails | `flash_ctf_failed`. Earlier rows stay. Labs is unaffected |
| An activity row cannot be read | It is skipped and counted, and the next run reads it again |
| A database write fails | `sync_write_failed`. The next run repeats the student |

Coaches read a sentence, not a code. A changed or missing account says to contact the program team, and any other stored error says the update failed and will be tried again. The admin roster shows the code.

## Personal data

- **Sent to SkillBit:** the SkillBit user number, and the handle email of a signed-in student being added to the organization (covered by the launch disclosure). **Sent to the Flash CTF API:** the handle email, which is in the request address.
- **Received:** account numbers, usernames, scores and activity. Member names are dropped when the response is parsed.
- **Not sent by either API call:** student names, real email addresses, school names, coach details or team rosters. The SAML sign-in sends first name and handle and records that disclosure.

## Verified student activity access

A student's activity is bound to the competitor UUID through the server-owned mapping. An authenticated session may read its own mappings through the existing profile policies. Mapping writes belong to the integration identity. Coach reads of challenge solves, Flash CTF events, and sync state follow that canonical binding and the current competitor owner. The three activity tables admit verified admins for their existing reports and have no anonymous or browser mutation grants. PostgreSQL evaluates the coach's allowed student IDs and the admin check once per activity query.

Dashboard and Work Based Learning queries resolve linked IDs from the authenticated roster and the same mapping before using their reporting clients. Ordinary coach reports show activity only for a verified binding. The public shared analytics path continues through its existing authorized aggregate. [Roster and mapping verification](../../../lib/integrations/game-platform/repository.ts)

A signed-in student reads only their own four totals columns (`coach_student`). [Student scores](../features/student-dashboard.md#what-students-see)

The Game Platform Roster at `/dashboard/admin-tools/game-platform-roster` verifies the signed-in admin and uses the same session for the enabled-coach list, the selected coach's competitors, mapping rows and sync-state lookup. Only verified bindings contribute sync-state keys. Unlinked students remain in the roster with no sync activity or platform ID. **Last accessed** is the newest SkillBit activity; the API supplies no last sign-in time. A failed roster query shows a fixed error without a partial roster.

## Teams

Teams exist only in the dashboard. Nothing sends teams, members or coaches to SkillBit. SkillBit says teams are not needed until the Spring CTF.

`teams.game_platform_id` and `game_platform_teams.synced_team_id` keep links from the old API. An assistant may delete an empty team only when neither is set. Otherwise the route returns 403 with **Ask the head coach or an admin to delete this team.**, and the database policy refuses the delete too. [Delete route](../../../app/api/teams/%5Bid%5D/route.ts) · [Team delete policy](../../../supabase/migrations/20261208100100_roster_actions.sql)

## Work Based Learning hours report

The report under Coach Tools (`/dashboard/work-based-learning-hours`) estimates students’ platform engagement time for the resolved roster owner. The online report matches the workbook Detail sheet. For an active assistant, the report uses the head coach’s roster, display name and school. [Report route](../../../app/api/coach-reports/work-based-learning-hours/route.ts) · [Workbook route](../../../app/api/coach-reports/work-based-learning-hours/export/route.ts)

- **RPC:** `get_work_based_learning_hours(p_synced_user_ids text[], p_start timestamptz, p_end timestamptz, p_gap_minutes int=30, p_tail_minutes int=10, p_orphan_minutes int=15, p_ctf_regular_minutes int=120, p_ctf_mayors_minutes int=210, p_mayors_name text='Inland Empire Mayors Cyber Cup 2026')` → `(synced_user_id, segment, activity, solves, sessions, minutes)`. `LANGUAGE sql STABLE`, GRANTed to `authenticated, service_role`. Migration `20260703160613_work_based_learning_hours_rpc.sql` (applied to prod 2026-07-03; file re-versioned to production's recorded version on 2026-12-01).
- **Estimation model.** On-Demand time = sessionize `source='odl'` solves per canonical challenge type: a gap > 30 min starts a new session; a session of ≥2 solves = (last − first) + 10 min; a lone solve (orphan) = 15 min. Flash CTF time = per event with `challenges_solved > 0`, credit the FULL event window (Inland Empire Mayors Cyber Cup = 3.5 h; every other/regular monthly Flash CTF = 2 h). The 2 h / 3.5 h windows are **rule-based** because `game_platform_flash_ctf_events.ended_at` is not recorded. All assumptions are RPC parameters (defaults above).
- **Invariants.** Sessionize on `solved_at`, never `created_at` (which is sync-ingest time). Read the solves/events tables via the service-role stats client + this RPC (RLS + PostgREST 1000-row cap) — never a broad `.select()`. **Coach scoping is per `coach_id` only; there is no county/`school_geo` logic anywhere in the feature.** `flash_ctf_events.challenges_solved` reconciles 1:1 with `source='flash_ctf'` solve counts.
- **Surfaces.** Pure helpers `lib/integrations/game-platform/work-based-learning-hours.ts` (types, `groupWblRows`, `summarizeWbl`, `fetchWblRows`, `divisionLabel`) + period presets `lib/reports/wbl-periods.ts` (default 2025–26 school year; Fall/Spring/All-time) + shared loader `lib/reports/work-based-learning-hours.ts` (`loadWblReport`) + ExcelJS builder `lib/reports/wbl-workbook.ts` (4 sheets incl. a required **Methodology** sheet for submission legitimacy). Routes: `GET /api/coach-reports/work-based-learning-hours` (JSON) and `…/export` (xlsx). Admin act-as via the `admin_coach_id` cookie, same as the dashboard. The page shows the totals in a count strip; its tooltips state the estimation rules from `DEFAULT_WBL_PARAMS` (`components/game-platform/wbl/wbl-hints.ts`). Verified live all-time total ≈ 2,345.1 h for the Riverside + San Bernardino population (On-Demand 1,338.1 h + Flash CTF 1,007.0 h).

## History

- History: student onboarding through `createUser`, and coach onboarding, retired 2026-12-14 — docs/history/sot/game-platform-integration.md#disabled-coaches-and-onboarding
- History: team push, team sync route and the coach reassignment hold, retired 2026-12-14 — docs/history/sot/game-platform-integration.md#assistant-roster-changes-and-transferred-teams
- History: the MetaCTF API endpoints and client, retired 2026-12-14 — docs/history/sot/game-platform-integration.md#5-api-surface-mapping
- History: the original build plan and rollout checklists, retired 2026-12-14 — docs/history/sot/game-platform-integration.md#1-objectives
- History: the 2025 API update plan (§17), retired 2026-12-14 — docs/history/sot/game-platform-integration.md#17-metactf-api-update--historical-refactoring-plan
- History: team deletion and two-phase sync (§19), retired 2026-12-14 — docs/history/sot/game-platform-integration.md#19-metactf-api-enhancements-backlog
- History: the batched sync proposal (§20), retired 2026-12-14 — docs/history/sot/game-platform-integration.md#20-production-scaling-batched-sync-architecture
- History: the incremental reporting fix (§21), retired 2026-12-14 — docs/history/sot/game-platform-integration.md#21-bug-fix-incremental-sync-reporting-2025-10-03
- History: the Flash CTF sentinel (§22), retired 2026-12-14 — docs/history/sot/game-platform-integration.md#22-flash-ctf-sentinel-optimization-2025-10-03

---

**Last verified:** 2026-12-18 for the add step (client, linking, launch alert and the launch-row policy) in unit tests with synthetic data and a local migration replay; production check in progress. 2026-12-14 for the two clients, linking, scores, totals, jobs and failure codes, in unit tests with synthetic data, and for the two migrations with their assertions in a local replay. Both API shapes were checked as follows: SkillBit against its OpenAPI file and live read-only calls; Flash CTF against the earlier client only. **Production check pending:** migrations, one sync, one Flash CTF read, totals, and permissions against the production catalog. The Work Based Learning section was not re-verified on this date. Earlier verification notes are in the history file.
