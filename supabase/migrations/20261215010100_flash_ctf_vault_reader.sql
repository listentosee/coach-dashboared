-- Generated from deploy/db-roles/vault-readers.json by scripts/db-roles/render-vault.ts.
BEGIN;

SET LOCAL search_path = pg_catalog;

INSERT INTO public.coach_secret_allowlist (db_role, secret_name)
VALUES ('coach_app', 'GAME_PLATFORM_CTF_API_TOKEN')
ON CONFLICT (db_role, secret_name) DO NOTHING;

COMMIT;
