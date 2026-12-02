-- Paste this entire file into the Supabase management SQL tool bound to project ejoplrkrqvddiklwsfoj.
-- The tool's project selector is the target receipt.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $preflight$
DECLARE
  workload text;
  sentinel_ids CONSTANT uuid[] := ARRAY[
    'e5b33835-4f37-46e6-96f2-397fe15c92b9'::uuid, '5dbdf99b-90f8-457e-bbc6-a02bee8700de'::uuid,
    '74b32e89-13ca-4b8e-9bc4-b2642739e742'::uuid
  ];
BEGIN
  IF current_user <> 'postgres' OR current_database() <> 'postgres' THEN
    RAISE EXCEPTION 'A1-W requires the project-bound management operator';
  END IF;
  IF NOT pg_try_advisory_xact_lock(20261202, 11) THEN
    RAISE EXCEPTION 'Another A1 fixture operation is running';
  END IF;

  FOREACH workload IN ARRAY ARRAY['coach_app', 'coach_admin'] LOOP
    IF NOT EXISTS (
      SELECT FROM pg_roles role
      JOIN pg_auth_members membership ON membership.roleid = role.oid
      WHERE role.rolname = workload
        AND NOT (role.rolcanlogin OR role.rolinherit OR role.rolsuper OR role.rolbypassrls
          OR role.rolcreatedb OR role.rolcreaterole OR role.rolreplication)
        AND membership.member = 'authenticator'::regrole
        AND membership.set_option AND NOT membership.inherit_option AND NOT membership.admin_option
    ) OR pg_has_role('anon', workload, 'MEMBER') OR pg_has_role('authenticated', workload, 'MEMBER')
      OR NOT has_schema_privilege(workload, 'public', 'USAGE')
      OR NOT has_function_privilege(workload, 'auth.uid()', 'EXECUTE')
    THEN
      RAISE EXCEPTION 'A1-W requires the P2.1 roles, isolated SET-only membership and existing UID/REST access';
    END IF;
  END LOOP;

  IF EXISTS (SELECT FROM auth.users WHERE id = ANY(sentinel_ids))
    OR EXISTS (SELECT FROM public.profiles WHERE id = ANY(sentinel_ids))
  THEN
    RAISE EXCEPTION 'A1-W sentinel subjects must have no Auth or profile rows';
  END IF;
END;
$preflight$;

DO $verify_fixture$
DECLARE
  marker CONSTANT text := 'coach-dashboard A1 workload-only production probe v1';
  fixture_schema oid := to_regnamespace('phase2_a1_production');
  fixture_table oid := to_regclass('phase2_a1_production.sentinels');
  fixture_rpc oid := to_regprocedure('public.phase2_a1_workload_identity()');
  operator_oid oid := 'postgres'::regrole;
  readers oid[] := ARRAY['coach_app'::regrole::oid, 'coach_admin'::regrole::oid];
BEGIN
  IF NOT EXISTS (SELECT FROM pg_namespace WHERE oid = fixture_schema AND nspowner = operator_oid
      AND obj_description(oid, 'pg_namespace') = marker)
    OR NOT EXISTS (SELECT FROM pg_class WHERE oid = fixture_table AND relowner = operator_oid
      AND relkind = 'r' AND relrowsecurity AND obj_description(oid, 'pg_class') = marker)
    OR NOT EXISTS (SELECT FROM pg_proc WHERE oid = fixture_rpc AND proowner = operator_oid
      AND NOT prosecdef AND provolatile = 's' AND prorettype = 'jsonb'::regtype
      AND proconfig = ARRAY['search_path=""'] AND obj_description(oid, 'pg_proc') = marker)
    OR EXISTS (SELECT FROM pg_proc WHERE pronamespace = 'public'::regnamespace
      AND (proname = 'phase2_a1_human_ownership' OR (proname = 'phase2_a1_workload_identity' AND oid <> fixture_rpc)))
  THEN
    RAISE EXCEPTION 'A1-W fixture markers, owners or security attributes do not match';
  END IF;

  IF (SELECT count(*) FROM pg_policy WHERE polrelid = fixture_table) <> 1
    OR NOT EXISTS (SELECT FROM pg_policy WHERE polrelid = fixture_table
      AND polname = 'phase2_a1_ownership' AND polcmd = 'r' AND polpermissive
      AND polroles @> readers AND readers @> polroles
      AND regexp_replace(pg_get_expr(polqual, polrelid), '[[:space:]]', '', 'g') = '(owner_id=(SELECTauth.uid()ASuid))')
    OR EXISTS (
      SELECT FROM pg_namespace n CROSS JOIN LATERAL aclexplode(n.nspacl) acl
      WHERE n.oid = fixture_schema AND acl.grantee <> operator_oid
        AND (NOT acl.grantee = ANY(readers) OR acl.privilege_type <> 'USAGE' OR acl.is_grantable)
    ) OR EXISTS (
      SELECT FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) acl
      WHERE c.oid = fixture_table AND acl.grantee <> operator_oid
        AND (NOT acl.grantee = ANY(readers) OR acl.privilege_type <> 'SELECT' OR acl.is_grantable)
    ) OR EXISTS (
      SELECT FROM pg_attribute WHERE attrelid = fixture_table AND attacl IS NOT NULL
    ) OR EXISTS (
      SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
      WHERE p.oid = fixture_rpc AND acl.grantee <> operator_oid
        AND (NOT acl.grantee = ANY(readers) OR acl.privilege_type <> 'EXECUTE' OR acl.is_grantable)
    ) OR EXISTS (
      SELECT FROM unnest(readers) AS reader(oid)
      WHERE NOT has_schema_privilege(reader.oid, fixture_schema, 'USAGE')
        OR NOT has_table_privilege(reader.oid, fixture_table, 'SELECT')
        OR NOT has_function_privilege(reader.oid, fixture_rpc, 'EXECUTE')
    ) OR EXISTS (
      SELECT FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'authenticator', 'service_role')
        AND (has_schema_privilege(oid, fixture_schema, 'USAGE')
          OR has_table_privilege(oid, fixture_table, 'SELECT')
          OR has_function_privilege(oid, fixture_rpc, 'EXECUTE'))
    )
  THEN
    RAISE EXCEPTION 'A1-W policy or fixture grants do not match the closed probe scope';
  END IF;

  IF (SELECT count(*) FROM phase2_a1_production.sentinels) <> 3
    OR NOT EXISTS (SELECT FROM phase2_a1_production.sentinels WHERE fixture = 'app' AND owner_id = 'e5b33835-4f37-46e6-96f2-397fe15c92b9')
    OR NOT EXISTS (SELECT FROM phase2_a1_production.sentinels WHERE fixture = 'admin' AND owner_id = '5dbdf99b-90f8-457e-bbc6-a02bee8700de')
    OR NOT EXISTS (SELECT FROM phase2_a1_production.sentinels WHERE fixture = 'human' AND owner_id = '74b32e89-13ca-4b8e-9bc4-b2642739e742')
  THEN
    RAISE EXCEPTION 'A1-W fixture rows do not match the exact synthetic subjects';
  END IF;
END;
$verify_fixture$;

SET LOCAL request.jwt.claim.sub = '';
SET LOCAL request.jwt.claim.role = '';

SET LOCAL ROLE coach_app;
SET LOCAL request.jwt.claims = '{"role":"coach_app","sub":"e5b33835-4f37-46e6-96f2-397fe15c92b9"}';
DO $role_check$
BEGIN
  IF public.phase2_a1_workload_identity() IS DISTINCT FROM
    '{"roleMatches":true,"uidMatches":true,"ownSentinelVisible":true,"otherSentinelHidden":true,"humanSentinelHidden":true}'::jsonb
  THEN
    RAISE EXCEPTION 'A1-W coach_app SQL ownership check failed';
  END IF;
END;
$role_check$;
RESET ROLE;

SET LOCAL ROLE coach_admin;
SET LOCAL request.jwt.claims = '{"role":"coach_admin","sub":"5dbdf99b-90f8-457e-bbc6-a02bee8700de"}';
DO $role_check$
BEGIN
  IF public.phase2_a1_workload_identity() IS DISTINCT FROM
    '{"roleMatches":true,"uidMatches":true,"ownSentinelVisible":true,"otherSentinelHidden":true,"humanSentinelHidden":true}'::jsonb
  THEN
    RAISE EXCEPTION 'A1-W coach_admin SQL ownership check failed';
  END IF;
END;
$role_check$;
RESET ROLE;

SELECT true AS coach_app_sql_pass, true AS coach_admin_sql_pass;
ROLLBACK;
