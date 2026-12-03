# Job Processor

> **Status (2026-05-03):** describes the current production job-processing system. This doc is the architectural spec; for day-to-day admin operations (monitoring, retry, pause/resume, troubleshooting workflow) see [`job-queue-playbook.md`](./job-queue-playbook.md).

## Overview

Background work in the Coach Dashboard runs through a **scheduled queue processor**. Vercel Cron triggers a Next.js endpoint every 5 minutes. The endpoint claims due pending jobs and eligible stale running jobs from a Supabase Postgres queue, runs their handlers, and updates their status. This keeps long-running and bursty work outside the request path while staying within Vercel's per-invocation duration limits.

## Evolution — how we got here

The job processor evolved across three eras as constraints surfaced.

**Era 1 — Vercel Cron, direct.** Originally, Vercel Cron called feature-specific endpoints directly. Problem: individual jobs sometimes exceeded Vercel's per-invocation duration limit (60s on Hobby, 300s on Pro). When a job timed out mid-run, partial state left the system inconsistent and there was no automatic retry path.

**Era 2 — Supabase pg_cron + Edge Functions.** To get longer-running scheduled work, the design moved to `pg_cron` driving a Supabase Edge Function (`sync`). This isolated job execution from Vercel's request lifecycle. The original four-phase plan for that approach is preserved at [`docs/operations/historical-supabase-cron-spec.md`](../../../operations/historical-supabase-cron-spec.md). It didn't fully ship: `pg_cron` is not installed in the production project, Edge Functions added their own deployment friction, and the cron-management UI never landed.

**Era 3 — current hybrid.** Vercel Cron remains the trigger, but it doesn't run handlers directly. Instead it pings a single worker endpoint (`/api/jobs/run`) every 5 minutes. The worker pulls a small batch of jobs from a Postgres `job_queue` table, runs them within the cron window, and persists their state back to Postgres. Long-running or bursty work gets processed across multiple cron invocations because the queue is the source of truth. Recurring jobs re-pend themselves on a per-row interval. One-time jobs auto-delete on success.

## Architecture at a glance

```
Vercel Cron  ──*/5 * * * *──▶  /api/jobs/run  ──runJobs()──▶  job_worker_claim()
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

## The trigger — Vercel Cron

`vercel.json`:

```json
{
  "crons": [
    {
      "path": "/api/jobs/run",
      "schedule": "*/5 * * * *"
    }
  ]
}
```

- Runs every five minutes in production. Configure `CRON_SECRET` in Vercel so the scheduler sends `Authorization: Bearer ${CRON_SECRET}`.
- Vercel Cron does not run on preview deploys — only on the production deployment of the project.

## The endpoint — `/api/jobs/run`

**File:** [`app/api/jobs/run/route.ts`](../../../../app/api/jobs/run/route.ts)

**Authentication.** Both GET and POST require `Authorization: Bearer ${CRON_SECRET}`. The route validates the bearer shape before reading the fixed Vault verifier as `coach_ingress`. A missing or mismatched proof returns 401. An unavailable verifier returns a fixed 503. Either failure occurs before the route records a worker run or touches the queue. The user-agent is recorded for diagnostics after authentication.

There is no `x-job-runner-secret` / `JOB_QUEUE_RUNNER_SECRET` header check. (`JOB_QUEUE_RUNNER_SECRET` still appears in `.env.example` as a leftover from Era 2 but is not consulted by current code.)

For admin-triggered "run now" from inside the dashboard, see `app/api/admin/jobs/run-worker/route.ts`, which authenticates via the user's session + admin role rather than a shared secret.

**Request body** (optional):

```json
{
  "limit": 5
}
```

- `limit` — max jobs to process this cycle. Default 5; capped at 10 by the runner.

Cron and the verified admin's manual worker both require an explicitly enabled queue. Resume processing in the admin console before running jobs during a pause. The runner has no pause override.

**Response:**

```json
{
  "status": "ok",
  "processed": 3,
  "succeeded": 2,
  "failed": 1,
  "results": [
    { "id": "job-uuid", "status": "succeeded", "attempts": 1, "lastError": null }
  ]
}
```

An explicit pause or an unavailable pause-state read returns `{ "status": "paused", "processed": 0, "message": "<fixed message>" }`. The saved pause reason is shown in the verified admin queue controls. Route-level infrastructure failures return a generic 500. The worker run and structured logs record the error type and, when present, a SQLSTATE or PostgREST code.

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

- `job_enqueue_roster` accepts the verified actor and coach context. It checks the current team or all submitted competitors and constructs the existing onboarding job payload.
- `job_enqueue_admin` accepts the verified admin and a fixed sync, totals, image or campaign command. It constructs the payload from permitted inputs and verifies ownership of a pending campaign before dispatch.
- `job_enqueue_alert` checks the saved sender-bound priority message and an eligible admin recipient before scheduling the existing dispatch job.
- `job_enqueue_child` accepts the currently running parent ID and attempt. It admits only an eligible image fanout child or the next page of a forced totals sweep.
- `job_queue_enqueue(task_type, payload, run_at, max_attempts)` inserts a new pending job. The scoped routines call this existing invoker with the current time and five attempts.
- `job_worker_claim(p_limit)` checks the singleton pause in the database and accepts 1–10 jobs. It uses the existing stale-reclaim and lock ordering with a fixed 30-minute lease. Each returned row has its attempt count incremented.
- `job_worker_succeed(p_job_id, p_attempts, p_output)` and `job_worker_fail(p_job_id, p_attempts, p_error, p_retry_in_ms)` settle only a running row with the same claimed attempt. Successful recurring jobs return to pending at the next scheduled time.
- `job_worker_prune_succeeded(p_job_id)` removes only the matching nonrecurring success. A repeated prune call is safe.
- `job_queue_cleanup(interval)` — legacy bulk cleanup of old `succeeded`/`cancelled` rows; mostly superseded by per-job auto-delete

The remaining recurring-job scheduling RPCs use the existing verified admin or trusted worker paths. The retired SQL cron management routes, their five public routines, and the historical `job_queue_health()` RPC are gone. Cron Health uses the existing Vercel worker-run and Game Platform telemetry.

A small `job_queue_settings` table (single row, `id = 1`) holds the global kill switch:

| Column | Purpose |
|---|---|
| `processing_enabled` | If `false`, the runner returns immediately without claiming any jobs |
| `paused_reason` | Free-text reason shown in the admin UI when paused |

Migration `20261201200400` provisions the singleton at `id = 1` on a fresh replay and restores the worker's SELECT grant. The seed preserves an existing enabled or paused row and its saved reason. Verify the row and worker read on production after the migration applies, then roll out the strict runner check.

### Scoped queue access

The runner uses `coach_app` for pause, claim, settlement and pruning. Roster enqueue uses `coach_app` for a verified coach and `coach_admin` for a verified admin acting for a selected coach. State-changing admin commands use `coach_admin`. Message dispatch and worker continuations use `coach_app` after their originating operation succeeds. The enqueue routines return a job ID and status. A team-image continuation can return an empty receipt when the team becomes ineligible before insertion.

The remaining legacy admin queue routes and handler data access follow their current authorization paths. An unavailable enqueue returns a fixed error or an explicit follow-up status with the already saved message, roster change or campaign. [Scope verification](./db-migration-runbook.md#scoped-workload-roles-and-catalog-drift).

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

Live as of 2026-05-03 (verified by inspecting `job_queue` rows where `is_recurring = true`):

| Task type | Interval | Purpose |
|---|---|---|
| `game_platform_sync` | 15 min | Incremental sync of competitors and teams with MetaCTF |
| `game_platform_totals_sweep` | 15 min | Refresh cumulative scores for competitors flagged with `needs_totals_refresh` |
| `game_platform_flash_ctf_sync` | 1440 min (daily) | Sync Flash CTF event participation/results |
| `admin_alert_dispatch` | 5 min | Batch admin email notifications |
| `sms_digest_processor` | 60 min | Batch SMS+email notifications to coaches |
| `release_parent_email_verification` | 60 min | Verify parent emails on release forms |

Recurring intervals live on `job_queue` and the worker uses them when it re-pends a recurring success. Native Vercel Cron invokes the worker. The unused `pg_net` extension and its database networking schema were retired after the queue, webhook, and dependency checks.

## On-demand triggers

Two admin-only endpoints enqueue specific recurring task types for an immediate run, in addition to the always-on 5-minute cron cycle:

### `POST /api/admin/jobs/trigger-sync`

File: `app/api/admin/jobs/trigger-sync/route.ts`. Auth: admin role.

```json
{ "dryRun": false, "coachId": "uuid" }
```

Enqueues a `game_platform_sync` job for immediate processing. `coachId` scopes the sync to a single coach's competitors.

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

- Native Vercel Cron supplies the bearer from its Production `CRON_SECRET` variable. The receiver obtains the matching value from its named Vault reader. The scheduling indicator reports tracked configuration and never retrieves the plaintext.
- `NEXT_PUBLIC_DB_SUPABASE_URL`
- `NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY`
- `DB_SUPABASE_SECRET_KEY` — read by `getServiceRoleSupabaseClient()` (with `DB_SUPABASE_SERVICE_ROLE_KEY` retained as a legacy fallback during the 2026-05-02 rotation transition; the legacy JWT key was revoked 2026-05-03 so the fallback is now a no-op)

Out-of-use (Era 2 leftovers):

- `JOB_QUEUE_RUNNER_SECRET` — still in `.env.example` but not consulted by current code. Safe to ignore. Will be removed when the example is next refreshed.

## Monitoring

**Logs.** The queue runner reports unexpected handler failures by task type. HTTP worker diagnostics record fixed error names and reason codes. Worker run results omit raw job error details.

**Sentry.** The queue runner reports terminal failures and unexpected handler exceptions as fixed messages tagged with the task type. It does not include exception payloads or job errors in these events.

**Admin UI.** `/dashboard/admin-tools/jobs` shows queue metrics, the global pause toggle, recent Vercel Cron HTTP responses (Cron Health modal), and per-job retry/cancel/delete actions. See [`job-queue-playbook.md`](./job-queue-playbook.md) for the operational walkthrough.

**Admin session access.** The jobs page, health endpoint, and pause toggle check `getUser()` and the caller's admin profile. They reuse the authenticated session for their queries. Existing admin RLS policies authorize reads of `job_queue`, `job_queue_settings`, `job_worker_runs`, and `game_platform_sync_runs`. The pause toggle only writes `processing_enabled` and `paused_reason` for settings row `id = 1`. The settings trigger generates `updated_at`. Both worker entry points use the fixed `coach_app` queue lifecycle. The scheduled route records only scheduler telemetry as `coach_app`, and the manual route records only admin-manual telemetry as `coach_admin`. A failed initial record prevents a claim. A failed final record returns a fixed failure after processing.

**Health endpoint.** `GET /api/admin/job-queue/health` returns:

- Queue counts by status
- `processing_enabled` value and reason
- Recent run history
- Oldest pending job's age

A failed diagnostics query returns the fixed partial-data indicator alongside available metrics. The verified admin can inspect stored job errors, worker messages and results, and sync errors in Cron Health. The jobs page passes the stored job payload, output, and error to the admin table.

## Troubleshooting

### Cron isn't running

1. Check Vercel function logs for `/api/jobs/run` invocations on the production deployment
2. Confirm `vercel.json` is in the latest deployment (`vercel inspect <deployment-url>` shows the source files)
3. Check the Production scheduler configuration and the receiver's named Vault slot. Compare configuration through the owner controls without displaying the bearer.
4. Vercel Cron only fires on the production deployment, not previews — confirm the production URL in Vercel matches what you expect

### Jobs not processing

1. Open `/dashboard/admin-tools/jobs` and check the **Automatic Processing** toggle (this reads `job_queue_settings.processing_enabled`)
2. Confirm there are pending jobs: `SELECT id, task_type, status, run_at FROM job_queue WHERE status = 'pending' ORDER BY run_at;`
3. Check Vercel function logs for errors thrown inside `/api/jobs/run`
4. Try **Run Worker** to invoke the runner outside the cron schedule and watch the response

### Jobs failing repeatedly

1. Inspect `job_queue.last_error` for the failing rows
2. Cross-check Sentry for stack traces (filter by tag `taskType:<your-type>`)
3. Run the handler locally with the same payload (each handler has a vitest in `lib/jobs/handlers/*.test.ts` for at least the happy path)
4. For Game Platform handlers, verify MetaCTF API credentials and check for upstream rate-limiting

### Jobs stuck in `running`

If a worker dies mid-handler, the next enabled claim after the stale window can reclaim its recurring or retryable one-time job. A stale one-time job that has exhausted its attempts is marked failed. For the manual cleanup path and a dev-branch check, see the [Job Queue Operational Playbook](job-queue-playbook.md#cleanup).

### Manual on-demand trigger returns 401

1. Confirm you're logged in as an admin user
2. Check `profiles.role = 'admin'` in the database
3. Verify session is valid (not expired) — try logging out and back in

## Related documentation

- [`job-queue-playbook.md`](./job-queue-playbook.md) — admin-facing operational procedures, full task-type table, dashboard walkthrough
- [`db-migration-runbook.md`](./db-migration-runbook.md) — for schema changes touching `job_queue` or related tables
- [`../integrations/game-platform-integration.md`](../integrations/game-platform-integration.md) — the largest consumer of recurring jobs (sync, totals sweep, Flash CTF sync)
- [Historical: `../../../operations/historical-supabase-cron-spec.md`](../../../operations/historical-supabase-cron-spec.md) — Era 2's pg_cron + Edge Function design, never fully shipped

---

### Zoho agreement completion

The verified Zoho webhook enqueues one `zoho_complete_agreement` job for the agreement when none is pending or running. The callback acknowledges the event after enqueue. The job reserves the canonical private signed PDF using its running ID and attempt, then downloads, validates and uploads the PDF without an overwrite grant. It confirms the object before committing agreement status, consent, audit and any onboarding job.

The dashboard shows completed after this job succeeds. Vercel invokes the worker every five minutes. This task has five attempts and becomes eligible 60 seconds after a failed attempt if another attempt remains. Once attempts are exhausted, the job is failed and the agreement stays at its previous status, typically `sent`. Reconciliation uses the provider’s completed request and the failed job.

### Fillout survey enrichment

After proof verification, the Fillout callback records the survey, any claim-backed unlock and one audit. If the body contains no usable answers, the same database transaction queues `fillout_enrich_survey`. The callback makes no provider request. Fillout sends the webhook once and offers manual retry for a submission. [Fillout webhook documentation](https://www.fillout.com/help/webhook)

The `coach_app` worker reads the submission ID and audience through the running job ID and attempt, then fetches that submission using `filloutEnrichment`. The handler derives the form from the audience and bounds the fetch to eight seconds and 256 KiB. The completion routine checks the same running claim and current enrichment job before replacing answers. A hidden claim from the provider can bind and unlock a previously unbound competitor survey and adds a certificate audit in the same transaction. For an already bound survey, a hidden claim that fails to resolve to the same certificate causes the job to skip the update and discard the fetched answers without retry. An answer-bearing webhook supersedes an outstanding enrichment job. The worker records fixed counts and fixed failure text.

The five-attempt job retries after 60 seconds of eligibility, subject to the worker schedule. If attempts are exhausted, the survey and any unlock remain available and the existing answer data is preserved. A later delivery can queue enrichment again.

### Competitor onboarding queue contract

The `game_platform_onboard_competitors` job processes the approved coach scope and explicit competitor IDs. Pruning all IDs leaves an empty job rather than starting a scope-wide backfill. Successful onboarding records a disclosure with the initiating actor, when available, or the coach from the queued scope. A profile-link save queues `profile_update` when the competitor first reaches `profile`. A valid Zoho completion queues `agreement_completed` when recalculation repairs a stored status to `profile`. Each enqueue commits with the triggering change. For both sources, four `coach_app` routines require the same running job ID and attempt as the queue worker. The routines derive one competitor ID and its coach from the stored payload. The worker uses the scoped projection and the stable Game Platform subject ID to look for a previously created user before provisioning. Once the provider confirms the identity, a single transaction records the competitor mapping, derived status, initial stats if absent and the disclosure with no user ID. The worker rechecks the selected email and coach binding before that transaction can commit. Job output carries counts, and errors use fixed strings.

Detailed stats refresh and team reconciliation still run immediately after successful provisioning through the established service client. Bulk-import, manual, backfill and older jobs without a source continue through the existing handler.

**Last verified:** 2026-12-01 for the strict runner pause tests, queue pause readiness on local replay and for admin queue session access and the two settings columns on `phase1/p5-admin-jobs-session` using local migration replay, synthetic role assertions, and route/page tests. Scheduler authorization was verified on 2026-12-01. The broader job processor review was recorded on 2026-05-03 at `84d367e8`. The P9 scoped competitor job and disclosure were verified on 2026-12-01 by synthetic worker and route tests. The Vercel worker environment names were verified against the config source on 2026-12-01. On 2026-12-01 the role-only migration was replayed in disposable PostgreSQL 17 and verified to deny scoped queue access. On 2026-12-02, the retirement replay verified removal of the dormant SQL cron controls and pg_net while preserving the job queue, settings and worker-run relations. B3u verified callback deduplication, the five-attempt completion job and its separate scoped onboarding handoff, and rollback when onboarding enqueue fails. On 2026-12-02, B3v verified claimed Fillout enrichment, the additional audit for late binding, stale and superseded claims, and exhausted jobs with local replay and worker tests.
**Notes:** Comprehensive rewrite consolidating the previous `vercel-job-processing-setup.md` and `supabase-cron-spec.md`. Captures the 3-era evolution (Vercel Cron direct → Supabase pg_cron + Edge Function → current Vercel-Cron-triggered Postgres queue). The pg_cron design is preserved at `docs/operations/historical-supabase-cron-spec.md` as historical record.
