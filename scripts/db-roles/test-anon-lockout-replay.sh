#!/usr/bin/env bash
set -euo pipefail

repository="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$repository"

# This database is created for the test with no host port or network access.
image='public.ecr.aws/supabase/postgres:17.6.1.143'
container="$(docker run --detach --rm --network none --pull never \
  --env POSTGRES_PASSWORD=anon-lockout-fixture-only "$image")"
trap 'docker rm --force "$container" >/dev/null 2>&1 || true' EXIT

ready=false
for attempt in {1..120}; do
  if [[ "$(docker inspect --format '{{.State.Health.Status}}' "$container")" == healthy ]]; then
    ready=true
    break
  fi
  sleep 1
done
if [[ "$ready" != true ]]; then
  docker logs --tail 40 "$container" >&2
  exit 1
fi

run_sql() {
  local role="$1"
  shift
  docker exec -i "$container" psql -XqAt -U "$role" -d postgres -v ON_ERROR_STOP=1 "$@"
}

# Build only the managed-schema fixture shape required by the tracked migrations.
run_sql supabase_admin <<'SQL'
CREATE SCHEMA IF NOT EXISTS storage;
GRANT CREATE ON SCHEMA storage TO postgres;
CREATE TABLE IF NOT EXISTS storage.buckets (
  id text PRIMARY KEY, name text NOT NULL, public boolean NOT NULL DEFAULT false,
  file_size_limit bigint, allowed_mime_types text[]
);
CREATE TABLE IF NOT EXISTS storage.objects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text NOT NULL, name text,
  archived_at timestamptz, is_delete_marker boolean NOT NULL DEFAULT false
);
ALTER TABLE storage.buckets OWNER TO postgres;
ALTER TABLE storage.objects OWNER TO postgres;
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.sub', true), ''),
    NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
$$;
CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''),
    NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
$$;
-- Use an escaped space to preserve the managed source without shell trailing whitespace.
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS
  E'\n  select\x20'
  '
    coalesce(
        nullif(current_setting(''request.jwt.claim'', true), ''''),
        nullif(current_setting(''request.jwt.claims'', true), '''')
    )::jsonb
';
SQL

for migration in supabase/migrations/*.sql; do
  printf 'Replaying %s\n' "${migration##*/}"
  if [[ "${migration##*/}" == 20261202184000_retire_pg_net_and_dormant_cron.sql ]]; then
    run_sql supabase_admin < supabase/migrations/__tests__/fixtures/pg_net_provider_webhook.sql
    # A disabled provider trigger must block retirement and roll back.
    if webhook_output="$(
      {
        cat <<'SQL'
BEGIN;
CREATE TEMP TABLE disposable_webhook_sink (id integer);
CREATE TRIGGER disposable_webhook AFTER INSERT ON disposable_webhook_sink
  FOR EACH ROW EXECUTE FUNCTION supabase_functions.http_request();
ALTER TABLE disposable_webhook_sink DISABLE TRIGGER disposable_webhook;
SQL
        cat "$migration"
      } | run_sql postgres 2>&1
    )"; then
      printf 'Retirement accepted a disabled webhook trigger\n' >&2
      exit 1
    fi
    if [[ "$webhook_output" != *'a database webhook trigger remains'* ]]; then
      printf '%s\n' "$webhook_output" >&2
      exit 1
    fi
    test "$(run_sql postgres -c "SELECT to_regprocedure('public.job_queue_health()') IS NOT NULL
      AND EXISTS (SELECT FROM pg_extension WHERE extname = 'pg_net')")" = t
  fi
  if [[ "${migration##*/}" == 20261216210000_student_accounts_without_coach_profile.sql ]]; then
    # Rehearse the cleanup: a tagged student loses the stray profile, a coach keeps theirs.
    {
      cat <<'SQL'
BEGIN;
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
VALUES ('a2000000-0000-4000-8000-000000000001', 'cg-ab2cd5@cyber-guild.org', '{"provider":"email"}', '{}'),
       ('a2000000-0000-4000-8000-000000000002', 'fixture-kept@example.invalid', '{"provider":"email"}', '{}');
UPDATE auth.users SET raw_app_meta_data = raw_app_meta_data || '{"account_type":"student"}'
WHERE id = 'a2000000-0000-4000-8000-000000000001';
DO $test$ BEGIN
  IF (SELECT count(*) FROM public.profiles WHERE id::text LIKE 'a2000000-%') <> 2 THEN
    RAISE EXCEPTION 'Cleanup fixture did not reproduce the stray profile';
  END IF;
END $test$;
SQL
      sed -E '/^(BEGIN|COMMIT);$/d' "$migration"
      cat <<'SQL'
DO $test$ BEGIN
  IF EXISTS (SELECT FROM public.profiles WHERE id = 'a2000000-0000-4000-8000-000000000001')
    OR NOT EXISTS (SELECT FROM public.profiles WHERE id = 'a2000000-0000-4000-8000-000000000002') THEN
    RAISE EXCEPTION 'Cleanup removed the wrong profiles';
  END IF;
END $test$;
ROLLBACK;
SQL
    } | run_sql postgres
  fi
  if [[ "${migration##*/}" == 20261202211000_scope_zoho_webhook_completion.sql ]]; then
    # The migration must provision signatures on a fresh database, as hosted
    # environments do not inherit manually created production buckets.
    test "$(run_sql postgres -c "SELECT NOT EXISTS (SELECT FROM storage.buckets WHERE id = 'signatures')")" = t
  fi
  if [[ "${migration##*/}" == 20261202213000_central_workload_access.sql ]]; then
    # Verify the historical retirement ACLs before the reviewed central
    # manifest grants specific existing RPCs to the application workloads.
    run_sql postgres < supabase/migrations/__tests__/20261202184000_retire_pg_net_and_dormant_cron.assert.sql
    test "$(run_sql postgres -c "SELECT NOT EXISTS (SELECT FROM storage.buckets WHERE id = 'monday-cache')")" = t
  fi
  if [[ "${migration##*/}" == 20261202214000_cleanup_retired_workload_objects.sql ]]; then
    # These rollback-only assertions use routines retired by Phase C.
    run_sql supabase_admin -c "COMMENT ON DATABASE postgres IS 'codex disposable B3v Fillout survey fixture'"
    run_sql supabase_admin -v b3v_local_fixture=1 < supabase/migrations/__tests__/20261202212000_scope_fillout_surveys.assert.sql
  fi
  if [[ "${migration##*/}" == 20261203183300_single_vault_reader.sql ]]; then
    if vault_output="$(
      {
        printf '%s\n' 'BEGIN;' "CREATE TYPE coach_secrets.disposable_unreviewed AS ENUM ('fixture');"
        sed '1d' "$migration"
      } | run_sql postgres 2>&1
    )"; then
      printf '%s\n' 'Vault reader migration accepted an unexpected schema object' >&2
      exit 1
    fi
    if [[ "$vault_output" != *'Unexpected object or missing reviewed routine'* ]]; then
      printf '%s\n' "$vault_output" >&2
      exit 1
    fi
  fi
  if [[ "${migration##*/}" == 20261203190900_retire_scheduler_vault_entries.sql ]]; then
    if vault_output="$(
      {
        printf '%s\n' 'BEGIN;' "DELETE FROM public.coach_secret_allowlist WHERE db_role = 'coach_ingress' AND secret_name = 'CRON_SECRET';"
        sed '1d' "$migration"
      } | run_sql postgres 2>&1
    )"; then
      printf '%s\n' 'Vault scheduler retirement accepted a partially retired allowlist' >&2
      exit 1
    fi
    if [[ "$vault_output" != *'Vault allowlist differs from the 22 approved role/name pairs'* ]]; then
      printf '%s\n' "$vault_output" >&2
      exit 1
    fi
  fi
  if [[ "${migration##*/}" == 20261204033500_profile_account_state.sql ]]; then
    if backfill_output="$(
      {
        printf '%s\n' 'BEGIN;' "INSERT INTO auth.users (id, raw_app_meta_data)
          VALUES (gen_random_uuid(), jsonb_build_object('must_change_password', true));"
        sed '1d' "$migration"
      } | run_sql postgres 2>&1
    )"; then
      printf 'Profile account-state migration accepted an orphaned flag\n' >&2
      exit 1
    fi
    if [[ "$backfill_output" != *'An account with legacy setup state has no profile'* ]]; then
      printf '%s\n' "$backfill_output" >&2
      exit 1
    fi
  fi
  if [[ "${migration##*/}" == 20261203210000_data_api_service_role_enforcement.sql ]]; then
    # Check the original no-routine invariant at its historical checkpoint.
    run_sql postgres < supabase/migrations/__tests__/20261202183000_lock_out_anon_in_public.assert.sql
  fi
  if [[ "${migration##*/}" == 20261208130000_strip_audit_payload_and_survey_url_parameters.sql ]]; then
    # The clean-up changes stored rows: prove it on synthetic rows, then roll back.
    {
      printf '%s\n' 'BEGIN;'
      cat supabase/migrations/__tests__/fixtures/20261208130000_rows_before_strip.sql "$migration" \
        supabase/migrations/__tests__/20261208130000_strip_audit_payload_and_survey_url_parameters.assert.sql
      printf '%s\n' 'ROLLBACK;'
    } | run_sql postgres
  fi
  if [[ "${migration##*/}" == 20261208230000_settle_abandoned_game_platform_sync_runs.sql ]]; then
    # The settle changes stored rows: prove it on synthetic rows, then roll back.
    {
      printf '%s\n' 'BEGIN;'
      cat supabase/migrations/__tests__/fixtures/20261208230000_sync_runs_before_settle.sql "$migration" \
        supabase/migrations/__tests__/20261208230000_settle_abandoned_game_platform_sync_runs.assert.sql
      printf '%s\n' 'ROLLBACK;'
    } | run_sql postgres
  fi
  if [[ "${migration##*/}" == 20261215010000_skillbit_partner_api.sql ]]; then
    # The migration changes stored rows: prove it on synthetic rows, then roll back.
    # Its own transaction statements are left out so that the rollback covers everything.
    {
      printf '%s\n' 'BEGIN;'
      cat supabase/migrations/__tests__/fixtures/20261215010000_rows_before.sql
      grep -vE '^(BEGIN|COMMIT);$' "$migration"
      cat supabase/migrations/__tests__/20261215010000_skillbit_partner_api_rows.assert.sql
      printf '%s\n' 'ROLLBACK;'
    } | run_sql postgres
  fi
  if [[ "${migration##*/}" == 20261230230000_recurring_jobs_keep_their_schedule.sql ]]; then
    # The migration sets the next run of stored jobs: prove it on synthetic rows, then roll back.
    {
      printf '%s\n' 'BEGIN;'
      cat supabase/migrations/__tests__/fixtures/20261230230000_recurring_jobs_before.sql
      grep -vE '^(BEGIN|COMMIT);$' "$migration"
      cat supabase/migrations/__tests__/20261230230000_recurring_jobs_keep_their_schedule_rows.assert.sql
      printf '%s\n' 'ROLLBACK;'
    } | run_sql postgres
  fi
  run_sql postgres < "$migration"

  case "${migration##*/}" in
    20261208130100_reserve_server_audit_actions.sql)
      run_sql supabase_admin < supabase/migrations/__tests__/20261208130100_reserve_server_audit_actions.assert.sql
      ;;
    20261208140000_realtime_publish_insert_update_only.sql)
      run_sql supabase_admin < supabase/migrations/__tests__/20261208140000_realtime_publish_insert_update_only.assert.sql
      ;;
    20261208140100_narrow_coach_app_campaign_update.sql)
      run_sql supabase_admin < supabase/migrations/__tests__/20261208140100_narrow_coach_app_campaign_update.assert.sql
      ;;
    20261211180000_student_read_competitor_is_active.sql)
      run_sql supabase_admin < supabase/migrations/__tests__/20261211180000_student_read_competitor_is_active.assert.sql
      ;;
    20261212010000_dashboard_announcement_views.sql)
      run_sql supabase_admin < supabase/migrations/__tests__/20261212010000_dashboard_announcement_views.assert.sql
      ;;
    20261215010000_skillbit_partner_api.sql)
      run_sql supabase_admin < supabase/migrations/__tests__/20261215010000_skillbit_partner_api.assert.sql
      ;;
    20261216120000_mailer_coach_sends.sql)
      run_sql supabase_admin < supabase/migrations/__tests__/20261216120000_mailer_coach_sends.assert.sql
      ;;
    20261216210000_student_accounts_without_coach_profile.sql)
      run_sql supabase_admin < supabase/migrations/__tests__/20261216210000_student_accounts_without_coach_profile.assert.sql
      ;;
    20261218233000_sync_reads_student_game_launches.sql)
      run_sql supabase_admin < supabase/migrations/__tests__/20261218233000_sync_reads_student_game_launches.assert.sql
      ;;
    20261230230000_recurring_jobs_keep_their_schedule.sql)
      run_sql supabase_admin < supabase/migrations/__tests__/20261230230000_recurring_jobs_keep_their_schedule.assert.sql
      ;;
    20261201201400_*)
      run_sql postgres <<'SQL'
ALTER TABLE storage.objects ADD COLUMN IF NOT EXISTS owner uuid, ADD COLUMN IF NOT EXISTS owner_id text;
GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
CREATE UNIQUE INDEX ON storage.objects(bucket_id,name);
SQL
      ;;
    20261202183000_lock_out_anon_in_public.sql|20261202184000_retire_pg_net_and_dormant_cron.sql|20261202212000_scope_fillout_surveys.sql)
      run_sql postgres < "$migration"
      ;;
    20261202214000_cleanup_retired_workload_objects.sql)
      run_sql postgres < "$migration"
      ;;
    20261202213000_central_workload_access.sql)
      test "$(run_sql postgres -c "SELECT EXISTS (SELECT FROM storage.buckets
        WHERE id = 'monday-cache' AND public IS FALSE)")" = t
      run_sql postgres < "$migration"
      ;;
    20261203145911_auth_admin_workload.sql)
      # Exercise the fourth workload before the later migration changes the lookup names.
      run_sql postgres < "$migration"
      run_sql supabase_admin -c "COMMENT ON DATABASE postgres IS 'codex disposable Auth Admin fixture'"
      run_sql supabase_admin < supabase/migrations/__tests__/20261203145911_auth_admin_workload.assert.sql
      ;;
    20261203183300_single_vault_reader.sql)
      run_sql postgres < "$migration"
      run_sql supabase_admin -c "COMMENT ON DATABASE postgres IS 'codex disposable single Vault reader fixture'"
      run_sql supabase_admin < supabase/migrations/__tests__/20261203183300_single_vault_reader.assert.sql
      ;;
    20261203160824_vault_env_secret_names.sql|20261203162316_remove_sms_notifications.sql|20261203190900_retire_scheduler_vault_entries.sql)
      run_sql postgres < "$migration"
      ;;
    20261203210000_data_api_service_role_enforcement.sql)
      run_sql postgres < "$migration"
      run_sql supabase_admin -c "COMMENT ON DATABASE postgres IS 'codex disposable B6 enforcement fixture'"
      run_sql supabase_admin < supabase/migrations/__tests__/20261203210000_data_api_service_role_enforcement.assert.sql
      ;;
    20261204033500_profile_account_state.sql)
      run_sql postgres < "$migration"
      run_sql supabase_admin < supabase/migrations/__tests__/20261204033500_profile_account_state.assert.sql
      run_sql supabase_admin < supabase/migrations/__tests__/20261201201300_bind_message_sender.assert.sql
      ;;
    20261206004500_mute_skips_alerts_allows_replies.sql)
      run_sql postgres < "$migration"
      run_sql supabase_admin < supabase/migrations/__tests__/20261206004500_mute_skips_alerts_allows_replies.assert.sql
      ;;
    20261202211000_scope_zoho_webhook_completion.sql)
      test "$(run_sql postgres -c "SELECT EXISTS (SELECT FROM storage.buckets
        WHERE id = 'signatures' AND public IS FALSE)")" = t
      run_sql postgres < "$migration"
      ;;
  esac
done

# The final catalog probe below includes the exact pre-request hook exception.
test "$(run_sql postgres -c "
  SELECT to_regnamespace('net') IS NULL
    AND NOT EXISTS (SELECT FROM pg_extension WHERE extname IN ('pg_net', 'pg_cron'))
    AND NOT EXISTS (SELECT FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname IN ('job_queue_health','create_cron_job','get_cron_job_runs',
        'get_cron_jobs','toggle_cron_job','update_cron_schedule'))
")" = t
test "$(run_sql postgres -c "SELECT to_regprocedure('supabase_functions.http_request()') IS NOT NULL")" = t

# Exercise the same catalog-only query used for the hosted post-merge check.
test "$(run_sql postgres < deploy/db-roles/anon-lockout-production-probe.sql)" = 1

# Exercise the central roles with rollback-only fixtures.
run_sql supabase_admin -c "COMMENT ON DATABASE postgres IS 'codex disposable central workload fixture'"
run_sql supabase_admin < supabase/migrations/__tests__/20261202213000_central_workload_access.assert.sql
