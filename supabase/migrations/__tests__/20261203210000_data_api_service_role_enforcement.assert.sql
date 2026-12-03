-- Disposable database behavior. Exercise the pre-request function through
-- the same session authorization and SET ROLE sequence as the Data API.
BEGIN READ ONLY;
DO $fixture$
BEGIN
  IF current_user <> 'supabase_admin' OR pg_catalog.shobj_description(
    (SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database'
  ) IS DISTINCT FROM 'codex disposable B6 enforcement fixture' THEN
    RAISE EXCEPTION 'B6 request assertions require the disposable fixture';
  END IF;
END;
$fixture$;

SET LOCAL SESSION AUTHORIZATION authenticator;

DO $requests$
DECLARE
  claims jsonb;
  wrong jsonb;
  identity record;
  details text;
  response text;
BEGIN
  SET LOCAL ROLE anon;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM public.data_api_guard();
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  BEGIN
    PERFORM public.data_api_guard();
    RAISE EXCEPTION 'B6 accepted a service_role claim';
  EXCEPTION WHEN SQLSTATE 'PGRST' THEN
    GET STACKED DIAGNOSTICS response = MESSAGE_TEXT, details = PG_EXCEPTION_DETAIL;
    IF response::jsonb->>'code' IS DISTINCT FROM 'CD403' OR details::jsonb->>'status' IS DISTINCT FROM '403'
      OR details::jsonb #>> '{headers,X-CD-Guard}' IS DISTINCT FROM 'service_role' THEN
      RAISE EXCEPTION 'Unexpected B6 response for the legacy role claim';
    END IF;
  END;
  RESET ROLE;

  SET LOCAL ROLE service_role;
  PERFORM set_config('request.jwt.claims', '{}', true);
  BEGIN
    PERFORM public.data_api_guard();
    RAISE EXCEPTION 'B6 accepted SET ROLE service_role';
  EXCEPTION WHEN SQLSTATE 'PGRST' THEN
    GET STACKED DIAGNOSTICS response = MESSAGE_TEXT, details = PG_EXCEPTION_DETAIL;
    IF response::jsonb->>'code' IS DISTINCT FROM 'CD403' OR details::jsonb->>'status' IS DISTINCT FROM '403' THEN
      RAISE EXCEPTION 'Unexpected B6 response for SET ROLE service_role';
    END IF;
  END;
  RESET ROLE;

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', '{"role":"authenticated","iss":"synthetic-human"}', true);
  PERFORM public.data_api_guard();
  RESET ROLE;

  FOR identity IN SELECT * FROM (VALUES
    ('coach_admin', '4f54d39d-a664-4401-9440-cb3ccfb7e5c3'),
    ('coach_app', 'cee292e6-a611-4282-8b6d-04ae1c3f71f3'),
    ('coach_ingress', 'c053a77e-5841-462f-bf1d-35c63d440b3e'),
    ('coach_auth', 'bac3f85a-3bc9-4ade-8677-11dc0027b950')
  ) AS fixture(db_role, issuer) LOOP
    EXECUTE format('SET LOCAL ROLE %I', identity.db_role);
    claims := jsonb_build_object('role', identity.db_role,
      'iss', 'https://kms.vercel.com/' || identity.issuer, 'iat', 1000, 'exp', 1300);
    PERFORM set_config('request.jwt.claims', claims::text, true);
    PERFORM public.data_api_guard();
    PERFORM set_config('request.jwt.claims', ((claims - 'iat') || '{"nbf":1000}')::text, true);
    PERFORM public.data_api_guard();
    FOREACH wrong IN ARRAY ARRAY[claims || '{"iss":"synthetic-wrong"}',
      claims || '{"role":"authenticated"}', claims || '{"exp":1301}', claims - 'exp', claims - 'iat']
    LOOP
      PERFORM set_config('request.jwt.claims', wrong::text, true);
      BEGIN
        PERFORM public.data_api_guard();
        RAISE EXCEPTION 'B6 accepted invalid claims for %', identity.db_role;
      EXCEPTION WHEN SQLSTATE 'PGRST' THEN
        GET STACKED DIAGNOSTICS response = MESSAGE_TEXT, details = PG_EXCEPTION_DETAIL;
        IF response::jsonb->>'code' IS DISTINCT FROM 'CD401' OR details::jsonb->>'status' IS DISTINCT FROM '401'
          OR COALESCE(details::jsonb #>> '{headers,X-CD-Guard}', '') NOT IN ('coach_role_issuer','coach_role_lifetime') THEN
          RAISE EXCEPTION 'Unexpected B6 denial for %', identity.db_role;
        END IF;
      END;
    END LOOP;
    RESET ROLE;
  END LOOP;
END;
$requests$;
ROLLBACK;
