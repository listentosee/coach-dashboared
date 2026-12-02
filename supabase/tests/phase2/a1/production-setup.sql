\ir _production-preflight.sql

DO $setup$
DECLARE
  humans uuid[] := ARRAY[
    pg_catalog.current_setting('phase2_a1.human_owner_id')::uuid,
    pg_catalog.current_setting('phase2_a1.human_opposite_id')::uuid
  ];
  workloads constant uuid[] := ARRAY[
    'e5b33835-4f37-46e6-96f2-397fe15c92b9'::uuid,
    '5dbdf99b-90f8-457e-bbc6-a02bee8700de'::uuid
  ];
BEGIN
  IF pg_catalog.to_regnamespace('phase2_a1_production') IS NOT NULL
    OR EXISTS (SELECT FROM pg_catalog.pg_proc
      WHERE pronamespace = 'public'::pg_catalog.regnamespace
        AND proname IN ('phase2_a1_workload_identity', 'phase2_a1_human_ownership'))
  THEN
    RAISE EXCEPTION 'A1 fixture names already exist';
  END IF;
  IF (SELECT pg_catalog.count(*) FROM auth.users
      WHERE id = ANY(humans) AND email_confirmed_at IS NOT NULL
        AND raw_app_meta_data @> '{"phase2_a1_fixture":true}'::jsonb) <> 2
    OR EXISTS (SELECT FROM auth.users WHERE id = ANY(workloads))
    OR EXISTS (SELECT FROM public.profiles WHERE id = ANY(workloads))
    OR EXISTS (
      SELECT FROM public.profiles AS profile JOIN auth.users AS account ON account.id = profile.id
      WHERE profile.id = ANY(humans) AND (
        profile.role::text IS DISTINCT FROM 'coach'
        OR profile.email IS DISTINCT FROM account.email
        OR NOT COALESCE(profile.registration_meta @> '{"phase2_a1_fixture":true}'::jsonb, false)
      )
    )
  THEN
    RAISE EXCEPTION 'A1 requires only marked confirmed disposable accounts and matching synthetic profiles, and no human account for either workload';
  END IF;
END
$setup$;

CREATE SCHEMA phase2_a1_production;
COMMENT ON SCHEMA phase2_a1_production IS 'coach-dashboard A1 temporary production probe v1';
REVOKE ALL ON SCHEMA phase2_a1_production FROM PUBLIC, anon, authenticated, coach_app, coach_admin, authenticator, service_role;

CREATE TABLE phase2_a1_production.sentinels (
  fixture text PRIMARY KEY CHECK (fixture IN ('app', 'admin', 'human')),
  owner_id uuid NOT NULL UNIQUE
);
COMMENT ON TABLE phase2_a1_production.sentinels IS 'coach-dashboard A1 temporary production probe v1';
REVOKE ALL ON TABLE phase2_a1_production.sentinels FROM PUBLIC, anon, authenticated, coach_app, coach_admin, authenticator, service_role;
INSERT INTO phase2_a1_production.sentinels (fixture, owner_id) VALUES
  ('app', 'e5b33835-4f37-46e6-96f2-397fe15c92b9'),
  ('admin', '5dbdf99b-90f8-457e-bbc6-a02bee8700de'),
  ('human', pg_catalog.current_setting('phase2_a1.human_owner_id')::uuid);

ALTER TABLE phase2_a1_production.sentinels ENABLE ROW LEVEL SECURITY;
CREATE POLICY phase2_a1_ownership ON phase2_a1_production.sentinels
  FOR SELECT TO authenticated, coach_app, coach_admin USING (owner_id = (SELECT auth.uid()));
GRANT USAGE ON SCHEMA phase2_a1_production TO authenticated, coach_app, coach_admin;
GRANT SELECT ON TABLE phase2_a1_production.sentinels TO authenticated, coach_app, coach_admin;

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
COMMENT ON FUNCTION public.phase2_a1_workload_identity() IS 'coach-dashboard A1 temporary production probe v1';
REVOKE ALL ON FUNCTION public.phase2_a1_workload_identity()
  FROM PUBLIC, anon, authenticated, coach_app, coach_admin, authenticator, service_role;
GRANT EXECUTE ON FUNCTION public.phase2_a1_workload_identity() TO coach_app, coach_admin;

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
COMMENT ON FUNCTION public.phase2_a1_human_ownership() IS 'coach-dashboard A1 temporary production probe v1';
REVOKE ALL ON FUNCTION public.phase2_a1_human_ownership()
  FROM PUBLIC, anon, authenticated, coach_app, coach_admin, authenticator, service_role;
GRANT EXECUTE ON FUNCTION public.phase2_a1_human_ownership() TO authenticated, coach_app, coach_admin;

\ir _production-assertions.sql
NOTIFY pgrst, 'reload schema';
COMMIT;
\echo A1 production fixture committed.
