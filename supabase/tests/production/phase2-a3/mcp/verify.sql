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

DO $verify$
DECLARE
  state record;
  bucket_present boolean := false;
  changes_rows bigint;
  app_objects bigint;
  admin_objects bigint;
  human_objects bigint;
  unexpected_objects bigint;
BEGIN
  IF to_regclass('storage.buckets') IS NOT NULL THEN
    SELECT EXISTS (SELECT FROM storage.buckets WHERE id = 'phase2-a3-scratch' OR name = 'phase2-a3-scratch')
      INTO bucket_present;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_namespace
    WHERE oid = to_regnamespace('phase2_a3') AND nspowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
      AND obj_description(oid, 'pg_namespace') = 'coach-dashboard phase2 A3 production fixture v2') THEN
    RAISE EXCEPTION 'A3 refuses an unmarked or independently owned namespace';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_class WHERE oid = to_regclass('phase2_a3.manifest') AND relkind = 'r'
      AND relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
      AND obj_description(oid, 'pg_class') = 'coach-dashboard phase2 A3 production fixture v2')
    OR NOT EXISTS (SELECT FROM pg_proc WHERE oid = to_regprocedure('phase2_a3.actor_cohort()') AND NOT prosecdef
      AND proowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
      AND obj_description(oid, 'pg_proc') = 'coach-dashboard phase2 A3 production fixture v2')
  THEN
    RAISE EXCEPTION 'A3 refuses unmarked or changed core fixture objects';
  END IF;
  IF (SELECT actor_fingerprint FROM phase2_a3.manifest WHERE singleton) IS DISTINCT FROM
    encode(sha256(convert_to(pg_get_functiondef(to_regprocedure('phase2_a3.actor_cohort()')), 'UTF8')), 'hex')
  THEN
    RAISE EXCEPTION 'A3 actor cohort changed';
  END IF;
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
  SELECT * INTO STRICT state FROM phase2_a3.manifest WHERE singleton;
  IF state.changes_fingerprint IS NOT NULL THEN
    IF NOT EXISTS (SELECT FROM pg_class WHERE oid = to_regclass('phase2_a3.change_events') AND relkind = 'r'
        AND relrowsecurity AND relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
        AND obj_description(oid, 'pg_class') = 'coach-dashboard phase2 A3 production fixture v2')
      OR NOT EXISTS (SELECT FROM pg_publication_rel pr JOIN pg_publication p ON p.oid = pr.prpubid
        WHERE p.pubname = 'supabase_realtime' AND NOT p.puballtables AND p.pubinsert
          AND pr.prrelid = to_regclass('phase2_a3.change_events') AND pr.prqual IS NULL AND pr.prattrs IS NULL)
    THEN
      RAISE EXCEPTION 'A3 Changes table or publication is unmarked or changed';
    END IF;
  ELSIF to_regclass('phase2_a3.change_events') IS NOT NULL THEN
    RAISE EXCEPTION 'A3 found unregistered Changes objects';
  END IF;
  IF state.changes_fingerprint IS DISTINCT FROM (
      SELECT encode(sha256(convert_to(string_agg(
        concat_ws('|', polrelid, polname, polcmd, polpermissive, polroles,
          pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid)),
        E'\n' ORDER BY polname), 'UTF8')), 'hex')
      FROM pg_policy
      WHERE polrelid = to_regclass('phase2_a3.change_events')
        AND polname IN ('phase2_a3_change_read')
    )
    OR state.storage_fingerprint IS DISTINCT FROM (
      SELECT encode(sha256(convert_to(string_agg(
        concat_ws('|', polrelid, polname, polcmd, polpermissive, polroles,
          pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid)),
        E'\n' ORDER BY polname), 'UTF8')), 'hex')
      FROM pg_policy
      WHERE polrelid = to_regclass('storage.objects')
        AND polname IN ('phase2_a3_storage_scope', 'phase2_a3_storage_access')
    )
    OR state.broadcast_fingerprint IS DISTINCT FROM (
      SELECT encode(sha256(convert_to(string_agg(
        concat_ws('|', polrelid, polname, polcmd, polpermissive, polroles,
          pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid)),
        E'\n' ORDER BY polname), 'UTF8')), 'hex')
      FROM pg_policy
      WHERE polrelid = to_regclass('realtime.messages')
        AND polname IN ('phase2_a3_broadcast_read_scope', 'phase2_a3_broadcast_write_scope', 'phase2_a3_broadcast_read', 'phase2_a3_broadcast_write')
    )
    OR bucket_present IS DISTINCT FROM (state.storage_fingerprint IS NOT NULL)
  THEN
    RAISE EXCEPTION 'A3 refuses unregistered or changed fixture policies or bucket';
  END IF;
  IF state.storage_fingerprint IS NOT NULL AND NOT EXISTS (
    SELECT FROM storage.buckets WHERE id = 'phase2-a3-scratch' AND name = id AND public IS FALSE
      AND file_size_limit = 4096 AND allowed_mime_types = ARRAY['text/plain']
  ) THEN
    RAISE EXCEPTION 'A3 refuses an unexpected Storage bucket';
  END IF;
  IF state.changes_fingerprint IS NOT NULL THEN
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
    SELECT count(*) INTO changes_rows FROM phase2_a3.change_events;
  END IF;
  IF state.storage_fingerprint IS NOT NULL THEN
    SELECT count(*) FILTER (WHERE name LIKE 'app/%'),
      count(*) FILTER (WHERE name LIKE 'admin/%'),
      count(*) FILTER (WHERE name LIKE 'human/%'),
      count(*) FILTER (WHERE name !~ '^(app|admin|human)/[a-z0-9][a-z0-9-]{0,40}[.]txt$')
      INTO app_objects, admin_objects, human_objects, unexpected_objects
    FROM storage.objects WHERE bucket_id = 'phase2-a3-scratch';
  END IF;
  PERFORM set_config('phase2_a3.verify_counts', jsonb_build_object(
    'changes_rows', changes_rows, 'app_objects', app_objects, 'admin_objects', admin_objects,
    'human_objects', human_objects, 'unexpected_objects', unexpected_objects)::text, true);
END;
$verify$;

-- Count only fixture metadata. Storage bytes and Realtime delivery are runtime checks.
SELECT changes_fingerprint IS NOT NULL AS changes_installed,
  storage_fingerprint IS NOT NULL AS storage_installed,
  broadcast_fingerprint IS NOT NULL AS broadcast_installed,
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
  current_setting('phase2_a3.verify_counts')::jsonb AS fixture_counts
FROM phase2_a3.manifest WHERE singleton;
ROLLBACK;
