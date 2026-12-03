-- Use only in a marked disposable database. Synthetic Vault writes roll back.
BEGIN;
DO $fixture$
DECLARE
  issued bigint := floor(extract(epoch FROM clock_timestamp()))::bigint;
BEGIN
  IF current_user <> 'supabase_admin' OR pg_catalog.shobj_description(
    (SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database'
  ) IS DISTINCT FROM 'codex disposable Auth Admin fixture' THEN
    RAISE EXCEPTION 'Auth Admin behavior assertions require the disposable fixture';
  END IF;

  PERFORM set_config('coach_auth_fixture.claims', jsonb_build_object(
    'iss', 'https://kms.vercel.com/bac3f85a-3bc9-4ade-8677-11dc0027b950',
    'sub', 'c30e9d00-14c6-4abc-bea4-f88360fa96e0', 'role', 'coach_auth',
    'aud', 'authenticated', 'iat', issued, 'exp', issued + 300
  )::text, true);
END;
$fixture$;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_auth;
DO $denials$
DECLARE
  claims jsonb := current_setting('coach_auth_fixture.claims')::jsonb;
  invalid jsonb;
BEGIN
  FOREACH invalid IN ARRAY ARRAY[
    claims - 'iss', claims - 'sub', claims - 'aud',
    claims || '{"role":"coach_app"}',
    claims || '{"sub":"e5b33835-4f37-46e6-96f2-397fe15c92b9"}',
    claims || '{"iss":"https://kms.vercel.com/cee292e6-a611-4282-8b6d-04ae1c3f71f3"}',
    jsonb_set(claims, '{exp}', claims -> 'iat')
  ] LOOP
    PERFORM set_config('request.jwt.claims', invalid::text, true);
    BEGIN
      PERFORM coach_secrets.read_auth_admin_key();
      RAISE EXCEPTION 'Invalid claims reached the Auth Admin reader';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;

  PERFORM set_config('request.jwt.claims', claims::text, true);
  BEGIN
    PERFORM coach_secrets.read_auth_admin_key();
    RAISE EXCEPTION 'Missing Auth Admin enrollment was accepted';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
END;
$denials$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

SELECT vault.create_secret('synthetic-auth-admin-fixture', 'coach_dashboard_auth_admin_key') IS NOT NULL;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_auth;
DO $admission$
BEGIN
  IF coach_secrets.read_auth_admin_key() IS DISTINCT FROM 'synthetic-auth-admin-fixture' THEN
    RAISE EXCEPTION 'Enrolled Auth Admin reader returned the wrong value';
  END IF;
  BEGIN
    PERFORM coach_secrets.read_cron_verifier();
    RAISE EXCEPTION 'Auth Admin can execute another Vault reader';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$admission$;
ROLLBACK;
