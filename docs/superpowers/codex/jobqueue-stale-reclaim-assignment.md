# New task — fix stuck-`running` jobs (job_queue stale reclaim)

Separate from the student-archive work. Same PROTOCOL (one task; report in `jobqueue-stale-reclaim-report.md`; commit on a new branch `fix/job-queue-stale-reclaim`).

## Root cause (established)

`public.job_queue_claim` (current def in `supabase/migrations/20251024204310_remote_schema.sql`) only claims `status = 'pending'`. A job orphaned in `running` (worker killed mid-run — serverless timeout/OOM before the runner's try/catch can call `mark_succeeded`/`mark_failed`) is never reclaimed. For the single recurring `game_platform_sync` row this silently killed the sync for ~10 days. `mark_succeeded` never resets `attempts`, and `max_attempts` isn't enforced on the recurring path (cosmetic — leave unless trivial). A wedged row has already been manually reset to `pending` in prod; this task prevents recurrence.

## Deliverable 1 — stale-`running` reclaim in `job_queue_claim`

New migration `supabase/migrations/<ts>_job_queue_stale_reclaim.sql`, `CREATE OR REPLACE FUNCTION public.job_queue_claim` preserving current behavior **plus** reclaiming stale running jobs:

- Add a parameter `p_stale_after interval DEFAULT interval '30 minutes'` (well above the 300s function max duration, so a job running longer is certainly dead). Keep the default-arg signature backward compatible (existing callers pass only `p_limit`).
- Reclaim rows where `status = 'running' AND updated_at < now() - p_stale_after`, with `FOR UPDATE SKIP LOCKED`:
  - **recurring:** re-claim (set `status='running'`, `attempts = attempts + 1`, `updated_at = now()`, reschedule `run_at` as the existing recurring branch does). Count against `p_limit`.
  - **non-recurring:** if `attempts >= max_attempts`, set `status='failed'`, `last_error='reclaimed stale running job: attempts exhausted'`, `completed_at=now()` (do NOT return it to the worker); otherwise re-claim (`status='running'`, `attempts+1`) so it retries.
- Preserve the existing pending-recurring and pending-regular claim logic exactly; respect `p_limit` across all groups; keep it one atomic function.

## Deliverable 2 — fix `scripts/cleanup-stuck-jobs.ts`

It currently marks **all** `running` → `failed`, which permanently kills recurring jobs (claim needs `pending`). Change it to:
- only consider jobs stuck beyond a threshold (`updated_at` older than, say, 30 min) — don't touch healthy in-flight jobs;
- **recurring** stuck jobs → reset to `pending` (so the recurrence resumes);
- **non-recurring** stuck jobs → `failed` with a clear `last_error`;
- print a per-type summary of what it did.

## Verification split

Author + syntax-check both. **Claude** runs the SQL on a fresh Supabase dev branch (note: branch replay is incomplete — Claude aligns it to prod first). Provide an assertion script `supabase/migrations/__tests__/<ts>_job_queue_stale_reclaim.assert.sql` that seeds synthetic stale-running rows (one recurring, one non-recurring under max_attempts, one non-recurring at max_attempts) + a fresh healthy running row, calls `job_queue_claim`, and asserts: stale recurring reclaimed + rescheduled, stale non-recurring retried, exhausted one failed, the fresh running row (updated_at = now) left untouched, pending jobs still claimed. For the script, add a unit test or a documented manual check.

## Reporting

Write `jobqueue-stale-reclaim-report.md` (PROTOCOL format), commit on `fix/job-queue-stale-reclaim`, hash in the report, then wait for review.
