BEGIN;

-- Existing admin RLS policies remain the row-level gate for these reads.
GRANT SELECT ON TABLE public.job_queue, public.job_queue_settings,
  public.job_worker_runs, public.game_platform_sync_runs TO authenticated;

-- Settings are writable only through the two existing admin controls.
-- The trigger owns updated_at and the singleton keeps its existing key.
REVOKE UPDATE ON TABLE public.job_queue_settings FROM authenticated;
REVOKE UPDATE (id, updated_at) ON TABLE public.job_queue_settings FROM authenticated;
GRANT UPDATE (processing_enabled, paused_reason) ON TABLE public.job_queue_settings TO authenticated;

COMMIT;
