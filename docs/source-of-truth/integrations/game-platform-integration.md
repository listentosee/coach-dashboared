# Game Platform Integration Spec

## Student sign-in in Phase 1

Students start game sign-in from **Enter the game** after completing their profile and activating their student account. The approved partner contract uses just-in-time creation at the first SAML sign-in. Hosted acceptance in the SkillBit Labs test organization is a release gate. The dashboard does not infer a verified Game Platform mapping from sign-in. Existing linked activity follows the canonical mapping, and the JIT lookup and linking job are Phase 2 work. [SkillBit SAML](sso-partner-integration.md#skillbit-saml-launch) · [Student dashboard](../features/student-dashboard.md) · [Phase 2 linking design](../../superpowers/specs/2026-12-04-student-identity-saml-dashboard-design.md#46-skillbit-link-under-jit-creation-d16--phase-2-provisional)

Game handles use `cg-` and six characters from the game-handle alphabet. A shared registry makes a handle unique across coaches and competitors. A handle becomes immutable once set. Student profile completion assigns it, and coach registration attempts assignment after updating the coach profile. The launch route can assign a missing handle under the verified session's workload role, `coach_app` for a coach or `coach_admin` for an administrator. [Handle format](../../../lib/identity/game-handle-format.ts) · [Registry and guards](../../../supabase/migrations/20261205120200_game_handles.sql) · [Coach finalizer](../../../app/api/coaches/register/route.ts) · [SAML launch](../../../app/api/game-platform/saml/launch/route.ts) · [Administrator registry migration](../../../supabase/migrations/20261205120700_admin_game_handles.sql)

Competitor pre-provisioning through MetaCTF `createUser` is switched off. Legacy enqueue callers can still submit the existing job shape. The service returns `skipped_sso_jit` after checking the competitor's scope, and a force-reonboard job leaves mappings and sync fields intact. Coach registration no longer provisions MetaCTF (Scott's 2026-12-05 ruling); a coach's account is created just in time at their first SAML launch. The coach-onboarding worker and already-linked score and team integrations use the boundaries below. [Service](../../../lib/integrations/game-platform/service.ts) · [Competitor onboarding worker](../../../lib/jobs/handlers/gamePlatformOnboardCompetitors.ts)

## Disabled coaches and onboarding

The coach-onboarding backfill queries enabled coaches. An explicit disabled coach is skipped before the service reads provider credentials or calls Game Platform. The service returns `coach_disabled` and the successful job reports it in `skippedDisabled`. Competitor and team sync rely on the database invariant that a disabled coach owns no competitors or teams. [Coach onboarding job](../../../lib/jobs/handlers/gamePlatformOnboardCoaches.ts) · [Roster guards](../../../supabase/migrations/20261207210000_disabled_coach_guards.sql)

## Verified student activity access

The existing worker and trusted server routes bind a provider user to the actual competitor UUID. An authenticated session may read its own mappings through the existing profile policies. Mapping writes belong to the integration identity. Coach reads of challenge solves, Flash CTF events, and sync state follow that canonical binding and the current competitor owner. The three activity tables admit verified admins for their existing reports and have no anonymous or browser mutation grants. PostgreSQL evaluates the coach's allowed student IDs and the admin check once per activity query.

Dashboard and work-based learning queries resolve linked IDs from the authenticated roster and the same server-owned mapping before using their existing reporting clients. Ordinary coach reports show activity only for a verified binding. [Roster and mapping verification](../../../lib/integrations/game-platform/repository.ts) The public shared analytics path continues through its existing authorized aggregate. Internal sync requires its configured secret. Admin operators use the existing worker enqueue route.

When a verified session syncs a team, it reads the current team owner's coach mapping. A missing or pending mapping queues the existing coach-onboarding worker for that owner and returns a fixed connection status before calling the provider or writing sync state. The existing trusted worker and secret-gated sync route explicitly enable provisioning.

The Game Platform Roster at `/dashboard/admin-tools/game-platform-roster` verifies the signed-in admin and uses the same session for the enabled-coach list, selected coach's competitors, mapping rows, and six-column sync-state lookup. Only verified bindings contribute sync-state keys. Unlinked students remain in the roster with their mapping review status and no sync activity or linked platform ID. A failed roster query shows a fixed error without a partial roster.

## Assistant roster changes and transferred teams

Team creation, team edits, and adding or removing team members by an active assistant save only to the head coach’s local roster. The head coach or an admin can sync those changes to Game Platform. Once the team’s ownership is verified, the explicit sync route returns 403 to an assistant with the message **Ask the head coach or an admin to sync this team.** [Team creation](../../../app/api/teams/create/route.ts) · [Team edits](../../../app/api/teams/%5Bid%5D/update/route.ts) · [Adding members](../../../app/api/teams/%5Bid%5D/members/add/route.ts) · [Removing members](../../../app/api/teams/%5Bid%5D/members/%5Bcompetitor_id%5D/route.ts) · [Team sync route](../../../app/api/game-platform/teams/%5Bid%5D/sync/route.ts)

A roster transfer preserves the remote team linkage. When a linked team’s stored `teams.syned_coach_user_id` differs from the current owner’s resolved Game Platform ID, sync returns `skipped_coach_reassignment_pending` and leaves its existing assignment in place. A team link can come from `teams.game_platform_id` or `game_platform_teams.synced_team_id`. Batch synchronization counts this result under skipped. [Team sync and batch summaries](../../../lib/integrations/game-platform/service.ts) · [Transfer function](../../../supabase/migrations/20261208100100_roster_actions.sql)

An active assistant can delete an empty team locally when `teams.game_platform_id` is null and its `game_platform_teams` row has no non-null `synced_team_id`. Either binding makes the team synced for this rule. If the route finds a binding, it returns 403 with **Ask the head coach or an admin to delete this team.** and the Teams page shows that message. The restrictive database policy checks both IDs when an assistant deletes through an authenticated session. Head coaches and admins retain their existing deletion flow. [Delete route](../../../app/api/teams/%5Bid%5D/route.ts) · [Teams page](../../../app/dashboard/teams/page.tsx) · [Team delete policy](../../../supabase/migrations/20261208100100_roster_actions.sql)

## 1. Objectives
- Give profile-complete students access to the game through SAML and keep existing linked rosters in sync. [SkillBit SAML](sso-partner-integration.md#skillbit-saml-launch)
- Mirror team structure and roster changes between Coach Dashboard and the Game Platform in near real-time.
- Provide visibility into Game Platform activity (scores, assignments, sync health) from a dedicated dashboard section.

## 2. Context & Constraints

**Competitor status and linking.** `pending` indicates an incomplete profile. A completed profile without a Game Platform mapping is `profile`. With a linked Game Platform ID, release state determines `in_the_game_not_compliant` or `complete`. Legacy `compliance` renders as Profile. [Status calculation and labels](../../../lib/utils/competitor-status.ts)
- The Game Platform provides REST endpoints under `/integrations/syned/v1/...`. Existing access uses the scoped credential reader. [Game Platform client](../../../lib/integrations/game-platform/client.ts) · [Vault manifest](../../../deploy/db-roles/vault-readers.json)
- App uses Next.js 15 with React Query, Supabase as primary data store, and role-based gating for coaches/admins.
- Network access is restricted; remote calls must be proxied through server-side code (Next.js Route Handlers or Server Actions).

## 3. Success Criteria
1. Profile-complete students with a handle can launch SkillBit with SAML. A hosted first sign-in must verify partner-side just-in-time creation. [Launch route](../../../app/api/game-platform/saml/launch/route.ts) · [Release checks](../../superpowers/plans/2026-12-05-student-identity-phase1.md#release-check-after-all-tasks-merge-production)
2. Game Platform sync carries supported team changes from Coach Dashboard. Assistant changes reach Game Platform when a head coach or admin syncs them. [Assistant roster changes and transferred teams](#assistant-roster-changes-and-transferred-teams)
3. Dashboard shows synchronized data with last sync timestamps and actionable error states.
4. Integration code is covered by unit/integration tests plus live API smoke coverage and an operational runbook exists.

## 4. High-Level Architecture
```
Coach UI -> Next.js Route Handlers -> GamePlatformClient (fetch wrapper)
         -> Supabase (store IDs, statuses, audit logs)
Background Sync (cron/job) -> Next.js route or Edge Function -> GamePlatformClient -> Supabase
```
- `GamePlatformClient`: encapsulate base URL, auth header injection, schema validation, retry/backoff.
- Server routes enforce Supabase auth, manage transactions, and update local state before returning to UI.
- Background sync jobs reconcile local records with Game Platform to detect drift.

## 5. API Surface Mapping
- https://api.metactf.com/integrations/syned/v1/e87feecf8513a3cd34496c9a37aba5fe/docs#/

The current `GamePlatformClient` ([lib/integrations/game-platform/client.ts](../../../lib/integrations/game-platform/client.ts)) implements **10 methods** against the following endpoints:

| Domain                | Game Platform Endpoint                                       | Client method | Notes |
|----------------------|---------------------------------------------------------------|---------------|-------|
| Lookup user          | `GET /users` (query: `syned_user_id`)                         | `getUser` | Idempotency check before creation; returns `metactf_user_status`, `metactf_username`. |
| Create user          | `POST /users` (body: `UserCreate`)                            | `createUser` | The existing coach provisioning path still calls it. |
| Reset password       | `POST /auth/send_password_reset_email`                        | `sendPasswordReset` | Trigger via coach actions (optional). |
| Create team          | `POST /teams` (body: `TeamCreate`)                            | `createTeam` | Needs `syned_coach_user_id`, `syned_team_id`, `division`, `affiliation`. |
| Delete team          | `POST /teams/delete` (body: `{ syned_team_id }`)              | `deleteTeam` | Only callable when team has no members. |
| Assign member        | `POST /users/assign_team`                                     | `assignMemberToTeam` | Body includes `syned_team_id`, `syned_user_id`. |
| Unassign member      | `POST /users/delete_assignment`                               | `unassignMemberFromTeam` | Removes a single roster assignment. |
| List assignments     | `GET /users/get_team_assignments` (query: `syned_team_id`)    | `getTeamAssignments` | Returns `{ assignments, total_count }`. |
| Fetch ODL scores     | `GET /scores/get_odl_scores` (query: optional `syned_user_id`, `after_time_unix`) | `getScores` | `after_time_unix` enables incremental sync. |
| Fetch Flash CTF      | `GET /scores/get_flash_ctf_progress` (query: `syned_user_id`) | `getFlashCtfProgress` | Per-user Flash CTF events; no time filter (see sentinel optimization §22). |

### Request/Response Handling
- All calls include `Authorization: Bearer ${GAME_PLATFORM_API_TOKEN}` (assume bearer until confirmed).
- Use Zod schemas to validate responses (capture actual payloads during sandbox testing and evolve schemas accordingly).
- Standardize error shape: convert non-2xx into `GamePlatformError` with `status`, `code`, `message`, `context`.

## 6. Supabase Schema Changes
- `competitors` table
  - `game_platform_id text` (nullable, unique) stores the verified remote `syned_user_id`. [Competitor schema](../../../supabase/migrations/20251020011615_remote_schema.sql) · [Verified mapping helper](../../../lib/integrations/game-platform/repository.ts)
  - `game_platform_sync_error TEXT` — last error message for UI display.
  - `game_platform_synced_at TIMESTAMP` — last successful sync.
- `teams` table
  - `game_platform_id UUID` — remote `syned_team_id`.
  - `game_platform_synced_at TIMESTAMP`.
- `team_memberships` (if exists)
  - `game_platform_synced_at TIMESTAMP` for assignment-level tracking.
- New table `game_platform_scores`
  - `competitor_id UUID` FK, `score_json JSONB`, `fetched_at TIMESTAMP`, optional derived metrics. *(Legacy aggregate store—kept until dashboards move fully to normalized tables.)*
- New table `game_platform_challenge_solves`
  - Columns: `id` (PK), `syned_user_id`, `metactf_user_id`, `challenge_solve_id`, `challenge_id`, `challenge_title`, `challenge_category`, `challenge_points`, `solved_at`, `source` (`odl`\|`flash_ctf`), `raw_payload JSONB`, `ingested_at TIMESTAMP DEFAULT now()`.
  - Constraints: `UNIQUE (syned_user_id, challenge_solve_id)` and indexes on `(syned_user_id, solved_at DESC)` to dedupe vendor responses and speed resume queries.
- New table `game_platform_flash_ctf_events`
  - Columns: `id` (PK), `syned_user_id`, `metactf_user_id`, `event_id` (vendor identifier or derived hash), `name`, `description`, `challenges_solved`, `score`, `started_at`, `ended_at`, `raw_payload JSONB`, `ingested_at TIMESTAMP DEFAULT now()`.
  - Constraint: `UNIQUE (syned_user_id, event_id)`.
- New table `game_platform_sync_state`
  - Columns: `syned_user_id` (PK), `last_odl_synced_at`, `last_flash_ctf_synced_at`, `last_remote_accessed_at`, `last_attempt_at`, `last_result` (`success`\|`failure`), `error_message` TEXT.
- Migration scripts should backfill existing `game_platform_id` where known, seed sync-state rows for current competitors, and add indexes on all new ID columns.

## 7. Backend Integration Plan

The Coach Dashboard JSON routes for the Game Platform use the shared API response envelope. The team sync POST validates the team ID, applies the resolved roster owner to the team lookup, and checks the actor and dry-run query before making a provider call. [Team sync route](../../../app/api/game-platform/teams/%5Bid%5D/sync/route.ts) · [Acting roster](../../../lib/coaches/acting-roster.ts)

> **As-built note (2026-05-03):** This integration shipped. Files live under `lib/integrations/game-platform/` (not `lib/game-platform/`). The client implements 10 methods (see §5). Service layer is split across `service.ts`, `repository.ts`, `auto-onboard.ts`, plus job handlers in `lib/jobs/handlers/gamePlatform*.ts`.

1. **Client Wrapper (`lib/integrations/game-platform/client.ts`)**
   - Generic `request<T>(config)` handling retries (exponential backoff up to 3 attempts for 5xx/timeouts).
   - Methods: `getUser`, `createUser`, `sendPasswordReset`, `createTeam`, `deleteTeam`, `assignMemberToTeam`, `unassignMemberFromTeam`, `getTeamAssignments`, `getScores`, `getFlashCtfProgress`.
   - Accepts AbortSignal for cancellation and supports structured logging via `logger` option.
2. **Service Layer (`lib/integrations/game-platform/service.ts`)**
   - `onboardCompetitorToGamePlatform` checks the competitor and coach scope, then returns `skipped_sso_jit`. [Service](../../../lib/integrations/game-platform/service.ts)
   - `syncTeamWithGamePlatform` ensures a remote team exists and syncs its roster. A linked team awaiting coach reassignment returns the skip status above. [Team sync service](../../../lib/integrations/game-platform/service.ts)
   - `deleteTeamFromGamePlatform(teamId)` calls MetaCTF API to delete team, skips if not synced, logs errors but doesn't block local deletion.
   - `syncScores(teamId | null)` fetches ODL scores, stores snapshots.
3. **Route Handlers (`app/api/game-platform/...`)**
   - `POST /api/game-platform/competitors/{id}` keeps the owned-row and integration checks and can queue the legacy job. That job reports a skip under Phase 1. [Route](../../../app/api/game-platform/competitors/%5Bid%5D/route.ts) · [Worker](../../../lib/jobs/handlers/gamePlatformOnboardCompetitors.ts)
   - `POST /teams/{id}/sync`: triggered from UI or background to push latest roster.
   - `DELETE /api/teams/{id}` checks that the team has no members. An assistant can delete an unsynced team locally. A head coach or scoped admin follows the existing provider deletion flow before deleting the local record. Provider failures in that flow are logged and local cleanup continues. [Team deletion route](../../../app/api/teams/%5Bid%5D/route.ts)
   - `POST /scores/sync`: cron endpoint for scheduled score ingestion.
4. **Status Calculation**
- After Supabase update, reuse `calculateCompetitorStatus` to set `in_the_game_not_compliant` or `complete` once `game_platform_id` is stored.
   - Consider Supabase trigger to auto-update status on `game_platform_id` change for consistency.

## 8. Frontend Updates
- Competitor list row (in `app/dashboard/page.tsx`)
  - The coach roster shows sign-in pending as a clock dot on the competitor's status pill (eligible competitors awaiting account setup; tooltip explains it). Game handles are no longer shown in the roster (2026-12-05, one-line rows). **Enter the game** sits in the Competitors page toolbar. [Roster columns](../../../components/dashboard/competitor-columns.tsx) · [Competitors page](../../../app/dashboard/page.tsx)
- Team management UI
  - Ensure create/update forms propagate division & affiliation (match Game Platform enum values).
  - When members are added/removed, show inline badge for remote sync status (e.g., `Synced`, `Pending`, `Error`).
- Dashboard Game Platform section
  - Overview cards: total synced competitors, teams, last sync.
  - Leaderboard and trend charts using cached `game_platform_scores` data.
  - Activity log table with recent sync actions/errors.

## 9. Background Jobs & Sync

The application uses a **job queue system** (see [`../operations/supabase-cron-spec.md`](../operations/supabase-cron-spec.md)) where Supabase `pg_cron` enqueues tasks into the `job_queue` table, and a Next.js worker at `/api/jobs/run` processes them. All jobs respect the `job_queue_settings.processing_enabled` flag and can be monitored/retried via Admin Tools.

### Sync run records

Each sync batch (`syncAllCompetitorGameStats`) writes one `game_platform_sync_runs` row: `running` when it starts, then `completed` with its counts. A failure for one competitor is caught and counted. A failed competitor list marks the row `failed` with that error. Any other throw is caught by `settleSyncRunOnFailure` ([sync-run.ts](../../../lib/integrations/game-platform/sync-run.ts)), which marks the row `failed` with "Sync run failed: unexpected error" and the error's class name, then rethrows so the job fails. The error's own message is not stored. Only a row still `running` is settled, so an outcome already recorded is kept.

A row with status `failed` and the message "Abandoned: the run never recorded an outcome (settled 2026-12-08)" is a left-over from before that handler existed. Migration `20261208230000_settle_abandoned_game_platform_sync_runs.sql` settled the rows that were `running` and started before 2026-12-01 (1,411 in production, started 2025-10-03 to 2026-06-08) and left `completed_at` null.

A row can still stay `running` if the function is stopped before the handler runs (a platform timeout, for example) or if the settling update itself fails.

### Job Types

#### 1. Incremental Challenge Solves Sync (`game_platform_sync`)
- **Schedule**: Every 30 minutes
- **Handler**: `lib/jobs/handlers/gamePlatformSync.ts`
- **Purpose**:
  - Fetches only new challenge solves using `after_time_unix` parameter from `game_platform_sync_state.last_odl_synced_at`
  - Stores detailed solve records in `game_platform_challenge_solves` and `game_platform_flash_ctf_events`
  - Sets `needs_totals_refresh = true` flag for competitors with new activity
  - Syncs team rosters with MetaCTF platform
- **Performance**: Fast & serverless-friendly (completes in seconds, only fetches incremental data)

#### 2. Totals Refresh Sweep (`game_platform_totals_sweep`)
- **Schedule**: Hourly (top of the hour)
- **Handler**: `lib/jobs/handlers/gamePlatformTotalsSweep.ts`
- **Cron Config**: `supabase/migrations/20250930_game_platform_totals_sweep_cron.sql`
- **Purpose**:
  - Queries competitors where `needs_totals_refresh = true`
  - Fetches fresh aggregate totals from MetaCTF (without `after_time_unix`)
  - Updates `game_platform_stats` with accurate totals (`challenges_completed`, `total_score`, `monthly_ctf_challenges`)
  - Clears `needs_totals_refresh` flag on success
  - Processes batch of 100 competitors per run (configurable via payload)
- **Crash Resistance**: Unflushed flags picked up by next run; failed competitors logged and can be retried
- **Efficiency**: Typically processes only ~0-50% of competitor population (those with new activity)

#### 3. Job Queue Cleanup
- **Schedule**: Daily at 03:15 UTC
- **Purpose**: Archives succeeded/cancelled jobs older than 14 days to keep queue healthy

### Job Queue Worker

- **Endpoint**: `/api/jobs/run`
- **Authentication**: Shared secret in `JOB_QUEUE_RUNNER_SECRET` env var
- **Trigger**: Supabase cron calls worker, which claims and processes pending jobs
- **Observability**:
  - Admin Tools UI shows real-time queue state
  - Structured logging per job (id, attempts, duration)
  - Sentry integration for repeated failures
  - Cron health modal displays execution history

### Manual Triggers

Admins can manually trigger syncs via Admin Tools:
- Enqueue immediate sync: `{ taskType: 'game_platform_sync', payload: { dryRun?: boolean, coachId?: string } }`
- Force totals refresh: `{ taskType: 'game_platform_totals_sweep', payload: { batchSize?: number } }`

### Retry Strategy

- Jobs automatically retry on failure with exponential backoff (default: 5 minute delay)
- Max 3-5 attempts (configurable per job type)
- Failed jobs remain in queue for manual investigation/replay
- Retry controls available in Admin Tools job detail modal

## 10. Error Handling & Observability
- Log each external call with context (`competitorId`, `teamId`) and redacted payloads.
- On failures, update the relevant `game_platform_sync_error` and surface to UI with remediation guidance.
- Integrate with existing monitoring (Sentry) to capture exceptions thrown by service layer.
- Add admin-only page to view sync backlog and force retries.

## 11. Security Considerations
- Store API token in environment (`GAME_PLATFORM_API_TOKEN`), inject via Next.js runtime config, never expose to client.
- Validate inputs against Supabase data before hitting external API to prevent tampering.
- Rate limit coach-triggered sync endpoints to avoid accidental abuse.
- Audit logging: record who triggered manual sync actions (user id, timestamp).

## 12. Testing Strategy
- **Unit Tests**: Mock `fetch` in `GamePlatformClient`; assert correct headers, retries, and error mapping.
- **Service Tests**: Use Supabase test harness or in-memory substitute to ensure status transitions and DB writes.
- **Route Tests**: Next.js Route Handler tests verifying auth gating and payload validation.
- **UI Tests**: Playwright scenarios for enabling/disabling the button, successful sync, and error state display.
- **Manual QA** verifies first SkillBit sign-in with the test organization and checks existing team creation, roster edits and score polling separately. [Phase 1 release checks](../../superpowers/plans/2026-12-05-student-identity-phase1.md#release-check-after-all-tasks-merge-production)

## 13. Deployment & Rollout
- Feature flag the Game Platform integration (e.g., `NEXT_PUBLIC_GAME_PLATFORM_ENABLED`) to allow progressive rollout.
- Migrate database ahead of code deploy; run data backfills to attach existing external IDs.
- Deploy client + API wrapper, release to internal testers, monitor logs.
- After validation, enable feature for all coaches and communicate workflow changes.
- For Phase 1, verify the new SAML launch with the SkillBit Labs test organization. Existing competitor onboarding backfill jobs settle as skipped. [Release checks](../../superpowers/plans/2026-12-05-student-identity-phase1.md#release-check-after-all-tasks-merge-production) · [Worker](../../../lib/jobs/handlers/gamePlatformOnboardCompetitors.ts)

## 14. Open Questions
1. Confirm the expected `Authorization` scheme and token lifecycle (expiry, refresh).
2. Determine whether GET endpoints truly accept JSON bodies; adjust client if query params required.
3. Is there an endpoint for updating/deleting teams or removing team assignments? If not, plan remediation steps.
4. Clarify ODL score payload structure to define schema and scoreboard calculations.
5. Are there rate limits or concurrency constraints we must respect when syncing large rosters?

## 15. Historical implementation checklist

This records implementation before the student SAML cutover. The Phase 1 section above governs competitor sign-in.
- [x] Obtain API credentials and sample payloads from SynED/MetaCTF.
- [x] Implement `GamePlatformClient` scaffold with integration smoke tests.
- [x] Ship Supabase migrations for new columns/tables and update status triggers.
- [x] Build competitor onboarding route + UI changes behind feature flag.
- [x] Integrate team sync service into team CRUD + membership flows.
- [x] Schedule initial background jobs for synchronization (scores, roster reconciliation) with observability hooks.
- [x] Finalize response schemas based on live payload captures and update validators.
- [ ] Complete integration/QA runbook and document rollback steps.
- [x] Scaffold Game Platform dashboard UI shell.
- [x] Apply final visual/styling tweaks and bind live data to dashboard components.
- [x] **Cron Jobs Management UI** - Admin Tools interface for viewing, creating, toggling, and editing Supabase pg_cron jobs.

## 16. Game Platform Dashboard Layout
- Vision: deliver a single-column analytics hub (no inner sidebar) that mirrors the high-tech aesthetic used in `app/dashboard/admin-tools/analytics/page.tsx` while remaining coach-friendly.
- Global KPIs: five StatCards across the top (Active on Platform, Registered Competitors, Team Enrollment, Total Challenges Solved, Monthly CTF Participation) with value, delta, and sparkline trends.
- Performance Row: left leaderboard table for "Challenges Done" with search/sort, right monthly CTF chart (toggle between pace and absolute scores) sharing the same filters.
- Teams Matrix: responsive grid of team tiles summarizing average scores, solved challenges, last sync; selecting a tile opens a drawer with member breakdown and quick actions (reassign, reset password).
- Access & Alerts: horizontal card duo listing onboarding/sync issues and inactive logins so coaches can triage access problems.
- Activity Timeline: bottom chart enumerating platform events (registrations, team edits, challenge streaks) with a full-screen option for deeper analysis.
- Filters & Responsiveness: stick to top-of-page filters (coach, division, date range) and reuse existing card/table primitives from the admin analytics page to ensure visual cohesion.
- Checklist
  - [x] Scaffold React components (`GlobalStats`, `Leaderboard`, `TeamsGrid`, `AlertsPanel`, `Timeline`) under `app/dashboard/game-platform/` using placeholder data.
  - [x] Wire components to real services once API payloads are confirmed; incorporate loading/error states and "last updated" metadata.

## 17. MetaCTF API Update – Historical Refactoring Plan

The completed provisioning checklist records the earlier integration. The Phase 1 section above specifies current competitor sign-in.

### 17.1 API Contract Deltas (Dec 2024)
- `GET /integrations/syned/v1/users`: new lookup by `syned_user_id`; response includes `metactf_user_status` and `metactf_username`.
- `POST /integrations/syned/v1/teams`: payload now requires `syned_team_id`, `division`, and `affiliation` in addition to coach and team name.
- `GET /integrations/syned/v1/users/get_team_assignments`: uses query params (optional `syned_team_id`) and returns `{ assignments, total_count }`.
- `GET /integrations/syned/v1/scores/get_flash_ctf_progress`: new feed exposing Flash CTF event details per user.
- `UserCreate` schema tightened (non-null `first_name`, `last_name`, `email`, `role`, `syned_user_id`); no documented password-reset endpoint in the spec.
- Responses for some `GET` endpoints are declared as HTTP 201; confirm expected status codes before hard-coding.

### 17.2 Phase 1 – Contract Alignment & Client Surface
- [x] Regenerate API type definitions from `metactf-openapi.json`; update Zod schemas and TypeScript interfaces in `GamePlatformClient`.
- [x] Extend client methods for `getUser` and `getFlashCtfProgress`; update existing methods with new required fields and response shapes.
- [x] Normalize HTTP status handling (treat 200/201 as success) and ensure bearer auth configuration matches published scheme.
- [x] Decision gate: confirm payload requirements (`division`, `affiliation`, enumerated `role`) with product owner and vendor; sign off before touching services.

### 17.3 Phase 2 – Service Layer & Data Sync
- [x] Update `onboardCompetitor` flow to populate `UserCreate` fields (map division/affiliation, coach linkage, guard against missing school/region IDs).
- [x] Adjust team sync orchestration to send `syned_team_id` and persist returned `metactf_team_id` / `metactf_coach_id` for reconciliation.
- [x] Replace ad-hoc roster reconciliation with `getTeamAssignments` call; fan out diffs to Supabase and emit structured sync logs.
- [x] Introduce `GamePlatformService.getRemoteUser` for idempotency checks before user creation.
- [x] Decision gate: validate end-to-end happy paths in staging (user + team provisioning, roster assign) before shipping migrations/feature flag updates.

### 17.4 Phase 3 – Scores & Dashboard Enhancements
- [x] Extend background score jobs to call both `get_odl_scores` and `get_flash_ctf_progress`; persist flash CTF payloads (`flash_ctfs` array) in new table or JSON column.
- [x] Surface Flash CTF metrics on the dashboard (timeline and alerts panels) with guards for empty payloads.
- [x] Update Supabase schema proposal to include `metactf_user_status`, `metactf_username`, and flash CTF structures where needed.
- [x] Decision gate: analytics/UX review to confirm dashboard additions align with coach needs before enabling UI changes.

### 17.5 Phase 4 – Testing, Ops, and Rollout
- [ ] Refresh integration tests to mirror new schemas (user/team create, team assignments, scores, flash CTF).
- [ ] Add regression tests for status normalization (201 vs 200) and optional query params.
- [ ] Update runbook with new endpoints, troubleshooting steps for Flash CTF sync, and vendor escalation paths.
- [ ] Coordinate deployment checklist (migrations, feature flags, background jobs) and schedule post-launch monitoring window.
- [ ] Decision gate: stakeholder sign-off on test results and runbook updates prior to production rollout.

## 19. MetaCTF API Enhancements Backlog

### 19.1 Team Deletion Support ✅ **COMPLETED 2025-09-30**
- **Requirement**: Provide an endpoint to archive or delete a team so roster removals in Coach Dashboard can propagate upstream without manual cleanup steps.
- **MetaCTF Solution**: Added `POST /integrations/syned/v1/teams/delete` endpoint accepting `{ syned_team_id: string }`.
- **Implementation**:
  - Added `deleteTeam()` method to `GamePlatformClient` ([lib/integrations/game-platform/client.ts:190](lib/integrations/game-platform/client.ts:190))
  - Added `deleteTeamFromGamePlatform()` service function ([lib/integrations/game-platform/service.ts:470](lib/integrations/game-platform/service.ts:470))
  - Updated `DELETE /api/teams/[id]` endpoint to:
    - Validate team has no members (backend enforcement)
    - Call MetaCTF API before local deletion
    - Log errors but continue with local cleanup (graceful degradation)
  - Team deletion triggers when coach deletes team in teams management (UI enforces "no members" constraint)
- **Result**: Teams lifecycle fully synchronized between Coach Dashboard and MetaCTF platform

### 19.2 ODL & Flash CTF Incremental Sync ✅ **COMPLETED 2025-09-30**
- **Requirement**: Add timestamp parameter to only extract records created after specified time to reduce bandwidth and improve performance.
- **MetaCTF Solution**: Added `after_time_unix` (optional integer) parameter to `GET /integrations/syned/v1/scores/get_odl_scores` endpoint.
- **Architecture**: Two-phase sync with separate Supabase cron jobs for serverless optimization

  **Job 1: Incremental Challenge Solves Sync** (runs every 30 minutes)
  - Fetches only new challenge solves using `after_time_unix` from `game_platform_sync_state.last_odl_synced_at`
  - Stores detailed solve records in `game_platform_challenge_solves` and `game_platform_flash_ctf_events`
  - Sets `needs_totals_refresh = true` flag for competitors with new activity
  - Fast & serverless-friendly (completes in seconds)

  **Job 2: Totals Refresh Sweep** (runs hourly)
  - Queries competitors where `needs_totals_refresh = true`
  - Fetches fresh aggregate totals (without `after_time_unix`) for flagged competitors only
  - Updates `game_platform_stats` with accurate totals (`challenges_completed`, `total_score`, `monthly_ctf_challenges`)
  - Clears `needs_totals_refresh` flag on success
  - Crash-resistant: unflushed flags picked up by next run
  - Typically processes small batch (<50% of population)

- **Implementation**:
  - Updated `GetScoresPayload` interface to include `after_time_unix` parameter ([lib/integrations/game-platform/client.ts:52](lib/integrations/game-platform/client.ts:52))
  - Modified `getScores()` method to pass `after_time_unix` as query parameter ([lib/integrations/game-platform/client.ts:202](lib/integrations/game-platform/client.ts:202))
  - Updated `syncCompetitorGameStats()` to:
    - Retrieve `last_odl_synced_at` from sync state table
    - Convert to Unix timestamp and pass to API
    - Store only challenge solve details (not totals)
    - Set `needs_totals_refresh` flag when new solves detected
  - Added `refreshCompetitorTotals()` function to fetch and update aggregate totals
  - Added `sweepPendingTotalsRefresh()` function to process all flagged competitors
  - Created `/api/internal/sync-totals` route for totals sweep cron job
  - Database migration: Added `needs_totals_refresh` boolean column + index to `game_platform_sync_state` table

- **Job Queue Configuration**:

  The application uses a job queue system (see [`../operations/supabase-cron-spec.md`](../operations/supabase-cron-spec.md)) where Supabase cron enqueues tasks that are processed by the app worker at `/api/jobs/run`.

  **Migration**: `supabase/migrations/20250930_game_platform_totals_sweep_cron.sql`
  ```sql
  -- Totals refresh sweep (hourly at :00)
  select cron.schedule(
    job_name => 'game_platform_totals_sweep_hourly',
    schedule => '0 * * * *',
    command  => $$
      select public.job_queue_enqueue(
        p_task_type := 'game_platform_totals_sweep',
        p_payload := '{}'::jsonb,
        p_run_at := now(),
        p_max_attempts := 3
      );
    $$
  );
  ```

  **Note**: The incremental sync job (`game_platform_sync`) already exists and runs every 30 minutes. The new `game_platform_totals_sweep` job complements it by refreshing aggregate totals for flagged competitors.

- **Performance Benefits**:
  - **Bandwidth reduction**: Only fetch new challenge solves (after 100+ solves, only 1-2 new records vs full dataset)
  - **Selective refresh**: Only refresh totals for ~0-50% of competitors with new activity
  - **Serverless-optimized**: Both jobs complete in seconds, respecting platform constraints
  - **Scalability**: Performance improves as population grows (smaller % active each sync)
  - **Accuracy**: Totals always come from MetaCTF source of truth, not calculations

- **Crash Resistance**:
  - Refresh flags persisted in database, not memory
  - Failed syncs don't advance timestamps, will retry from same point
  - Sweep job recovers unflushed flags from previous crashes
  - Can manually set `needs_totals_refresh = true` from other app areas

- **Result**: Efficient, resilient sync architecture that scales with growing competitor population while maintaining data accuracy

## 20. Production Scaling: Batched Sync Architecture

> **Status (2026-05-03): NOT YET IMPLEMENTED.** Flash CTF sentinel optimization (Section 22) and incremental ODL sync (Section 21) have shipped, but the rotating batch sync described below is still a forward-looking plan. There is no `lib/integrations/game-platform/batching.ts` in the tree, and `game_platform_sync_runs` does not include `batch_number`/`batch_size`/`total_batches` columns. Treat this section as design-future, not as-built.

### 20.1 Problem Statement

The current sync implementation queries the game platform API for **all competitors** on every sync run, even when only a small subset has new activity. While the global timestamp optimization reduces data transfer (only fetching new challenges), we still make N API calls for N competitors.

**Performance concerns at scale:**
- **Current**: 300 competitors = 300 ODL API calls every 30 minutes = 14,400 calls/day
- **Flash CTF**: Optimized via sentinel user (Section 22) = 48 calls/day
- **Rate limits**: MetaCTF may impose limits (TBD - need vendor confirmation)
- **Serverless constraints**: Next.js/Vercel has execution time limits per request
- **Database load**: Processing all competitors creates unnecessary DB queries

### 20.2 Proposed Solution: Rotating Batch Sync

Instead of syncing all competitors simultaneously, **rotate through the population in batches**, ensuring everyone gets synced within a reasonable window (e.g., 2-4 hours).

**Architecture:**
- Divide competitors into batches (50-100 per batch)
- Each sync run processes one batch
- Track batch cursor in `game_platform_sync_runs` table
- When all batches complete, reset cursor and repeat

**Example with 400 competitors:**
- Batch size: 50 competitors
- Total batches: 8
- Sync frequency: 30 minutes
- Full cycle time: 4 hours (8 batches × 30 min)
- Each competitor syncs every 4 hours

### 20.3 Implementation Plan

#### Phase 1: Batch Infrastructure (Week 1)
**Goal**: Add batching capability without changing current behavior

**Tasks:**
1. Add batch tracking to `game_platform_sync_runs` table:
   ```sql
   ALTER TABLE game_platform_sync_runs ADD COLUMN batch_number INTEGER DEFAULT 0;
   ALTER TABLE game_platform_sync_runs ADD COLUMN batch_size INTEGER DEFAULT 100;
   ALTER TABLE game_platform_sync_runs ADD COLUMN total_batches INTEGER DEFAULT 1;
   ```

2. Add helper function to calculate batches:
   ```typescript
   // lib/integrations/game-platform/batching.ts
   export function calculateBatchBounds(
     totalCompetitors: number,
     batchSize: number,
     currentBatch: number
   ): { offset: number; limit: number };
   ```

3. Update `syncAllCompetitorGameStats` to accept batch parameters:
   ```typescript
   // Optional batch params - if not provided, syncs all (backward compatible)
   export interface SyncAllCompetitorStatsParams {
     // ... existing params
     batchNumber?: number;
     batchSize?: number;
   }
   ```

4. **Testing**: Run with `batchSize=10` to verify batching logic without production impact

**Deployment**: Deploy infrastructure changes, run in "single batch mode" (batch 0, size = all competitors)

**Success Criteria**: ✅ All tests pass, sync behavior unchanged, batch tracking fields populated

---

#### Phase 2: Batch Rotation Logic (Week 2)
**Goal**: Implement batch cursor rotation

**Tasks:**
1. Add batch cursor retrieval logic:
   ```typescript
   async function getNextBatch(supabase): Promise<{ batchNumber: number; batchSize: number }> {
     // Get last sync run
     // If last batch was N, return N+1
     // If N+1 exceeds total batches, return 0 (restart cycle)
   }
   ```

2. Update sync job handler to use batch cursor:
   ```typescript
   // lib/jobs/handlers/gamePlatformSync.ts
   export const handleGamePlatformIncrementalSync: JobHandler<'game_platform_incremental_sync'> = async (job, ctx) => {
     const batchInfo = await getNextBatch(ctx.supabase);

     await syncAllCompetitorGameStats({
       ...ctx,
       batchNumber: batchInfo.batchNumber,
       batchSize: batchInfo.batchSize,
     });
   };
   ```

3. Add configuration:
   ```bash
   # .env
   GAME_PLATFORM_SYNC_BATCH_SIZE=50  # Competitors per batch
   ```

4. **Testing**:
   - Manual test with `BATCH_SIZE=5` and 22 test competitors
   - Verify 5 batches complete full rotation
   - Confirm each competitor synced exactly once per cycle

**Deployment**:
- Start with conservative batch size (100)
- Monitor for 48 hours
- Verify all competitors sync within expected window

**Success Criteria**:
- ✅ Each batch processes correct subset
- ✅ Cursor rotates through all competitors
- ✅ No competitors skipped or double-synced

---

#### Phase 3: Smart Prioritization (Week 3)
**Goal**: Sync active users more frequently than inactive ones

**Tasks:**
1. Add activity scoring:
   ```sql
   -- Migration: Add activity score to competitors
   ALTER TABLE competitors ADD COLUMN game_platform_activity_score INTEGER DEFAULT 0;

   -- Calculated from:
   -- - Days since last activity (from game_platform_sync_state.last_remote_accessed_at)
   -- - Total challenges in last 30 days
   -- - Flash CTF participation
   ```

2. Implement tiered sync frequencies:
   ```typescript
   enum SyncTier {
     HIGH = 'high',      // Active users: every 30 min (batches 0-2)
     MEDIUM = 'medium',  // Moderate: every 2 hours (batches 3-6)
     LOW = 'low'         // Inactive: every 8 hours (batches 7-10)
   }
   ```

3. Update batch selection to honor tiers:
   ```typescript
   function selectBatchCompetitors(
     allCompetitors: Competitor[],
     batchNumber: number,
     batchSize: number
   ): Competitor[] {
     // Sort by tier first, then round-robin within tier
     // Ensures high-priority users sync more frequently
   }
   ```

4. **Testing**:
   - Create test dataset with 10 active, 30 moderate, 60 inactive users
   - Verify active users sync 16x more frequently than inactive

**Deployment**:
- Enable prioritization for subset of users (A/B test)
- Monitor sync freshness by tier
- Roll out to 100% if metrics improve

**Success Criteria**:
- ✅ Active users average <1 hour sync lag
- ✅ Inactive users sync within 8-hour SLA
- ✅ Overall API call volume reduced 30-40%

---

#### Phase 4: Monitoring & Tuning (Week 4)
**Goal**: Add observability and self-tuning

**Tasks:**
1. Add sync run telemetry:
   ```typescript
   interface SyncRunMetrics {
     batchNumber: number;
     competitorsProcessed: number;
     competitorsWithNewData: number;
     apiCallCount: number;
     duration: number;
     errors: number;
   }
   ```

2. Create admin dashboard panel:
   - Batch completion timeline (bar chart showing batches 0-N over time)
   - Sync lag histogram (how fresh is each competitor's data?)
   - API usage graph (calls per hour, identify spikes)
   - Error rate by batch

3. Add auto-tuning recommendations:
   ```typescript
   // If >80% of batches return empty results, increase batch size
   // If API errors spike, decrease batch size
   // If sync lag exceeds SLA, add more batches per cycle
   ```

4. **Testing**: Run for 1 week, collect metrics, validate accuracy

**Deployment**: Dashboard available to admins, auto-tuning disabled initially

**Success Criteria**:
- ✅ Dashboard shows real-time sync health
- ✅ Alerts fire when sync lag exceeds thresholds
- ✅ Tuning recommendations match manual analysis

---

### 20.4 Rollback Plan

Each phase is backward-compatible and can be disabled via feature flag:

```bash
# .env
GAME_PLATFORM_BATCH_SYNC_ENABLED=false  # Reverts to sync-all behavior
GAME_PLATFORM_PRIORITIZATION_ENABLED=false  # Disables tiered sync
```

**Emergency rollback**: Set both flags to `false`, redeploy

### 20.5 Success Metrics

Track these KPIs before/after each phase:

| Metric | Baseline (Current) | Target (Phase 3) |
|--------|-------------------|------------------|
| API calls per sync | 300-400 | 50-100 |
| Sync duration | 30-60 sec | 5-10 sec |
| Average data freshness | <30 min | <2 hours |
| Active user freshness | <30 min | <30 min (maintained) |
| API error rate | <1% | <0.5% |

### 20.6 Open Questions for Product/Engineering

1. **Sync SLA**: What's acceptable staleness for inactive users? (Proposed: 8 hours)
2. **Batch size**: Start conservative (100) or aggressive (50)? Depends on API rate limits
3. **Activity scoring**: Use simple "days since last activity" or complex ML model?
4. **MetaCTF rate limits**: Need vendor confirmation on API quotas
5. **Manual refresh**: Should coaches be able to force immediate sync for specific competitors?

### 20.7 Dependencies & Prerequisites

- ✅ Global sync timestamp (completed)
- ✅ Sync run tracking table (completed)
- ✅ Selective totals refresh (completed)
- ⏳ Vendor confirmation on rate limits (pending)
- ⏳ Load testing against MetaCTF staging environment (pending)

### 20.8 Timeline Estimate

- **Phase 1**: 3-5 days (infrastructure)
- **Phase 2**: 3-5 days (rotation logic)
- **Phase 3**: 5-7 days (prioritization)
- **Phase 4**: 3-5 days (monitoring)
- **Total**: 3-4 weeks for full implementation

**Recommended approach**: Deploy Phase 1-2 before user launch, defer Phase 3-4 based on actual usage patterns

---

## 21. Bug Fix: Incremental Sync Reporting (2025-10-03)

### 21.1 Problem

Incremental sync was incorrectly reporting all competitors as "synced" even when they had no new activity:
```
{ total: 22, synced: 22, skipped: 0 }  // ❌ Wrong - only 1 had new data
```

Expected behavior after adding 1 new challenge:
```
{ total: 22, synced: 1, skipped: 21 }  // ✅ Correct
```

### 21.2 Root Cause

Incremental sync cached the full `challenge_solves` array on every run and never re-applied the `after_time_unix` cursor. Even though the live MetaCTF API filters results correctly, our local processing treated previously ingested solves as "new" because we were comparing against the unfiltered cache.

### 21.3 Fix Applied

**Client & Service Updates** ([lib/integrations/game-platform/client.ts](../../../lib/integrations/game-platform/client.ts), [service.ts](../../../lib/integrations/game-platform/service.ts)):

1. Ensure `after_time_unix` is always forwarded to the vendor API and respected when normalizing responses.
2. Filter cached solves by `after_time_unix` before we compare them to determine whether new data exists:
   ```typescript
   if (afterTimeUnix && scores.challenge_solves) {
     scores.challenge_solves = scores.challenge_solves.filter(
       (solve) => solve.timestamp_unix > afterTimeUnix
     );
   }
   ```
3. Detect new activity using the filtered array only, so historical rows no longer trigger a `synced` result.

**Sync Service Updates** ([lib/integrations/game-platform/service.ts](../../../lib/integrations/game-platform/service.ts)):

Modified new data detection to only check ODL solves (which are now properly filtered by the API):
```typescript
// Return 'synced' only if we actually found new data
// Note: We only check ODL solves here because the API filters by after_time_unix.
// Flash CTF data is not filtered by the API, so we sync it opportunistically.
const hasNewData = hasNewOdlSolves;

return {
  competitorId,
  status: hasNewData ? 'synced' : 'skipped_no_new_data',
};
```

### 21.4 Testing

Validated against a clean Supabase snapshot with the live MetaCTF integration enabled:

1. Run incremental sync with no new activity → expect `synced: 0, skipped: 22`
2. Add 1 challenge for 1 competitor via MetaCTF
3. Run incremental sync → expect `synced: 1, skipped: 21`
4. Confirm totals refresh only processes the competitor flagged with `needs_totals_refresh = true`

### 21.5 Impact on Production

**MetaCTF API Behavior**: Confirmed with vendor that the API filters by `after_time_unix`; our integration now mirrors that behavior exactly.

**Performance Impact**: With proper filtering:
- **Before**: 22 competitors × 48 syncs/day = 1,056 "false positive" syncs
- **After**: Only competitors with actual new activity trigger totals refresh
- **Savings**: ~99% reduction in unnecessary totals calculations during low-activity periods

---

## 22. Flash CTF Sentinel Optimization (2025-10-03)

### 22.1 Problem

Flash CTF events are **monthly** and **global** (if one user can participate, all users can). However, the Flash CTF API endpoint doesn't support `after_time_unix` filtering, so it always returns all historical events for a user.

**Before optimization**: Every sync made Flash CTF API calls for all competitors:
- 22 competitors × 48 syncs/day = **1,056 Flash CTF API calls/day**
- 99% of these calls returned the same historical data (no new events)

### 22.2 Solution: Sentinel User Detection

Since Flash CTF events are global, we only need to check **one user** to detect new events:

1. **Sentinel Check** (before competitor loop):
   - Pick first competitor as "sentinel user"
   - Fetch their Flash CTF events
   - Compare event IDs against known events in database
   - If new event detected → sync Flash CTF for ALL users
   - Otherwise → skip Flash CTF API calls entirely

2. **Conditional Flash CTF Sync**:
   - Pass `skipFlashCtfSync` flag to `syncCompetitorGameStats()`
   - Only fetch Flash CTF data if flag is `false`
   - Maintains backward compatibility for standalone syncs

### 22.3 Implementation

**Sentinel Detection** ([lib/integrations/game-platform/service.ts](../../../lib/integrations/game-platform/service.ts#L1231-L1274)):

```typescript
// Sentinel user detection for Flash CTF events
let hasNewFlashCtfEvent = false;

if (competitors && competitors.length > 0) {
  const sentinelUser = competitors[0];

  const sentinelFlash = await resolvedClient.getFlashCtfProgress({
    syned_user_id: sentinelUser.game_platform_id!,
  });

  const sentinelEventIds = (sentinelFlash?.flash_ctfs || [])
    .map((e: any) => e.event_id)
    .filter(Boolean);

  if (sentinelEventIds.length > 0) {
    const { data: knownEvents } = await statsClient
      .from('game_platform_flash_ctf_events')
      .select('event_id')
      .in('event_id', sentinelEventIds);

    const knownEventIds = new Set((knownEvents || []).map((e: any) => e.event_id));
    const newEventIds = sentinelEventIds.filter((id: string) => !knownEventIds.has(id));

    if (newEventIds.length > 0) {
      hasNewFlashCtfEvent = true;
      logger?.info?.(`✨ New Flash CTF event(s) detected: ${newEventIds.join(', ')}`);
    }
  }
}

// Pass flag to each competitor sync
skipFlashCtfSync: !hasNewFlashCtfEvent
```

**Conditional API Call** ([lib/integrations/game-platform/service.ts](../../../lib/integrations/game-platform/service.ts#L805-L816)):

```typescript
let flash: any = null;

// Only fetch Flash CTF data if sentinel detected new events
if (!skipFlashCtfSync) {
  try {
    flash = await resolvedClient.getFlashCtfProgress({ syned_user_id: synedUserId });
  } catch (err: any) {
    // Handle errors...
  }
}
```

### 22.4 Performance Impact

**API Call Reduction**:
- **Before**: 22 Flash CTF calls per sync
- **After**: 1 sentinel call + 0-22 calls (only if new event)
- **Typical case** (no new events): 1 call instead of 22 = **95% reduction**
- **New event case**: 1 + 22 = 23 calls (acceptable once/month)

**Example: 300 Competitors, 48 Syncs/Day**:
- **Before**: 300 × 48 = 14,400 Flash CTF API calls/day
- **After (no new events)**: 48 sentinel calls/day = **99.7% reduction**
- **After (new event detected)**: 48 + (300 × 1) = 348 calls = **97.6% reduction** (only happens once/month)

### 22.5 Integration with Batching Plan

This optimization is **complementary** to the batching architecture (Section 20):

**Phase 0** (Pre-batching):
- ✅ Sentinel Flash CTF detection (implemented)
- ✅ Incremental ODL sync with `after_time_unix` (implemented)

**Phase 1-4** (Batching):
- Sentinel check remains at batch level (1 call per batch rotation)
- When new Flash CTF detected → all batches include Flash CTF sync for that rotation cycle
- Flash CTF sync flag persists for ~1 day to ensure all competitors processed

**Combined Savings** (300 competitors, batches of 50):
- **Daily syncs**: 48 batch rotations
- **ODL calls**: 300 incremental syncs (filtered by `after_time_unix`)
- **Flash CTF calls**: 48 sentinel checks + 0-300 full syncs (only when new event)
- **Total API calls/day**: ~350 (vs 14,400 without optimizations) = **97.6% reduction**

---

## 23. Work Based Learning Hours Report (2026-07-03)

The report under Coach Tools (`/dashboard/work-based-learning-hours`) estimates students’ platform engagement time for the resolved roster owner. The online report matches the workbook Detail sheet. For an active assistant, the report uses the head coach’s roster, display name and school. [Report route](../../../app/api/coach-reports/work-based-learning-hours/route.ts) · [Workbook route](../../../app/api/coach-reports/work-based-learning-hours/export/route.ts)

- **RPC:** `get_work_based_learning_hours(p_synced_user_ids text[], p_start timestamptz, p_end timestamptz, p_gap_minutes int=30, p_tail_minutes int=10, p_orphan_minutes int=15, p_ctf_regular_minutes int=120, p_ctf_mayors_minutes int=210, p_mayors_name text='Inland Empire Mayors Cyber Cup 2026')` → `(synced_user_id, segment, activity, solves, sessions, minutes)`. `LANGUAGE sql STABLE`, GRANTed to `authenticated, service_role`. Migration `20260703160613_work_based_learning_hours_rpc.sql` (applied to prod 2026-07-03; file re-versioned to production's recorded version on 2026-12-01).
- **Estimation model.** On-Demand time = sessionize `source='odl'` solves per canonical challenge type: a gap > 30 min starts a new session; a session of ≥2 solves = (last − first) + 10 min; a lone solve (orphan) = 15 min. Flash CTF time = per event with `challenges_solved > 0`, credit the FULL event window (Inland Empire Mayors Cyber Cup = 3.5 h; every other/regular monthly Flash CTF = 2 h). The 2 h / 3.5 h windows are **rule-based** because `game_platform_flash_ctf_events.ended_at` is not recorded. All assumptions are RPC parameters (defaults above).
- **Invariants.** Sessionize on `solved_at`, never `created_at` (which is sync-ingest time). Read the solves/events tables via the service-role stats client + this RPC (RLS + PostgREST 1000-row cap) — never a broad `.select()`. **Coach scoping is per `coach_id` only; there is no county/`school_geo` logic anywhere in the feature.** `flash_ctf_events.challenges_solved` reconciles 1:1 with `source='flash_ctf'` solve counts.
- **Surfaces.** Pure helpers `lib/integrations/game-platform/work-based-learning-hours.ts` (types, `groupWblRows`, `summarizeWbl`, `fetchWblRows`, `divisionLabel`) + period presets `lib/reports/wbl-periods.ts` (default 2025–26 school year; Fall/Spring/All-time) + shared loader `lib/reports/work-based-learning-hours.ts` (`loadWblReport`) + ExcelJS builder `lib/reports/wbl-workbook.ts` (4 sheets incl. a required **Methodology** sheet for submission legitimacy). Routes: `GET /api/coach-reports/work-based-learning-hours` (JSON) and `…/export` (xlsx). Admin act-as via the `admin_coach_id` cookie, same as the dashboard. The page shows the totals in a count strip; its tooltips state the estimation rules from `DEFAULT_WBL_PARAMS` (`components/game-platform/wbl/wbl-hints.ts`). Verified live all-time total ≈ 2,345.1 h for the Riverside + San Bernardino population (On-Demand 1,338.1 h + Flash CTF 1,007.0 h).

---

**Earlier verification:** 2026-12-01 for the onboarding and team handoffs, game activity scope, and report projection using synthetic application tests and local replay. The verified admin roster session and exact P11 mapping and sync-state projections were checked locally. Hosted roster preview verification follows P11. Earlier verification 2026-05-03 against commit `5b49f3ef`. 2026-12-02: the per-route conversion was rolled back (see docs/superpowers/specs/2026-12-02-central-data-access-and-rollback-design.md).
**Notes:** Verified client surface (10 methods), retry config (3 attempts), env vars (`GAME_PLATFORM_API_TOKEN`, `GAME_PLATFORM_API_BASE_URL`), and sync-job structure against `lib/integrations/game-platform/*` and `lib/jobs/handlers/gamePlatform*`. Updated §5 API surface to include `getUser`, `unassignMemberFromTeam`, `getFlashCtfProgress`. Added as-built note in §7 (paths live under `lib/integrations/game-platform/`, not `lib/game-platform/`). Flagged §20 (batched sync) as design-future — no `batching.ts` exists yet and `game_platform_sync_runs` lacks the proposed batch columns. The server workload helper now supplies scoped data access in the service. [Service](../../../lib/integrations/game-platform/service.ts) · [Central workload client](../../../lib/supabase/server.ts)

B7c verification on 2026-12-03 covered coach and acting-coach ownership queries and the response envelope.

**Last verified:** 2026-12-08 for the sync run failure handler with unit tests ([tests](../../../lib/integrations/game-platform/sync-run.test.ts)); after PR #237 the first production run on the new code (started 2026-12-09 00:20 UTC) completed normally; the failure path has not been exercised in production. Earlier: 2026-12-07 with local tests for assistant team edits, explicit sync refusal, both deletion bindings and dashboard error copy, and the linked-team reassignment hold in the service and batch summary. Disposable PostgreSQL verified scoped DELETE against both stored bindings using the documented legacy grants in the fixture transaction. [Team edit tests](../../../app/api/teams/%5Bid%5D/update/route.test.ts) · [Team membership tests](../../../app/api/teams/%5Bid%5D/members/onboarding.test.ts) · [Sync route tests](../../../app/api/game-platform/teams/%5Bid%5D/sync/route.test.ts) · [Team sync fixtures](../../../lib/integrations/game-platform/team-sync.test.ts) · [Team delete tests](../../../app/api/teams/%5Bid%5D/route.test.ts) · [Delete message tests](../../../app/dashboard/teams/page.test.tsx) 2026-12-08: the abandoned sync-run settle migration was verified on synthetic rows in the migration replay. After PR #235, production shows 1,411 rows `failed` with the abandoned message, none `running`, and ledger version `20261208230000`.

Earlier checks on 2026-12-07 covered disabled-coach onboarding skips in mocked worker and service tests. The roster filter passed the verified admin session page tests. 2026-12-05 for coach registration without MetaCTF provisioning, in route tests. 2026-12-05 for the coach roster sign-in indicator and Enter the game placement (one-line Competitors rows), and for the Work Based Learning Hours page toolbar and tooltip text against the `feat/dashboard-tooltips-density` source. 2026-12-05 against Phase 1 baseline `a9c4562c` and the subsequent administrator-role migration. The competitor service and worker skips, handle allocation and SAML signature were verified with local tests and fixtures. Hosted JIT acceptance remains a release check.
