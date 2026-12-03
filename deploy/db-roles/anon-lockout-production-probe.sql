-- Run as the migration operator. This reads catalog metadata only.
-- A result of 1 confirms the public object lockout. A violation raises an error.
WITH violations AS (
  SELECT pg_catalog.format('relation %I', c.relname) AS identity
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
    AND (
      pg_catalog.has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
      OR EXISTS (
        SELECT FROM pg_catalog.aclexplode(c.relacl) a WHERE a.grantee IN (0, 'anon'::regrole)
      )
    )
  UNION ALL
  SELECT pg_catalog.format('column %I.%I', c.relname, a.attname)
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
    AND a.attnum > 0 AND NOT a.attisdropped
    AND (
      pg_catalog.has_column_privilege('anon', c.oid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES')
      OR EXISTS (
        SELECT FROM pg_catalog.aclexplode(a.attacl) acl WHERE acl.grantee IN (0, 'anon'::regrole)
      )
    )
  UNION ALL
  SELECT pg_catalog.format('sequence %I', c.relname)
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind = 'S'
    AND (
      pg_catalog.has_sequence_privilege('anon', c.oid, 'USAGE,SELECT,UPDATE')
      OR EXISTS (
        SELECT FROM pg_catalog.aclexplode(c.relacl) a WHERE a.grantee IN (0, 'anon'::regrole)
      )
    )
  UNION ALL
  SELECT pg_catalog.format('routine %I(%s)', p.proname, pg_catalog.pg_get_function_identity_arguments(p.oid))
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND (
      (pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
        AND NOT (
          p.oid IS NOT DISTINCT FROM pg_catalog.to_regprocedure('public.data_api_guard()')::oid
          AND p.prosecdef AND p.proowner = 'postgres'::regrole AND p.proconfig = ARRAY['search_path=""']
          AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p.prosrc, 'UTF8')), 'hex')
            = '09432610a2a1d83023c8829bed037aa5967e5f5968fcc533ebf821418af5d5d5'
          AND EXISTS (
            SELECT FROM pg_catalog.pg_db_role_setting s
            WHERE s.setrole = 'authenticator'::regrole AND s.setdatabase = 0
              AND 'pgrst.db_pre_request=public.data_api_guard' = ANY (s.setconfig)
          )
        ))
      OR EXISTS (
        SELECT FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
        WHERE a.grantee = 0 OR (
          a.grantee = 'anon'::regrole
          AND (p.oid IS DISTINCT FROM pg_catalog.to_regprocedure('public.data_api_guard()')::oid
               OR a.privilege_type <> 'EXECUTE' OR a.is_grantable OR a.grantor <> p.proowner)
        )
      )
    )
  UNION ALL
  SELECT pg_catalog.format('policy %I on %I', p.polname, c.relname)
  FROM pg_catalog.pg_policy p
  JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND p.polroles && ARRAY[0::oid, 'anon'::regrole::oid]
)
SELECT CASE WHEN count(*) = 0 THEN 1
  ELSE ('Public object lockout violations: ' || pg_catalog.string_agg(identity, ', ' ORDER BY identity))::integer
END AS public_object_lockout
FROM violations;
