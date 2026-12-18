# Job Processor

> **Status (2026-05-03):** describes the current production job-processing system. This doc is the architectural spec; for day-to-day admin operations (monitoring, retry, pause/resume, troubleshooting workflow) see [`job-queue-playbook.md`](./job-queue-playbook.md).

## Overview

Background work in the Coach Dashboard runs through a **scheduled queue processor**. Vercel Cron triggers a Next.js endpoint every 5 minutes. The endpoint claims due pending jobs and eligible stale running jobs from a Supabase Postgres queue, runs their handlers, and updates their status. This keeps long-running and bursty work outside the request path while staying within Vercel's per-invocation duration limits.

## Evolution — how we got here

The job processor evolved across three eras as constraints surfaced.

**Era 1 — Vercel Cron, direct.** Originally, Vercel Cron called feature-specific endpoints directly. Problem: individual jobs sometimes exceeded Vercel's per-invocation duration limit (60s on Hobby, 300s on Pro). When a job timed out mid-run, partial state left the system inconsistent and there was no automatic retry path.

**Era 2 — Supabase pg_cron + Edge Functions.** To get longer-running scheduled work, the design moved to `pg_cron` driving a Supabase Edge Function (`sync`). This isolated job execution from Vercel's request lifecycle. The original four-phase plan for that approach is preserved at [`docs/operations/historical-supabase-cron-spec.md`](../../../operations/historical-supabase-cron-spec.md). It didn't fully ship: `pg_cron` is not installed in the production project, Edge Functions added their own deployment friction, and the cron-management UI never landed.

**Era 3 — Vercel-triggered Postgres queue.** Vercel Cron initially called one worker route every five minutes. Vercel Schedules now invokes that worker as a private function. The worker claims a small batch from `job_queue` and records the result in Postgres. Recurring jobs re-pend at their stored interval. One-time jobs auto-delete on success.

## Architecture at a glance

```
Vercel Schedules  ──*/5 * * * *──▶  api/jobs/run  ──runJobs()──▶  job_queue_claim()
                                     │                             │
                                     │                             ▼
                                     │                       (up to 5 jobs
                                     │                        marked 'running')
                                     │                             │
                                     ▼                             ▼
                              processJob() in           lib/jobs/handlers/index.ts
                              lib/jobs/runner.ts            (registered handler)
                                     │                             │
                                     ▼                             │
                          ┌──────────┴──────────┐                  │
                          ▼                     ▼                  │
                    success path          failure path             │
                          │                     │                  │
                          ▼                     ▼                  │
                  one-time → DELETE     mark_failed (retry         │
                  recurring → re-pend    or terminal failed)       │
                  with run_at += interval                          │
```

## The scheduled worker

`vercel.json` configures the `job-runner` schedule to invoke the `api/jobs/run` build output every five minutes in UTC. The `schedule/v1beta` trigger makes the function private. Vercel Schedules invokes its `POST` handler through `handleSchedule`, which parses the schedule metadata before the worker runs. The scheduler uses no shared bearer credential. [Vercel function targets](https://vercel.com/docs/schedules/handle-runs#function-targets)

The optional JSON body accepts `limit`. The runner defaults to five jobs and caps the batch at ten. Both scheduled and manual runs require the queue to be explicitly enabled. The owner controls when processing resumes.

The scheduler receives a 200 acknowledgment after the handler finishes, including when the queue returns a paused result. The full result is stored on the worker-run record and appears in the admin diagnostics. The function retains `job_worker_runs.source = 'vercel_cron_secret'` for stored diagnostics. Infrastructure failures record the error type and any allowed database code, then raise a generic error for Vercel.

An admin can trigger the same runner through `/api/admin/jobs/run-worker` after a verified admin session check. The scheduled implementation is in [app/api/jobs/run/route.ts](../../../../app/api/jobs/run/route.ts).

## The runner — `lib/jobs/runner.ts`

`runJobs(options)` in [`lib/jobs/runner.ts`](../../../../lib/jobs/runner.ts):

1. Reads `processing_enabled, paused_reason` from settings row 1. The runner claims only when the state is explicitly enabled. An explicit pause returns “Job processing is paused by an administrator.” A query error, missing row, or unreadable value returns “Job processing state is unavailable.” The worker logs a fixed reason for a missing or malformed row, or an allowlisted error name and code for a failed query.
2. Calls `claimJobs({ limit })` to atomically pick up to `limit` jobs. The worker reclaims stale running jobs first, then fills the batch with eligible pending jobs.
3. For each claimed job:
   - Looks up the handler in the registry (`lib/jobs/handlers/index.ts::getJobHandler`)
   - Invokes the handler with `(job, { supabase, logger })`
   - On thrown exception OR returned `{ status: 'failed' }`: calls `markJobFailed` (which transitions to `pending` + future `run_at` if `attempts < max_attempts`, otherwise terminal `failed`). Permanent failures are reported to Sentry.
   - On success: calls `markJobSucceeded`. Then **if the resulting row is `succeeded` (i.e. NOT a recurring row that was re-pended), the runner deletes the row** to keep the queue table clean.
4. Returns a per-job result summary.

The runner does not parallelize within a cycle — jobs are processed sequentially. Concurrency comes from running multiple cron cycles, not multiple in-flight jobs per cycle.

## The queue — `public.job_queue`

A row in `job_queue` represents one unit of work. Key columns:

| Column | Type | Purpose |
|---|---|---|
| `id` | uuid | PK |
| `task_type` | text | Discriminator that routes to a handler (must be in `JobTaskType` union) |
| `payload` | jsonb | Per-task-type payload (typed by `JobPayloadMap`) |
| `status` | text | `pending` / `running` / `succeeded` / `failed` / `cancelled` |
| `attempts` | int | Incremented at claim time |
| `max_attempts` | int | After this many failures, status goes terminal `failed` |
| `run_at` | timestamptz | Earliest time the row is eligible to be claimed |
| `is_recurring` | boolean | If true, post-success the row goes back to `pending` |
| `recurrence_interval_minutes` | int | For recurring rows, how far in the future to re-pend `run_at` |
| `last_error` | text | Captured from the last failure |
| `output` | jsonb | Captured from the last success |
| `coach_id` | uuid (nullable) | Optional scoping — used by some sync jobs to limit the work to a single coach |

**Schema definition source-of-truth:** see the latest migration that touches `job_queue` in `supabase/migrations/`. The current shape was last verified in `data/db_schema_20260208.sql`.

**Database functions:**

- `job_queue_enqueue(task_type, payload, run_at, max_attempts)` — insert a new pending job
- `job_queue_claim(p_limit, p_stale_after)` — service-role RPC. Defaults are five jobs and 30 minutes. Locks eligible rows with `FOR UPDATE SKIP LOCKED`. Reclaims retryable running rows older than the cutoff and marks exhausted one-time rows failed. Fills remaining slots with due pending recurring jobs first, then due pending one-time jobs. Each returned row is marked running with its attempts incremented. The worker supplies only `p_limit`.
- `job_queue_mark_succeeded(id, output)` — service-role RPC. Transition `running` → `succeeded` (and, for recurring rows, immediately back to `pending` with new `run_at`)
- `job_queue_mark_failed(id, error, retry_in)` — service-role RPC. Transition with retry-or-terminal logic
- `job_queue_cleanup(interval)` — legacy bulk cleanup of old `succeeded`/`cancelled` rows; mostly superseded by per-job auto-delete

The remaining recurring-job scheduling RPCs use the existing verified admin or trusted worker paths. The retired SQL cron management routes, their five public routines, and the historical `job_queue_health()` RPC are gone. Cron Health uses the existing Vercel worker-run and Game Platform telemetry.

A small `job_queue_settings` table (single row, `id = 1`) holds the global kill switch:

| Column | Purpose |
|---|---|
| `processing_enabled` | If `false`, the runner returns immediately without claiming any jobs |
| `paused_reason` | Free-text reason shown in the admin UI when paused |

Migration `20261201200400` provisions the singleton at `id = 1` on a fresh replay and restores the worker's SELECT grant. The seed preserves an existing enabled or paused row and its saved reason. Verify the row and worker read on production after the migration applies, then roll out the strict runner check.

### Scoped role preparation

The P2.1 role migration adds no grants to the job queue, worker run tables, or job-control RPCs. The existing runner retains its established credential and queue admission path. Proposed scoped worker operations require proof of job-type admission and exact claim and settlement signatures before any grant. [Scope verification](./db-migration-runbook.md#scoped-workload-roles-and-catalog-drift).

## Job lifecycle

```
                      ┌────────────────────────────┐
                      │                            │
                      ▼                            │ (recurring success:
   ┌──────────┐   claim()   ┌────────────┐         │  re-pend with new run_at)
   │ pending  │────────────▶│  running   │─────────┘
   └──────────┘             └────────────┘
                                  │
                                  ├── handler success ──▶ succeeded
                                  │                          │
                                  │                          ├── one-time: DELETE row
                                  │                          └── recurring: row already re-pended
                                  │
                                  ├── handler failure
                                  │     │
                                  │     ├── attempts < max → pending (run_at = now() + retry_delay)
                                  │     └── attempts >= max → failed (terminal, Sentry alert)
                                  │
                                  └── admin cancel → cancelled
```

## Handlers

A handler is an async function with signature `(job: JobRecord, ctx: { supabase, logger }) => Promise<JobResult | void>`.

The registry lives at [`lib/jobs/handlers/index.ts`](../../../../lib/jobs/handlers/index.ts) and exports `getJobHandler(taskType)`. The full task-type list is the `JobTaskType` union in [`lib/jobs/types.ts`](../../../../lib/jobs/types.ts); see [`job-queue-playbook.md`](./job-queue-playbook.md) for the human-readable table.

**Adding a new task type:**

1. Add to the `JobTaskType` union in `lib/jobs/types.ts`
2. Add a payload interface to the same file and add it to `JobPayloadMap`
3. Create a handler in `lib/jobs/handlers/<myHandler>.ts` and register it in `lib/jobs/handlers/index.ts`
4. Ship any DB migrations BEFORE deploying the handler change (so the queue can hold rows of the new type before the dispatch knows how to handle them — see the playbook's "Adding New Job Types" section)

## Recurring jobs (current cadences)

Intervals as of 2026-05-03 (read from `job_queue` rows where `is_recurring = true`). Both game platform jobs have been paused in production since 2026-12-14 and stay paused until Scott resumes them:

| Task type | Interval | Purpose |
|---|---|---|
| `game_platform_sync` | 15 min | Add signed-in students to the SkillBit organization, link students, then read Labs and Flash CTF scores for the next batch |
| `game_platform_totals_sweep` | 15 min | Add up stored solves for students flagged with `needs_totals_refresh` |
| `admin_alert_dispatch` | 5 min | Batch admin email notifications through the app’s SendGrid sender |
| `coach_alert_digest` | Configured per recurring job | Batch unread email notifications to coaches |
| `release_parent_email_verification` | 60 min | Send plain SendGrid probes for parent email verification on release forms |

Recurring intervals live on `job_queue` and the worker uses them when it re-pends a recurring success. Vercel Schedules invokes the private worker. The unused `pg_net` extension and its database networking schema were retired after the queue, webhook, and dependency checks.

## On-demand triggers

Two admin-only endpoints enqueue specific recurring task types for an immediate run, in addition to the always-on 5-minute cron cycle:

### `POST /api/admin/jobs/trigger-sync`

File: `app/api/admin/jobs/trigger-sync/route.ts`. Auth: admin role.

```json
{ "dryRun": false, "coachId": "uuid" }
```

Enqueues a `game_platform_sync` job for immediate processing. `coachId` limits score reads to one coach's students; linking always covers every student. A one-time sync queues its own next batch until no student remains.

### `POST /api/admin/jobs/trigger-totals-sweep`

File: `app/api/admin/jobs/trigger-totals-sweep/route.ts`. Auth: admin role.

```json
{ "dryRun": false, "coachId": "uuid", "batchSize": 100 }
```

Enqueues a `game_platform_totals_sweep` job. Honors the existing `needs_totals_refresh` flags.

### Admin "Run Worker" button

`/dashboard/admin-tools/jobs` exposes a **Run Worker** button that hits `app/api/admin/jobs/run-worker/route.ts`. That route authenticates the user as an admin and then invokes the same `runJobs()` function. Useful when you want to drain the queue without waiting for the next cron tick.

## Environment variables

Required in production (Vercel):

- `NEXT_PUBLIC_DB_SUPABASE_URL`
- `NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY`
- The worker uses the central scoped Supabase workload client. Its verification issuer and environment are documented in the [database migration runbook](./db-migration-runbook.md).

The legacy `JOB_QUEUE_RUNNER_SECRET` example entry has no runtime reader. The release owner removes `CRON_SECRET` from the Vercel environment and deletes the retired `CRON_SECRET` and `INTERNAL_SYNC_SECRET` Vault entries after the app and migration ship together.

## Monitoring

**Logs.** Each job run emits structured `console.log`/`console.warn`/`console.error` lines tagged with `[job-runner]`, `jobId`, and `taskType`. Visible in Vercel function logs.

**Sentry.** Permanent failures (terminal `failed` state, no more retries) call `Sentry.captureMessage('Job permanently failed', ...)` with `level: 'error'`. Unexpected exceptions call `Sentry.captureException(...)`. Both attach `jobId` and `taskType` as tags.

**Admin UI.** `/dashboard/admin-tools/jobs` shows queue metrics, the global pause toggle, recent scheduled worker runs (Cron Health modal), and per-job retry/cancel/delete actions. See [`job-queue-playbook.md`](./job-queue-playbook.md) for the operational walkthrough.

**Admin session access.** The jobs page, health endpoint, and pause toggle check `getUser()` and the caller's admin profile. They reuse the authenticated session for their queries. Existing admin RLS policies authorize reads of `job_queue`, `job_queue_settings`, `job_worker_runs`, and `game_platform_sync_runs`. The pause toggle only writes `processing_enabled` and `paused_reason` for settings row `id = 1`. The settings trigger generates `updated_at`. Scheduler and manual worker execution use the existing worker client and claim RPC.

**Health endpoint.** `GET /api/admin/job-queue/health` returns:

- Queue counts by status
- `processing_enabled` value and reason
- Recent run history
- Oldest pending job's age

A failed diagnostics query returns the fixed partial-data indicator alongside available metrics. The verified admin can inspect stored job errors, worker messages and results, and sync errors in Cron Health. The jobs page passes the stored job payload, output, and error to the admin table.

## Troubleshooting

### The schedule is missing or failing

1. In Vercel, select the intended environment and check the `job-runner` schedule and its execution history.
2. Verify that the build output contains `api/jobs/run.func` with the `schedule/v1beta` trigger.
3. Check the scheduled worker logs and the admin worker-run record for the same execution.

### Jobs not processing

1. Open `/dashboard/admin-tools/jobs` and check the **Automatic Processing** toggle (this reads `job_queue_settings.processing_enabled`)
2. Confirm there are pending jobs: `SELECT id, task_type, status, run_at FROM job_queue WHERE status = 'pending' ORDER BY run_at;`
3. Check the scheduled function logs for the worker failure
4. Try **Run Worker** to invoke the runner outside the cron schedule and watch the response

### Jobs failing repeatedly

1. Inspect `job_queue.last_error` for the failing rows
2. Cross-check Sentry for stack traces (filter by tag `taskType:<your-type>`)
3. Run the handler locally with the same payload (each handler has a vitest in `lib/jobs/handlers/*.test.ts` for at least the happy path)
4. For Game Platform handlers, check the codes in the run record against the [failure table](../integrations/game-platform-integration.md#failures)

### Jobs stuck in `running`

If a worker dies mid-handler, the next enabled claim after the stale window can reclaim its recurring or retryable one-time job. A stale one-time job that has exhausted its attempts is marked failed. For the manual cleanup path and a dev-branch check, see the [Job Queue Operational Playbook](job-queue-playbook.md#cleanup).

### Manual on-demand trigger returns 401

1. Confirm you're logged in as an admin user
2. Check `profiles.role = 'admin'` in the database
3. Verify session is valid (not expired) — try logging out and back in

## Related documentation

- [`job-queue-playbook.md`](./job-queue-playbook.md) — admin-facing operational procedures, full task-type table, dashboard walkthrough
- [`db-migration-runbook.md`](./db-migration-runbook.md) — for schema changes touching `job_queue` or related tables
- [`../integrations/game-platform-integration.md`](../integrations/game-platform-integration.md) — the largest consumer of recurring jobs (score sync and totals sweep)
- [Historical: `../../../operations/historical-supabase-cron-spec.md`](../../../operations/historical-supabase-cron-spec.md) — Era 2's pg_cron + Edge Function design, never fully shipped

---

### Jobs of a removed type

The handler lookup runs inside the job's error handling. A leftover job whose type no longer exists is marked failed and the rest of the batch runs. Migration `20261215010000` deletes the rows of the four types retired on 2026-12-14: `game_platform_onboard_competitors`, `game_platform_onboard_coaches`, `game_platform_profile_refresh` and `game_platform_flash_ctf_sync`.

History: the onboarding jobs and the daily Flash CTF job, retired 2026-12-14 — docs/history/sot/game-platform-integration.md#9-background-jobs--sync

**Last verified:** 2026-12-18 for the add step in `game_platform_sync`, in linking and batch tests. 2026-12-14 for the two remaining game platform jobs and the removed-type handling, in handler, runner and queue tests; production check pending. 2026-12-01 for the strict runner pause tests, queue pause readiness on local replay and for admin queue session access and the two settings columns on `phase1/p5-admin-jobs-session` using local migration replay, synthetic role assertions, and route/page tests. Scheduler authorization was verified on 2026-12-01. The broader job processor review was recorded on 2026-05-03 at `84d367e8`. The P9 scoped competitor job and disclosure were verified on 2026-12-01 by synthetic worker and route tests. The Vercel worker environment names were verified against the config source on 2026-12-01. On 2026-12-01 the role-only migration was replayed in disposable PostgreSQL 17 and verified to deny scoped queue access. On 2026-12-02, the retirement replay verified removal of the dormant SQL cron controls and pg_net while preserving the job queue, settings and worker-run relations. 2026-12-02: the per-route conversion was rolled back (see docs/superpowers/specs/2026-12-02-central-data-access-and-rollback-design.md). On 2026-12-03 the app’s direct SendGrid request contract and unread route tracking were verified locally. Local replays verified that the coach digest rename keeps its job schedules and removes its retired transport flag. Vercel CLI 68.5.0 emitted the private scheduler trigger on 2026-12-03. Local SDK and admin health tests verified invocation and the five-minute schedule. Hosted schedule execution and email delivery remain release checks.
**Notes:** Comprehensive rewrite consolidating the previous `vercel-job-processing-setup.md` and `supabase-cron-spec.md`. Captures the 3-era evolution (Vercel Cron direct → Supabase pg_cron + Edge Function → Vercel-triggered Postgres queue). The pg_cron design is preserved at `docs/operations/historical-supabase-cron-spec.md` as historical record.
