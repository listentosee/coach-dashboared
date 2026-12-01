# Job queue stale-reclaim report

STATUS: DONE

Files: `supabase/migrations/20261130000300_job_queue_stale_reclaim.sql`, `supabase/migrations/__tests__/20261130000300_job_queue_stale_reclaim.assert.sql`, `scripts/cleanup-stuck-jobs.ts`, `.gitignore`, `docs/source-of-truth/operations/job-processor.md`, and `docs/source-of-truth/operations/job-queue-playbook.md`.

Commit: `9da227ab` — fix(jobs): reclaim stale running queue entries, on `fix/job-queue-stale-reclaim`.

Verification: Pending Fable's Supabase dev-branch run. PostgreSQL parsing passed for both SQL files, including their PL/pgSQL bodies. Live catalog checks confirmed the old signature and zero recorded dependents. The cleanup CLI passed a mocked Supabase transport check: one stale recurring row returned to pending, one stale one-time row failed, and healthy and concurrently refreshed running rows stayed unchanged. Focused ESLint and `git show --check` passed. Unit suite: 92 passed, 9 existing announcement-mock failures. TypeScript: 156 diagnostics, none in the cleanup script.

Notes/Questions: The migration removes the old integer-only overload in the same transaction that introduces the optional interval and reloads the PostgREST schema cache. The worker's existing named `p_limit` call still works with the default 30-minute cutoff. The new privileged claim RPC grants execution to `service_role` only. The cleanup script was previously local-only under `.gitignore`; the commit now tracks it. Please run the assertion before and after applying on an empty dev-branch queue and verify the service-role PostgREST call with only `p_limit` to check schema-cache resolution.
