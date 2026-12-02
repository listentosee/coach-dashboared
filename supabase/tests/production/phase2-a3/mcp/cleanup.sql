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

DO $cleanup$
DECLARE
  state record;
  bucket_present boolean := false;
BEGIN
  IF to_regclass('storage.buckets') IS NOT NULL THEN
    SELECT EXISTS (SELECT FROM storage.buckets WHERE id = 'phase2-a3-scratch' OR name = 'phase2-a3-scratch')
      INTO bucket_present;
  END IF;
  IF to_regnamespace('phase2_a3') IS NULL THEN
    IF bucket_present
      OR (
      SELECT encode(sha256(convert_to(string_agg(
        concat_ws('|', polrelid, polname, polcmd, polpermissive, polroles,
          pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid)),
        E'\n' ORDER BY polname), 'UTF8')), 'hex')
      FROM pg_policy
      WHERE polrelid = to_regclass('storage.objects')
        AND polname IN ('phase2_a3_storage_scope', 'phase2_a3_storage_access')
    ) IS NOT NULL
      OR (
      SELECT encode(sha256(convert_to(string_agg(
        concat_ws('|', polrelid, polname, polcmd, polpermissive, polroles,
          pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid)),
        E'\n' ORDER BY polname), 'UTF8')), 'hex')
      FROM pg_policy
      WHERE polrelid = to_regclass('realtime.messages')
        AND polname IN ('phase2_a3_broadcast_read_scope', 'phase2_a3_broadcast_write_scope', 'phase2_a3_broadcast_read', 'phase2_a3_broadcast_write')
    ) IS NOT NULL
    THEN
      RAISE EXCEPTION 'A3 cleanup refuses reserved objects without a marked namespace';
    END IF;
    RETURN;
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

  IF state.storage_fingerprint IS NOT NULL THEN
    -- Serialize the empty check with object inserts and avoid SQL file deletion.
    PERFORM 1 FROM storage.buckets WHERE id = 'phase2-a3-scratch' FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'A3 fixture bucket changed before cleanup';
    END IF;
    DROP POLICY phase2_a3_storage_scope ON storage.objects;
    DROP POLICY phase2_a3_storage_access ON storage.objects;
    -- The DDL holds the managed table lock through this check and the bucket
    -- deletion, including on Storage versions without a bucket foreign key.
    IF EXISTS (SELECT FROM storage.objects WHERE bucket_id = 'phase2-a3-scratch') THEN
      RAISE EXCEPTION 'A3 cleanup requires an empty fixture bucket; remove bytes through Storage API first';
    END IF;
    PERFORM set_config('storage.allow_delete_query', 'true', true);
    DELETE FROM storage.buckets WHERE id = 'phase2-a3-scratch' AND name = id AND public IS FALSE;
  END IF;

  IF state.broadcast_fingerprint IS NOT NULL THEN
    DROP POLICY phase2_a3_broadcast_read_scope ON realtime.messages;
    DROP POLICY phase2_a3_broadcast_write_scope ON realtime.messages;
    DROP POLICY phase2_a3_broadcast_read ON realtime.messages;
    DROP POLICY phase2_a3_broadcast_write ON realtime.messages;
  END IF;

  IF state.changes_fingerprint IS NOT NULL THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE ONLY phase2_a3.change_events;
    DROP TABLE phase2_a3.change_events RESTRICT;
  END IF;
  DROP TABLE phase2_a3.manifest RESTRICT;
  DROP FUNCTION phase2_a3.actor_cohort() RESTRICT;
  DROP SCHEMA phase2_a3 RESTRICT;
END;
$cleanup$;

SELECT to_regnamespace('phase2_a3') IS NULL AS fixtures_absent;
COMMIT;
