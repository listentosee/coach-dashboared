-- Disposable only. The marked database receives synthetic values inside a rollback.
BEGIN;
DO $fixture$
DECLARE
  issued bigint := floor(extract(epoch FROM clock_timestamp()))::bigint;
  identity record;
  name text;
BEGIN
  IF current_user <> 'supabase_admin' OR pg_catalog.shobj_description(
    (SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database'
  ) IS DISTINCT FROM 'codex disposable single Vault reader fixture' THEN
    RAISE EXCEPTION 'Single Vault reader behavior assertions require the disposable fixture';
  END IF;

  FOR identity IN SELECT * FROM (VALUES
    ('coach_admin', '4f54d39d-a664-4401-9440-cb3ccfb7e5c3', '5dbdf99b-90f8-457e-bbc6-a02bee8700de'),
    ('coach_app', 'cee292e6-a611-4282-8b6d-04ae1c3f71f3', 'e5b33835-4f37-46e6-96f2-397fe15c92b9'),
    ('coach_ingress', 'c053a77e-5841-462f-bf1d-35c63d440b3e', 'bd6b2755-98b8-42e3-aba8-ada6f16ac234'),
    ('coach_auth', 'bac3f85a-3bc9-4ade-8677-11dc0027b950', 'c30e9d00-14c6-4abc-bea4-f88360fa96e0')
  ) AS fixture(db_role, issuer, subject)
  LOOP
    PERFORM set_config('coach_vault_fixture.' || identity.db_role, jsonb_build_object(
      'role', identity.db_role, 'iss', 'https://kms.vercel.com/' || identity.issuer,
      'sub', identity.subject, 'aud', 'authenticated', 'iat', issued, 'exp', issued + 300
    )::text, true);
  END LOOP;

  FOR name IN SELECT DISTINCT secret_name FROM public.coach_secret_allowlist
    WHERE secret_name <> 'DB_SUPABASE_AUTH_ADMIN_KEY'
  LOOP
    PERFORM vault.create_secret('synthetic-' || name, name);
  END LOOP;
  PERFORM set_config('coach_vault_fixture.pairs', (SELECT jsonb_agg(jsonb_build_array(db_role, secret_name))
    FROM public.coach_secret_allowlist)::text, true);
END;
$fixture$;

DO $wrong_session$
BEGIN
  PERFORM set_config('request.jwt.claims', current_setting('coach_vault_fixture.coach_auth'), true);
  BEGIN
    PERFORM public.get_coach_secret('DB_SUPABASE_AUTH_ADMIN_KEY');
    RAISE EXCEPTION 'A direct session passed the gateway identity check';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$wrong_session$;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_auth;
DO $claims$
DECLARE
  claims jsonb := current_setting('coach_vault_fixture.coach_auth')::jsonb;
  name text := 'DB_SUPABASE_AUTH_ADMIN_KEY';
  issued bigint := (claims ->> 'iat')::bigint;
  invalid text;
BEGIN
  FOREACH invalid IN ARRAY ARRAY[
    '', 'not-json', '[]', (claims - 'iss')::text, (claims - 'sub')::text, (claims - 'aud')::text,
    (claims || '{"role":"coach_ingress"}')::text, (claims || '{"sub":"incorrect"}')::text,
    (claims || '{"aud":["authenticated"]}')::text, (claims || '{"iss":"incorrect"}')::text,
    (claims || '{"iat":"1"}')::text, (claims - 'iat')::text,
    jsonb_set(claims, '{exp}', to_jsonb(issued))::text,
    jsonb_set(claims, '{exp}', to_jsonb(issued + 301))::text,
    jsonb_set(claims, '{nbf}', to_jsonb(issued + 60))::text
  ] LOOP
    PERFORM set_config('request.jwt.claims', invalid, true);
    BEGIN
      PERFORM public.get_coach_secret(name);
      RAISE EXCEPTION 'Invalid claims reached the Vault reader';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;

  PERFORM set_config('request.jwt.claims', ((claims - 'iat') || jsonb_build_object('nbf', issued))::text, true);
  IF public.get_coach_secret(name) IS NOT NULL THEN
    RAISE EXCEPTION 'Missing enrollment should return NULL with a valid nbf fallback';
  END IF;
END;
$claims$;
RESET ROLE;
RESET SESSION AUTHORIZATION;
SELECT vault.create_secret('synthetic-DB_SUPABASE_AUTH_ADMIN_KEY', 'DB_SUPABASE_AUTH_ADMIN_KEY') IS NOT NULL;

SET LOCAL SESSION AUTHORIZATION authenticator;
DO $matrix$
DECLARE
  pairs jsonb := current_setting('coach_vault_fixture.pairs')::jsonb;
  role text;
  name text;
BEGIN
  FOREACH role IN ARRAY ARRAY['coach_admin', 'coach_app', 'coach_ingress', 'coach_auth'] LOOP
    EXECUTE format('SET LOCAL ROLE %I', role);
    PERFORM set_config('request.jwt.claims', current_setting('coach_vault_fixture.' || role), true);
    FOR name IN SELECT DISTINCT pair->>1 FROM jsonb_array_elements(pairs) AS pair LOOP
      IF pairs @> jsonb_build_array(jsonb_build_array(role, name)) THEN
        IF public.get_coach_secret(name) IS DISTINCT FROM 'synthetic-' || name THEN
          RAISE EXCEPTION 'Allowed pair failed for % on %', role, name;
        END IF;
      ELSE
        BEGIN
          PERFORM public.get_coach_secret(name);
          RAISE EXCEPTION 'Unlisted pair reached Vault for % on %', role, name;
        EXCEPTION WHEN insufficient_privilege THEN NULL;
        END;
      END IF;
    END LOOP;
    RESET ROLE;
  END LOOP;
END;
$matrix$;
ROLLBACK;
