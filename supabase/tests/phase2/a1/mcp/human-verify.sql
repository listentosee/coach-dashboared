-- Paste this entire file into the Supabase management SQL tool bound to project ejoplrkrqvddiklwsfoj.
-- The tool's project selector is the target receipt.
-- Substitute the two owner-verified Auth UUIDs only in the private MCP request.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $preflight$
DECLARE
  workload text;
  owner_input CONSTANT text := '__A1_OWNER_AUTH_UUID__';
  opposite_input CONSTANT text := '__A1_OPPOSITE_AUTH_UUID__';
  uuid_pattern CONSTANT text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  owner_id uuid;
  opposite_id uuid;
BEGIN
  IF current_user <> 'postgres' OR current_database() <> 'postgres' THEN
    RAISE EXCEPTION 'A1-H requires the project-bound management operator';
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
      RAISE EXCEPTION 'A1-H requires the P2.1 roles, isolated SET-only membership and existing UID/REST access';
    END IF;
  END LOOP;

  IF owner_input !~* uuid_pattern OR opposite_input !~* uuid_pattern THEN
    RAISE EXCEPTION 'A1-H requires two privately substituted fixture Auth UUIDs';
  END IF;

  SELECT a.id INTO owner_id
  FROM auth.users AS a JOIN public.profiles AS p ON p.id = a.id AND p.email = a.email
  WHERE a.id = owner_input::uuid AND a.email_confirmed_at IS NOT NULL
    AND a.raw_app_meta_data @> '{"phase2_probe_fixture":true}'::jsonb
    AND coalesce(a.raw_app_meta_data -> 'must_change_password', 'false'::jsonb) = 'false'::jsonb
    AND coalesce(a.raw_app_meta_data -> 'coach_registration_pending', 'false'::jsonb) = 'false'::jsonb
    AND p.registration_meta @> '{"phase2_probe_fixture":true}'::jsonb
    AND p.role = 'coach' AND nullif(p.monday_coach_id, '') IS NULL;
  SELECT a.id INTO opposite_id
  FROM auth.users AS a JOIN public.profiles AS p ON p.id = a.id AND p.email = a.email
  WHERE a.id = opposite_input::uuid AND a.email_confirmed_at IS NOT NULL
    AND a.raw_app_meta_data @> '{"phase2_probe_fixture":true}'::jsonb
    AND coalesce(a.raw_app_meta_data -> 'must_change_password', 'false'::jsonb) = 'false'::jsonb
    AND coalesce(a.raw_app_meta_data -> 'coach_registration_pending', 'false'::jsonb) = 'false'::jsonb
    AND p.registration_meta @> '{"phase2_probe_fixture":true}'::jsonb
    AND p.role = 'coach' AND nullif(p.monday_coach_id, '') IS NULL;
  IF owner_id IS NULL OR opposite_id IS NULL OR owner_id = opposite_id
    OR EXISTS (
      SELECT FROM unnest(ARRAY[owner_id, opposite_id]) AS subjects(id)
      WHERE subjects.id IN (
        'e5b33835-4f37-46e6-96f2-397fe15c92b9', '5dbdf99b-90f8-457e-bbc6-a02bee8700de',
        '8f71b867-4fad-44a8-b223-faf58f60a113', '00000000-0000-0000-0000-000000000000',
        '74b32e89-13ca-4b8e-9bc4-b2642739e742'
      )
    )
    OR EXISTS (SELECT FROM auth.users WHERE id IN ('e5b33835-4f37-46e6-96f2-397fe15c92b9', '5dbdf99b-90f8-457e-bbc6-a02bee8700de'))
    OR EXISTS (SELECT FROM public.profiles WHERE id IN ('e5b33835-4f37-46e6-96f2-397fe15c92b9', '5dbdf99b-90f8-457e-bbc6-a02bee8700de'))
    OR EXISTS (SELECT FROM public.game_platform_profiles WHERE coach_id IN (owner_id, opposite_id))
    OR EXISTS (SELECT FROM public.competitors WHERE coach_id IN (owner_id, opposite_id))
  THEN
    RAISE EXCEPTION 'A1-H requires the two exact confirmed, marked and unlinked disposable coach subjects';
  END IF;
  IF to_regclass('public.coaches') IS NOT NULL THEN
    IF EXISTS (SELECT FROM public.coaches WHERE auth_user_id IN (owner_id, opposite_id)) THEN
      RAISE EXCEPTION 'A1-H subject is attached to a pre-existing coach record';
    END IF;
  END IF;

  PERFORM set_config('phase2_a1_h.owner', owner_id::text, true);
  PERFORM set_config('phase2_a1_h.opposite', opposite_id::text, true);
END;
$preflight$;

DO $verify_fixture$
DECLARE
  marker CONSTANT text := 'coach-dashboard A1 human ownership management probe v1';
  fixture_schema oid := to_regnamespace('phase2_a1_production');
  fixture_table oid := to_regclass('phase2_a1_production.sentinels');
  fixture_rpc oid := to_regprocedure('public.phase2_a1_human_ownership()');
  operator_oid oid := 'postgres'::regrole;
  readers oid[] := ARRAY['authenticated'::regrole::oid, 'coach_app'::regrole::oid, 'coach_admin'::regrole::oid];
BEGIN
  IF NOT EXISTS (SELECT FROM pg_namespace WHERE oid = fixture_schema AND nspowner = operator_oid
      AND obj_description(oid, 'pg_namespace') = marker)
    OR NOT EXISTS (SELECT FROM pg_class WHERE oid = fixture_table AND relowner = operator_oid
      AND relkind = 'r' AND relrowsecurity AND obj_description(oid, 'pg_class') = marker)
    OR NOT EXISTS (SELECT FROM pg_proc WHERE oid = fixture_rpc AND proowner = operator_oid
      AND NOT prosecdef AND provolatile = 's' AND prorettype = 'jsonb'::regtype
      AND proconfig = ARRAY['search_path=""'] AND obj_description(oid, 'pg_proc') = marker)
    OR EXISTS (SELECT FROM pg_proc WHERE pronamespace = 'public'::regnamespace
      AND (proname = 'phase2_a1_workload_identity' OR (proname = 'phase2_a1_human_ownership' AND oid <> fixture_rpc)))
  THEN
    RAISE EXCEPTION 'A1-H fixture markers, owners or security attributes do not match';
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
      SELECT FROM pg_roles WHERE rolname IN ('anon', 'authenticator', 'service_role')
        AND (has_schema_privilege(oid, fixture_schema, 'USAGE')
          OR has_table_privilege(oid, fixture_table, 'SELECT')
          OR has_function_privilege(oid, fixture_rpc, 'EXECUTE'))
    )
  THEN
    RAISE EXCEPTION 'A1-H policy or fixture grants do not match the closed probe scope';
  END IF;

  IF (SELECT count(*) FROM phase2_a1_production.sentinels) <> 1
    OR NOT EXISTS (SELECT FROM phase2_a1_production.sentinels
      WHERE fixture = 'human' AND owner_id = current_setting('phase2_a1_h.owner')::uuid)
  THEN
    RAISE EXCEPTION 'A1-H sentinel does not match the verified disposable owner';
  END IF;
END;
$verify_fixture$;


SET LOCAL request.jwt.claim.sub = '';
SET LOCAL request.jwt.claim.role = '';

DO $session_checks$
DECLARE
  context record;
BEGIN
  FOR context IN SELECT * FROM (VALUES
    ('authenticated', current_setting('phase2_a1_h.owner'), true),
    ('authenticated', current_setting('phase2_a1_h.opposite'), false),
    ('coach_app', 'e5b33835-4f37-46e6-96f2-397fe15c92b9', false),
    ('coach_admin', '5dbdf99b-90f8-457e-bbc6-a02bee8700de', false)
  ) AS checks(role_name, subject, visible) LOOP
    EXECUTE format('SET LOCAL ROLE %I', context.role_name);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('role', context.role_name, 'sub', context.subject)::text, true);
    IF public.phase2_a1_human_ownership() IS DISTINCT FROM
      jsonb_build_object('roleMatches', true, 'uidMatches', true, 'ownedSentinelVisible', context.visible)
    THEN
      RAISE EXCEPTION 'A1-H fixture SQL ownership check failed';
    END IF;
    RESET ROLE;
  END LOOP;
END;
$session_checks$;

SELECT true AS owner_sql_pass, true AS opposite_sql_pass, true AS workload_denials_sql_pass;
ROLLBACK;
