-- Operator confirms the MCP project is ejoplrkrqvddiklwsfoj before running this file.
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
DO $target$
BEGIN
  IF current_user <> 'postgres' OR session_user <> 'postgres' OR current_database() <> 'postgres' THEN
    RAISE EXCEPTION 'A3 requires the reviewed postgres management SQL context';
  END IF;
  IF NOT pg_try_advisory_xact_lock(20261202, 3) THEN
    RAISE EXCEPTION 'Another A3 fixture operation is running';
  END IF;
END;
$target$;

-- Ready flags are metadata checks. Verify that the one marked human is disposable separately.
SELECT (current_setting('server_version_num')::integer >= 160000
  AND (SELECT count(*) FROM pg_roles WHERE rolname IN ('coach_app', 'coach_admin')
    AND NOT (rolcanlogin OR rolinherit OR rolbypassrls OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication)) = 2
  AND (SELECT count(DISTINCT roleid) FROM pg_auth_members
    WHERE roleid IN (to_regrole('coach_app'), to_regrole('coach_admin'))
      AND member = to_regrole('authenticator') AND set_option AND NOT inherit_option AND NOT admin_option) = 2
  AND NOT EXISTS (
    SELECT FROM pg_roles r CROSS JOIN (VALUES (to_regrole('coach_app')), (to_regrole('coach_admin'))) scoped(oid)
    WHERE ((r.rolname IN ('anon', 'authenticated', 'coach_app', 'coach_admin') AND r.oid <> scoped.oid
        AND pg_has_role(r.oid, scoped.oid, 'MEMBER'))
      OR (r.rolname = 'service_role' AND pg_has_role(scoped.oid, r.oid, 'MEMBER'))))) AS workload_roles_ready,
  (EXISTS (SELECT FROM pg_publication WHERE pubname = 'supabase_realtime' AND NOT puballtables AND pubinsert)) AS changes_publication_ready,
  (EXISTS (SELECT FROM pg_class WHERE oid = to_regclass('storage.objects') AND relrowsecurity)
  AND to_regclass('storage.buckets') IS NOT NULL
  AND (SELECT count(*) FROM pg_roles WHERE rolname IN ('coach_app', 'coach_admin', 'authenticated')
    AND has_schema_privilege(oid, to_regnamespace('storage'), 'USAGE')
    AND has_table_privilege(oid, to_regclass('storage.objects'), 'SELECT')
    AND has_table_privilege(oid, to_regclass('storage.objects'), 'INSERT')
    AND has_table_privilege(oid, to_regclass('storage.objects'), 'UPDATE')
    AND has_table_privilege(oid, to_regclass('storage.objects'), 'DELETE')) = 3) AS storage_acl_ready,
  (EXISTS (SELECT FROM pg_class WHERE oid = to_regclass('realtime.messages') AND relrowsecurity)
  AND (SELECT count(*) FROM pg_roles WHERE rolname IN ('coach_app', 'coach_admin', 'authenticated')
    AND has_schema_privilege(oid, to_regnamespace('realtime'), 'USAGE')
    AND has_function_privilege(oid, to_regprocedure('realtime.topic()'), 'EXECUTE')
    AND has_table_privilege(oid, to_regclass('realtime.messages'), 'SELECT')
    AND has_table_privilege(oid, to_regclass('realtime.messages'), 'INSERT')) = 3) AS broadcast_acl_ready,
  ((SELECT count(*) FROM auth.users
  WHERE email = 'phase2-probe-3@example.com' AND role = 'authenticated'
    AND raw_app_meta_data -> 'phase2_probe_fixture' = 'true'::jsonb) = 1) AS unique_marked_human;
ROLLBACK;
