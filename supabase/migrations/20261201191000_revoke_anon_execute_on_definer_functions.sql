BEGIN;

SET LOCAL search_path = '';

DO $$
DECLARE
  target record;
BEGIN
  FOR target IN
    SELECT
      pg_catalog.format(
        '%I.%I(%s)', n.nspname, p.proname, pg_catalog.pg_get_function_identity_arguments(p.oid)
      ) AS signature,
      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_can_execute,
      p.proname = 'is_admin_user' AND p.pronargs = 0 AS needed_by_anon_rls
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prokind = 'f'
      AND p.prosecdef
      AND p.prorettype NOT IN ('pg_catalog.trigger'::pg_catalog.regtype, 'pg_catalog.event_trigger'::pg_catalog.regtype)
  LOOP
    EXECUTE pg_catalog.format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', target.signature);
    EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION %s TO service_role', target.signature);

    IF target.authenticated_can_execute THEN
      EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION %s TO authenticated', target.signature);
    END IF;

    -- Anonymous reads can still evaluate RLS policies that call this helper.
    IF target.needed_by_anon_rls THEN
      EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION %s TO anon', target.signature);
    END IF;
  END LOOP;
END
$$;

COMMIT;
