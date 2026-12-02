-- Paste this entire file into the Supabase management SQL tool bound to project ejoplrkrqvddiklwsfoj.
-- The tool's project selector is the target receipt.
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $owned_fixture_only$
DECLARE
  marker CONSTANT text := 'coach-dashboard A1 workload-only production probe v1';
  fixture_schema oid := to_regnamespace('phase2_a1_production');
  fixture_table oid := to_regclass('phase2_a1_production.sentinels');
  fixture_rpc oid := to_regprocedure('public.phase2_a1_workload_identity()');
  operator_oid oid := 'postgres'::regrole;
BEGIN
  IF current_user <> 'postgres' OR current_database() <> 'postgres' THEN
    RAISE EXCEPTION 'A1-W requires the project-bound management operator';
  END IF;
  IF NOT pg_try_advisory_xact_lock(20261202, 11) THEN
    RAISE EXCEPTION 'Another A1 fixture operation is running';
  END IF;

  IF (fixture_schema IS NOT NULL AND NOT EXISTS (
      SELECT FROM pg_namespace WHERE oid = fixture_schema AND nspowner = operator_oid
        AND obj_description(oid, 'pg_namespace') = marker
    )) OR (fixture_table IS NOT NULL AND NOT EXISTS (
      SELECT FROM pg_class WHERE oid = fixture_table AND relkind = 'r' AND relowner = operator_oid
        AND obj_description(oid, 'pg_class') = marker
    )) OR (fixture_rpc IS NOT NULL AND NOT EXISTS (
      SELECT FROM pg_proc WHERE oid = fixture_rpc AND proowner = operator_oid
        AND obj_description(oid, 'pg_proc') = marker
    )) OR EXISTS (
      SELECT FROM pg_proc WHERE pronamespace = 'public'::regnamespace
        AND (proname = 'phase2_a1_human_ownership'
          OR (proname = 'phase2_a1_workload_identity' AND oid IS DISTINCT FROM fixture_rpc))
    )
  THEN
    RAISE EXCEPTION 'A1-W cleanup found a different or unmarked fixture';
  END IF;
END;
$owned_fixture_only$;

DROP FUNCTION IF EXISTS public.phase2_a1_workload_identity() RESTRICT;
DROP TABLE IF EXISTS phase2_a1_production.sentinels RESTRICT;
DROP SCHEMA IF EXISTS phase2_a1_production RESTRICT;
NOTIFY pgrst, 'reload schema';
COMMIT;
