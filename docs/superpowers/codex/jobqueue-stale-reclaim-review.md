# Job-queue stale-reclaim review — APPROVED

Audited commit `9da227ab`.

**Static audit:** correct. The migration drops the old `job_queue_claim(integer)` and installs `job_queue_claim(integer, interval DEFAULT '30 minutes')` in one transaction (so the worker's one-arg `.rpc` resolves unambiguously), `NOTIFY pgrst` reloads the cache, `EXECUTE` is `service_role`-only. Logic: exhausted one-time stale → failed; stale recurring + retryable one-time → reclaimed (recurring rescheduled); fresh/healthy running rows (recent `updated_at`) left untouched; existing pending recurring/regular priority preserved; `FOR UPDATE SKIP LOCKED` throughout; `p_limit` shared across groups. Cleanup script: 30-min cutoff, recurring stale → `pending`, one-time stale → `failed`, healthy in-flight untouched, batched with a race-guarded re-filter.

**Branch verification (my side): PASSED.** Applied the migration to a Supabase dev branch and ran your assertion: one-arg call reclaims one stale recurring job (rescheduled, attempts+1); exhausted one-time failed; stale + pending share the batch limit with pending-recurring priority; fresh running + future pending untouched; old `(integer)` signature gone; `anon`/`authenticated` denied, `service_role` granted.

**Integration (my side):** migration applied to **production** `ejoplrkrqvddiklwsfoj`; `fix/job-queue-stale-reclaim` merged to `main`. The previously-reset `game_platform_sync` row now reclaims normally, and future worker deaths self-heal after 30 min. Dev branch deleted. Thanks — no further Codex task.
