-- Read-only catalog checks by default. Optional behavior checks require an explicitly
-- marked disposable database, its local superuser, and an issuer fixture ID.
-- Every synthetic Vault write rolls back.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;

DO $catalog$
DECLARE
  ingress oid := to_regrole('coach_ingress');
  owner_role oid := to_regrole('postgres');
  gateway oid := to_regrole('authenticator');
  subject name;
  routine record;
BEGIN
  IF ingress IS NULL OR NOT EXISTS (
    SELECT FROM pg_roles WHERE oid = ingress
      AND NOT (rolcanlogin OR rolinherit OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
      AND rolconnlimit = -1 AND rolvaliduntil IS NULL
  ) OR NOT EXISTS (
    SELECT FROM pg_auth_members WHERE roleid = ingress AND member = gateway AND grantor = owner_role
      AND NOT admin_option AND NOT inherit_option AND set_option
  ) OR EXISTS (
    SELECT FROM pg_auth_members WHERE member = ingress OR (roleid = ingress AND NOT (
      (member = gateway AND grantor = owner_role AND NOT admin_option AND NOT inherit_option AND set_option)
      OR (member = owner_role AND grantor = 10 AND admin_option AND NOT inherit_option AND NOT set_option)
    ))
  ) THEN
    RAISE EXCEPTION 'Vault ingress role or membership assertion failed';
  END IF;

  IF EXISTS (
    SELECT FROM pg_db_role_setting s CROSS JOIN LATERAL unnest(s.setconfig) option(value)
    CROSS JOIN LATERAL regexp_split_to_table(split_part(option.value, '=', 2), '[[:space:]]*,[[:space:]]*') exposed
    WHERE s.setrole IN (0, gateway) AND s.setdatabase IN (0, (SELECT oid FROM pg_database WHERE datname = current_database()))
      AND split_part(option.value, '=', 1) = 'pgrst.db_schemas'
      AND btrim(exposed) IN ('vault', 'coach_vault_private')
  ) THEN
    RAISE EXCEPTION 'Data API configuration exposes a nonpublic Vault schema';
  END IF;

  IF NOT EXISTS (
    SELECT FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace WHERE ns.nspname = 'coach_secrets'
  ) THEN
    RAISE EXCEPTION 'Vault reader RPCs are absent';
  END IF;

  FOR routine IN
    SELECT p.*, ns.nspname
    FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
    WHERE ns.nspname IN ('coach_secrets', 'coach_vault_private')
  LOOP
    IF routine.proowner <> owner_role OR routine.proconfig IS DISTINCT FROM ARRAY['search_path=""']
      OR EXISTS (
        SELECT FROM aclexplode(COALESCE(routine.proacl, acldefault('f', routine.proowner))) a
        WHERE a.grantee = 0 OR a.grantor <> owner_role
          OR (a.grantee <> owner_role AND (a.is_grantable OR routine.nspname = 'coach_vault_private'))
      )
    THEN
      RAISE EXCEPTION 'Vault reader owner, configuration, or default ACL assertion failed';
    END IF;
    IF routine.nspname = 'coach_secrets' AND (
      NOT routine.prosecdef OR routine.pronargs <> 0 OR routine.proretset OR routine.prokind <> 'f'
      OR routine.prorettype <> 'text'::regtype OR routine.proname !~ '^read_'
      OR to_regprocedure(format('coach_vault_private.%I()', routine.proname)) IS NULL
    ) THEN
      RAISE EXCEPTION 'Vault reader signature assertion failed';
    END IF;
    FOREACH subject IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'authenticator']::name[] LOOP
      IF has_function_privilege(subject, routine.oid, 'EXECUTE') THEN
        RAISE EXCEPTION 'A gateway or legacy role has Vault routine execution';
      END IF;
    END LOOP;
  END LOOP;

  FOREACH subject IN ARRAY ARRAY['coach_app', 'coach_admin', 'coach_ingress']::name[] LOOP
    IF has_schema_privilege(subject, 'coach_vault_private', 'USAGE')
      OR has_schema_privilege(subject, 'coach_secrets', 'CREATE')
      OR has_schema_privilege(subject, 'vault', 'USAGE')
      OR has_any_column_privilege(subject, 'vault.decrypted_secrets', 'SELECT')
    THEN
      RAISE EXCEPTION 'A workload has an unexpected direct Vault privilege';
    END IF;
  END LOOP;

  IF NOT has_function_privilege('coach_app', 'coach_secrets.read_zoho_refresh_token()', 'EXECUTE')
    OR NOT has_function_privilege('coach_admin', 'coach_secrets.read_archive_execution_hash()', 'EXECUTE')
    OR NOT has_function_privilege('coach_ingress', 'coach_secrets.read_fillout_webhook_verifier()', 'EXECUTE')
    OR has_function_privilege('coach_admin', 'coach_secrets.read_zoho_refresh_token()', 'EXECUTE')
    OR has_function_privilege('coach_app', 'coach_secrets.read_archive_execution_hash()', 'EXECUTE')
    OR has_function_privilege('coach_ingress', 'coach_secrets.read_zoho_refresh_token()', 'EXECUTE')
    OR has_function_privilege('coach_app', 'coach_secrets.read_fillout_webhook_verifier()', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'Vault reader role separation assertion failed';
  END IF;
END;
$catalog$;
ROLLBACK;

\if :{?b2_local_fixture}
\if :b2_local_fixture
BEGIN;
SET LOCAL search_path = pg_catalog;

DO $fixture_target$
BEGIN
  IF shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database')
    IS DISTINCT FROM 'codex disposable B2 Vault assertion fixture'
  THEN
    RAISE EXCEPTION 'The optional Vault behavior assertion requires the disposable fixture database marker';
  END IF;
END;
$fixture_target$;

-- This must be a fresh fixture database. No existing Vault entry is updated.
DO $fixture_values$
BEGIN
  PERFORM vault.create_secret('synthetic-b2-app', 'coach_dashboard_zoho_refresh_token');
  PERFORM vault.create_secret('synthetic-b2-admin', 'coach_dashboard_archive_execution_key_hash');
  PERFORM vault.create_secret('synthetic-b2-ingress', 'coach_dashboard_fillout_webhook_secret');
  PERFORM vault.create_secret(' ', 'coach_dashboard_cron_secret');
END;
$fixture_values$;

SELECT set_config('coach_b2_fixture.ingress_issuer_id', :'b2_fixture_ingress_issuer'::uuid::text, true) IS NOT NULL AS configured \gset

DO $fixtures$
DECLARE
  now_seconds bigint := floor(EXTRACT(epoch FROM clock_timestamp()));
BEGIN
  PERFORM set_config('coach_b2_fixture.app_claims', jsonb_build_object(
    'role', 'coach_app', 'iss', 'https://kms.vercel.com/cee292e6-a611-4282-8b6d-04ae1c3f71f3',
    'sub', 'e5b33835-4f37-46e6-96f2-397fe15c92b9', 'aud', 'authenticated',
    'iat', now_seconds - 5, 'exp', now_seconds + 120)::text, true);
  PERFORM set_config('coach_b2_fixture.admin_claims', jsonb_build_object(
    'role', 'coach_admin', 'iss', 'https://kms.vercel.com/4f54d39d-a664-4401-9440-cb3ccfb7e5c3',
    'sub', '5dbdf99b-90f8-457e-bbc6-a02bee8700de', 'aud', 'authenticated',
    'nbf', now_seconds - 5, 'exp', now_seconds + 120)::text, true);
  PERFORM set_config('coach_b2_fixture.ingress_claims', jsonb_build_object(
    'role', 'coach_ingress', 'iss', 'https://kms.vercel.com/' || current_setting('coach_b2_fixture.ingress_issuer_id'),
    'sub', 'bd6b2755-98b8-42e3-aba8-ada6f16ac234', 'aud', 'authenticated',
    'iat', now_seconds - 5, 'exp', now_seconds + 120)::text, true);
END;
$fixtures$;

-- A matching selected role and claims still require the gateway session identity.
SET LOCAL ROLE coach_app;
DO $direct$
BEGIN
  PERFORM set_config('request.jwt.claims', current_setting('coach_b2_fixture.app_claims'), true);
  BEGIN
    PERFORM coach_secrets.read_zoho_refresh_token();
    RAISE EXCEPTION 'Direct SQL session invoked a gateway-only reader';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'Vault reader denied' THEN RAISE; END IF;
  END;
END;
$direct$;
RESET ROLE;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_app;

DO $app$
DECLARE
  correct jsonb := current_setting('coach_b2_fixture.app_claims')::jsonb;
  rejected text;
  now_seconds bigint := floor(EXTRACT(epoch FROM clock_timestamp()));
BEGIN
  FOREACH rejected IN ARRAY ARRAY[
    '', '{', 'null',
    (correct - 'exp')::text,
    (correct || '{"role":"coach_admin"}')::text,
    (correct || '{"iss":"fixture-mismatched"}')::text,
    (correct || '{"sub":"fixture-mismatched"}')::text,
    (correct || '{"aud":["authenticated"]}')::text,
    (correct || '{"aud":"fixture-mismatched"}')::text,
    (correct || jsonb_build_object('exp', (correct ->> 'exp')))::text,
    (correct || jsonb_build_object('exp', now_seconds - 1))::text,
    (correct || jsonb_build_object('exp', now_seconds + 301))::text,
    (correct || jsonb_build_object('iat', now_seconds + 5))::text,
    (correct || jsonb_build_object('nbf', now_seconds + 5))::text,
    (correct || jsonb_build_object('exp', now_seconds + 10.5))::text
  ] LOOP
    PERFORM set_config('request.jwt.claims', rejected, true);
    BEGIN
      PERFORM coach_secrets.read_zoho_refresh_token();
      RAISE EXCEPTION 'Invalid claims invoked a Vault reader';
    EXCEPTION WHEN insufficient_privilege THEN
      IF SQLERRM IS DISTINCT FROM 'Vault reader denied' THEN RAISE; END IF;
    END;
  END LOOP;

  PERFORM set_config('request.jwt.claims', correct::text, true);
  IF coach_secrets.read_zoho_refresh_token() IS DISTINCT FROM 'synthetic-b2-app' THEN
    RAISE EXCEPTION 'Vault app fixture did not match';
  END IF;

  BEGIN
    PERFORM coach_secrets.read_zoho_client_secret();
    RAISE EXCEPTION 'A missing fixture was accepted';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    IF SQLERRM IS DISTINCT FROM 'Vault credential unavailable' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM coach_secrets.read_fillout_webhook_verifier();
    RAISE EXCEPTION 'Application role invoked the ingress Vault reader';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM 1 FROM vault.decrypted_secrets;
    RAISE EXCEPTION 'Application role read the raw Vault view';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$app$;

SET LOCAL ROLE coach_admin;
DO $admin$
BEGIN
  PERFORM set_config('request.jwt.claims', current_setting('coach_b2_fixture.admin_claims'), true);
  IF coach_secrets.read_archive_execution_hash() IS DISTINCT FROM 'synthetic-b2-admin' THEN
    RAISE EXCEPTION 'Vault admin fixture did not match';
  END IF;
END;
$admin$;

SET LOCAL ROLE coach_ingress;
DO $ingress$
BEGIN
  PERFORM set_config('request.jwt.claims', current_setting('coach_b2_fixture.ingress_claims'), true);
  IF coach_secrets.read_fillout_webhook_verifier() IS DISTINCT FROM 'synthetic-b2-ingress' THEN
    RAISE EXCEPTION 'Vault ingress fixture did not match';
  END IF;
  BEGIN
    PERFORM coach_secrets.read_cron_verifier();
    RAISE EXCEPTION 'A blank fixture was accepted';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    IF SQLERRM IS DISTINCT FROM 'Vault credential unavailable' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM coach_secrets.read_zoho_refresh_token();
    RAISE EXCEPTION 'Ingress role invoked the outbound Vault reader';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$ingress$;

SET LOCAL ROLE service_role;
DO $legacy$
DECLARE
  reader name;
  checked integer := 0;
BEGIN
  -- Valid fixture claims for a different workload cannot authorize a legacy role.
  PERFORM set_config('request.jwt.claims', current_setting('coach_b2_fixture.app_claims'), true);
  FOR reader IN SELECT p.proname FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'coach_secrets' AND p.pronargs = 0
  LOOP
    checked := checked + 1;
    BEGIN
      EXECUTE format('SELECT coach_secrets.%I()', reader);
      RAISE EXCEPTION 'A legacy service role invoked a Vault reader';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  IF checked = 0 THEN
    RAISE EXCEPTION 'No Vault reader received the legacy service-role negative check';
  END IF;
END;
$legacy$;
ROLLBACK;
\endif
\endif
