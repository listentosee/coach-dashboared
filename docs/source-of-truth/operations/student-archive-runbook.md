# Student Archive Runbook

The season-end archive moves the live student roster and related records into one snapshot. Run it during the end-of-season maintenance window with an authenticated admin session.

## Configure the archive key and database access

1. Generate a strong random archive key in your password manager and store the plaintext there. Use a separate key for local testing against a non-production database.
2. Run the following in Bash or Zsh and paste the key when prompted. The command hashes the exact input without echoing the key or passing it as a process argument.

   ```bash
   printf 'Archive key: '
   IFS= read -rs archive_key
   printf '\n'
   printf '%s' "$archive_key" | node -e 'const { createHash } = require("node:crypto"); const { readFileSync } = require("node:fs"); console.log(createHash("sha256").update(readFileSync(0)).digest("hex"))'
   unset archive_key
   ```

3. Store the digest in Supabase Vault under `ARCHIVE_EXECUTION_KEY_HASH`. The archive route reads it as `coach_admin`, requires a 64-character hexadecimal digest and compares it in constant time. Keep the plaintext and digest out of Git and operator handoffs. [Archive route](../../../app/api/admin/archive/run-season/route.ts) · [Vault reader manifest](../../../deploy/db-roles/vault-readers.json)
4. In the Supabase project's API settings, confirm that **Exposed schemas** excludes `student_archive`. Keep the schema off the Data API so the app reads through the admin-gated RPCs. The migration also revokes schema and table access from `anon` and `authenticated`. [Supabase custom schema settings](https://supabase.com/docs/guides/api/using-custom-schemas)

## Run the season-end archive

The competitor write guard preserves the existing verified admin archive and live-row cascade after snapshot count validation. The archive snapshots the game handle and Auth UUID with the linked competitor. The route reads those Auth UUIDs from the live roster before the real sweep, then bans the linked accounts only after the snapshot succeeds. The dry run preserves the roster and the snapshots and skips account lookup and Auth Admin. [Identity snapshot migration](../../../supabase/migrations/20261205120600_archive_student_identity.sql) · [Archive route](../../../app/api/admin/archive/run-season/route.ts)

1. Open **Admin Tools → Job Queue** and switch **Automatic Processing** off. Confirm `job_queue_settings.processing_enabled = false`, let any running jobs finish, and keep roster writes and manual syncs idle throughout the maintenance window. The sweep refuses to run if processing is enabled. [Job Queue Operational Playbook](job-queue-playbook.md)
2. While signed in as an admin, send `POST /api/admin/archive/run-season` on the same site with JSON fields `seasonLabel` and `archiveKey`. Use a unique season label and leave out `dryRun` so it defaults to `true`. Review the returned `counts` against the expected live roster and related records. The dry run leaves the roster and snapshots unchanged.
3. After confirming the dry-run counts, send the same request with `dryRun: false`. Record the returned `snapshot_id`, snapshot counts, `bannedStudentAccounts` and `banFailures` in the maintenance record. The route applies `ban_duration: '876000h'` through Auth Admin. The response includes `failedAuthUserIds` when some accounts fail. Restrict these UUIDs to the authorized recovery work and keep the archive key in the password manager. [Archive route](../../../app/api/admin/archive/run-season/route.ts)
4. Verify the result before re-enabling processing.

   - Using an authenticated admin Supabase client, call `list_archived_seasons()` and find the snapshot by season label. Confirm `status = 'complete'`. Call `get_archived_season_summary` with the returned ID as `p_snapshot_id` and compare its counts with the reviewed dry run and the sweep response.
   - In the Supabase SQL Editor, run the read-only count check below. Every reported count must be zero. The filters preserve live coach survey responses and coach game-platform profiles.
   - Confirm that `activity_logs` contains the `student_archive_run` completion record for the season with the initiating admin ID, `dryRun: false`, `bannedStudentAccounts` and `banFailures`. The audit metadata records counts. [Archive audit write](../../../app/api/admin/archive/run-season/route.ts)
   - If any account bans failed, use the failed Auth UUIDs to verify and resolve the account state through an authorized Auth Admin procedure before resuming processing. Use the existing snapshot to confirm the season has been archived. [Archive route and failure response](../../../app/api/admin/archive/run-season/route.ts)

5. Turn **Automatic Processing** back on and confirm normal processing in **Cron Health**. [Job Queue Operational Playbook](job-queue-playbook.md)

### Live count check

```sql
SELECT 'competitors' AS table_name, count(*) AS remaining FROM public.competitors
UNION ALL SELECT 'agreements', count(*) FROM public.agreements
UNION ALL SELECT 'teams', count(*) FROM public.teams
UNION ALL SELECT 'team_members', count(*) FROM public.team_members
UNION ALL SELECT 'competitor_game_platform_profiles', count(*) FROM public.game_platform_profiles
  WHERE competitor_id IS NOT NULL
UNION ALL SELECT 'game_platform_stats', count(*) FROM public.game_platform_stats
UNION ALL SELECT 'game_platform_challenge_solves', count(*) FROM public.game_platform_challenge_solves
UNION ALL SELECT 'game_platform_flash_ctf_events', count(*) FROM public.game_platform_flash_ctf_events
UNION ALL SELECT 'competitor_certificates', count(*) FROM public.competitor_certificates
UNION ALL SELECT 'competitor_surveys', count(*) FROM public.survey_results
  WHERE type = 'competitor'
UNION ALL SELECT 'competitor_announcement_recipients', count(*) FROM public.competitor_announcement_recipients
UNION ALL SELECT 'game_platform_sync_state', count(*) FROM public.game_platform_sync_state
UNION ALL SELECT 'game_platform_stats_raw_data_backup', count(*) FROM public.game_platform_stats_raw_data_backup;
```

## Rollback and audit

The sweep is a single database transaction. A count mismatch aborts the transaction and rolls back the snapshot and any live data changes. Leave the queue paused until the outcome is verified. The sweep retains signed-agreement and certificate PDFs in Storage. Student login activations and dashboard announcement views are deleted with the student and are not in the snapshot.

The account bans and audit write follow the database transaction. A failed Auth request leaves the database snapshot complete. [Archive route](../../../app/api/admin/archive/run-season/route.ts) If the response says the archive request completed but the audit record could not be written, or if a request times out, use the reporting RPCs to establish the snapshot status before retrying. Resolve any missing audit record before resuming processing.

Archived student PII is stored in the private `student_archive` schema. App users can access it through the admin-gated reporting RPCs. The route records successful dry-run and sweep requests in `activity_logs` with the admin ID, season label, mode, and timestamp. Keep student details and the key out of logs and handoff notes.

The P9 migration and archive assertion passed on an isolated local replay on 2026-12-01. The per-route conversion was rolled back on 2026-12-02. [Central workload migration](../../../supabase/migrations/20261202213000_central_workload_access.sql)

**Last verified:** 2026-12-11 for the announcement views cascade on a local migration replay. 2026-12-05 against Phase 1 implementation commit `1e27069d`. The snapshot, queue pause and counts passed on disposable PostgreSQL 17.6. Route tests used mocked Auth Admin responses. [Archive SQL assertion](../../../supabase/migrations/__tests__/20261205120600_archive_student_identity.assert.sql) · [Archive route tests](../../../app/api/admin/archive/run-season/route.test.ts)
