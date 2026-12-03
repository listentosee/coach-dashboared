-- Generated from deploy/db-roles/vault-readers.json by scripts/db-roles/render-vault.ts.
-- SQL body SHA-256: f6d33b9a9d751200d8b0ec3f0033f49c092ed68753d5590e5c6f70c87cc76762
BEGIN;

SET LOCAL search_path = pg_catalog;

DO $install$
DECLARE
  old_schemas oid[] := ARRAY[to_regnamespace('coach_secrets'), to_regnamespace('coach_vault_private')];
  old_routines text[] := ARRAY[
    'coach_secrets.read_abstract_email_key()',
    'coach_secrets.read_admin_creation_hash()',
    'coach_secrets.read_archive_execution_hash()',
    'coach_secrets.read_auth_admin_key()',
    'coach_secrets.read_cron_verifier()',
    'coach_secrets.read_cybernuggets_signing_key()',
    'coach_secrets.read_fillout_enrichment_key()',
    'coach_secrets.read_fillout_webhook_verifier()',
    'coach_secrets.read_game_platform_api_token()',
    'coach_secrets.read_game_platform_sso_key()',
    'coach_secrets.read_internal_automation_verifier()',
    'coach_secrets.read_internal_sync_verifier()',
    'coach_secrets.read_monday_api_token()',
    'coach_secrets.read_sendgrid_event_verifier()',
    'coach_secrets.read_sendgrid_mail_key()',
    'coach_secrets.read_team_image_generation_key()',
    'coach_secrets.read_turnstile_verifier()',
    'coach_secrets.read_zoho_client_id()',
    'coach_secrets.read_zoho_client_secret()',
    'coach_secrets.read_zoho_refresh_token()',
    'coach_secrets.read_zoho_webhook_verifier()',
    'coach_vault_private.read_abstract_email_key()',
    'coach_vault_private.read_admin_creation_hash()',
    'coach_vault_private.read_archive_execution_hash()',
    'coach_vault_private.read_auth_admin_key()',
    'coach_vault_private.read_cron_verifier()',
    'coach_vault_private.read_cybernuggets_signing_key()',
    'coach_vault_private.read_fillout_enrichment_key()',
    'coach_vault_private.read_fillout_webhook_verifier()',
    'coach_vault_private.read_game_platform_api_token()',
    'coach_vault_private.read_game_platform_sso_key()',
    'coach_vault_private.read_internal_automation_verifier()',
    'coach_vault_private.read_internal_sync_verifier()',
    'coach_vault_private.read_monday_api_token()',
    'coach_vault_private.read_sendgrid_event_verifier()',
    'coach_vault_private.read_sendgrid_mail_key()',
    'coach_vault_private.read_team_image_generation_key()',
    'coach_vault_private.read_turnstile_verifier()',
    'coach_vault_private.read_zoho_client_id()',
    'coach_vault_private.read_zoho_client_secret()',
    'coach_vault_private.read_zoho_refresh_token()',
    'coach_vault_private.read_zoho_webhook_verifier()',
    'coach_vault_private.assert_reader_identity(text[])'
  ];
  expected_pairs jsonb := '[["coach_admin","ARCHIVE_EXECUTION_KEY_HASH"],["coach_admin","GOOGLE_API_KEY"],["coach_admin","SENDGRID_API_KEY"],["coach_app","ABSTRACT_EMAIL_API_KEY"],["coach_app","CYBERNUGGETS_PARTNER_SECRET"],["coach_app","FILLOUT_API_KEY"],["coach_app","GAME_PLATFORM_API_TOKEN"],["coach_app","GAME_PLATFORM_SSO_KEY"],["coach_app","GOOGLE_API_KEY"],["coach_app","INTERNAL_AUTOMATION_SECRET"],["coach_app","MONDAY_API_TOKEN"],["coach_app","SENDGRID_API_KEY"],["coach_app","ZOHO_CLIENT_ID"],["coach_app","ZOHO_CLIENT_SECRET"],["coach_app","ZOHO_REFRESH_TOKEN"],["coach_auth","DB_SUPABASE_AUTH_ADMIN_KEY"],["coach_ingress","ADMIN_CREATION_KEY_HASH"],["coach_ingress","CRON_SECRET"],["coach_ingress","FILLOUT_WEBHOOK_SECRET"],["coach_ingress","INTERNAL_AUTOMATION_SECRET"],["coach_ingress","INTERNAL_SYNC_SECRET"],["coach_ingress","SENDGRID_EVENT_WEBHOOK_TOKEN"],["coach_ingress","TURNSTILE_SECRET_KEY"],["coach_ingress","ZOHO_WEBHOOK_SECRET"]]'::jsonb;
  workload_roles text[] := ARRAY['coach_admin', 'coach_app', 'coach_ingress', 'coach_auth'];
  vault_schema oid := 'vault'::regnamespace;
  auth_workload oid := 'coach_auth'::regrole;
  allowed_reader oid;
  allowlist oid;
BEGIN
  IF current_user IS DISTINCT FROM 'postgres' THEN
    RAISE EXCEPTION 'The Vault reader migration requires the postgres executor';
  END IF;

  -- On a second application, verify the installed state without recreating it.
  IF old_schemas[1] IS NOT NULL OR old_schemas[2] IS NOT NULL THEN
    IF (SELECT count(*) FROM pg_namespace WHERE oid = ANY(old_schemas)
        AND nspowner = 'postgres'::regrole
        AND obj_description(oid, 'pg_namespace') = 'coach-dashboard managed Vault readers; manifest v1') <> 2
      OR EXISTS (
        SELECT FROM unnest(old_routines) AS r(signature)
        LEFT JOIN pg_proc p ON p.oid = to_regprocedure(r.signature)
        WHERE p.oid IS NULL OR p.proowner <> 'postgres'::regrole OR p.prokind <> 'f'
      ) OR EXISTS (
        SELECT FROM pg_depend d
        WHERE d.refclassid = 'pg_namespace'::regclass AND d.refobjid = ANY(old_schemas)
          AND (d.classid <> 'pg_proc'::regclass OR NOT EXISTS (
            SELECT FROM unnest(old_routines) AS r(signature) WHERE d.objid = to_regprocedure(r.signature)
          ))
      )
    THEN
      RAISE EXCEPTION 'Unexpected object or missing reviewed routine in the legacy Vault schemas';
    END IF;

CREATE TABLE public.coach_secret_allowlist (
  db_role text NOT NULL,
  secret_name text NOT NULL,
  PRIMARY KEY (db_role, secret_name)
);
COMMENT ON TABLE public.coach_secret_allowlist IS
  'Vault secret names each coach role may read through get_coach_secret. Read only by that SECURITY DEFINER function; no API role has access.';
ALTER TABLE public.coach_secret_allowlist ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.coach_secret_allowlist FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO public.coach_secret_allowlist (db_role, secret_name)
SELECT pair->>0, pair->>1 FROM pg_catalog.jsonb_array_elements(expected_pairs) AS pair;

CREATE FUNCTION public.get_coach_secret(p_name text)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  allowed CONSTANT text[] := ARRAY['coach_admin', 'coach_app', 'coach_ingress', 'coach_auth'];
  v_claim_role text;
  v_secret text;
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
      ('coach_ingress', 'https://kms.vercel.com/c053a77e-5841-462f-bf1d-35c63d440b3e', 'bd6b2755-98b8-42e3-aba8-ada6f16ac234'),
      ('coach_auth', 'https://kms.vercel.com/bac3f85a-3bc9-4ade-8677-11dc0027b950', 'c30e9d00-14c6-4abc-bea4-f88360fa96e0')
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

  v_claim_role := claims ->> 'role';
  IF NOT EXISTS (
    SELECT 1 FROM public.coach_secret_allowlist AS a
    WHERE a.db_role = v_claim_role AND a.secret_name = p_name
  ) THEN
    RAISE EXCEPTION 'get_coach_secret: % may not read this secret', v_claim_role
      USING ERRCODE = '42501';
  END IF;

  SELECT s.decrypted_secret INTO v_secret
  FROM vault.decrypted_secrets AS s
  WHERE s.name = p_name
  LIMIT 1;

  RETURN v_secret;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.get_coach_secret(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_coach_secret(text) TO coach_admin, coach_app, coach_ingress, coach_auth;
COMMENT ON FUNCTION public.get_coach_secret(text) IS
  'Returns a Vault secret to a verified coach role only when (claim role = SET ROLE, name) is in coach_secret_allowlist; 42501 otherwise.';

DROP FUNCTION coach_secrets.read_abstract_email_key() RESTRICT;
DROP FUNCTION coach_secrets.read_admin_creation_hash() RESTRICT;
DROP FUNCTION coach_secrets.read_archive_execution_hash() RESTRICT;
DROP FUNCTION coach_secrets.read_auth_admin_key() RESTRICT;
DROP FUNCTION coach_secrets.read_cron_verifier() RESTRICT;
DROP FUNCTION coach_secrets.read_cybernuggets_signing_key() RESTRICT;
DROP FUNCTION coach_secrets.read_fillout_enrichment_key() RESTRICT;
DROP FUNCTION coach_secrets.read_fillout_webhook_verifier() RESTRICT;
DROP FUNCTION coach_secrets.read_game_platform_api_token() RESTRICT;
DROP FUNCTION coach_secrets.read_game_platform_sso_key() RESTRICT;
DROP FUNCTION coach_secrets.read_internal_automation_verifier() RESTRICT;
DROP FUNCTION coach_secrets.read_internal_sync_verifier() RESTRICT;
DROP FUNCTION coach_secrets.read_monday_api_token() RESTRICT;
DROP FUNCTION coach_secrets.read_sendgrid_event_verifier() RESTRICT;
DROP FUNCTION coach_secrets.read_sendgrid_mail_key() RESTRICT;
DROP FUNCTION coach_secrets.read_team_image_generation_key() RESTRICT;
DROP FUNCTION coach_secrets.read_turnstile_verifier() RESTRICT;
DROP FUNCTION coach_secrets.read_zoho_client_id() RESTRICT;
DROP FUNCTION coach_secrets.read_zoho_client_secret() RESTRICT;
DROP FUNCTION coach_secrets.read_zoho_refresh_token() RESTRICT;
DROP FUNCTION coach_secrets.read_zoho_webhook_verifier() RESTRICT;
DROP FUNCTION coach_vault_private.read_abstract_email_key() RESTRICT;
DROP FUNCTION coach_vault_private.read_admin_creation_hash() RESTRICT;
DROP FUNCTION coach_vault_private.read_archive_execution_hash() RESTRICT;
DROP FUNCTION coach_vault_private.read_auth_admin_key() RESTRICT;
DROP FUNCTION coach_vault_private.read_cron_verifier() RESTRICT;
DROP FUNCTION coach_vault_private.read_cybernuggets_signing_key() RESTRICT;
DROP FUNCTION coach_vault_private.read_fillout_enrichment_key() RESTRICT;
DROP FUNCTION coach_vault_private.read_fillout_webhook_verifier() RESTRICT;
DROP FUNCTION coach_vault_private.read_game_platform_api_token() RESTRICT;
DROP FUNCTION coach_vault_private.read_game_platform_sso_key() RESTRICT;
DROP FUNCTION coach_vault_private.read_internal_automation_verifier() RESTRICT;
DROP FUNCTION coach_vault_private.read_internal_sync_verifier() RESTRICT;
DROP FUNCTION coach_vault_private.read_monday_api_token() RESTRICT;
DROP FUNCTION coach_vault_private.read_sendgrid_event_verifier() RESTRICT;
DROP FUNCTION coach_vault_private.read_sendgrid_mail_key() RESTRICT;
DROP FUNCTION coach_vault_private.read_team_image_generation_key() RESTRICT;
DROP FUNCTION coach_vault_private.read_turnstile_verifier() RESTRICT;
DROP FUNCTION coach_vault_private.read_zoho_client_id() RESTRICT;
DROP FUNCTION coach_vault_private.read_zoho_client_secret() RESTRICT;
DROP FUNCTION coach_vault_private.read_zoho_refresh_token() RESTRICT;
DROP FUNCTION coach_vault_private.read_zoho_webhook_verifier() RESTRICT;
DROP FUNCTION coach_vault_private.assert_reader_identity(text[]) RESTRICT;
DROP SCHEMA coach_secrets RESTRICT;
DROP SCHEMA coach_vault_private RESTRICT;
  END IF;

  allowlist := 'public.coach_secret_allowlist'::regclass;
  allowed_reader := 'public.get_coach_secret(text)'::regprocedure;

  IF to_regnamespace('coach_secrets') IS NOT NULL OR to_regnamespace('coach_vault_private') IS NOT NULL THEN
    RAISE EXCEPTION 'Legacy Vault schemas remain';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_class WHERE oid = allowlist AND relkind = 'r' AND relrowsecurity
      AND relowner = 'postgres'::regrole
  ) OR (SELECT count(*) FROM public.coach_secret_allowlist) <> 24
    OR EXISTS (
      (SELECT db_role, secret_name FROM public.coach_secret_allowlist
       EXCEPT SELECT pair->>0, pair->>1 FROM jsonb_array_elements(expected_pairs) AS pair)
      UNION ALL
      (SELECT pair->>0, pair->>1 FROM jsonb_array_elements(expected_pairs) AS pair
       EXCEPT SELECT db_role, secret_name FROM public.coach_secret_allowlist)
    ) OR EXISTS (
      SELECT FROM unnest(ARRAY['anon', 'authenticated', 'service_role', 'authenticator'] || workload_roles) AS r(role)
      WHERE has_table_privilege(role, allowlist, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
        OR has_any_column_privilege(role, allowlist, 'SELECT, INSERT, UPDATE, REFERENCES')
        OR CASE WHEN current_setting('server_version_num')::integer >= 170000
          THEN has_table_privilege(role, allowlist, 'MAINTAIN') ELSE false END
    ) THEN
    RAISE EXCEPTION 'Vault allowlist does not match the reviewed rows, owner, RLS or grants';
  END IF;

  IF NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid = allowed_reader AND p.proowner = 'postgres'::regrole
      AND p.prosecdef AND p.provolatile = 's' AND p.proconfig = ARRAY['search_path=""']
      AND encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex') = 'fe99c152e427d6b50c938c6b3841928aa65a55b9d14e18abe8597305fdf014ec'
  ) OR EXISTS (
    SELECT FROM pg_proc p
    CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid = allowed_reader AND acl.privilege_type = 'EXECUTE'
      AND (acl.grantor <> p.proowner OR (acl.grantee <> p.proowner
        AND (acl.grantee = 0 OR acl.grantee::regrole::text <> ALL(workload_roles) OR acl.is_grantable)))
  ) OR EXISTS (
    SELECT FROM unnest(workload_roles) AS r(role)
    WHERE NOT has_function_privilege(role, allowed_reader, 'EXECUTE')
  ) OR EXISTS (
    SELECT FROM unnest(ARRAY['anon', 'authenticated', 'service_role', 'authenticator']) AS r(role)
    WHERE has_function_privilege(role, allowed_reader, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'Vault reader definition or EXECUTE privileges do not match';
  END IF;

  IF EXISTS (
    SELECT FROM unnest(workload_roles) AS r(role)
    WHERE has_schema_privilege(role, vault_schema, 'USAGE, CREATE')
      OR EXISTS (
        SELECT FROM pg_class c WHERE c.relnamespace = vault_schema
          AND CASE
            WHEN c.relkind = 'S' THEN has_sequence_privilege(role, c.oid, 'USAGE, SELECT, UPDATE')
            WHEN c.relkind IN ('r', 'p', 'v', 'm', 'f') THEN
              has_table_privilege(role, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
              OR has_any_column_privilege(role, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
              OR CASE WHEN current_setting('server_version_num')::integer >= 170000
                THEN has_table_privilege(role, c.oid, 'MAINTAIN') ELSE false END
            ELSE false END
      ) OR EXISTS (
        SELECT FROM pg_proc p WHERE p.pronamespace = vault_schema AND has_function_privilege(role, p.oid, 'EXECUTE')
      )
  ) THEN
    RAISE EXCEPTION 'A workload has direct Vault privileges';
  END IF;

  IF EXISTS (
    SELECT FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.oid <> allowed_reader
      AND has_function_privilege(auth_workload, p.oid, 'EXECUTE')
  ) OR EXISTS (
    SELECT FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace
      AND CASE
        WHEN c.relkind = 'S' THEN has_sequence_privilege(auth_workload, c.oid, 'USAGE, SELECT, UPDATE')
        WHEN c.relkind IN ('r', 'p', 'v', 'm', 'f') THEN
          has_table_privilege(auth_workload, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
          OR has_any_column_privilege(auth_workload, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
          OR CASE WHEN current_setting('server_version_num')::integer >= 170000
            THEN has_table_privilege(auth_workload, c.oid, 'MAINTAIN') ELSE false END
        ELSE false END
  ) THEN
    RAISE EXCEPTION 'The Auth Admin workload has an unexpected public object privilege';
  END IF;
END;
$install$;

NOTIFY pgrst, 'reload schema';
COMMIT;
