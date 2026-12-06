-- Generated from deploy/db-roles/vault-readers.json by scripts/db-roles/render-vault.ts.
BEGIN;

SET LOCAL search_path = pg_catalog;

INSERT INTO public.coach_secret_allowlist (db_role, secret_name)
VALUES ('coach_ingress', 'MONDAY_WEBHOOK_SECRET')
ON CONFLICT (db_role, secret_name) DO NOTHING;

COMMIT;
