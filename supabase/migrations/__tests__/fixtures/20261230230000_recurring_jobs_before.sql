-- Synthetic jobs in the shapes the schedule migration must change or leave alone.
-- The replay script loads this, the migration and its row assertions in one rolled-back transaction.
INSERT INTO public.job_queue
  (id, task_type, status, run_at, last_run_at, is_recurring, recurrence_interval_minutes) VALUES
  ('00000000-0000-4000-8000-000000003001', 'fixture_weekly', 'pending',
   '2026-12-28 20:20:14.573642+00', '2026-12-28 20:25:14.983278+00', true, 10080),
  ('00000000-0000-4000-8000-000000003002', 'fixture_quarter_hour', 'running',
   '2026-12-30 20:30:11.732306+00', '2026-12-30 20:35:11.290165+00', true, 15),
  ('00000000-0000-4000-8000-000000003003', 'fixture_never_run', 'pending',
   '2027-01-05 17:02:30+00', NULL, true, 60),
  ('00000000-0000-4000-8000-000000003004', 'fixture_cancelled', 'cancelled',
   '2026-12-01 10:00:08+00', '2026-12-01 10:05:08+00', true, 60),
  ('00000000-0000-4000-8000-000000003005', 'fixture_one_time', 'pending',
   '2026-12-30 20:41:07+00', NULL, false, NULL);
