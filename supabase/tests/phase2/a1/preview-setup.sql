\ir _preview-preflight.sql
DO $preview_setup$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_proc WHERE pronamespace = 'public'::pg_catalog.regnamespace
    AND proname = 'phase2_a1_preview_no_rows')
  THEN RAISE EXCEPTION 'A1 preview no-row name already exists'; END IF;
END
$preview_setup$;

CREATE FUNCTION public.phase2_a1_preview_no_rows()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
RETURN '[]'::jsonb;
COMMENT ON FUNCTION public.phase2_a1_preview_no_rows() IS 'coach-dashboard A1 disposable preview no-row control v1';
REVOKE ALL ON FUNCTION public.phase2_a1_preview_no_rows() FROM PUBLIC, anon, authenticated, authenticator, service_role;
GRANT EXECUTE ON FUNCTION public.phase2_a1_preview_no_rows() TO anon;
\ir _preview-assertions.sql

SET LOCAL ROLE anon;
DO $no_rows$
BEGIN
  IF public.phase2_a1_preview_no_rows() IS DISTINCT FROM '[]'::jsonb
  THEN RAISE EXCEPTION 'A1 preview no-row control returned the wrong shape'; END IF;
END
$no_rows$;
RESET ROLE;

NOTIFY pgrst, 'reload schema';
COMMIT;
\echo A1 preview no-row control committed.
