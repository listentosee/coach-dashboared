-- Read-only B6 rollback generator, based on LearningNuggets migration 481.
-- Run as postgres immediately before B6. Save stdout in order.
-- Apply the generated statements in one transaction. They restore explicit
-- service_role grants, reviewed defaults, policies and the trigger function,
-- then unregister the pre-request hook.
SELECT stmt FROM (
  SELECT 0 AS ord, '' AS k, '-- B6 rollback regrant, generated ' || pg_catalog.to_char(pg_catalog.now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC from database ' || pg_catalog.current_database() || '. Apply in ONE transaction as postgres.' AS stmt
  UNION ALL
  SELECT 0, '', 'SET LOCAL lock_timeout = ''5s'';'
  UNION ALL
  -- 1a. relations (tables, views, sequences, ...)
  SELECT 1, c.oid::regclass::text || x.grantor::text || x.is_grantable::text,
         pg_catalog.format('%sGRANT %s ON %s %s TO service_role%s;%s',
           CASE WHEN x.grantor = 'postgres'::regrole THEN '' ELSE 'SET LOCAL ROLE ' || pg_catalog.quote_ident(x.grantor::regrole::text) || '; ' END,
           pg_catalog.string_agg(x.privilege_type, ', ' ORDER BY x.privilege_type),
           CASE WHEN c.relkind = 'S' THEN 'SEQUENCE' ELSE 'TABLE' END, pg_catalog.format('%I.%I', n.nspname, c.relname),
           CASE WHEN x.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END,
           CASE WHEN x.grantor = 'postgres'::regrole THEN '' ELSE ' RESET ROLE; -- pre-B6 grantor: ' || x.grantor::regrole::text END)
  FROM pg_catalog.pg_class AS c JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace,
       LATERAL pg_catalog.aclexplode(c.relacl) AS x
  WHERE n.nspname IN ('public', 'student_archive', 'team_image_security') AND x.grantee = 'service_role'::regrole
  GROUP BY c.oid, n.nspname, c.relname, c.relkind, x.grantor, x.is_grantable
  UNION ALL
  -- 1b. columns
  SELECT 1, c.oid::regclass::text || a.attname || x.grantor::text || x.is_grantable::text,
         pg_catalog.format('%sGRANT %s (%I) ON TABLE %s TO service_role%s;%s',
           CASE WHEN x.grantor = 'postgres'::regrole THEN '' ELSE 'SET LOCAL ROLE ' || pg_catalog.quote_ident(x.grantor::regrole::text) || '; ' END,
           pg_catalog.string_agg(x.privilege_type, ', ' ORDER BY x.privilege_type), a.attname, pg_catalog.format('%I.%I', n.nspname, c.relname),
           CASE WHEN x.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END,
           CASE WHEN x.grantor = 'postgres'::regrole THEN ' -- pre-B6 grantor: postgres' ELSE ' RESET ROLE; -- pre-B6 grantor: ' || x.grantor::regrole::text END)
  FROM pg_catalog.pg_attribute AS a JOIN pg_catalog.pg_class AS c ON c.oid = a.attrelid
       JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace,
       LATERAL pg_catalog.aclexplode(a.attacl) AS x
  WHERE n.nspname IN ('public', 'student_archive', 'team_image_security') AND a.attnum > 0 AND x.grantee = 'service_role'::regrole
  GROUP BY c.oid, n.nspname, c.relname, a.attname, x.grantor, x.is_grantable
  UNION ALL
  -- 1c. routines (B6 keeps EXECUTE on public.data_api_guard())
  SELECT 1, p.oid::regprocedure::text || x.grantor::text || x.is_grantable::text,
         pg_catalog.format('%sGRANT %s ON ROUTINE %s TO service_role%s;%s',
           CASE WHEN x.grantor = 'postgres'::regrole THEN '' ELSE 'SET LOCAL ROLE ' || pg_catalog.quote_ident(x.grantor::regrole::text) || '; ' END,
           pg_catalog.string_agg(x.privilege_type, ', ' ORDER BY x.privilege_type),
           pg_catalog.format('%I.%I(%s)', n.nspname, p.proname, pg_catalog.pg_get_function_identity_arguments(p.oid)),
           CASE WHEN x.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END,
           CASE WHEN x.grantor = 'postgres'::regrole THEN '' ELSE ' RESET ROLE; -- pre-B6 grantor: ' || x.grantor::regrole::text END)
  FROM pg_catalog.pg_proc AS p JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace,
       LATERAL pg_catalog.aclexplode(p.proacl) AS x
  WHERE n.nspname IN ('public', 'student_archive', 'team_image_security') AND x.grantee = 'service_role'::regrole
    AND NOT (p.oid IS NOT DISTINCT FROM pg_catalog.to_regprocedure('public.data_api_guard()')::oid AND x.privilege_type = 'EXECUTE')
  GROUP BY p.oid, n.nspname, p.proname, x.grantor, x.is_grantable
  UNION ALL
  -- 1d. types
  SELECT 1, t.oid::regtype::text || x.grantor::text || x.is_grantable::text,
         pg_catalog.format('%sGRANT %s ON %s %s TO service_role%s;%s',
           CASE WHEN x.grantor = 'postgres'::regrole THEN '' ELSE 'SET LOCAL ROLE ' || pg_catalog.quote_ident(x.grantor::regrole::text) || '; ' END,
           pg_catalog.string_agg(x.privilege_type, ', ' ORDER BY x.privilege_type),
           CASE WHEN t.typtype = 'd' THEN 'DOMAIN' ELSE 'TYPE' END, pg_catalog.format('%I.%I', n.nspname, t.typname),
           CASE WHEN x.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END,
           CASE WHEN x.grantor = 'postgres'::regrole THEN '' ELSE ' RESET ROLE; -- pre-B6 grantor: ' || x.grantor::regrole::text END)
  FROM pg_catalog.pg_type AS t JOIN pg_catalog.pg_namespace AS n ON n.oid = t.typnamespace,
       LATERAL pg_catalog.aclexplode(t.typacl) AS x
  WHERE n.nspname IN ('public', 'student_archive', 'team_image_security') AND x.grantee = 'service_role'::regrole
  GROUP BY t.oid, n.nspname, t.typname, t.typtype, x.grantor, x.is_grantable
  UNION ALL
  -- 1e. schemas (B6 keeps USAGE on public)
  SELECT 1, n.nspname || x.grantor::text || x.is_grantable::text,
         pg_catalog.format('%sGRANT %s ON SCHEMA %I TO service_role%s;%s',
           CASE WHEN x.grantor = 'postgres'::regrole THEN '' ELSE 'SET LOCAL ROLE ' || pg_catalog.quote_ident(x.grantor::regrole::text) || '; ' END,
           pg_catalog.string_agg(x.privilege_type, ', ' ORDER BY x.privilege_type), n.nspname,
           CASE WHEN x.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END,
           CASE WHEN x.grantor = 'postgres'::regrole THEN '' ELSE ' RESET ROLE; -- pre-B6 grantor: ' || x.grantor::regrole::text END)
  FROM pg_catalog.pg_namespace AS n, LATERAL pg_catalog.aclexplode(n.nspacl) AS x
  WHERE n.nspname IN ('student_archive', 'team_image_security') AND x.grantee = 'service_role'::regrole
  GROUP BY n.oid, n.nspname, x.grantor, x.is_grantable
  UNION ALL
  -- 2. default privileges
  SELECT 2, pg_catalog.pg_get_userbyid(d.defaclrole) || COALESCE(n.nspname, '') || d.defaclobjtype::text || x.is_grantable::text,
         pg_catalog.format('ALTER DEFAULT PRIVILEGES FOR ROLE %I%s GRANT %s ON %s TO service_role%s;',
           pg_catalog.pg_get_userbyid(d.defaclrole),
           CASE WHEN d.defaclnamespace = 0 THEN '' ELSE ' IN SCHEMA ' || pg_catalog.quote_ident(n.nspname) END,
           pg_catalog.string_agg(x.privilege_type, ', ' ORDER BY x.privilege_type),
           CASE d.defaclobjtype WHEN 'r' THEN 'TABLES' WHEN 'S' THEN 'SEQUENCES' WHEN 'f' THEN 'FUNCTIONS'
                                WHEN 'T' THEN 'TYPES' WHEN 'n' THEN 'SCHEMAS' ELSE 'UNKNOWN_' || d.defaclobjtype::text END,
           CASE WHEN x.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
  FROM pg_catalog.pg_default_acl AS d LEFT JOIN pg_catalog.pg_namespace AS n ON n.oid = d.defaclnamespace,
       LATERAL pg_catalog.aclexplode(d.defaclacl) AS x
  WHERE d.defaclrole = 'postgres'::regrole
    AND (d.defaclnamespace = 0 OR n.nspname IN ('public', 'student_archive', 'team_image_security'))
    AND x.grantee = 'service_role'::regrole
  GROUP BY d.oid, d.defaclrole, d.defaclnamespace, n.nspname, d.defaclobjtype, x.is_grantable
  UNION ALL
  -- 3. {service_role}-only policies
  SELECT 3, c.oid::regclass::text || p.polname,
         pg_catalog.format('DO $p$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid = %L::regclass AND polname = %L) THEN CREATE POLICY %I ON %s AS %s FOR %s TO service_role%s%s; END IF; END $p$;',
           pg_catalog.format('%I.%I', n.nspname, c.relname), p.polname, p.polname, pg_catalog.format('%I.%I', n.nspname, c.relname),
           CASE WHEN p.polpermissive THEN 'PERMISSIVE' ELSE 'RESTRICTIVE' END,
           CASE p.polcmd WHEN '*' THEN 'ALL' WHEN 'r' THEN 'SELECT' WHEN 'a' THEN 'INSERT' WHEN 'w' THEN 'UPDATE' WHEN 'd' THEN 'DELETE' END,
           CASE WHEN p.polqual IS NULL THEN '' ELSE ' USING (' || pg_catalog.pg_get_expr(p.polqual, p.polrelid) || ')' END,
           CASE WHEN p.polwithcheck IS NULL THEN '' ELSE ' WITH CHECK (' || pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid) || ')' END)
  FROM pg_catalog.pg_policy AS p JOIN pg_catalog.pg_class AS c ON c.oid = p.polrelid
       JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
  WHERE n.nspname IN ('public', 'student_archive', 'team_image_security')
    AND p.polroles = ARRAY['service_role'::regrole::oid]
  UNION ALL
  -- 4. The competitor workflow trigger guard.
  SELECT 4, p.oid::regprocedure::text, pg_catalog.pg_get_functiondef(p.oid) || ';'
  FROM pg_catalog.pg_proc AS p
  WHERE p.oid = 'public.guard_competitor_server_owned_writes()'::regprocedure
  UNION ALL
  -- 5. Remove the pre-request registration and refresh PostgREST.
  SELECT 5, 'a', 'ALTER ROLE authenticator RESET pgrst.db_pre_request;'
  UNION ALL
  SELECT 5, 'b', 'NOTIFY pgrst, ''reload config'';'
  UNION ALL
  SELECT 5, 'c', 'NOTIFY pgrst, ''reload schema'';'
) AS s
ORDER BY ord, k, stmt;
