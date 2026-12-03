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

3. During the authorized owner enrollment, store the digest in Supabase Vault as `coach_dashboard_archive_execution_key_hash`. The verified admin route reads it through the fixed `coach_admin` credential reader and uses a timing-safe comparison. Keep the plaintext key in the password manager and both values out of Git and operational logs. Use a synthetic key and a disposable database for tests. [Supabase Vault](https://supabase.com/docs/guides/database/vault)
4. In the Supabase project's API settings, confirm that **Exposed schemas** excludes `student_archive`. Keep the schema off the Data API so the app reads through the admin-gated RPCs. The migration also revokes schema and table access from `anon` and `authenticated`. [Supabase custom schema settings](https://supabase.com/docs/guides/api/using-custom-schemas)

## Run the season-end archive

The competitor write guard preserves the existing verified admin archive and live-row cascade after snapshot count validation. The pause requirement, dry run and deactivation behavior follow the existing procedure.

1. Open **Admin Tools → Job Queue** and switch **Automatic Processing** off. Confirm `job_queue_settings.processing_enabled = false`, let any running jobs finish, and keep roster writes and manual syncs idle throughout the maintenance window. The sweep refuses to run if processing is enabled. [Job Queue Operational Playbook](job-queue-playbook.md)
2. While signed in as an admin, send `POST /api/admin/archive/run-season` on the same site with JSON fields `seasonLabel` and `archiveKey`. Use a unique season label and leave out `dryRun` so it defaults to `true`. Review the returned `counts` against the expected live roster and related records. The dry run leaves the roster and snapshots unchanged.
3. After confirming the dry-run counts, send the same request with `dryRun: false`. Record the returned `snapshot_id` and counts in the operator's maintenance record. Keep the request key in the password manager and out of the maintenance record.
4. Verify the result before re-enabling processing.

   - Using an authenticated admin Supabase client, call `list_archived_seasons()` and find the snapshot by season label. Confirm `status = 'complete'`. Call `get_archived_season_summary` with the returned ID as `p_snapshot_id` and compare its counts with the reviewed dry run and the sweep response.
   - In the Supabase SQL Editor, run the read-only count check below. Every reported count must be zero. The filters preserve live coach survey responses and coach game-platform profiles.
   - Confirm that `activity_logs` contains the `student_archive_run` completion record for the season with the initiating admin ID and `dryRun: false` in its metadata.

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

The sweep is a single database transaction. A count mismatch aborts the transaction and rolls back the snapshot and any live data changes. Leave the queue paused until the outcome is verified. The sweep retains signed-agreement and certificate PDFs in Storage.

The archive and its audit row commit in a single database transaction. An audit insert failure rolls back the sweep and its snapshot. If a request times out, use the reporting RPCs to establish the snapshot status before retrying. Leave processing paused until the archive outcome is verified.

Archived student PII is stored in the private `student_archive` schema. App users can access it through the admin-gated reporting RPCs. The archive routine records successful dry-run and sweep requests in `activity_logs` with the admin ID, season label, mode, aggregate counts and timestamp. Keep student details and the key out of logs and handoff notes.

The route verifies the archive key before minting the fixed `coach_admin` credential. The database wrapper rechecks the admin actor and calls the existing queue-gated archive implementation. To record the authenticated admin in the snapshot, the wrapper temporarily sets only `request.jwt.claim.sub`. It checks that `auth.uid()` prefers that setting before the call and verifies the previous identity after restoring it. B6 replaces this compatibility step with an explicit actor argument to the archive implementation.

**Last verified:** 2026-12-01. The P9 migration and existing season archive assertion passed on an isolated local replay with synthetic fixtures. On 2026-12-02, B3i verified scoped access, actor binding, dry-run behavior and atomic audit rollback on disposable PostgreSQL 17 fixtures.
