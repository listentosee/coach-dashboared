-- Operator confirms the MCP project is ejoplrkrqvddiklwsfoj before running this file.
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
DO $target$
DECLARE
  subject_input constant text := '__A3_HUMAN_AUTH_UUID__';
  human_subject uuid;
  marked_human boolean;
BEGIN
  IF current_user <> 'postgres' OR session_user <> 'postgres' OR current_database() <> 'postgres' THEN
    RAISE EXCEPTION 'A3 requires the reviewed postgres management SQL context';
  END IF;
  IF NOT pg_try_advisory_xact_lock(20261202, 3) THEN
    RAISE EXCEPTION 'Another A3 fixture operation is running';
  END IF;
  IF subject_input !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR subject_input IN ('00000000-0000-0000-0000-000000000000',
      'e5b33835-4f37-46e6-96f2-397fe15c92b9', '5dbdf99b-90f8-457e-bbc6-a02bee8700de')
  THEN
    RAISE EXCEPTION 'A3 requires the preselected disposable Auth UUID';
  END IF;
  human_subject := subject_input::uuid;
  marked_human := (
    EXISTS (SELECT FROM auth.users u JOIN public.profiles p ON p.id = u.id AND p.email = u.email
      WHERE u.id = human_subject AND u.role = 'authenticated' AND p.role = 'coach'
        AND u.raw_app_meta_data -> 'phase2_probe_fixture' = 'true'::jsonb
        AND p.registration_meta -> 'phase2_probe_fixture' = 'true'::jsonb AND p.monday_coach_id IS NULL)
    AND NOT EXISTS (SELECT FROM public.competitors WHERE coach_id = human_subject OR id = human_subject)
    AND NOT EXISTS (SELECT FROM public.game_platform_profiles WHERE coach_id = human_subject)
  );
  IF marked_human AND to_regclass('public.coaches') IS NOT NULL THEN
    marked_human := NOT EXISTS (SELECT FROM public.coaches WHERE auth_user_id = human_subject);
  END IF;
  PERFORM set_config('phase2_a3.marked_human', marked_human::text, true);
END;
$target$;

-- Ready flags do not reveal account identifiers or addresses.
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
  current_setting('phase2_a3.marked_human')::boolean AS unique_marked_human;
ROLLBACK;
