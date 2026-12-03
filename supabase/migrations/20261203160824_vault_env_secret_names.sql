-- Generated from deploy/db-roles/vault-readers.json by scripts/db-roles/render-vault.ts.
-- SQL body SHA-256: 41b9dc36412da06b2601dbfba972f7b1889b7bad4b5b0fe21b3c3e1195a237ab
BEGIN;

SET LOCAL search_path = pg_catalog;

CREATE TEMP TABLE vault_rename_targets (
  rpc name PRIMARY KEY,
  old_name text NOT NULL,
  new_name text NOT NULL
) ON COMMIT DROP;

INSERT INTO pg_temp.vault_rename_targets (rpc, old_name, new_name) VALUES
  ('read_abstract_email_key', 'coach_dashboard_abstract_email_api_key', 'ABSTRACT_EMAIL_API_KEY'),
  ('read_admin_creation_hash', 'coach_dashboard_admin_creation_key_hash', 'ADMIN_CREATION_KEY_HASH'),
  ('read_archive_execution_hash', 'coach_dashboard_archive_execution_key_hash', 'ARCHIVE_EXECUTION_KEY_HASH'),
  ('read_auth_admin_key', 'coach_dashboard_auth_admin_key', 'DB_SUPABASE_AUTH_ADMIN_KEY'),
  ('read_cron_verifier', 'coach_dashboard_cron_secret', 'CRON_SECRET'),
  ('read_cybernuggets_signing_key', 'coach_dashboard_cybernuggets_partner_secret', 'CYBERNUGGETS_PARTNER_SECRET'),
  ('read_fillout_enrichment_key', 'coach_dashboard_fillout_api_key', 'FILLOUT_API_KEY'),
  ('read_fillout_webhook_verifier', 'coach_dashboard_fillout_webhook_secret', 'FILLOUT_WEBHOOK_SECRET'),
  ('read_game_platform_api_token', 'coach_dashboard_game_platform_api_token', 'GAME_PLATFORM_API_TOKEN'),
  ('read_game_platform_sso_key', 'coach_dashboard_game_platform_sso_key', 'GAME_PLATFORM_SSO_KEY'),
  ('read_internal_automation_verifier', 'coach_dashboard_internal_automation_secret', 'INTERNAL_AUTOMATION_SECRET'),
  ('read_internal_sync_verifier', 'coach_dashboard_internal_sync_secret', 'INTERNAL_SYNC_SECRET'),
  ('read_monday_api_token', 'coach_dashboard_monday_api_token', 'MONDAY_API_TOKEN'),
  ('read_sendgrid_event_verifier', 'coach_dashboard_sendgrid_event_webhook_token', 'SENDGRID_EVENT_WEBHOOK_TOKEN'),
  ('read_sendgrid_mail_key', 'coach_dashboard_sendgrid_api_key', 'SENDGRID_API_KEY'),
  ('read_team_image_generation_key', 'coach_dashboard_google_api_key', 'GOOGLE_API_KEY'),
  ('read_turnstile_verifier', 'coach_dashboard_turnstile_secret_key', 'TURNSTILE_SECRET_KEY'),
  ('read_zoho_client_id', 'coach_dashboard_zoho_client_id', 'ZOHO_CLIENT_ID'),
  ('read_zoho_client_secret', 'coach_dashboard_zoho_client_secret', 'ZOHO_CLIENT_SECRET'),
  ('read_zoho_refresh_token', 'coach_dashboard_zoho_refresh_token', 'ZOHO_REFRESH_TOKEN'),
  ('read_zoho_webhook_verifier', 'coach_dashboard_zoho_webhook_secret', 'ZOHO_WEBHOOK_SECRET');

CREATE TEMP TABLE vault_rename_before ON COMMIT DROP AS
SELECT p.oid, to_jsonb(p) - 'prosrc' AS metadata,
  CASE WHEN target.rpc IS NULL THEN p.prosrc ELSE replace(p.prosrc,
    format('WHERE name = %L;', target.old_name), format('WHERE name = %L;', target.new_name)) END AS expected_source
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
LEFT JOIN pg_temp.vault_rename_targets target ON n.nspname = 'coach_vault_private'
  AND p.proname = target.rpc AND p.pronargs = 0
WHERE n.nspname IN ('coach_secrets', 'coach_vault_private');

DO $preflight$
BEGIN
  IF current_user IS DISTINCT FROM 'postgres'
    OR (SELECT count(*) FROM pg_temp.vault_rename_before) <> 43
    OR to_regprocedure('coach_vault_private.assert_reader_identity(text[])') IS NULL
    OR EXISTS (
      SELECT FROM pg_temp.vault_rename_targets target
      WHERE to_regprocedure(format('%I.%I()', 'coach_secrets', target.rpc)) IS NULL
        OR NOT EXISTS (
          SELECT FROM pg_temp.vault_rename_before stored
          WHERE stored.oid = to_regprocedure(format('%I.%I()', 'coach_vault_private', target.rpc))
            AND strpos(stored.expected_source, format('WHERE name = %L;', target.new_name)) > 0
        )
    ) THEN
    RAISE EXCEPTION 'Vault reader rename prerequisites do not match';
  END IF;
END;
$preflight$;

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
    WHERE name = 'ABSTRACT_EMAIL_API_KEY';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;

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
    WHERE name = 'ADMIN_CREATION_KEY_HASH';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;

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
    WHERE name = 'ARCHIVE_EXECUTION_KEY_HASH';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;

CREATE OR REPLACE FUNCTION coach_vault_private.read_auth_admin_key()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $reader$
DECLARE
  value text;
BEGIN
  PERFORM coach_vault_private.assert_reader_identity(ARRAY['coach_auth']);
  BEGIN
    SELECT decrypted_secret INTO STRICT value
    FROM vault.decrypted_secrets
    WHERE name = 'DB_SUPABASE_AUTH_ADMIN_KEY';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;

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
    WHERE name = 'CRON_SECRET';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;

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
    WHERE name = 'CYBERNUGGETS_PARTNER_SECRET';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;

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
    WHERE name = 'FILLOUT_API_KEY';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;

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
    WHERE name = 'FILLOUT_WEBHOOK_SECRET';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;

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
    WHERE name = 'GAME_PLATFORM_API_TOKEN';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;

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
    WHERE name = 'GAME_PLATFORM_SSO_KEY';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;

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
    WHERE name = 'INTERNAL_AUTOMATION_SECRET';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;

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
    WHERE name = 'INTERNAL_SYNC_SECRET';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;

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
    WHERE name = 'MONDAY_API_TOKEN';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;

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
    WHERE name = 'SENDGRID_EVENT_WEBHOOK_TOKEN';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;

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
    WHERE name = 'SENDGRID_API_KEY';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;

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
    WHERE name = 'GOOGLE_API_KEY';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;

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
    WHERE name = 'TURNSTILE_SECRET_KEY';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;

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
    WHERE name = 'ZOHO_CLIENT_ID';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;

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
    WHERE name = 'ZOHO_CLIENT_SECRET';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;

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
    WHERE name = 'ZOHO_REFRESH_TOKEN';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;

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
    WHERE name = 'ZOHO_WEBHOOK_SECRET';
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END;
  IF value IS NULL OR pg_catalog.btrim(value) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Vault credential unavailable';
  END IF;
  RETURN value;
END;
$reader$;

DO $verify$
BEGIN
  IF EXISTS (
    WITH after AS (
      SELECT p.oid, to_jsonb(p) - 'prosrc' AS metadata, p.prosrc AS source
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname IN ('coach_secrets', 'coach_vault_private')
    )
    SELECT FROM pg_temp.vault_rename_before stored FULL JOIN after USING (oid)
    WHERE stored.oid IS NULL OR after.oid IS NULL OR stored.metadata IS DISTINCT FROM after.metadata
      OR stored.expected_source IS DISTINCT FROM after.source
  ) THEN
    RAISE EXCEPTION 'Vault reader source or ACL has changed outside the approved name replacement';
  END IF;

  IF EXISTS (
    SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('coach_secrets', 'coach_vault_private')
      AND CASE WHEN p.prokind IN ('f','p','w')
        THEN strpos(pg_get_functiondef(p.oid), 'coach_dashboard_') > 0 ELSE false END
  ) THEN
    RAISE EXCEPTION 'A Vault routine still refers to a retired name';
  END IF;
END;
$verify$;

COMMIT;
