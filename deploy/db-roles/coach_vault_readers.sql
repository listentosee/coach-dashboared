-- Generated from deploy/db-roles/vault-readers.json by scripts/db-roles/render-vault.ts.
-- SQL body SHA-256: 6a453f0c3ac7691291356a85b7cdb64f6dbe37b957ebee8da737b024754558c8
BEGIN;

SET LOCAL search_path = pg_catalog;

DO $setup$
DECLARE
  ingress oid := to_regrole('coach_ingress');
  gateway oid := to_regrole('authenticator');
  owner_role oid := to_regrole('postgres');
  ns text;
BEGIN
  IF current_user IS DISTINCT FROM 'postgres' OR current_setting('server_version_num')::integer < 160000
    OR gateway IS NULL OR to_regrole('coach_app') IS NULL OR to_regrole('coach_admin') IS NULL
    OR to_regclass('vault.decrypted_secrets') IS NULL
    OR NOT has_schema_privilege(current_user, 'vault', 'USAGE')
    OR NOT has_table_privilege(current_user, 'vault.decrypted_secrets', 'SELECT')
  THEN
    RAISE EXCEPTION 'Vault reader migration prerequisites do not match';
  END IF;

  IF ingress IS NULL THEN
    CREATE ROLE coach_ingress NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
    GRANT coach_ingress TO authenticator WITH ADMIN FALSE, INHERIT FALSE, SET TRUE;
    ingress := to_regrole('coach_ingress');
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_roles WHERE oid = ingress
      AND NOT (rolcanlogin OR rolinherit OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
      AND rolconnlimit = -1 AND rolvaliduntil IS NULL
  ) OR EXISTS (
    SELECT FROM pg_db_role_setting WHERE setrole = ingress
  ) OR NOT EXISTS (
    SELECT FROM pg_auth_members WHERE roleid = ingress AND member = gateway AND grantor = owner_role
      AND NOT admin_option AND NOT inherit_option AND set_option
  ) OR EXISTS (
    SELECT FROM pg_auth_members WHERE member = ingress OR (roleid = ingress AND NOT (
      (member = gateway AND grantor = owner_role AND NOT admin_option AND NOT inherit_option AND set_option)
      OR (member = owner_role AND grantor = 10 AND admin_option AND NOT inherit_option AND NOT set_option)
    ))
  ) THEN
    RAISE EXCEPTION 'Vault ingress role attributes or membership do not match';
  END IF;

  FOREACH ns IN ARRAY ARRAY['coach_secrets', 'coach_vault_private'] LOOP
    IF to_regnamespace(ns) IS NOT NULL AND NOT EXISTS (
      SELECT FROM pg_namespace WHERE nspname = ns AND nspowner = owner_role
        AND obj_description(oid, 'pg_namespace') = 'coach-dashboard managed Vault readers; manifest v1'
    ) THEN
      RAISE EXCEPTION 'Unexpected pre-existing Vault reader schema';
    END IF;
  END LOOP;
END;
$setup$;

CREATE SCHEMA IF NOT EXISTS coach_vault_private AUTHORIZATION postgres;
CREATE SCHEMA IF NOT EXISTS coach_secrets AUTHORIZATION postgres;
COMMENT ON SCHEMA coach_vault_private IS 'coach-dashboard managed Vault readers; manifest v1';
COMMENT ON SCHEMA coach_secrets IS 'coach-dashboard managed Vault readers; manifest v1';
REVOKE ALL ON SCHEMA coach_vault_private, coach_secrets FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;
GRANT USAGE ON SCHEMA coach_secrets TO coach_admin, coach_app, coach_ingress;

CREATE OR REPLACE FUNCTION coach_vault_private.assert_reader_identity(allowed text[])
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $identity$
DECLARE
  effective_role text := pg_catalog.current_setting('role', true);
  claims jsonb;
  trusted_issuer text;
  trusted_subject text;
  starts jsonb;
  ends jsonb;
  not_before jsonb;
  start_time numeric;
  end_time numeric;
  not_before_time numeric;
  now_seconds numeric := EXTRACT(epoch FROM pg_catalog.clock_timestamp());
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator' OR NOT COALESCE(effective_role = ANY(allowed), false) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Vault reader denied';
  END IF;

  SELECT identity.issuer, identity.subject INTO trusted_issuer, trusted_subject
  FROM (VALUES
      ('coach_admin', 'https://kms.vercel.com/4f54d39d-a664-4401-9440-cb3ccfb7e5c3', '5dbdf99b-90f8-457e-bbc6-a02bee8700de'),
      ('coach_app', 'https://kms.vercel.com/cee292e6-a611-4282-8b6d-04ae1c3f71f3', 'e5b33835-4f37-46e6-96f2-397fe15c92b9'),
      ('coach_ingress', 'https://kms.vercel.com/c053a77e-5841-462f-bf1d-35c63d440b3e', 'bd6b2755-98b8-42e3-aba8-ada6f16ac234')
  ) AS identity(role, issuer, subject)
  WHERE identity.role = effective_role;

  BEGIN
    claims := NULLIF(pg_catalog.current_setting('request.jwt.claims', true), '')::jsonb;
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Vault reader denied';
  END;
  starts := COALESCE(claims -> 'iat', claims -> 'nbf');
  ends := claims -> 'exp';
  not_before := claims -> 'nbf';

  IF trusted_issuer IS NULL OR pg_catalog.jsonb_typeof(claims) IS DISTINCT FROM 'object'
    OR claims ->> 'role' IS DISTINCT FROM effective_role
    OR claims ->> 'iss' IS DISTINCT FROM trusted_issuer
    OR claims ->> 'sub' IS DISTINCT FROM trusted_subject
    OR claims -> 'aud' IS DISTINCT FROM pg_catalog.to_jsonb('authenticated'::text)
    OR pg_catalog.jsonb_typeof(starts) IS DISTINCT FROM 'number'
    OR pg_catalog.jsonb_typeof(ends) IS DISTINCT FROM 'number'
    OR (not_before IS NOT NULL AND pg_catalog.jsonb_typeof(not_before) IS DISTINCT FROM 'number')
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Vault reader denied';
  END IF;

  start_time := starts::numeric;
  end_time := ends::numeric;
  not_before_time := not_before::numeric;
  IF start_time <= 0 OR start_time <> pg_catalog.trunc(start_time) OR start_time > now_seconds
    OR end_time <> pg_catalog.trunc(end_time) OR end_time <= now_seconds OR end_time - start_time > 300
    OR (not_before_time IS NOT NULL AND (
      not_before_time <= 0 OR not_before_time <> pg_catalog.trunc(not_before_time)
      OR not_before_time > now_seconds
    ))
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Vault reader denied';
  END IF;
END;
$identity$;
REVOKE ALL ON FUNCTION coach_vault_private.assert_reader_identity(text[]) FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;

CREATE OR REPLACE FUNCTION coach_vault_private.read_abstract_email_key()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $reader$
DECLARE
  value text;
BEGIN
  PERFORM coach_vault_private.assert_reader_identity(ARRAY['coach_app']);
  BEGIN
    SELECT decrypted_secret INTO STRICT value
    FROM vault.decrypted_secrets
    WHERE name = 'coach_dashboard_abstract_email_api_key';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;
REVOKE ALL ON FUNCTION coach_vault_private.read_abstract_email_key() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;

CREATE OR REPLACE FUNCTION coach_secrets.read_abstract_email_key()
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
RETURN coach_vault_private.read_abstract_email_key();
REVOKE ALL ON FUNCTION coach_secrets.read_abstract_email_key() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;
GRANT EXECUTE ON FUNCTION coach_secrets.read_abstract_email_key() TO coach_app;

CREATE OR REPLACE FUNCTION coach_vault_private.read_admin_creation_hash()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $reader$
DECLARE
  value text;
BEGIN
  PERFORM coach_vault_private.assert_reader_identity(ARRAY['coach_ingress']);
  BEGIN
    SELECT decrypted_secret INTO STRICT value
    FROM vault.decrypted_secrets
    WHERE name = 'coach_dashboard_admin_creation_key_hash';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;
REVOKE ALL ON FUNCTION coach_vault_private.read_admin_creation_hash() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;

CREATE OR REPLACE FUNCTION coach_secrets.read_admin_creation_hash()
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
RETURN coach_vault_private.read_admin_creation_hash();
REVOKE ALL ON FUNCTION coach_secrets.read_admin_creation_hash() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;
GRANT EXECUTE ON FUNCTION coach_secrets.read_admin_creation_hash() TO coach_ingress;

CREATE OR REPLACE FUNCTION coach_vault_private.read_archive_execution_hash()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $reader$
DECLARE
  value text;
BEGIN
  PERFORM coach_vault_private.assert_reader_identity(ARRAY['coach_admin']);
  BEGIN
    SELECT decrypted_secret INTO STRICT value
    FROM vault.decrypted_secrets
    WHERE name = 'coach_dashboard_archive_execution_key_hash';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;
REVOKE ALL ON FUNCTION coach_vault_private.read_archive_execution_hash() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;

CREATE OR REPLACE FUNCTION coach_secrets.read_archive_execution_hash()
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
RETURN coach_vault_private.read_archive_execution_hash();
REVOKE ALL ON FUNCTION coach_secrets.read_archive_execution_hash() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;
GRANT EXECUTE ON FUNCTION coach_secrets.read_archive_execution_hash() TO coach_admin;

CREATE OR REPLACE FUNCTION coach_vault_private.read_cron_verifier()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $reader$
DECLARE
  value text;
BEGIN
  PERFORM coach_vault_private.assert_reader_identity(ARRAY['coach_ingress']);
  BEGIN
    SELECT decrypted_secret INTO STRICT value
    FROM vault.decrypted_secrets
    WHERE name = 'coach_dashboard_cron_secret';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;
REVOKE ALL ON FUNCTION coach_vault_private.read_cron_verifier() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;

CREATE OR REPLACE FUNCTION coach_secrets.read_cron_verifier()
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
RETURN coach_vault_private.read_cron_verifier();
REVOKE ALL ON FUNCTION coach_secrets.read_cron_verifier() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;
GRANT EXECUTE ON FUNCTION coach_secrets.read_cron_verifier() TO coach_ingress;

CREATE OR REPLACE FUNCTION coach_vault_private.read_cybernuggets_signing_key()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $reader$
DECLARE
  value text;
BEGIN
  PERFORM coach_vault_private.assert_reader_identity(ARRAY['coach_app']);
  BEGIN
    SELECT decrypted_secret INTO STRICT value
    FROM vault.decrypted_secrets
    WHERE name = 'coach_dashboard_cybernuggets_partner_secret';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;
REVOKE ALL ON FUNCTION coach_vault_private.read_cybernuggets_signing_key() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;

CREATE OR REPLACE FUNCTION coach_secrets.read_cybernuggets_signing_key()
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
RETURN coach_vault_private.read_cybernuggets_signing_key();
REVOKE ALL ON FUNCTION coach_secrets.read_cybernuggets_signing_key() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;
GRANT EXECUTE ON FUNCTION coach_secrets.read_cybernuggets_signing_key() TO coach_app;

CREATE OR REPLACE FUNCTION coach_vault_private.read_fillout_enrichment_key()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $reader$
DECLARE
  value text;
BEGIN
  PERFORM coach_vault_private.assert_reader_identity(ARRAY['coach_app']);
  BEGIN
    SELECT decrypted_secret INTO STRICT value
    FROM vault.decrypted_secrets
    WHERE name = 'coach_dashboard_fillout_api_key';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;
REVOKE ALL ON FUNCTION coach_vault_private.read_fillout_enrichment_key() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;

CREATE OR REPLACE FUNCTION coach_secrets.read_fillout_enrichment_key()
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
RETURN coach_vault_private.read_fillout_enrichment_key();
REVOKE ALL ON FUNCTION coach_secrets.read_fillout_enrichment_key() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;
GRANT EXECUTE ON FUNCTION coach_secrets.read_fillout_enrichment_key() TO coach_app;

CREATE OR REPLACE FUNCTION coach_vault_private.read_fillout_webhook_verifier()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $reader$
DECLARE
  value text;
BEGIN
  PERFORM coach_vault_private.assert_reader_identity(ARRAY['coach_ingress']);
  BEGIN
    SELECT decrypted_secret INTO STRICT value
    FROM vault.decrypted_secrets
    WHERE name = 'coach_dashboard_fillout_webhook_secret';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;
REVOKE ALL ON FUNCTION coach_vault_private.read_fillout_webhook_verifier() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;

CREATE OR REPLACE FUNCTION coach_secrets.read_fillout_webhook_verifier()
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
RETURN coach_vault_private.read_fillout_webhook_verifier();
REVOKE ALL ON FUNCTION coach_secrets.read_fillout_webhook_verifier() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;
GRANT EXECUTE ON FUNCTION coach_secrets.read_fillout_webhook_verifier() TO coach_ingress;

CREATE OR REPLACE FUNCTION coach_vault_private.read_game_platform_api_token()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $reader$
DECLARE
  value text;
BEGIN
  PERFORM coach_vault_private.assert_reader_identity(ARRAY['coach_app']);
  BEGIN
    SELECT decrypted_secret INTO STRICT value
    FROM vault.decrypted_secrets
    WHERE name = 'coach_dashboard_game_platform_api_token';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;
REVOKE ALL ON FUNCTION coach_vault_private.read_game_platform_api_token() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;

CREATE OR REPLACE FUNCTION coach_secrets.read_game_platform_api_token()
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
RETURN coach_vault_private.read_game_platform_api_token();
REVOKE ALL ON FUNCTION coach_secrets.read_game_platform_api_token() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;
GRANT EXECUTE ON FUNCTION coach_secrets.read_game_platform_api_token() TO coach_app;

CREATE OR REPLACE FUNCTION coach_vault_private.read_game_platform_sso_key()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $reader$
DECLARE
  value text;
BEGIN
  PERFORM coach_vault_private.assert_reader_identity(ARRAY['coach_app']);
  BEGIN
    SELECT decrypted_secret INTO STRICT value
    FROM vault.decrypted_secrets
    WHERE name = 'coach_dashboard_game_platform_sso_key';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;
REVOKE ALL ON FUNCTION coach_vault_private.read_game_platform_sso_key() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;

CREATE OR REPLACE FUNCTION coach_secrets.read_game_platform_sso_key()
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
RETURN coach_vault_private.read_game_platform_sso_key();
REVOKE ALL ON FUNCTION coach_secrets.read_game_platform_sso_key() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;
GRANT EXECUTE ON FUNCTION coach_secrets.read_game_platform_sso_key() TO coach_app;

CREATE OR REPLACE FUNCTION coach_vault_private.read_internal_automation_verifier()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $reader$
DECLARE
  value text;
BEGIN
  PERFORM coach_vault_private.assert_reader_identity(ARRAY['coach_app', 'coach_ingress']);
  BEGIN
    SELECT decrypted_secret INTO STRICT value
    FROM vault.decrypted_secrets
    WHERE name = 'coach_dashboard_internal_automation_secret';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;
REVOKE ALL ON FUNCTION coach_vault_private.read_internal_automation_verifier() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;

CREATE OR REPLACE FUNCTION coach_secrets.read_internal_automation_verifier()
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
RETURN coach_vault_private.read_internal_automation_verifier();
REVOKE ALL ON FUNCTION coach_secrets.read_internal_automation_verifier() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;
GRANT EXECUTE ON FUNCTION coach_secrets.read_internal_automation_verifier() TO coach_app, coach_ingress;

CREATE OR REPLACE FUNCTION coach_vault_private.read_internal_sync_verifier()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $reader$
DECLARE
  value text;
BEGIN
  PERFORM coach_vault_private.assert_reader_identity(ARRAY['coach_ingress']);
  BEGIN
    SELECT decrypted_secret INTO STRICT value
    FROM vault.decrypted_secrets
    WHERE name = 'coach_dashboard_internal_sync_secret';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;
REVOKE ALL ON FUNCTION coach_vault_private.read_internal_sync_verifier() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;

CREATE OR REPLACE FUNCTION coach_secrets.read_internal_sync_verifier()
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
RETURN coach_vault_private.read_internal_sync_verifier();
REVOKE ALL ON FUNCTION coach_secrets.read_internal_sync_verifier() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;
GRANT EXECUTE ON FUNCTION coach_secrets.read_internal_sync_verifier() TO coach_ingress;

CREATE OR REPLACE FUNCTION coach_vault_private.read_monday_api_token()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $reader$
DECLARE
  value text;
BEGIN
  PERFORM coach_vault_private.assert_reader_identity(ARRAY['coach_app']);
  BEGIN
    SELECT decrypted_secret INTO STRICT value
    FROM vault.decrypted_secrets
    WHERE name = 'coach_dashboard_monday_api_token';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;
REVOKE ALL ON FUNCTION coach_vault_private.read_monday_api_token() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;

CREATE OR REPLACE FUNCTION coach_secrets.read_monday_api_token()
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
RETURN coach_vault_private.read_monday_api_token();
REVOKE ALL ON FUNCTION coach_secrets.read_monday_api_token() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;
GRANT EXECUTE ON FUNCTION coach_secrets.read_monday_api_token() TO coach_app;

CREATE OR REPLACE FUNCTION coach_vault_private.read_sendgrid_event_verifier()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $reader$
DECLARE
  value text;
BEGIN
  PERFORM coach_vault_private.assert_reader_identity(ARRAY['coach_ingress']);
  BEGIN
    SELECT decrypted_secret INTO STRICT value
    FROM vault.decrypted_secrets
    WHERE name = 'coach_dashboard_sendgrid_event_webhook_token';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;
REVOKE ALL ON FUNCTION coach_vault_private.read_sendgrid_event_verifier() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;

CREATE OR REPLACE FUNCTION coach_secrets.read_sendgrid_event_verifier()
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
RETURN coach_vault_private.read_sendgrid_event_verifier();
REVOKE ALL ON FUNCTION coach_secrets.read_sendgrid_event_verifier() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;
GRANT EXECUTE ON FUNCTION coach_secrets.read_sendgrid_event_verifier() TO coach_ingress;

CREATE OR REPLACE FUNCTION coach_vault_private.read_sendgrid_mail_key()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $reader$
DECLARE
  value text;
BEGIN
  PERFORM coach_vault_private.assert_reader_identity(ARRAY['coach_admin', 'coach_app']);
  BEGIN
    SELECT decrypted_secret INTO STRICT value
    FROM vault.decrypted_secrets
    WHERE name = 'coach_dashboard_sendgrid_api_key';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;
REVOKE ALL ON FUNCTION coach_vault_private.read_sendgrid_mail_key() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;

CREATE OR REPLACE FUNCTION coach_secrets.read_sendgrid_mail_key()
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
RETURN coach_vault_private.read_sendgrid_mail_key();
REVOKE ALL ON FUNCTION coach_secrets.read_sendgrid_mail_key() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;
GRANT EXECUTE ON FUNCTION coach_secrets.read_sendgrid_mail_key() TO coach_admin, coach_app;

CREATE OR REPLACE FUNCTION coach_vault_private.read_team_image_generation_key()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $reader$
DECLARE
  value text;
BEGIN
  PERFORM coach_vault_private.assert_reader_identity(ARRAY['coach_admin', 'coach_app']);
  BEGIN
    SELECT decrypted_secret INTO STRICT value
    FROM vault.decrypted_secrets
    WHERE name = 'coach_dashboard_google_api_key';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;
REVOKE ALL ON FUNCTION coach_vault_private.read_team_image_generation_key() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;

CREATE OR REPLACE FUNCTION coach_secrets.read_team_image_generation_key()
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
RETURN coach_vault_private.read_team_image_generation_key();
REVOKE ALL ON FUNCTION coach_secrets.read_team_image_generation_key() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;
GRANT EXECUTE ON FUNCTION coach_secrets.read_team_image_generation_key() TO coach_admin, coach_app;

CREATE OR REPLACE FUNCTION coach_vault_private.read_turnstile_verifier()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $reader$
DECLARE
  value text;
BEGIN
  PERFORM coach_vault_private.assert_reader_identity(ARRAY['coach_ingress']);
  BEGIN
    SELECT decrypted_secret INTO STRICT value
    FROM vault.decrypted_secrets
    WHERE name = 'coach_dashboard_turnstile_secret_key';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;
REVOKE ALL ON FUNCTION coach_vault_private.read_turnstile_verifier() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;

CREATE OR REPLACE FUNCTION coach_secrets.read_turnstile_verifier()
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
RETURN coach_vault_private.read_turnstile_verifier();
REVOKE ALL ON FUNCTION coach_secrets.read_turnstile_verifier() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;
GRANT EXECUTE ON FUNCTION coach_secrets.read_turnstile_verifier() TO coach_ingress;

CREATE OR REPLACE FUNCTION coach_vault_private.read_zoho_client_id()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $reader$
DECLARE
  value text;
BEGIN
  PERFORM coach_vault_private.assert_reader_identity(ARRAY['coach_app']);
  BEGIN
    SELECT decrypted_secret INTO STRICT value
    FROM vault.decrypted_secrets
    WHERE name = 'coach_dashboard_zoho_client_id';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;
REVOKE ALL ON FUNCTION coach_vault_private.read_zoho_client_id() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;

CREATE OR REPLACE FUNCTION coach_secrets.read_zoho_client_id()
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
RETURN coach_vault_private.read_zoho_client_id();
REVOKE ALL ON FUNCTION coach_secrets.read_zoho_client_id() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;
GRANT EXECUTE ON FUNCTION coach_secrets.read_zoho_client_id() TO coach_app;

CREATE OR REPLACE FUNCTION coach_vault_private.read_zoho_client_secret()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $reader$
DECLARE
  value text;
BEGIN
  PERFORM coach_vault_private.assert_reader_identity(ARRAY['coach_app']);
  BEGIN
    SELECT decrypted_secret INTO STRICT value
    FROM vault.decrypted_secrets
    WHERE name = 'coach_dashboard_zoho_client_secret';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;
REVOKE ALL ON FUNCTION coach_vault_private.read_zoho_client_secret() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;

CREATE OR REPLACE FUNCTION coach_secrets.read_zoho_client_secret()
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
RETURN coach_vault_private.read_zoho_client_secret();
REVOKE ALL ON FUNCTION coach_secrets.read_zoho_client_secret() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;
GRANT EXECUTE ON FUNCTION coach_secrets.read_zoho_client_secret() TO coach_app;

CREATE OR REPLACE FUNCTION coach_vault_private.read_zoho_refresh_token()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $reader$
DECLARE
  value text;
BEGIN
  PERFORM coach_vault_private.assert_reader_identity(ARRAY['coach_app']);
  BEGIN
    SELECT decrypted_secret INTO STRICT value
    FROM vault.decrypted_secrets
    WHERE name = 'coach_dashboard_zoho_refresh_token';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;
REVOKE ALL ON FUNCTION coach_vault_private.read_zoho_refresh_token() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;

CREATE OR REPLACE FUNCTION coach_secrets.read_zoho_refresh_token()
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
RETURN coach_vault_private.read_zoho_refresh_token();
REVOKE ALL ON FUNCTION coach_secrets.read_zoho_refresh_token() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;
GRANT EXECUTE ON FUNCTION coach_secrets.read_zoho_refresh_token() TO coach_app;

CREATE OR REPLACE FUNCTION coach_vault_private.read_zoho_webhook_verifier()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $reader$
DECLARE
  value text;
BEGIN
  PERFORM coach_vault_private.assert_reader_identity(ARRAY['coach_ingress']);
  BEGIN
    SELECT decrypted_secret INTO STRICT value
    FROM vault.decrypted_secrets
    WHERE name = 'coach_dashboard_zoho_webhook_secret';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;
REVOKE ALL ON FUNCTION coach_vault_private.read_zoho_webhook_verifier() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;

CREATE OR REPLACE FUNCTION coach_secrets.read_zoho_webhook_verifier()
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
RETURN coach_vault_private.read_zoho_webhook_verifier();
REVOKE ALL ON FUNCTION coach_secrets.read_zoho_webhook_verifier() FROM PUBLIC, anon, authenticated, service_role, authenticator, coach_admin, coach_app, coach_ingress;
GRANT EXECUTE ON FUNCTION coach_secrets.read_zoho_webhook_verifier() TO coach_ingress;

DO $acl$
DECLARE
  owner_role oid := to_regrole('postgres');
  gateway oid := to_regrole('authenticator');
  ingress oid := to_regrole('coach_ingress');
  contract record;
  permitted record;
  exact_oid oid;
  expected_count integer := 0;
  subjects name[] := ARRAY['anon', 'authenticated', 'service_role', 'authenticator', 'coach_app', 'coach_admin', 'coach_ingress'];
BEGIN
  FOR contract IN SELECT * FROM (VALUES
    ('coach_vault_private', 'assert_reader_identity', 'text[]', false, ARRAY[]::text[]),
    ('coach_vault_private', 'read_abstract_email_key', '', true, ARRAY[]::text[]),
    ('coach_secrets', 'read_abstract_email_key', '', true, ARRAY['coach_app']),
    ('coach_vault_private', 'read_admin_creation_hash', '', true, ARRAY[]::text[]),
    ('coach_secrets', 'read_admin_creation_hash', '', true, ARRAY['coach_ingress']),
    ('coach_vault_private', 'read_archive_execution_hash', '', true, ARRAY[]::text[]),
    ('coach_secrets', 'read_archive_execution_hash', '', true, ARRAY['coach_admin']),
    ('coach_vault_private', 'read_cron_verifier', '', true, ARRAY[]::text[]),
    ('coach_secrets', 'read_cron_verifier', '', true, ARRAY['coach_ingress']),
    ('coach_vault_private', 'read_cybernuggets_signing_key', '', true, ARRAY[]::text[]),
    ('coach_secrets', 'read_cybernuggets_signing_key', '', true, ARRAY['coach_app']),
    ('coach_vault_private', 'read_fillout_enrichment_key', '', true, ARRAY[]::text[]),
    ('coach_secrets', 'read_fillout_enrichment_key', '', true, ARRAY['coach_app']),
    ('coach_vault_private', 'read_fillout_webhook_verifier', '', true, ARRAY[]::text[]),
    ('coach_secrets', 'read_fillout_webhook_verifier', '', true, ARRAY['coach_ingress']),
    ('coach_vault_private', 'read_game_platform_api_token', '', true, ARRAY[]::text[]),
    ('coach_secrets', 'read_game_platform_api_token', '', true, ARRAY['coach_app']),
    ('coach_vault_private', 'read_game_platform_sso_key', '', true, ARRAY[]::text[]),
    ('coach_secrets', 'read_game_platform_sso_key', '', true, ARRAY['coach_app']),
    ('coach_vault_private', 'read_internal_automation_verifier', '', true, ARRAY[]::text[]),
    ('coach_secrets', 'read_internal_automation_verifier', '', true, ARRAY['coach_app', 'coach_ingress']),
    ('coach_vault_private', 'read_internal_sync_verifier', '', true, ARRAY[]::text[]),
    ('coach_secrets', 'read_internal_sync_verifier', '', true, ARRAY['coach_ingress']),
    ('coach_vault_private', 'read_monday_api_token', '', true, ARRAY[]::text[]),
    ('coach_secrets', 'read_monday_api_token', '', true, ARRAY['coach_app']),
    ('coach_vault_private', 'read_sendgrid_event_verifier', '', true, ARRAY[]::text[]),
    ('coach_secrets', 'read_sendgrid_event_verifier', '', true, ARRAY['coach_ingress']),
    ('coach_vault_private', 'read_sendgrid_mail_key', '', true, ARRAY[]::text[]),
    ('coach_secrets', 'read_sendgrid_mail_key', '', true, ARRAY['coach_admin', 'coach_app']),
    ('coach_vault_private', 'read_team_image_generation_key', '', true, ARRAY[]::text[]),
    ('coach_secrets', 'read_team_image_generation_key', '', true, ARRAY['coach_admin', 'coach_app']),
    ('coach_vault_private', 'read_turnstile_verifier', '', true, ARRAY[]::text[]),
    ('coach_secrets', 'read_turnstile_verifier', '', true, ARRAY['coach_ingress']),
    ('coach_vault_private', 'read_zoho_client_id', '', true, ARRAY[]::text[]),
    ('coach_secrets', 'read_zoho_client_id', '', true, ARRAY['coach_app']),
    ('coach_vault_private', 'read_zoho_client_secret', '', true, ARRAY[]::text[]),
    ('coach_secrets', 'read_zoho_client_secret', '', true, ARRAY['coach_app']),
    ('coach_vault_private', 'read_zoho_refresh_token', '', true, ARRAY[]::text[]),
    ('coach_secrets', 'read_zoho_refresh_token', '', true, ARRAY['coach_app']),
    ('coach_vault_private', 'read_zoho_webhook_verifier', '', true, ARRAY[]::text[]),
    ('coach_secrets', 'read_zoho_webhook_verifier', '', true, ARRAY['coach_ingress'])
  ) AS entries(schema_name, routine_name, signature, definer, grant_roles)
  LOOP
    expected_count := expected_count + 1;
    exact_oid := to_regprocedure(format('%I.%I(%s)', contract.schema_name, contract.routine_name, contract.signature));
    IF exact_oid IS NULL OR NOT EXISTS (
      SELECT FROM pg_proc p WHERE p.oid = exact_oid AND p.proowner = owner_role AND p.prosecdef = contract.definer
        AND p.proconfig = ARRAY['search_path=""'] AND NOT p.proretset
    ) OR EXISTS (
      SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) grant_row
      WHERE p.oid = exact_oid AND (
        grant_row.grantor <> owner_role OR
        (grant_row.grantee <> owner_role AND (
          grant_row.is_grantable OR NOT EXISTS (
            SELECT FROM pg_roles r WHERE r.oid = grant_row.grantee AND r.rolname = ANY(contract.grant_roles)
          )
        ))
      )
    ) THEN
      RAISE EXCEPTION 'Vault routine ownership, configuration, or direct ACL does not match';
    END IF;
    FOR permitted IN SELECT rolname FROM pg_roles WHERE rolname = ANY(subjects) LOOP
      IF has_function_privilege(permitted.rolname, exact_oid, 'EXECUTE')
        IS DISTINCT FROM (permitted.rolname = ANY(contract.grant_roles))
        OR has_function_privilege(permitted.rolname, exact_oid, 'EXECUTE WITH GRANT OPTION')
      THEN
        RAISE EXCEPTION 'Vault routine effective ACL does not match';
      END IF;
    END LOOP;
  END LOOP;

  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname IN ('coach_secrets', 'coach_vault_private')) <> expected_count
    OR EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname IN ('coach_secrets', 'coach_vault_private'))
    OR EXISTS (
      SELECT FROM pg_namespace n CROSS JOIN LATERAL aclexplode(COALESCE(n.nspacl, acldefault('n', n.nspowner))) grant_row
      WHERE n.nspname IN ('coach_secrets', 'coach_vault_private') AND (
        grant_row.grantor <> owner_role OR (grant_row.grantee <> owner_role AND (
          n.nspname <> 'coach_secrets' OR grant_row.is_grantable OR grant_row.privilege_type <> 'USAGE'
          OR NOT EXISTS (SELECT FROM pg_roles r WHERE r.oid = grant_row.grantee
            AND r.rolname IN ('coach_admin', 'coach_app', 'coach_ingress'))
        ))
      )
    ) OR EXISTS (
      SELECT FROM pg_shdepend d WHERE d.refclassid = 'pg_authid'::regclass AND d.refobjid = ingress
        AND d.deptype IN ('o', 'a', 'i', 'r') AND NOT (
          d.dbid = (SELECT oid FROM pg_database WHERE datname = current_database()) AND d.deptype = 'a'
          AND (
            (d.classid = 'pg_namespace'::regclass AND d.objid = to_regnamespace('coach_secrets'))
            OR (d.classid = 'pg_proc'::regclass AND EXISTS (
              SELECT FROM pg_proc p WHERE p.oid = d.objid AND p.pronamespace = to_regnamespace('coach_secrets')
            ))
          )
        )
    ) THEN
    RAISE EXCEPTION 'Vault reader namespace or ingress dependencies do not match';
  END IF;

  FOR permitted IN SELECT rolname FROM pg_roles WHERE rolname = ANY(subjects) LOOP
    IF has_schema_privilege(permitted.rolname, 'coach_vault_private', 'USAGE')
      OR has_schema_privilege(permitted.rolname, 'coach_vault_private', 'CREATE')
      OR has_schema_privilege(permitted.rolname, 'coach_secrets', 'CREATE')
      OR has_schema_privilege(permitted.rolname, 'coach_secrets', 'USAGE WITH GRANT OPTION')
      OR has_schema_privilege(permitted.rolname, 'coach_secrets', 'USAGE')
        IS DISTINCT FROM (permitted.rolname IN ('coach_admin', 'coach_app', 'coach_ingress'))
    THEN
      RAISE EXCEPTION 'Vault schema effective ACL does not match';
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public', 'private', 'storage', 'realtime', 'auth')
      AND has_schema_privilege(ingress, n.oid, 'USAGE')
      AND CASE
        WHEN c.relkind = 'S' THEN has_sequence_privilege(ingress, c.oid, 'USAGE, SELECT, UPDATE')
        WHEN c.relkind IN ('r', 'p', 'v', 'm', 'f') THEN
          has_table_privilege(ingress, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
          OR has_any_column_privilege(ingress, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
          OR CASE WHEN current_setting('server_version_num')::integer >= 170000
            THEN has_table_privilege(ingress, c.oid, 'MAINTAIN') ELSE false END
        ELSE false
      END
  ) OR EXISTS (
    SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('public', 'private', 'storage', 'realtime', 'auth') AND p.prosecdef
      AND p.prokind IN ('f', 'p') AND p.prorettype NOT IN ('trigger'::regtype, 'event_trigger'::regtype)
      AND has_schema_privilege(ingress, n.oid, 'USAGE')
      AND has_function_privilege(ingress, p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'Vault ingress has an unexpected effective application privilege';
  END IF;

  FOR permitted IN SELECT rolname FROM pg_roles WHERE rolname IN ('coach_app', 'coach_admin', 'coach_ingress') LOOP
    IF has_schema_privilege(permitted.rolname, 'vault', 'USAGE')
      OR has_table_privilege(permitted.rolname, 'vault.decrypted_secrets', 'SELECT')
      OR has_any_column_privilege(permitted.rolname, 'vault.decrypted_secrets', 'SELECT')
    THEN
      RAISE EXCEPTION 'Workload role unexpectedly has direct Vault access';
    END IF;
  END LOOP;
END;
$acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
