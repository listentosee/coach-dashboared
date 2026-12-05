-- Read only an empty disposable Vault and roll back all session settings.
BEGIN;

DO $fixture$
DECLARE
  issued bigint := floor(extract(epoch FROM clock_timestamp()))::bigint;
  identity record;
  expected_pairs constant jsonb := '[
    ["coach_admin","GAME_PLATFORM_SAML_CERTIFICATE"],["coach_admin","GAME_PLATFORM_SAML_PRIVATE_KEY"],
    ["coach_app","GAME_PLATFORM_SAML_CERTIFICATE"],["coach_app","GAME_PLATFORM_SAML_PRIVATE_KEY"],
    ["coach_student","GAME_PLATFORM_SAML_CERTIFICATE"],["coach_student","GAME_PLATFORM_SAML_PRIVATE_KEY"]
  ]';
BEGIN
  IF current_user <> 'supabase_admin' OR pg_catalog.shobj_description(
    (SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database'
  ) IS DISTINCT FROM 'codex disposable SAML reader fixture' THEN
    RAISE EXCEPTION 'SAML reader assertions require the disposable fixture';
  END IF;

  IF (SELECT count(*) FROM public.coach_secret_allowlist) <> 28
    OR (SELECT count(DISTINCT secret_name) FROM public.coach_secret_allowlist) <> 21
    OR (SELECT jsonb_agg(jsonb_build_array(db_role, secret_name) ORDER BY db_role, secret_name)
        FROM public.coach_secret_allowlist
        WHERE db_role = 'coach_student' OR secret_name IN ('GAME_PLATFORM_SAML_CERTIFICATE', 'GAME_PLATFORM_SAML_PRIVATE_KEY'))
      IS DISTINCT FROM expected_pairs THEN
    RAISE EXCEPTION 'SAML allowlist is wider or smaller than the six approved pairs';
  END IF;

  IF NOT has_function_privilege('coach_student', 'public.get_coach_secret(text)', 'EXECUTE')
    OR has_function_privilege('authenticated', 'public.get_coach_secret(text)', 'EXECUTE')
    OR has_function_privilege('anon', 'public.get_coach_secret(text)', 'EXECUTE')
    OR has_schema_privilege('coach_student', 'vault', 'USAGE,CREATE')
    OR has_any_column_privilege('coach_student', 'public.coach_secret_allowlist', 'SELECT,INSERT,UPDATE,REFERENCES')
    OR has_table_privilege('coach_student', 'public.coach_secret_allowlist', 'DELETE,TRUNCATE,TRIGGER,MAINTAIN') THEN
    RAISE EXCEPTION 'SAML reader ACL admits a caller or underlying relation outside the approved boundary';
  END IF;

  IF EXISTS (SELECT FROM vault.secrets
    WHERE name IN ('GAME_PLATFORM_SAML_CERTIFICATE', 'GAME_PLATFORM_SAML_PRIVATE_KEY')) THEN
    RAISE EXCEPTION 'The disposable fixture must contain no SAML material';
  END IF;

  FOR identity IN SELECT * FROM (VALUES
    ('coach_admin', '4f54d39d-a664-4401-9440-cb3ccfb7e5c3', '5dbdf99b-90f8-457e-bbc6-a02bee8700de'),
    ('coach_app', 'cee292e6-a611-4282-8b6d-04ae1c3f71f3', 'e5b33835-4f37-46e6-96f2-397fe15c92b9'),
    ('coach_ingress', 'c053a77e-5841-462f-bf1d-35c63d440b3e', 'bd6b2755-98b8-42e3-aba8-ada6f16ac234'),
    ('coach_auth', 'bac3f85a-3bc9-4ade-8677-11dc0027b950', 'c30e9d00-14c6-4abc-bea4-f88360fa96e0'),
    ('coach_student', '532cfaa1-5339-435d-ae9d-fa906cc01abb', '121b82f4-19d9-4aff-86cc-f0376f1da679')
  ) AS issuers(db_role, issuer, subject)
  LOOP
    PERFORM set_config('coach_saml_fixture.' || identity.db_role, jsonb_build_object(
      'role', identity.db_role, 'iss', 'https://kms.vercel.com/' || identity.issuer,
      'sub', identity.subject, 'aud', 'authenticated', 'iat', issued, 'exp', issued + 300
    )::text, true);
  END LOOP;

  PERFORM set_config('coach_saml_fixture.legacy_names', (SELECT to_jsonb(array_agg(DISTINCT secret_name))
    FROM public.coach_secret_allowlist
    WHERE secret_name NOT IN ('GAME_PLATFORM_SAML_CERTIFICATE', 'GAME_PLATFORM_SAML_PRIVATE_KEY'))::text, true);
END;
$fixture$;

SET LOCAL SESSION AUTHORIZATION authenticator;
DO $matrix$
DECLARE
  workload text;
  name text;
  claims text;
BEGIN
  FOREACH workload IN ARRAY ARRAY['coach_admin','coach_app','coach_student','coach_ingress','coach_auth'] LOOP
    EXECUTE format('SET LOCAL ROLE %I', workload);
    claims := current_setting('coach_saml_fixture.' || workload);
    PERFORM set_config('request.jwt.claims', claims, true);
    FOREACH name IN ARRAY ARRAY['GAME_PLATFORM_SAML_CERTIFICATE','GAME_PLATFORM_SAML_PRIVATE_KEY'] LOOP
      IF workload IN ('coach_admin','coach_app','coach_student') THEN
        IF public.get_coach_secret(name) IS NOT NULL THEN
          RAISE EXCEPTION 'Empty disposable SAML slot returned a value';
        END IF;
      ELSE
        BEGIN
          PERFORM public.get_coach_secret(name);
          RAISE EXCEPTION 'SAML reader admitted %', workload;
        EXCEPTION WHEN insufficient_privilege THEN NULL;
        END;
      END IF;
    END LOOP;
    RESET ROLE;
  END LOOP;

  SET LOCAL ROLE coach_student;
  PERFORM set_config('request.jwt.claims', current_setting('coach_saml_fixture.coach_student'), true);
  FOR name IN SELECT jsonb_array_elements_text(current_setting('coach_saml_fixture.legacy_names')::jsonb) LOOP
    BEGIN
      PERFORM public.get_coach_secret(name);
      RAISE EXCEPTION 'Student may read an existing Vault name';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  PERFORM set_config('request.jwt.claims', current_setting('coach_saml_fixture.coach_app'), true);
  BEGIN
    PERFORM public.get_coach_secret('GAME_PLATFORM_SAML_CERTIFICATE');
    RAISE EXCEPTION 'Student role accepted a different issuer';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$matrix$;
ROLLBACK;
