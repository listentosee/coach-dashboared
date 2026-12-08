-- Synthetic sync runs in the shapes the settle migration must change or leave alone.
-- The replay script loads this, the migration and its assertion in one rolled-back transaction.
INSERT INTO public.game_platform_sync_runs (id, started_at, completed_at, status, error_message, sync_type) VALUES
  ('00000000-0000-4000-8000-000000002301', '2026-01-15 10:00:00+00', NULL, 'running', NULL, 'incremental'),
  ('00000000-0000-4000-8000-000000002302', '2026-11-30 23:59:59+00', NULL, 'running', NULL, 'wave'),
  ('00000000-0000-4000-8000-000000002303', '2026-12-01 00:00:00+00', NULL, 'running', NULL, 'wave'),
  ('00000000-0000-4000-8000-000000002304', '2026-01-15 11:00:00+00', '2026-01-15 11:02:00+00', 'completed', NULL, 'incremental'),
  ('00000000-0000-4000-8000-000000002305', '2026-03-09 23:45:00+00', NULL, 'failed', 'fixture original error', 'incremental');
