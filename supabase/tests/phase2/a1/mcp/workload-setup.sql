-- Paste this entire file into the Supabase management SQL tool bound to project ejoplrkrqvddiklwsfoj.
-- The tool's project selector is the target receipt.
BEGIN;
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

DO $names$
BEGIN
  IF (SELECT count(DISTINCT id) FROM unnest(ARRAY['e5b33835-4f37-46e6-96f2-397fe15c92b9'::uuid, '5dbdf99b-90f8-457e-bbc6-a02bee8700de'::uuid, '74b32e89-13ca-4b8e-9bc4-b2642739e742'::uuid]) AS ids(id)) <> 3
    OR '74b32e89-13ca-4b8e-9bc4-b2642739e742'::uuid IN (
      '00000000-0000-0000-0000-000000000000'::uuid,
      '8f71b867-4fad-44a8-b223-faf58f60a113'::uuid
    )
  THEN
    RAISE EXCEPTION 'A1-W synthetic UUID must be distinct from workload and reserved subjects';
  END IF;
  IF to_regnamespace('phase2_a1_production') IS NOT NULL OR EXISTS (
    SELECT FROM pg_proc WHERE pronamespace = 'public'::regnamespace
      AND proname IN ('phase2_a1_workload_identity', 'phase2_a1_human_ownership')
  ) THEN
    RAISE EXCEPTION 'A1 fixture names already exist';
  END IF;
END;
$names$;

CREATE SCHEMA phase2_a1_production;
COMMENT ON SCHEMA phase2_a1_production IS 'coach-dashboard A1 workload-only production probe v1';
REVOKE ALL ON SCHEMA phase2_a1_production FROM PUBLIC, anon, authenticated, coach_app, coach_admin, authenticator, service_role;

CREATE TABLE phase2_a1_production.sentinels (
  fixture text PRIMARY KEY CHECK (fixture IN ('app', 'admin', 'human')),
  owner_id uuid NOT NULL UNIQUE
);
COMMENT ON TABLE phase2_a1_production.sentinels IS 'coach-dashboard A1 workload-only production probe v1';
REVOKE ALL ON TABLE phase2_a1_production.sentinels FROM PUBLIC, anon, authenticated, coach_app, coach_admin, authenticator, service_role;
INSERT INTO phase2_a1_production.sentinels (fixture, owner_id) VALUES
  ('app', 'e5b33835-4f37-46e6-96f2-397fe15c92b9'),
  ('admin', '5dbdf99b-90f8-457e-bbc6-a02bee8700de'),
  ('human', '74b32e89-13ca-4b8e-9bc4-b2642739e742');

ALTER TABLE phase2_a1_production.sentinels ENABLE ROW LEVEL SECURITY;
CREATE POLICY phase2_a1_ownership ON phase2_a1_production.sentinels
  FOR SELECT TO coach_app, coach_admin USING (owner_id = (SELECT auth.uid()));
GRANT USAGE ON SCHEMA phase2_a1_production TO coach_app, coach_admin;
GRANT SELECT ON TABLE phase2_a1_production.sentinels TO coach_app, coach_admin;

CREATE FUNCTION public.phase2_a1_workload_identity()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
RETURN (
  SELECT pg_catalog.jsonb_build_object(
    'roleMatches', COALESCE(current_user::text = (
      NULLIF(pg_catalog.current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'
    ), false) AND current_user::text IN ('coach_app', 'coach_admin'),
    'uidMatches', COALESCE(auth.uid() = CASE current_user::text
      WHEN 'coach_app' THEN 'e5b33835-4f37-46e6-96f2-397fe15c92b9'::uuid
      WHEN 'coach_admin' THEN '5dbdf99b-90f8-457e-bbc6-a02bee8700de'::uuid
    END, false),
    'ownSentinelVisible', EXISTS (SELECT FROM phase2_a1_production.sentinels
      WHERE fixture = CASE current_user::text WHEN 'coach_app' THEN 'app' WHEN 'coach_admin' THEN 'admin' END),
    'otherSentinelHidden', NOT EXISTS (SELECT FROM phase2_a1_production.sentinels
      WHERE fixture = CASE current_user::text WHEN 'coach_app' THEN 'admin' WHEN 'coach_admin' THEN 'app' END),
    'humanSentinelHidden', NOT EXISTS (SELECT FROM phase2_a1_production.sentinels WHERE fixture = 'human')
  )
);
COMMENT ON FUNCTION public.phase2_a1_workload_identity() IS 'coach-dashboard A1 workload-only production probe v1';
REVOKE ALL ON FUNCTION public.phase2_a1_workload_identity()
  FROM PUBLIC, anon, authenticated, coach_app, coach_admin, authenticator, service_role;
GRANT EXECUTE ON FUNCTION public.phase2_a1_workload_identity() TO coach_app, coach_admin;

DO $before_exposure$
DECLARE
  operator_oid oid := 'postgres'::regrole;
  readers oid[] := ARRAY['coach_app'::regrole::oid, 'coach_admin'::regrole::oid];
BEGIN
  IF EXISTS (
    WITH privileges AS (
      SELECT nspacl AS acl, 'USAGE' AS expected FROM pg_namespace WHERE nspname = 'phase2_a1_production'
      UNION ALL
      SELECT relacl, 'SELECT' FROM pg_class WHERE oid = 'phase2_a1_production.sentinels'::regclass
      UNION ALL
      SELECT coalesce(proacl, acldefault('f', proowner)), 'EXECUTE'
      FROM pg_proc WHERE oid = 'public.phase2_a1_workload_identity()'::regprocedure
    )
    SELECT FROM privileges CROSS JOIN LATERAL aclexplode(acl) AS grant_entry
    WHERE grantee <> operator_oid
      AND (NOT grantee = ANY(readers) OR privilege_type <> expected OR is_grantable)
  ) THEN
    RAISE EXCEPTION 'A1-W setup found privileges outside the two reviewed workload roles';
  END IF;
END;
$before_exposure$;

NOTIFY pgrst, 'reload schema';
COMMIT;
