BEGIN;

SET LOCAL search_path = pg_catalog;
LOCK TABLE public.coach_secret_allowlist IN SHARE ROW EXCLUSIVE MODE;

INSERT INTO public.coach_secret_allowlist (db_role, secret_name) VALUES
  ('coach_admin', 'GAME_PLATFORM_SAML_CERTIFICATE'),
  ('coach_admin', 'GAME_PLATFORM_SAML_PRIVATE_KEY'),
  ('coach_app', 'GAME_PLATFORM_SAML_CERTIFICATE'),
  ('coach_app', 'GAME_PLATFORM_SAML_PRIVATE_KEY'),
  ('coach_student', 'GAME_PLATFORM_SAML_CERTIFICATE'),
  ('coach_student', 'GAME_PLATFORM_SAML_PRIVATE_KEY')
ON CONFLICT (db_role, secret_name) DO NOTHING;

GRANT EXECUTE ON FUNCTION public.get_coach_secret(text) TO coach_student;

COMMIT;
