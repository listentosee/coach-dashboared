-- Paste this entire file into the Supabase management SQL tool bound to project ejoplrkrqvddiklwsfoj.
-- The tool's project selector is the target receipt.
-- Substitute the two owner-verified Auth UUIDs only in the private MCP request.
BEGIN;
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

DO $names$
BEGIN
  IF to_regnamespace('phase2_a1_production') IS NOT NULL OR EXISTS (
    SELECT FROM pg_proc WHERE pronamespace = 'public'::regnamespace
      AND proname IN ('phase2_a1_workload_identity', 'phase2_a1_human_ownership')
  ) THEN
    RAISE EXCEPTION 'A1 fixture names already exist';
  END IF;
END;
$names$;

CREATE SCHEMA phase2_a1_production;
COMMENT ON SCHEMA phase2_a1_production IS 'coach-dashboard A1 human ownership management probe v1';
REVOKE ALL ON SCHEMA phase2_a1_production FROM PUBLIC, anon, authenticated, coach_app, coach_admin, authenticator, service_role;

CREATE TABLE phase2_a1_production.sentinels (
  fixture text PRIMARY KEY CHECK (fixture = 'human'),
  owner_id uuid NOT NULL UNIQUE
);
COMMENT ON TABLE phase2_a1_production.sentinels IS 'coach-dashboard A1 human ownership management probe v1';
REVOKE ALL ON TABLE phase2_a1_production.sentinels FROM PUBLIC, anon, authenticated, coach_app, coach_admin, authenticator, service_role;
INSERT INTO phase2_a1_production.sentinels (fixture, owner_id)
VALUES ('human', current_setting('phase2_a1_h.owner')::uuid);

ALTER TABLE phase2_a1_production.sentinels ENABLE ROW LEVEL SECURITY;
CREATE POLICY phase2_a1_ownership ON phase2_a1_production.sentinels
  FOR SELECT TO authenticated, coach_app, coach_admin USING (owner_id = (SELECT auth.uid()));
GRANT USAGE ON SCHEMA phase2_a1_production TO authenticated, coach_app, coach_admin;
GRANT SELECT ON TABLE phase2_a1_production.sentinels TO authenticated, coach_app, coach_admin;

CREATE FUNCTION public.phase2_a1_human_ownership()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
RETURN (
  WITH claim AS (SELECT NULLIF(pg_catalog.current_setting('request.jwt.claims', true), '')::jsonb AS value)
  SELECT pg_catalog.jsonb_build_object(
    'roleMatches', COALESCE(current_user::text = (claim.value ->> 'role'), false)
      AND current_user::text IN ('authenticated', 'coach_app', 'coach_admin'),
    'uidMatches', COALESCE(auth.uid() = CASE current_user::text
      WHEN 'coach_app' THEN 'e5b33835-4f37-46e6-96f2-397fe15c92b9'::uuid
      WHEN 'coach_admin' THEN '5dbdf99b-90f8-457e-bbc6-a02bee8700de'::uuid
      WHEN 'authenticated' THEN NULLIF(claim.value ->> 'sub', '')::uuid
    END, false),
    'ownedSentinelVisible', EXISTS (SELECT FROM phase2_a1_production.sentinels WHERE fixture = 'human')
  ) FROM claim
);
COMMENT ON FUNCTION public.phase2_a1_human_ownership() IS 'coach-dashboard A1 human ownership management probe v1';
REVOKE ALL ON FUNCTION public.phase2_a1_human_ownership()
  FROM PUBLIC, anon, authenticated, coach_app, coach_admin, authenticator, service_role;
GRANT EXECUTE ON FUNCTION public.phase2_a1_human_ownership() TO authenticated, coach_app, coach_admin;

DO $before_exposure$
DECLARE
  operator_oid oid := 'postgres'::regrole;
  readers oid[] := ARRAY['authenticated'::regrole::oid, 'coach_app'::regrole::oid, 'coach_admin'::regrole::oid];
BEGIN
  IF EXISTS (
    WITH privileges AS (
      SELECT nspacl AS acl, 'USAGE' AS expected FROM pg_namespace WHERE nspname = 'phase2_a1_production'
      UNION ALL
      SELECT relacl, 'SELECT' FROM pg_class WHERE oid = 'phase2_a1_production.sentinels'::regclass
      UNION ALL
      SELECT coalesce(proacl, acldefault('f', proowner)), 'EXECUTE'
      FROM pg_proc WHERE oid = 'public.phase2_a1_human_ownership()'::regprocedure
    )
    SELECT FROM privileges CROSS JOIN LATERAL aclexplode(acl) AS grant_entry
    WHERE grantee <> operator_oid
      AND (NOT grantee = ANY(readers) OR privilege_type <> expected OR is_grantable)
  ) THEN
    RAISE EXCEPTION 'A1-H setup found privileges outside the reviewed fixture roles';
  END IF;
END;
$before_exposure$;

NOTIFY pgrst, 'reload schema';
COMMIT;
