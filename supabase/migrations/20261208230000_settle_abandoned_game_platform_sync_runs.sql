-- Settle the Game Platform sync runs left in 'running'.
--
-- A batch that threw outside the per-competitor error handling never updated its
-- game_platform_sync_runs row, so the row stayed 'running' for good. Production held
-- 1,411 such rows (started 2025-10-03 to 2026-06-08) on 2026-12-08, and none newer.
-- No sync from before 2026-12-01 is still running: a run lasts minutes.
--
-- This settles the stored rows only. The sync still has no outer handler that settles
-- its row when it throws unexpectedly, so a new row can be left 'running' again.
--
-- The rows are marked 'failed' rather than deleted, which keeps the run history.
-- completed_at stays null because the run never completed. The statement is safe to
-- run again: a settled row no longer matches.

UPDATE public.game_platform_sync_runs
SET status = 'failed',
    error_message = 'Abandoned: the run never recorded an outcome (settled 2026-12-08)'
WHERE status = 'running'
  AND started_at < TIMESTAMPTZ '2026-12-01 00:00:00+00';
