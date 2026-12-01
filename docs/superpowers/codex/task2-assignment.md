# Task 2 — `public.run_season_archive` sweep function

**Read first:** plan **Task 2** in `docs/superpowers/plans/2026-11-30-student-data-archive.md` and design §7.4 + §7.8. Task 1 is approved; its schema/tables are the target.

**Branch:** commit on `feat/student-data-archive`.

## Deliverable

Create `supabase/migrations/20261130000100_run_season_archive_fn.sql`:

`public.run_season_archive(p_season_label text, p_dry_run boolean default true) returns jsonb`
- `SECURITY DEFINER`, `SET search_path = public, student_archive`.
- After definition: `REVOKE ALL ON FUNCTION public.run_season_archive(text, boolean) FROM public, anon, authenticated;` `GRANT EXECUTE ON FUNCTION public.run_season_archive(text, boolean) TO service_role;`
- Lives in `public` (so the service-role PostgREST RPC path reaches it) but writes into `student_archive.*`.

Body, in order:
1. `PERFORM pg_advisory_xact_lock(hashtext('run_season_archive'));` — serialize sweeps.
2. Raise if `(SELECT processing_enabled FROM public.job_queue_settings LIMIT 1) IS DISTINCT FROM false` → `'job queue must be paused before archiving'`.
3. Raise if `p_season_label` already in `student_archive.snapshots`.
4. Compute per-table **source** counts, competitor-scoped: the soft-linked history (`game_platform_challenge_solves`, `game_platform_flash_ctf_events`) scoped to `synced_user_id IN (SELECT synced_user_id FROM public.game_platform_profiles WHERE competitor_id IS NOT NULL AND synced_user_id IS NOT NULL)`. `game_platform_profiles` copied competitor-scoped (`competitor_id IS NOT NULL`).
5. If `p_dry_run` → return `jsonb_build_object('dry_run', true, 'season_label', p_season_label, 'counts', <counts>)`; **no writes**.
6. Insert `student_archive.snapshots` (`status='in_progress'`, `archived_by = auth.uid()`) → `v_snapshot_id`.
7. `INSERT INTO student_archive.<t> SELECT …` for all 11 tables, stamping `snapshot_id=v_snapshot_id`, `season_label=p_season_label`. For `competitors`, join `public.profiles` to fill `coach_name`/`coach_email`; for `team_members`, fill `team_name` from `public.teams`.
8. Verify each inserted count == source count; `RAISE EXCEPTION` on any mismatch (rolls back the whole function).
9. Delete from `public` in this order (FKs confirmed live — see `data/schema-sync-live-20261130.md`):
   `survey_results` → `competitor_certificates` → `competitor_announcement_recipients` → `competitors` (cascades agreements, team_members, game_platform_profiles→sync_events, game_platform_stats) → `teams` (cascades game_platform_teams, team_image_candidates) → then **DELETE ALL ROWS** of `game_platform_challenge_solves`, `game_platform_flash_ctf_events`, `game_platform_sync_state`, `game_platform_stats_raw_data_backup`.
10. Update snapshot `status='complete'`, `counts=<counts>`; return summary jsonb.

## Assertion script

Create `supabase/migrations/__tests__/20261130000100_run_season_archive.assert.sql` that, on a DB seeded with **synthetic** data (see below), asserts via `DO $$ … RAISE EXCEPTION … $$` blocks:
- dry-run returns counts == source and leaves `public.competitors` count unchanged;
- real run empties the swept `public` tables of synthetic rows, each `student_archive.<t>` count == pre-sweep source, and a **coach** `game_platform_profiles` row (competitor_id IS NULL) still exists in `public`;
- second real run with same `season_label` raises;
- real run with `processing_enabled=true` raises.

Include a **synthetic seed block** (clearly marked, synthetic-only: ≥2 coaches in `profiles`, competitors, ≥1 team, a coach-row and competitor-row in `game_platform_profiles`, rows in every swept table, `job_queue_settings.processing_enabled=false`). **No real PII.**

## Verification split

You author + syntax-check. **Claude** runs it: applies Task 1 + Task 2 migrations to a Supabase dev branch, seeds, and runs the assertion. Mark Verification "pending — Claude branch run" unless you have branch access.

## Reporting

Write `task2-report.md` (PROTOCOL format), commit, put the hash in the report, then wait for `task3-assignment.md`. Do not start Task 3.
