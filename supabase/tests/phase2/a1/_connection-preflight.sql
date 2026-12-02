\set ON_ERROR_STOP on
\if :{?phase2_a1_target}
\else
\set phase2_a1_target ''
\endif
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

SELECT
  pg_catalog.set_config('phase2_a1.target', :'phase2_a1_target', true) AS target_setting,
  pg_catalog.set_config('phase2_a1.host', :'HOST', true) AS host_setting,
  pg_catalog.set_config('phase2_a1.port', :'PORT', true) AS port_setting,
  pg_catalog.set_config('phase2_a1.login', :'USER', true) AS login_setting
\gset

DO $connection$
DECLARE
  target text := pg_catalog.current_setting('phase2_a1.target');
  host text := pg_catalog.current_setting('phase2_a1.host');
  login text := pg_catalog.current_setting('phase2_a1.login');
BEGIN
  IF current_user <> session_user OR current_user NOT IN ('postgres', 'supabase_admin')
    OR pg_catalog.current_setting('server_version_num')::int < 160000
    OR pg_catalog.current_setting('phase2_a1.port') <> '5432'
  THEN
    RAISE EXCEPTION 'A1 requires a direct authorized PostgreSQL operator at port 5432';
  END IF;
  IF NOT (
    (target = 'local-disposable'
      AND current_database() IN ('phase2_a1_production_local', 'phase2_a1_preview_local')
      AND host IN ('/run/postgresql', '/var/run/postgresql') AND login = current_user
      AND pg_catalog.inet_server_addr() IS NULL)
    OR
    (target ~ '^[a-z0-9]{20}$' AND current_database() = 'postgres'
      AND ((host = 'db.' || target || '.supabase.co' AND login = current_user)
        OR (host ~ '^aws-[0-9]+-[a-z0-9-]+\.pooler\.supabase\.com$' AND login = current_user || '.' || target))
      AND EXISTS (SELECT FROM pg_catalog.pg_stat_ssl WHERE pid = pg_catalog.pg_backend_pid() AND ssl))
  ) THEN
    RAISE EXCEPTION 'A1 target confirmation and connection do not match';
  END IF;
  IF NOT pg_catalog.pg_try_advisory_xact_lock(20261202, 11) THEN
    RAISE EXCEPTION 'Another A1 fixture operation is running';
  END IF;
END
$connection$;
