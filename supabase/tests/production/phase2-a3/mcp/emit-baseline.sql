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

DO $emit$
BEGIN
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
  IF NOT EXISTS (SELECT FROM pg_class WHERE oid = to_regclass('phase2_a3.change_events') AND relkind = 'r'
        AND relrowsecurity AND relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
        AND obj_description(oid, 'pg_class') = 'coach-dashboard phase2 A3 production fixture v2')
      OR NOT EXISTS (SELECT FROM pg_publication_rel pr JOIN pg_publication p ON p.oid = pr.prpubid
        WHERE p.pubname = 'supabase_realtime' AND NOT p.puballtables AND p.pubinsert
          AND pr.prrelid = to_regclass('phase2_a3.change_events') AND pr.prqual IS NULL AND pr.prattrs IS NULL)
    THEN
      RAISE EXCEPTION 'A3 Changes table or publication is unmarked or changed';
    END IF;
  IF (SELECT changes_fingerprint FROM phase2_a3.manifest WHERE singleton) IS DISTINCT FROM (
      SELECT encode(sha256(convert_to(string_agg(
        concat_ws('|', polrelid, polname, polcmd, polpermissive, polroles,
          pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid)),
        E'\n' ORDER BY polname), 'UTF8')), 'hex')
      FROM pg_policy
      WHERE polrelid = to_regclass('phase2_a3.change_events')
        AND polname IN ('phase2_a3_change_read')
    ) THEN
    RAISE EXCEPTION 'A3 refuses emission outside marked Changes policies';
  END IF;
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
END;
$emit$;

-- One bounded committed batch, with known own-cohort positives around foreign controls.
INSERT INTO phase2_a3.change_events (run_label, step, cohort)
SELECT 'baseline-a3', steps.label, cohorts.label
FROM (VALUES (1, 'first'), (2, 'foreign'), (3, 'last')) steps(ord, label)
CROSS JOIN (VALUES (1, 'app'), (2, 'admin'), (3, 'human')) cohorts(ord, label)
ORDER BY steps.ord, cohorts.ord;
SELECT true AS emitted;
COMMIT;
