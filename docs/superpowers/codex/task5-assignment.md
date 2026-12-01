# Task 5 — Env var + operator runbook (final task)

**Read first:** plan **Task 5**. Tasks 1–4 approved + verified.

**Branch:** commit on `feat/student-data-archive`.

## Deliverable

1. **`.env.example`** — add `ARCHIVE_EXECUTION_KEY_HASH=` with a short comment: value is the
   `sha256(<key>)` hex digest of the operator's chosen archive key; set in Vercel (prod) and
   local `.env`; the plaintext key is never committed.

2. **`docs/source-of-truth/operations/student-archive-runbook.md`** — operator runbook covering:
   - **Key setup:** generate a strong key; compute its hash
     (`node -e "console.log(require('crypto').createHash('sha256').update(process.argv[1]).digest('hex'))" '<KEY>'`);
     store the plaintext in a password manager; set `ARCHIVE_EXECUTION_KEY_HASH` (the hash only)
     in Vercel + `.env`. Note the route uses a timing-safe compare and requires a 64-hex value.
   - **One-time check:** confirm the `student_archive` schema is **NOT** in the Supabase project's
     API → Exposed schemas list (it must stay hidden; SQL-level REVOKE is the second guard).
   - **Season-end procedure (in order):**
     1. Pause the job queue (`job_queue_settings.processing_enabled = false`, via the admin
        job-queue toggle) — the sweep refuses to run otherwise.
     2. `POST /api/admin/archive/run-season` with `{ seasonLabel, archiveKey }` (dryRun defaults
        true) → review the returned per-table `counts`.
     3. Re-POST with `dryRun: false` to perform the sweep.
     4. Verify via `list_archived_seasons()` / `get_archived_season_summary(snapshot_id)` that the
        snapshot is `complete` with the expected counts and that `public` student tables are clear.
     5. Re-enable the job queue.
   - **Rollback note:** the sweep is one transaction — any count mismatch aborts and rolls back
     with no data moved; the queue stays paused until step 5. Signed-agreement/certificate PDFs in
     Storage are retained (never deleted).
   - **FERPA note:** archived PII lives only in the hidden `student_archive` schema, reachable only
     through the admin-gated reporting RPCs; every run is recorded in `activity_logs`.

## Verification

Run and paste output: `grep ARCHIVE_EXECUTION_KEY_HASH .env.example && test -f docs/source-of-truth/operations/student-archive-runbook.md && echo OK`.

## Reporting

Write `task5-report.md` (PROTOCOL format), commit, hash in the report. This is the last task —
note in the report that the branch is ready for Claude's final audit, merge, and prod migration.
