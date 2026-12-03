-- Generated from deploy/db-roles/vault-readers.json by scripts/db-roles/render-vault.ts.
-- SQL body SHA-256: 627507161ee5880623eb647bc1e8ce23839c0d319a4dc579ba021bf280277e5d
BEGIN;

SET LOCAL search_path = pg_catalog;

-- Serialize the retirement with other allowlist writes while allowing reads.
LOCK TABLE public.coach_secret_allowlist IN SHARE ROW EXCLUSIVE MODE;

DO $retire_scheduler$
DECLARE
  removed integer;
  expected_pairs jsonb := '[["coach_admin","ARCHIVE_EXECUTION_KEY_HASH"],["coach_admin","GOOGLE_API_KEY"],["coach_admin","SENDGRID_API_KEY"],["coach_app","ABSTRACT_EMAIL_API_KEY"],["coach_app","CYBERNUGGETS_PARTNER_SECRET"],["coach_app","FILLOUT_API_KEY"],["coach_app","GAME_PLATFORM_API_TOKEN"],["coach_app","GAME_PLATFORM_SSO_KEY"],["coach_app","GOOGLE_API_KEY"],["coach_app","INTERNAL_AUTOMATION_SECRET"],["coach_app","MONDAY_API_TOKEN"],["coach_app","SENDGRID_API_KEY"],["coach_app","ZOHO_CLIENT_ID"],["coach_app","ZOHO_CLIENT_SECRET"],["coach_app","ZOHO_REFRESH_TOKEN"],["coach_auth","DB_SUPABASE_AUTH_ADMIN_KEY"],["coach_ingress","ADMIN_CREATION_KEY_HASH"],["coach_ingress","FILLOUT_WEBHOOK_SECRET"],["coach_ingress","INTERNAL_AUTOMATION_SECRET"],["coach_ingress","SENDGRID_EVENT_WEBHOOK_TOKEN"],["coach_ingress","TURNSTILE_SECRET_KEY"],["coach_ingress","ZOHO_WEBHOOK_SECRET"]]'::jsonb;
BEGIN
  DELETE FROM public.coach_secret_allowlist
  WHERE db_role = 'coach_ingress' AND secret_name IN ('CRON_SECRET', 'INTERNAL_SYNC_SECRET');
  GET DIAGNOSTICS removed = ROW_COUNT;

  IF removed NOT IN (0, 2)
    OR (SELECT count(*) FROM public.coach_secret_allowlist) <> 22
    OR (SELECT count(DISTINCT secret_name) FROM public.coach_secret_allowlist) <> 19
    OR EXISTS (
      (SELECT db_role, secret_name FROM public.coach_secret_allowlist
       EXCEPT SELECT pair->>0, pair->>1 FROM jsonb_array_elements(expected_pairs) AS pair)
      UNION ALL
      (SELECT pair->>0, pair->>1 FROM jsonb_array_elements(expected_pairs) AS pair
       EXCEPT SELECT db_role, secret_name FROM public.coach_secret_allowlist)
    )
  THEN
    RAISE EXCEPTION 'Vault allowlist differs from the 22 approved role/name pairs after scheduler retirement';
  END IF;
END;
$retire_scheduler$;

COMMIT;
