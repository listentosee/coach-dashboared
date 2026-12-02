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
      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
      OR EXISTS (
        SELECT FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
        WHERE a.grantee IN (0, 'anon'::regrole)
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
