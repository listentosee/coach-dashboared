DO $fixture$
DECLARE
  marker constant text := 'coach-dashboard A1 temporary production probe v1';
  schema_oid oid := pg_catalog.to_regnamespace('phase2_a1_production');
  table_oid oid := pg_catalog.to_regclass('phase2_a1_production.sentinels');
  workload oid := pg_catalog.to_regprocedure('public.phase2_a1_workload_identity()');
  human oid := pg_catalog.to_regprocedure('public.phase2_a1_human_ownership()');
  operator_oid oid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = current_user);
  readers oid[] := ARRAY(SELECT oid FROM pg_catalog.pg_roles WHERE rolname IN ('authenticated', 'coach_app', 'coach_admin'));
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_namespace WHERE oid = schema_oid AND nspowner = operator_oid
      AND pg_catalog.obj_description(oid, 'pg_namespace') = marker)
    OR NOT EXISTS (SELECT FROM pg_catalog.pg_class WHERE oid = table_oid AND relowner = operator_oid
      AND relkind = 'r' AND relrowsecurity AND pg_catalog.obj_description(oid, 'pg_class') = marker)
    OR 2 <> (SELECT pg_catalog.count(*) FROM pg_catalog.pg_proc WHERE oid IN (workload, human)
      AND proowner = operator_oid AND NOT prosecdef AND provolatile = 's'
      AND proconfig = ARRAY['search_path=""'] AND pg_catalog.obj_description(oid, 'pg_proc') = marker)
  THEN
    RAISE EXCEPTION 'A1 fixture markers, owners or security attributes do not match';
  END IF;

  IF 1 <> (SELECT pg_catalog.count(*) FROM pg_catalog.pg_policy WHERE polrelid = table_oid)
    OR NOT EXISTS (
      SELECT FROM pg_catalog.pg_policy p WHERE p.polrelid = table_oid
        AND p.polname = 'phase2_a1_ownership' AND p.polcmd = 'r' AND p.polpermissive
        AND p.polroles @> readers AND readers @> p.polroles
        AND pg_catalog.regexp_replace(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '[[:space:]]', '', 'g')
          = '(owner_id=(SELECTauth.uid()ASuid))'
    )
    OR EXISTS (
      SELECT FROM pg_catalog.pg_namespace n CROSS JOIN LATERAL pg_catalog.aclexplode(n.nspacl) acl
      WHERE n.oid = schema_oid AND acl.grantee <> operator_oid
        AND (NOT acl.grantee = ANY(readers) OR acl.privilege_type <> 'USAGE' OR acl.is_grantable)
    )
    OR EXISTS (
      SELECT FROM pg_catalog.pg_class c CROSS JOIN LATERAL pg_catalog.aclexplode(c.relacl) acl
      WHERE c.oid = table_oid AND acl.grantee <> operator_oid
        AND (NOT acl.grantee = ANY(readers) OR acl.privilege_type <> 'SELECT' OR acl.is_grantable)
    )
    OR EXISTS (
      SELECT FROM pg_catalog.pg_attribute WHERE attrelid = table_oid AND attacl IS NOT NULL
    )
    OR EXISTS (
      SELECT FROM pg_catalog.pg_proc p CROSS JOIN LATERAL pg_catalog.aclexplode(p.proacl) acl
      WHERE p.oid IN (workload, human) AND acl.grantee <> operator_oid
        AND (NOT acl.grantee = ANY(readers) OR acl.privilege_type <> 'EXECUTE' OR acl.is_grantable)
    )
    OR pg_catalog.has_function_privilege('authenticated', workload, 'EXECUTE')
    OR EXISTS (
      SELECT FROM pg_catalog.unnest(readers) AS reader(oid)
      WHERE NOT pg_catalog.has_schema_privilege(reader.oid, schema_oid, 'USAGE')
        OR NOT pg_catalog.has_table_privilege(reader.oid, table_oid, 'SELECT')
        OR NOT pg_catalog.has_function_privilege(reader.oid, human, 'EXECUTE')
        OR (reader.oid <> 'authenticated'::pg_catalog.regrole::oid
          AND NOT pg_catalog.has_function_privilege(reader.oid, workload, 'EXECUTE'))
    )
    OR EXISTS (
      SELECT FROM pg_catalog.pg_roles r WHERE r.rolname IN ('anon', 'authenticator', 'service_role')
        AND (pg_catalog.has_schema_privilege(r.oid, schema_oid, 'USAGE')
          OR pg_catalog.has_table_privilege(r.oid, table_oid, 'SELECT')
          OR pg_catalog.has_function_privilege(r.oid, workload, 'EXECUTE')
          OR pg_catalog.has_function_privilege(r.oid, human, 'EXECUTE'))
    )
  THEN
    RAISE EXCEPTION 'A1 policy or fixture grants do not match the closed probe scope';
  END IF;

  IF (SELECT pg_catalog.count(*) FROM phase2_a1_production.sentinels) <> 3
    OR NOT EXISTS (SELECT FROM phase2_a1_production.sentinels
      WHERE fixture = 'app' AND owner_id = 'e5b33835-4f37-46e6-96f2-397fe15c92b9')
    OR NOT EXISTS (SELECT FROM phase2_a1_production.sentinels
      WHERE fixture = 'admin' AND owner_id = '5dbdf99b-90f8-457e-bbc6-a02bee8700de')
    OR NOT EXISTS (SELECT FROM phase2_a1_production.sentinels
      WHERE fixture = 'human' AND owner_id = pg_catalog.current_setting('phase2_a1.human_owner_id')::uuid)
  THEN
    RAISE EXCEPTION 'A1 fixture rows do not match approved subjects';
  END IF;
END
$fixture$;
