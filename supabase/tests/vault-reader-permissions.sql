-- Run with psql -X -v ON_ERROR_STOP=1.
-- The matrix requires an administrator session that can set session authorization
-- to authenticator. Use a disposable Supabase database with synthetic Vault entries
-- to rehearse it. The transaction does not persist changes or output secret values.
BEGIN ISOLATION LEVEL REPEATABLE READ;

CREATE TEMP TABLE vault_reader_permissions (
  role text NOT NULL,
  name text NOT NULL,
  allowed boolean NOT NULL,
  filled boolean NOT NULL,
  refused boolean NOT NULL
) ON COMMIT DROP;

DO $verify$
DECLARE
  persona record;
  entry_name text;
  names text[];
  pairs jsonb;
  results jsonb := '[]'::jsonb;
  issued bigint;
  allowed boolean;
  filled boolean;
  refused boolean;
  unnamed_count bigint;
BEGIN
  IF EXISTS (
    SELECT FROM unnest(ARRAY['anon', 'authenticated', 'authenticator', 'service_role']) AS blocked(role)
    WHERE has_function_privilege(blocked.role, 'public.get_coach_secret(text)', 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'An excluded database role has EXECUTE on the Vault reader';
  END IF;

  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = session_user) THEN
    RAISE EXCEPTION 'The Vault reader matrix requires a session authorized to set the gateway identity';
  END IF;

  SELECT array_agg(DISTINCT name ORDER BY name) FILTER (WHERE name IS NOT NULL AND name <> ''),
         count(*) FILTER (WHERE name IS NULL OR name = '')
    INTO names, unnamed_count
    FROM vault.secrets;
  IF names IS NULL OR unnamed_count <> 0 THEN
    RAISE EXCEPTION 'The Vault name inventory is empty or contains an unnamed entry';
  END IF;

  SELECT jsonb_agg(jsonb_build_array(db_role, secret_name)) INTO pairs
    FROM public.coach_secret_allowlist;
  IF pairs IS NULL THEN
    RAISE EXCEPTION 'The Vault reader allowlist is empty';
  END IF;
  IF EXISTS (
    SELECT FROM public.coach_secret_allowlist WHERE secret_name <> ALL(names)
  ) THEN
    RAISE EXCEPTION 'An allowlisted Vault name is missing';
  END IF;

  SET LOCAL SESSION AUTHORIZATION authenticator;
  -- Issuer and subject identifiers are from deploy/db-roles/vault-readers.json.
  FOR persona IN SELECT * FROM (VALUES
    ('coach_admin', '4f54d39d-a664-4401-9440-cb3ccfb7e5c3', '5dbdf99b-90f8-457e-bbc6-a02bee8700de'),
    ('coach_app', 'cee292e6-a611-4282-8b6d-04ae1c3f71f3', 'e5b33835-4f37-46e6-96f2-397fe15c92b9'),
    ('coach_ingress', 'c053a77e-5841-462f-bf1d-35c63d440b3e', 'bd6b2755-98b8-42e3-aba8-ada6f16ac234'),
    ('coach_auth', 'bac3f85a-3bc9-4ade-8677-11dc0027b950', 'c30e9d00-14c6-4abc-bea4-f88360fa96e0')
  ) AS identity(db_role, issuer, subject)
  LOOP
    EXECUTE format('SET LOCAL ROLE %I', persona.db_role);
    issued := floor(extract(epoch FROM clock_timestamp()))::bigint;
    PERFORM set_config('request.jwt.claims', jsonb_build_object(
      'role', persona.db_role,
      'iss', 'https://kms.vercel.com/' || persona.issuer,
      'sub', persona.subject,
      'aud', 'authenticated',
      'iat', issued,
      'exp', issued + 300
    )::text, true);

    FOREACH entry_name IN ARRAY names LOOP
      allowed := pairs @> jsonb_build_array(jsonb_build_array(persona.db_role, entry_name));
      filled := false;
      refused := false;
      BEGIN
        SELECT coalesce(btrim(public.get_coach_secret(entry_name)) <> '', false) INTO filled;
      EXCEPTION
        WHEN insufficient_privilege THEN refused := true;
        WHEN OTHERS THEN
          RAISE EXCEPTION 'Vault reader check failed for % / % (SQLSTATE %)',
            persona.db_role, entry_name, SQLSTATE;
      END;

      results := results || jsonb_build_array(jsonb_build_object(
        'role', persona.db_role, 'name', entry_name, 'allowed', allowed,
        'filled', filled, 'refused', refused
      ));
    END LOOP;

    RESET ROLE;
  END LOOP;
  RESET SESSION AUTHORIZATION;

  INSERT INTO pg_temp.vault_reader_permissions
  SELECT * FROM jsonb_populate_recordset(NULL::pg_temp.vault_reader_permissions, results);
END;
$verify$;

SELECT role, name, allowed, filled, refused
FROM pg_temp.vault_reader_permissions
ORDER BY role, name;

DO $assert$
BEGIN
  IF EXISTS (
    SELECT FROM pg_temp.vault_reader_permissions
    WHERE (allowed AND (NOT filled OR refused))
       OR (NOT allowed AND (filled OR NOT refused))
  ) THEN
    RAISE EXCEPTION 'Vault reader permission results differ from the allowlist';
  END IF;
END;
$assert$;

ROLLBACK;
