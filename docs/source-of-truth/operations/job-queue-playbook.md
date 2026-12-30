# Job Queue Operational Playbook

This playbook documents how to monitor, manage, and troubleshoot the background job queue.

## Job Types

| Task Type | Purpose | Typical Usage |
|-----------|---------|---------------|
| `game_platform_sync` | Link students to SkillBit and read their Labs and Flash CTF scores | Recurring or manual trigger |
| `game_platform_totals_sweep` | Add up stored solves into each student's totals | Recurring |
| `coach_alert_digest` | Batch unread email notifications to coaches | Recurring |
| `admin_alert_dispatch` | Batch admin email notifications | Recurring |
| `release_parent_email_verification` | Verify parent emails for release forms | Recurring |
| `message_read_receipts_backfill` | Populate missing read receipts | One-time |
| `competitor_announcement_dispatch` | Send a bulk email campaign to competitors or coaches via SendGrid; the campaign's `audience` selects the recipients | One-time (from Mailer Dashboard) |
| `team_image_bulk_generate` | Enqueue per-team image-generation jobs | One-time (admin batch) |
| `team_image_generate` | Generate one team image (Gemini Nano Banana Pro) | One-time / regen |

The canonical task-type list lives in `JobTaskType` in `lib/jobs/types.ts`; handler registrations are in `lib/jobs/handlers/index.ts`.

A job whose type has been removed from the code is marked failed. It can be deleted.

History: four game platform job types, retired 2026-12-14 — docs/history/sot/game-platform-integration.md#9-background-jobs--sync

## Recurring vs One-Time Jobs

- **Recurring jobs** have the `↻` badge with an interval (e.g. `↻ 60m`, `↻ 15m`). After each run, whether it succeeds or fails, they return to `pending` and run again on a fixed schedule. Runs missed while the queue was paused are skipped: an overdue job runs once, then returns to its schedule. They stay in the queue permanently. See [How the next run is set](./job-processor.md#how-the-next-run-is-set).
- **One-time jobs** run once. After success, they are **automatically deleted** from the queue to keep the dashboard clean. Failed one-time jobs remain visible for debugging.

When creating a job via the **Create Job** dialog, toggle **Recurring Job** on to set a repeat interval and duration.

## Dashboard Overview

Navigate to **Admin Tools → Job Queue** to see:

- **Status filter tabs** — filter by All, Pending, Running, Succeeded, Failed, Cancelled
- **Automatic Processing toggle** — global kill switch to pause/resume all job processing
- **Run Worker** — manually trigger a processing cycle that can reclaim stale running jobs and claim due pending jobs.
- **Quick Sync Actions** — one-click buttons to enqueue common sync jobs
- **Create Job** — dialog to create a one-time or recurring job with optional coach filter, schedule, and payload
- **Cron Health** — modal showing recent Vercel Cron execution history and HTTP responses
- **Job table** — shows jobs with status, attempts, created/last-run/next-scheduled dates, failure indicators, and actions (Retry, Cancel, Delete)

The queue page, Cron Health and Automatic Processing toggle use the signed-in admin's verified session. Edit the native Vercel Cron schedule through deployment configuration. Manage recurring work in this queue. A coach account has no queue diagnostics or pause access. The toggle updates the existing singleton and shows the saved pause reason and state. Cron Health marks incomplete reads as partial data and shows stored job, worker, and sync diagnostics. The jobs table receives stored job payloads, outputs, and errors for troubleshooting.

## Daily Monitoring

1. Open **Admin Tools → Job Queue** and confirm:
   - Recurring jobs show `pending` or `running` status and are cycling on schedule.
   - No unexpected `failed` jobs are accumulating.
   - The **Automatic Processing** toggle is on.
2. Click **Cron Health** to check that the worker ran in the last 15 minutes and that recent runs show no failed jobs. Runs from before 2026-12-30 always show zero failures.
3. Review any failed jobs — inspect the error message, then **Retry** or **Cancel** as needed.

## Pause & Resume Processing

1. Toggle **Automatic Processing** off in the Job Queue console.
2. Optionally record a pause reason for other admins.
3. When ready, toggle back on and verify via Cron Health that processing has resumed.

The pause applies to every scheduled and manual run and has no override. Resume processing before running jobs. If the worker cannot read the pause state, it reports that the state is unavailable and leaves the queue untouched.

The queue pause control uses the singleton provisioned by migration `20261201200400`. Reapplying the migration preserves any saved pause and its reason. For a new environment, verify that the singleton exists and the worker can read it before deploying the strict pause check.

## Manual Actions

| Action | What it does |
|--------|-------------|
| **Retry** | Resets a job to `pending` and runs it on the next worker tick. For a recurring job, later runs count from this time, so retrying a weekly job on a Wednesday moves it to Wednesdays |
| **Cancel** | Sets job status to `cancelled` (will not run again) |
| **Delete** | Permanently removes the job row from the queue |
| **Run Worker** | Triggers an immediate processing cycle outside the cron schedule |

## Cleanup

- **One-time jobs**: Automatically deleted after successful completion (no manual cleanup needed).
- **Failed jobs**: Stay in the queue for visibility. Delete manually once investigated.
- **Stuck jobs**. The enabled worker automatically reclaims recurring and retryable one-time jobs that have been running for more than 30 minutes without an update. It marks stale one-time jobs with exhausted attempts as failed.
- **Manual cleanup**. Run `pnpm jobs:cleanup` when you need to clean up the stalled rows without running their handlers. It returns recurring rows older than 30 minutes to `pending` and marks one-time rows older than 30 minutes as failed, with an error and completion time. The script reports the changed rows by task type and leaves healthy running rows alone.

### Check manual cleanup on a dev branch

1. Point the local Supabase URL and service-role credentials at a disposable dev branch. Pause automatic processing so the worker cannot claim the fixtures during the check.
2. Insert three synthetic queue rows directly with status `running`. Give a recurring row and a one-time row an `updated_at` value 45 minutes in the past. Give a second one-time row a current timestamp. Set a recurrence interval on the recurring row.
3. Run `pnpm jobs:cleanup`. Confirm the summary shows one recurring fixture moved to `pending` and one one-time fixture moved to `failed`, each under its task type. Confirm the failed row has `last_error` and `completed_at` and the fresh row is still `running` with its timestamp unchanged.
4. Remove the synthetic rows from the dev branch.
- **Legacy cleanup RPC**: `SELECT job_queue_cleanup(interval '14 days')` removes old succeeded/cancelled jobs. Largely unnecessary now that one-time jobs auto-delete.

## Adding New Job Types

1. Add the task type to `JobTaskType` union in `lib/jobs/types.ts`.
2. Define a payload interface in the same file and add it to `JobPayloadMap`.
3. Create a handler in `lib/jobs/handlers/` and register it in `lib/jobs/handlers/index.ts`.
4. Ship migrations before deploying handler changes.

## Incident Response

1. Identify failing jobs in the queue view or Sentry alerts tagged `job_runner`.
2. Inspect the **Cron Health** modal for recent errors or stalled HTTP responses.
3. Pause **Automatic Processing** if the failure is widespread or caused by an external dependency.
4. Resolve the root cause, retry affected jobs, re-enable processing, and monitor until stable.

---

**Last verified:** 2026-12-30 for recurring schedules, **Retry** and the failure counts in Cron Health, in migration replay assertions and unit tests; production check pending. 2026-12-16 for the `competitor_announcement_dispatch` row, in handler tests. 2026-12-14 for the game platform rows of the job table, against `lib/jobs/types.ts` and handler tests. 2026-12-01 for the strict runner pause tests, queue pause readiness on local replay and for admin queue reads and pause/resume on `phase1/p5-admin-jobs-session` using synthetic route, page, and database assertions. The 2026-05-03 task-type review was checked against `84d367e8`. On 2026-12-02, local replay and admin tests verified the Vercel worker and database queue controls after the dormant SQL cron endpoints were retired. 2026-12-02: the per-route conversion was rolled back (see docs/superpowers/specs/2026-12-02-central-data-access-and-rollback-design.md).
**Notes:** Added `team_image_bulk_generate` and `team_image_generate` to the task-type table (the codebase had grown past the doc); added a pointer to `lib/jobs/types.ts` and `lib/jobs/handlers/index.ts` as the canonical registries.

On 2026-12-03, local replays verified the coach digest job rename without changing its schedule.
