-- Operator confirms the MCP project is ejoplrkrqvddiklwsfoj before running this file.
BEGIN;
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

DO $setup$
DECLARE
  subject_input constant text := '__A3_HUMAN_AUTH_UUID__';
  human_subject uuid;
  bucket_present boolean := false;
BEGIN
  IF NOT (current_setting('server_version_num')::integer >= 160000
  AND (SELECT count(*) FROM pg_roles WHERE rolname IN ('coach_app', 'coach_admin')
    AND NOT (rolcanlogin OR rolinherit OR rolbypassrls OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication)) = 2
  AND (SELECT count(DISTINCT roleid) FROM pg_auth_members
    WHERE roleid IN (to_regrole('coach_app'), to_regrole('coach_admin'))
      AND member = to_regrole('authenticator') AND set_option AND NOT inherit_option AND NOT admin_option) = 2
  AND NOT EXISTS (
    SELECT FROM pg_roles r CROSS JOIN (VALUES (to_regrole('coach_app')), (to_regrole('coach_admin'))) scoped(oid)
    WHERE ((r.rolname IN ('anon', 'authenticated', 'coach_app', 'coach_admin') AND r.oid <> scoped.oid
        AND pg_has_role(r.oid, scoped.oid, 'MEMBER'))
      OR (r.rolname = 'service_role' AND pg_has_role(scoped.oid, r.oid, 'MEMBER'))))) THEN
    RAISE EXCEPTION 'A3 requires the reviewed P2.1 role characteristics and membership';
  END IF;
  IF subject_input !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR subject_input IN ('00000000-0000-0000-0000-000000000000',
      'e5b33835-4f37-46e6-96f2-397fe15c92b9', '5dbdf99b-90f8-457e-bbc6-a02bee8700de')
  THEN
    RAISE EXCEPTION 'A3 requires the preselected disposable Auth UUID';
  END IF;
  human_subject := subject_input::uuid;
  IF NOT (
    EXISTS (SELECT FROM auth.users u JOIN public.profiles p ON p.id = u.id AND p.email = u.email
      WHERE u.id = human_subject AND u.role = 'authenticated' AND p.role = 'coach'
        AND u.raw_app_meta_data -> 'phase2_probe_fixture' = 'true'::jsonb
        AND p.registration_meta -> 'phase2_probe_fixture' = 'true'::jsonb AND p.monday_coach_id IS NULL)
    AND NOT EXISTS (SELECT FROM public.competitors WHERE coach_id = human_subject OR id = human_subject)
    AND NOT EXISTS (SELECT FROM public.game_platform_profiles WHERE coach_id = human_subject)
  )
  THEN
    RAISE EXCEPTION 'A3 requires the dual-marked disposable coach without a competitor or provider link';
  END IF;
  IF to_regclass('public.coaches') IS NOT NULL THEN
    IF EXISTS (SELECT FROM public.coaches WHERE auth_user_id = human_subject) THEN
      RAISE EXCEPTION 'A3 requires the disposable subject to have no linked coach record';
    END IF;
  END IF;
  IF to_regclass('storage.buckets') IS NOT NULL THEN
    SELECT EXISTS (SELECT FROM storage.buckets WHERE id = 'phase2-a3-scratch' OR name = 'phase2-a3-scratch')
      INTO bucket_present;
  END IF;
  IF to_regnamespace('phase2_a3') IS NOT NULL OR bucket_present
    OR (
      SELECT encode(sha256(convert_to(string_agg(
        concat_ws('|', polrelid, polname, polcmd, polpermissive, polroles,
          pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid)),
        E'\n' ORDER BY polname), 'UTF8')), 'hex')
      FROM pg_policy
      WHERE polrelid = to_regclass('storage.objects')
        AND polname IN ('phase2_a3_storage_scope', 'phase2_a3_storage_access')
    ) IS NOT NULL OR (
      SELECT encode(sha256(convert_to(string_agg(
        concat_ws('|', polrelid, polname, polcmd, polpermissive, polroles,
          pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid)),
        E'\n' ORDER BY polname), 'UTF8')), 'hex')
      FROM pg_policy
      WHERE polrelid = to_regclass('realtime.messages')
        AND polname IN ('phase2_a3_broadcast_read_scope', 'phase2_a3_broadcast_write_scope', 'phase2_a3_broadcast_read', 'phase2_a3_broadcast_write')
    ) IS NOT NULL
  THEN
    RAISE EXCEPTION 'A3 fixture names already exist; no existing objects were adopted';
  END IF;

  CREATE SCHEMA phase2_a3;
  COMMENT ON SCHEMA phase2_a3 IS 'coach-dashboard phase2 A3 production fixture v2';
  REVOKE ALL ON SCHEMA phase2_a3 FROM PUBLIC, anon, authenticated, authenticator, service_role;
  GRANT USAGE ON SCHEMA phase2_a3 TO coach_app, coach_admin, authenticated;

  CREATE TABLE phase2_a3.manifest (
    singleton boolean PRIMARY KEY CHECK (singleton),
    actor_fingerprint text NOT NULL,
    changes_fingerprint text,
    storage_fingerprint text,
    broadcast_fingerprint text
  );
  COMMENT ON TABLE phase2_a3.manifest IS 'coach-dashboard phase2 A3 production fixture v2';
  REVOKE ALL ON TABLE phase2_a3.manifest FROM PUBLIC, anon, authenticated, authenticator, service_role;

  EXECUTE format($actor$
    CREATE FUNCTION phase2_a3.actor_cohort()
    RETURNS text LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
    RETURN CASE current_user::text
      WHEN 'coach_app' THEN CASE WHEN auth.uid() = 'e5b33835-4f37-46e6-96f2-397fe15c92b9'::uuid THEN 'app' END
      WHEN 'coach_admin' THEN CASE WHEN auth.uid() = '5dbdf99b-90f8-457e-bbc6-a02bee8700de'::uuid THEN 'admin' END
      WHEN 'authenticated' THEN CASE WHEN auth.uid() = %L::uuid THEN 'human' END
    END
  $actor$, human_subject);
  COMMENT ON FUNCTION phase2_a3.actor_cohort() IS 'coach-dashboard phase2 A3 production fixture v2';
  REVOKE ALL ON FUNCTION phase2_a3.actor_cohort() FROM PUBLIC, anon, authenticated, authenticator, service_role;
  GRANT EXECUTE ON FUNCTION phase2_a3.actor_cohort() TO coach_app, coach_admin, authenticated;
  INSERT INTO phase2_a3.manifest (singleton, actor_fingerprint) VALUES
    (true, encode(sha256(convert_to(pg_get_functiondef('phase2_a3.actor_cohort()'::regprocedure), 'UTF8')), 'hex'));
  IF EXISTS (
    SELECT FROM pg_roles WHERE rolname IN ('anon', 'authenticator', 'service_role')
      AND (has_schema_privilege(oid, 'phase2_a3', 'USAGE')
        OR has_function_privilege(oid, 'phase2_a3.actor_cohort()', 'EXECUTE'))
  ) OR (SELECT count(*) FROM pg_roles WHERE rolname IN ('coach_app', 'coach_admin', 'authenticated')
    AND has_schema_privilege(oid, 'phase2_a3', 'USAGE')
    AND has_function_privilege(oid, 'phase2_a3.actor_cohort()', 'EXECUTE')) <> 3
  OR EXISTS (
    SELECT FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
      WHERE c.oid = 'phase2_a3.manifest'::regclass AND a.grantee <> c.relowner
  ) OR EXISTS (
    SELECT FROM pg_attribute WHERE attrelid = 'phase2_a3.manifest'::regclass AND attacl IS NOT NULL
  ) OR EXISTS (
    SELECT FROM pg_namespace n CROSS JOIN LATERAL aclexplode(n.nspacl) a
      WHERE n.oid = 'phase2_a3'::regnamespace AND a.grantee <> n.nspowner
        AND (a.grantee NOT IN (to_regrole('coach_app'), to_regrole('coach_admin'), to_regrole('authenticated'))
          OR a.privilege_type <> 'USAGE' OR a.is_grantable)
  ) OR EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
      WHERE p.oid = 'phase2_a3.actor_cohort()'::regprocedure AND a.grantee <> p.proowner
        AND (a.grantee NOT IN (to_regrole('coach_app'), to_regrole('coach_admin'), to_regrole('authenticated'))
          OR a.privilege_type <> 'EXECUTE' OR a.is_grantable)
  ) THEN
    RAISE EXCEPTION 'A3 core fixture privileges changed';
  END IF;

  -- Each product is rolled back independently if the normal operator lacks a
  -- managed DDL privilege. No managed grant, role, or product setting changes.
  IF EXISTS (SELECT FROM pg_publication WHERE pubname = 'supabase_realtime' AND NOT puballtables AND pubinsert) THEN
    BEGIN
      CREATE TABLE phase2_a3.change_events (
        event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        run_label text NOT NULL CHECK (run_label IN ('baseline-a3', 'post-a4-a3')),
        step text NOT NULL CHECK (step IN ('first', 'foreign', 'last')),
        cohort text NOT NULL CHECK (cohort IN ('app', 'admin', 'human'))
      );
      COMMENT ON TABLE phase2_a3.change_events IS 'coach-dashboard phase2 A3 production fixture v2';
      REVOKE ALL ON TABLE phase2_a3.change_events FROM PUBLIC, anon, authenticated, authenticator, service_role;
      GRANT SELECT ON TABLE phase2_a3.change_events TO coach_app, coach_admin, authenticated;
      ALTER TABLE phase2_a3.change_events ENABLE ROW LEVEL SECURITY;
      CREATE POLICY phase2_a3_change_read ON phase2_a3.change_events
        FOR SELECT TO coach_app, coach_admin, authenticated USING (cohort = (SELECT phase2_a3.actor_cohort()));
      ALTER PUBLICATION supabase_realtime ADD TABLE ONLY phase2_a3.change_events;
      IF (SELECT count(*) FROM pg_roles WHERE rolname IN ('coach_app', 'coach_admin', 'authenticated')
          AND has_table_privilege(oid, 'phase2_a3.change_events', 'SELECT')) <> 3 OR EXISTS (
        SELECT FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
          WHERE c.oid = 'phase2_a3.change_events'::regclass AND a.grantee <> c.relowner
            AND (a.grantee NOT IN (to_regrole('coach_app'), to_regrole('coach_admin'), to_regrole('authenticated'))
              OR a.privilege_type <> 'SELECT' OR a.is_grantable)
      ) OR EXISTS (
        SELECT FROM pg_attribute WHERE attrelid = 'phase2_a3.change_events'::regclass AND attacl IS NOT NULL
      ) THEN
        RAISE EXCEPTION 'A3 Changes fixtures have unexpected access';
      END IF;
      UPDATE phase2_a3.manifest SET changes_fingerprint = (
      SELECT encode(sha256(convert_to(string_agg(
        concat_ws('|', polrelid, polname, polcmd, polpermissive, polroles,
          pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid)),
        E'\n' ORDER BY polname), 'UTF8')), 'hex')
      FROM pg_policy
      WHERE polrelid = to_regclass('phase2_a3.change_events')
        AND polname IN ('phase2_a3_change_read')
    ) WHERE singleton;
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE NOTICE 'A3 Changes skipped: publication change unavailable to the management operator';
    END;
  END IF;

  IF EXISTS (SELECT FROM pg_class WHERE oid = to_regclass('storage.objects') AND relrowsecurity)
  AND to_regclass('storage.buckets') IS NOT NULL
  AND (SELECT count(*) FROM pg_roles WHERE rolname IN ('coach_app', 'coach_admin', 'authenticated')
    AND has_schema_privilege(oid, to_regnamespace('storage'), 'USAGE')
    AND has_table_privilege(oid, to_regclass('storage.objects'), 'SELECT')
    AND has_table_privilege(oid, to_regclass('storage.objects'), 'INSERT')
    AND has_table_privilege(oid, to_regclass('storage.objects'), 'UPDATE')
    AND has_table_privilege(oid, to_regclass('storage.objects'), 'DELETE')) = 3 THEN
    BEGIN
      INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
      VALUES ('phase2-a3-scratch', 'phase2-a3-scratch', false, 4096, ARRAY['text/plain']);
      CREATE POLICY phase2_a3_storage_scope ON storage.objects AS RESTRICTIVE FOR ALL TO PUBLIC
      USING (CASE WHEN bucket_id = 'phase2-a3-scratch' THEN
          CASE WHEN current_user IN ('coach_app', 'coach_admin', 'authenticated') THEN
            name ~ '^(app|admin|human)/[a-z0-9][a-z0-9-]{0,40}\.txt$'
            AND pg_catalog.split_part(name, '/', 1) = (SELECT phase2_a3.actor_cohort())
          ELSE false END
        ELSE true END);
      CREATE POLICY phase2_a3_storage_access ON storage.objects FOR ALL TO coach_app, coach_admin, authenticated
        USING (bucket_id = 'phase2-a3-scratch') WITH CHECK (bucket_id = 'phase2-a3-scratch');
      UPDATE phase2_a3.manifest SET storage_fingerprint = (
      SELECT encode(sha256(convert_to(string_agg(
        concat_ws('|', polrelid, polname, polcmd, polpermissive, polroles,
          pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid)),
        E'\n' ORDER BY polname), 'UTF8')), 'hex')
      FROM pg_policy
      WHERE polrelid = to_regclass('storage.objects')
        AND polname IN ('phase2_a3_storage_scope', 'phase2_a3_storage_access')
    ) WHERE singleton;
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE NOTICE 'A3 Storage skipped: managed fixture policy or bucket creation unavailable';
    END;
  END IF;

  IF EXISTS (SELECT FROM pg_class WHERE oid = to_regclass('realtime.messages') AND relrowsecurity)
  AND (SELECT count(*) FROM pg_roles WHERE rolname IN ('coach_app', 'coach_admin', 'authenticated')
    AND has_schema_privilege(oid, to_regnamespace('realtime'), 'USAGE')
    AND has_function_privilege(oid, to_regprocedure('realtime.topic()'), 'EXECUTE')
    AND has_table_privilege(oid, to_regclass('realtime.messages'), 'SELECT')
    AND has_table_privilege(oid, to_regclass('realtime.messages'), 'INSERT')) = 3 THEN
    BEGIN
      CREATE POLICY phase2_a3_broadcast_read_scope ON realtime.messages AS RESTRICTIVE FOR SELECT TO PUBLIC
      USING (CASE WHEN realtime.topic() IN ('phase2-a3:app', 'phase2-a3:admin', 'phase2-a3:human') THEN
          CASE WHEN current_user IN ('coach_app', 'coach_admin', 'authenticated') THEN
            extension = 'broadcast' AND realtime.topic() = 'phase2-a3:' || (SELECT phase2_a3.actor_cohort())
          ELSE false END
        ELSE true END);
      CREATE POLICY phase2_a3_broadcast_write_scope ON realtime.messages AS RESTRICTIVE FOR INSERT TO PUBLIC
      WITH CHECK (CASE WHEN realtime.topic() IN ('phase2-a3:app', 'phase2-a3:admin', 'phase2-a3:human') THEN
          CASE WHEN current_user IN ('coach_app', 'coach_admin', 'authenticated') THEN
            extension = 'broadcast' AND realtime.topic() = 'phase2-a3:' || (SELECT phase2_a3.actor_cohort())
          ELSE false END
        ELSE true END);
      CREATE POLICY phase2_a3_broadcast_read ON realtime.messages
        FOR SELECT TO coach_app, coach_admin, authenticated
        USING (extension = 'broadcast' AND realtime.topic() IN ('phase2-a3:app', 'phase2-a3:admin', 'phase2-a3:human'));
      CREATE POLICY phase2_a3_broadcast_write ON realtime.messages
        FOR INSERT TO coach_app, coach_admin, authenticated
        WITH CHECK (extension = 'broadcast' AND realtime.topic() IN ('phase2-a3:app', 'phase2-a3:admin', 'phase2-a3:human'));
      UPDATE phase2_a3.manifest SET broadcast_fingerprint = (
      SELECT encode(sha256(convert_to(string_agg(
        concat_ws('|', polrelid, polname, polcmd, polpermissive, polroles,
          pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid)),
        E'\n' ORDER BY polname), 'UTF8')), 'hex')
      FROM pg_policy
      WHERE polrelid = to_regclass('realtime.messages')
        AND polname IN ('phase2_a3_broadcast_read_scope', 'phase2_a3_broadcast_write_scope', 'phase2_a3_broadcast_read', 'phase2_a3_broadcast_write')
    ) WHERE singleton;
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE NOTICE 'A3 Broadcast skipped: managed fixture policy creation unavailable';
    END;
  END IF;
END;
$setup$;

SELECT changes_fingerprint IS NOT NULL AS changes_installed,
  storage_fingerprint IS NOT NULL AS storage_installed,
  broadcast_fingerprint IS NOT NULL AS broadcast_installed
FROM phase2_a3.manifest WHERE singleton;
COMMIT;
