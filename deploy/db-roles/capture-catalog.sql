-- psql -X -qAt -v ON_ERROR_STOP=1 -f deploy/db-roles/capture-catalog.sql
-- The JSON uses privilege bits documented in scripts/db-roles/drift.ts.
-- No business, Storage bucket/object, Vault, or role password rows are selected.
-- Of role setting values, only pgrst.db_schemas is read. Workload settings are checked for presence.
-- The public Vault allowlist contains only role and secret names.
\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL timezone = 'UTC';

SELECT to_regclass('public.coach_secret_allowlist') IS NOT NULL AS capture_vault_pairs \gset
\if :capture_vault_pairs
SELECT coalesce(jsonb_agg(jsonb_build_array(db_role, secret_name) ORDER BY db_role, secret_name), '[]'::jsonb)
  AS vault_allowlist FROM public.coach_secret_allowlist \gset
\else
\set vault_allowlist null
\endif

WITH RECURSIVE
version AS (SELECT current_setting('server_version_num')::integer / 10000 AS major),
role_names AS MATERIALIZED (SELECT oid, rolname::text AS name FROM pg_roles),
observed_roles AS (
  SELECT oid, name FROM role_names WHERE name IN (
    'anon', 'authenticated', 'authenticator', 'service_role', 'postgres', 'supabase_admin',
    'coach_app', 'coach_admin', 'coach_ingress', 'coach_student'
  ) OR (name = 'coach_auth' AND :'capture_vault_pairs'::boolean)
),
namespaces AS (
  SELECT oid, nspname::text AS name, nspowner AS owner, nspacl AS acl
  FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'
),
relations AS (
  SELECT c.*, n.name AS schema_name
  FROM pg_class c JOIN namespaces n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
),
routines AS (
  SELECT p.*, n.name AS schema_name, pg_get_function_identity_arguments(p.oid) AS identity_arguments
  FROM pg_proc p JOIN namespaces n ON n.oid = p.pronamespace
),
routine_text AS MATERIALIZED (
  -- Accept both textual and SQL-standard parsed bodies. No body leaves PostgreSQL.
  SELECT p.oid, p.schema_name, p.proname, p.identity_arguments, lang.lanname,
    coalesce(pg_get_function_sqlbody(p.oid), p.prosrc, '') AS source
  FROM routines p JOIN pg_language lang ON lang.oid = p.prolang
),
routine_signals AS (
  SELECT routine_text.*,
    source ~* '(^|[^a-z0-9_])"?net"?[[:space:]]*[.]'
      OR source ~* '\m(http_request_queue|_http_response|http_(post|get|delete|put|patch))\M'
      OR EXISTS (SELECT FROM pg_depend d JOIN relations rel ON rel.oid = d.refobjid
        WHERE d.classid = 'pg_proc'::regclass AND d.objid = routine_text.oid
          AND d.refclassid = 'pg_class'::regclass AND rel.schema_name = 'net') AS direct_net,
    (lanname IN ('sql', 'plpgsql') AND source ~* '\m(EXECUTE|dblink_exec)\M')
      OR lanname NOT IN ('sql', 'plpgsql', 'c', 'internal')
      OR (schema_name = 'public' AND lanname IN ('c', 'internal')) AS dynamic_sql
  FROM routine_text
),
resolved_calls(caller, callee) AS (
  -- Parsed SQL dependencies give exact targets. Textual SQL and PL/pgSQL
  -- calls also receive a conservative schema/name match across overloads.
  SELECT caller.oid, callee.oid
  FROM pg_depend d JOIN routine_text caller ON caller.oid = d.objid
  JOIN routine_text callee ON callee.oid = d.refobjid
  WHERE d.classid = 'pg_proc'::regclass AND d.refclassid = 'pg_proc'::regclass
  UNION
  SELECT caller.oid, callee.oid
  FROM routine_text caller
  CROSS JOIN LATERAL regexp_matches(replace(lower(caller.source), '"', ''),
    '\m(?:([a-z_][a-z0-9_]*)[[:space:]]*\.[[:space:]]*)?([a-z_][a-z0-9_]*)[[:space:]]*\(', 'g') AS token(parts)
  JOIN routine_text callee ON lower(callee.proname) = token.parts[2]
    AND (token.parts[1] IS NULL OR lower(callee.schema_name) = token.parts[1])
  WHERE caller.lanname IN ('sql', 'plpgsql') AND caller.oid <> callee.oid
  UNION
  SELECT caller.oid, trigger.tgfoid
  FROM routine_text caller
  CROSS JOIN LATERAL regexp_matches(replace(lower(caller.source), '"', ''),
    '\m(?:insert[[:space:]]+into|update|delete[[:space:]]+from|merge[[:space:]]+into|truncate(?:[[:space:]]+table)?)[[:space:]]+(?:([a-z_][a-z0-9_]*)[[:space:]]*\.[[:space:]]*)?([a-z_][a-z0-9_]*)',
    'g') AS target(parts)
  JOIN relations relation ON lower(relation.relname) = target.parts[2]
    AND (target.parts[1] IS NULL OR lower(relation.schema_name) = target.parts[1])
  JOIN pg_trigger trigger ON trigger.tgrelid = relation.oid
  WHERE NOT trigger.tgisinternal AND trigger.tgenabled <> 'D'
),
may_reach_net(oid) AS (
  SELECT oid FROM routine_signals WHERE direct_net OR dynamic_sql OR schema_name = 'net'
  UNION
  SELECT caller FROM resolved_calls JOIN may_reach_net ON callee = may_reach_net.oid
),
postgrest_settings AS (
  SELECT CASE WHEN s.setdatabase = 0 THEN 'all' ELSE 'current' END AS database_scope,
    CASE WHEN s.setrole = 0 THEN 'all' ELSE 'authenticator' END AS role_scope,
    regexp_split_to_array(btrim(substr(opt.config, length('pgrst.db_schemas=') + 1)), '[[:space:]]*,[[:space:]]*') AS schemas
  FROM pg_db_role_setting s CROSS JOIN LATERAL unnest(s.setconfig) opt(config)
  WHERE s.setrole IN (0, (SELECT oid FROM role_names WHERE name = 'authenticator'))
    AND s.setdatabase IN (0, (SELECT oid FROM pg_database WHERE datname = current_database()))
    AND split_part(opt.config, '=', 1) = 'pgrst.db_schemas'
),
privileges(name, bit) AS (VALUES
  ('SELECT', 1), ('INSERT', 2), ('UPDATE', 4), ('DELETE', 8), ('TRUNCATE', 16),
  ('REFERENCES', 32), ('TRIGGER', 64), ('MAINTAIN', 128), ('USAGE', 256),
  ('EXECUTE', 512), ('CREATE', 1024), ('CONNECT', 2048), ('TEMPORARY', 4096)
),
supported(kind, names) AS (VALUES
  ('database', ARRAY['CREATE','CONNECT','TEMPORARY']),
  ('schema', ARRAY['CREATE','USAGE']),
  ('type', ARRAY['USAGE']),
  ('relation', ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']),
  ('sequence', ARRAY['SELECT','UPDATE','USAGE']),
  ('column', ARRAY['SELECT','INSERT','UPDATE','REFERENCES']),
  ('routine', ARRAY['EXECUTE'])
),
objects(kind, schema_name, name, detail, owner, object_oid, column_number, attributes, acl) AS MATERIALIZED (
  SELECT 'database', NULL::text, '@current', NULL::text, d.datdba, d.oid, NULL::smallint,
    jsonb_build_array(d.datallowconn), coalesce(d.datacl, acldefault('d', d.datdba))
  FROM pg_database d WHERE d.datname = current_database()
  UNION ALL
  SELECT 'schema', NULL, n.name, NULL, n.owner, n.oid, NULL, '[]'::jsonb,
    coalesce(n.acl, acldefault('n', n.owner)) FROM namespaces n
  UNION ALL
  SELECT 'type', n.name, t.typname::text, NULL, t.typowner, t.oid, NULL,
    jsonb_build_array(t.typtype), coalesce(t.typacl, acldefault('T', t.typowner))
  FROM pg_type t JOIN namespaces n ON n.oid = t.typnamespace
  UNION ALL
  SELECT CASE WHEN c.relkind = 'S' THEN 'sequence' ELSE 'relation' END, c.schema_name, c.relname::text, NULL,
    c.relowner, c.oid, NULL,
    jsonb_build_array(c.relkind, c.relrowsecurity, c.relforcerowsecurity,
      coalesce(c.reloptions @> ARRAY['security_invoker=true'], false),
      coalesce(c.reloptions @> ARRAY['security_barrier=true'], false)),
    coalesce(c.relacl, acldefault(CASE WHEN c.relkind = 'S' THEN 's'::"char" ELSE 'r'::"char" END, c.relowner))
  FROM relations c
  UNION ALL
  SELECT 'column', c.schema_name, c.relname::text, a.attname::text, c.relowner, c.oid, a.attnum,
    jsonb_build_array(a.attnum, format_type(a.atttypid, a.atttypmod), a.attnotnull),
    coalesce(a.attacl, ARRAY[]::aclitem[])
  FROM relations c JOIN pg_attribute a ON a.attrelid = c.oid
  WHERE c.relkind <> 'S' AND a.attnum > 0 AND NOT a.attisdropped
  UNION ALL
  SELECT 'routine', p.schema_name, p.proname::text, p.identity_arguments, p.proowner, p.oid, NULL,
    jsonb_build_array(p.prokind, p.prosecdef, format_type(p.prorettype, NULL), p.proretset, lang.lanname,
      p.provolatile, p.proleakproof),
    coalesce(p.proacl, acldefault('f', p.proowner))
  FROM routines p JOIN pg_language lang ON lang.oid = p.prolang
),
effective_grants AS (
  SELECT o.kind, o.object_oid, o.column_number, r.name,
    sum(p.bit) FILTER (WHERE check_privilege.allowed AND NOT op.with_grant) AS allowed,
    sum(p.bit) FILTER (WHERE check_privilege.allowed AND op.with_grant) AS grantable
  FROM objects o JOIN supported s ON s.kind = o.kind
  CROSS JOIN observed_roles r CROSS JOIN version v
  JOIN privileges p ON p.name = ANY(s.names) AND (p.name <> 'MAINTAIN' OR v.major >= 17)
  CROSS JOIN LATERAL (VALUES (false, p.name), (true, p.name || ' WITH GRANT OPTION')) op(with_grant, name)
  CROSS JOIN LATERAL (
    SELECT CASE o.kind
      WHEN 'database' THEN has_database_privilege(r.oid, o.object_oid, op.name)
      WHEN 'schema' THEN has_schema_privilege(r.oid, o.object_oid, op.name)
      WHEN 'type' THEN has_type_privilege(r.oid, o.object_oid, op.name)
      WHEN 'relation' THEN has_table_privilege(r.oid, o.object_oid, op.name)
      WHEN 'sequence' THEN has_sequence_privilege(r.oid, o.object_oid, op.name)
      WHEN 'column' THEN has_column_privilege(r.oid, o.object_oid, o.column_number, op.name)
      WHEN 'routine' THEN has_function_privilege(r.oid, o.object_oid, op.name)
    END AS allowed
  ) check_privilege
  GROUP BY o.kind, o.object_oid, o.column_number, r.name
),
effective_by_object AS (
  SELECT kind, object_oid, column_number, jsonb_agg(
    jsonb_build_array(name, coalesce(allowed, 0), coalesce(grantable, 0)) ORDER BY name COLLATE "C"
  ) AS grants
  FROM effective_grants WHERE allowed IS NOT NULL OR grantable IS NOT NULL
  GROUP BY kind, object_oid, column_number
),
normalized_objects AS (
  SELECT o.*, owner.name AS owner_name, coalesce(effective.grants, '[]'::jsonb) AS effective,
    coalesce(acl.grants, '[]'::jsonb) AS direct
  FROM objects o JOIN role_names owner ON owner.oid = o.owner
  LEFT JOIN effective_by_object effective ON effective.kind = o.kind AND effective.object_oid = o.object_oid
    AND effective.column_number IS NOT DISTINCT FROM o.column_number
  CROSS JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_array(grantor, grantee, allowed, grantable)
      ORDER BY grantor COLLATE "C", grantee COLLATE "C") AS grants
    FROM (
      SELECT g.name AS grantor, r.name AS grantee, sum(p.bit) AS allowed,
        coalesce(sum(p.bit) FILTER (WHERE acl.is_grantable), 0) AS grantable
      FROM aclexplode(NULLIF(o.acl, '{}'::aclitem[])) acl
      JOIN privileges p ON p.name = acl.privilege_type
      JOIN role_names g ON g.oid = acl.grantor
      LEFT JOIN role_names r ON r.oid = acl.grantee
      GROUP BY g.name, r.name
    ) grouped
  ) acl
),
normalized_defaults AS (
  SELECT owner.name AS owner, n.nspname::text AS schema_name, d.defaclobjtype::text AS kind,
    coalesce(grants.grants, '[]'::jsonb) AS direct
  FROM pg_default_acl d JOIN role_names owner ON owner.oid = d.defaclrole
  LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
  CROSS JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_array(grantor, grantee, allowed, grantable)
      ORDER BY grantor COLLATE "C", grantee COLLATE "C") AS grants
    FROM (
      SELECT g.name AS grantor, r.name AS grantee, sum(p.bit) AS allowed,
        coalesce(sum(p.bit) FILTER (WHERE acl.is_grantable), 0) AS grantable
      FROM aclexplode(NULLIF(d.defaclacl, '{}'::aclitem[])) acl
      JOIN privileges p ON p.name = acl.privilege_type
      JOIN role_names g ON g.oid = acl.grantor
      LEFT JOIN role_names r ON r.oid = acl.grantee
      GROUP BY g.name, r.name
    ) grouped
  ) grants
),
scoped_dependency_rows AS MATERIALIZED (
  SELECT r.name, d.classid::regclass::text AS catalog, d.deptype,
    CASE WHEN d.dbid = 0 THEN 'shared' WHEN db.datname = current_database() THEN 'current' ELSE 'other' END AS scope,
    (
      d.deptype IN ('o', 'a') AND (
        (d.dbid = 0 AND d.classid = 'pg_database'::regclass
          AND d.objid = (SELECT oid FROM pg_database WHERE datname = current_database()))
        OR (db.datname = current_database() AND (
          CASE d.classid
            WHEN 'pg_namespace'::regclass THEN EXISTS (SELECT FROM namespaces WHERE oid = d.objid)
            WHEN 'pg_type'::regclass THEN EXISTS (SELECT FROM objects WHERE kind = 'type' AND object_oid = d.objid)
            WHEN 'pg_class'::regclass THEN EXISTS (
              SELECT FROM objects WHERE kind IN ('relation', 'sequence', 'column') AND object_oid = d.objid
                AND coalesce(column_number, 0) = d.objsubid)
            WHEN 'pg_proc'::regclass THEN EXISTS (SELECT FROM routines WHERE oid = d.objid)
            WHEN 'pg_default_acl'::regclass THEN EXISTS (SELECT FROM pg_default_acl WHERE oid = d.objid)
            ELSE false
          END
        ))
      )
      OR (d.deptype = 'r' AND db.datname = current_database() AND d.classid = 'pg_policy'::regclass
        AND EXISTS (SELECT FROM pg_policy p JOIN relations c ON c.oid = p.polrelid WHERE p.oid = d.objid))
    ) IS TRUE AS projected
  FROM pg_shdepend d JOIN observed_roles r ON r.oid = d.refobjid
  LEFT JOIN pg_database db ON db.oid = d.dbid
  WHERE r.name IN ('coach_app', 'coach_admin', 'coach_ingress') AND d.refclassid = 'pg_authid'::regclass
    AND d.classid <> 'pg_auth_members'::regclass
),
scoped_dependencies AS (
  SELECT name, catalog, deptype, scope, count(*) AS occurrences,
    count(*) FILTER (WHERE NOT projected) AS unprojected
  FROM scoped_dependency_rows GROUP BY 1, 2, 3, 4
),
scoped_role_settings AS (
  SELECT DISTINCT r.name,
    CASE WHEN s.setdatabase = 0 THEN 'shared' WHEN db.datname = current_database() THEN 'current' ELSE 'other' END AS scope
  FROM pg_db_role_setting s JOIN observed_roles r ON r.oid = s.setrole
  LEFT JOIN pg_database db ON db.oid = s.setdatabase
  WHERE r.name IN ('coach_app', 'coach_admin', 'coach_ingress')
)
SELECT jsonb_build_object(
  'format', 1,
  'postgresMajor', (SELECT major FROM version),
  -- PostgreSQL records automatically assigned creator administration as the bootstrap grantor.
  'bootstrapRole', (SELECT name FROM role_names WHERE oid = 10),
  'effectiveRoles', (SELECT jsonb_agg(name ORDER BY name COLLATE "C") FROM observed_roles),
  'roles', (SELECT jsonb_agg(jsonb_build_array(rolname, rolcanlogin, rolinherit, rolsuper, rolbypassrls,
    rolcreatedb, rolcreaterole, rolreplication, rolconnlimit, rolvaliduntil::text) ORDER BY rolname::text COLLATE "C")
    FROM pg_roles),
  'memberships', (SELECT coalesce(jsonb_agg(jsonb_build_array(p.name, m.name, g.name,
    a.admin_option, a.inherit_option, a.set_option)
    ORDER BY p.name COLLATE "C", m.name COLLATE "C", g.name COLLATE "C"), '[]'::jsonb)
    FROM pg_auth_members a JOIN role_names p ON p.oid = a.roleid
    JOIN role_names m ON m.oid = a.member JOIN role_names g ON g.oid = a.grantor),
  'defaults', (SELECT coalesce(jsonb_agg(jsonb_build_array(owner, schema_name, kind, direct)
    ORDER BY owner COLLATE "C", schema_name COLLATE "C", kind COLLATE "C"), '[]'::jsonb) FROM normalized_defaults),
  'objects', (SELECT jsonb_agg(jsonb_build_array(kind, schema_name, name, detail, owner_name, attributes, direct, effective)
    ORDER BY kind COLLATE "C", schema_name COLLATE "C", name COLLATE "C", detail COLLATE "C") FROM normalized_objects),
  'routineSources', (SELECT coalesce(jsonb_agg(jsonb_build_array(
    schema_name, proname, identity_arguments, encode(sha256(convert_to(source, 'UTF8')), 'hex'),
    direct_net, dynamic_sql, oid IN (SELECT oid FROM may_reach_net))
    ORDER BY schema_name COLLATE "C", proname::text COLLATE "C", identity_arguments COLLATE "C"), '[]'::jsonb)
    FROM routine_signals),
  'postgrestSettings', (SELECT coalesce(jsonb_agg(jsonb_build_array(database_scope, role_scope, schemas)
    ORDER BY database_scope COLLATE "C", role_scope COLLATE "C"), '[]'::jsonb) FROM postgrest_settings),
  'policies', (SELECT coalesce(jsonb_agg(jsonb_build_array(c.schema_name, c.relname, p.polname, p.polcmd,
    p.polpermissive, (SELECT jsonb_agg(r.name ORDER BY r.name COLLATE "C")
      FROM unnest(p.polroles) AS roles(oid) LEFT JOIN role_names r USING (oid)),
    encode(sha256(convert_to(pg_get_expr(p.polqual, p.polrelid), 'UTF8')), 'hex'),
    encode(sha256(convert_to(pg_get_expr(p.polwithcheck, p.polrelid), 'UTF8')), 'hex'))
    ORDER BY c.schema_name COLLATE "C", c.relname::text COLLATE "C", p.polname::text COLLATE "C"), '[]'::jsonb)
    FROM pg_policy p JOIN relations c ON c.oid = p.polrelid),
  'triggers', (SELECT coalesce(jsonb_agg(jsonb_build_array(c.schema_name, c.relname, t.tgname,
    n.nspname, p.proname, pg_get_function_identity_arguments(p.oid), t.tgenabled, t.tgtype, t.tgqual IS NOT NULL)
    ORDER BY c.schema_name COLLATE "C", c.relname::text COLLATE "C", t.tgname::text COLLATE "C"), '[]'::jsonb)
    FROM pg_trigger t JOIN relations c ON c.oid = t.tgrelid
    JOIN pg_proc p ON p.oid = t.tgfoid JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE NOT t.tgisinternal),
  'storageRelations', (SELECT coalesce(jsonb_agg(jsonb_build_array(c.schema_name, c.relname, k.conname,
    k.contype, encode(sha256(convert_to(pg_get_constraintdef(k.oid), 'UTF8')), 'hex'))
    ORDER BY c.schema_name COLLATE "C", c.relname::text COLLATE "C", k.conname::text COLLATE "C"), '[]'::jsonb)
    FROM pg_constraint k JOIN relations c ON c.oid = k.conrelid WHERE c.schema_name IN ('storage', 'realtime')),
  'scopedDependencies', (SELECT coalesce(jsonb_agg(jsonb_build_array(name, catalog, deptype, scope, occurrences)
    ORDER BY name COLLATE "C", catalog COLLATE "C", deptype, scope COLLATE "C"), '[]'::jsonb)
    FROM scoped_dependencies),
  -- Generated from the reader manifest. This field does not query Vault or assert enrollment.
  'vaultNameContract', jsonb_build_array('DB_SUPABASE_AUTH_ADMIN_KEY'),
  'dataApiGuard', jsonb_build_object(
    'settings', (SELECT coalesce(jsonb_agg(jsonb_build_array(
        CASE WHEN s.setdatabase = 0 THEN 'all' ELSE 'current' END,
        CASE WHEN s.setrole = 0 THEN 'all' ELSE 'authenticator' END, opt.setting)
        ORDER BY s.setdatabase, s.setrole, opt.setting), '[]'::jsonb)
      FROM pg_db_role_setting s CROSS JOIN LATERAL unnest(s.setconfig) AS opt(setting)
      WHERE s.setdatabase IN (0,(SELECT oid FROM pg_database WHERE datname = current_database()))
        AND s.setrole IN (0,'authenticator'::regrole) AND split_part(opt.setting, '=', 1) = 'pgrst.db_pre_request'),
    'functionSettings', (SELECT to_jsonb(proconfig) FROM pg_proc WHERE oid = to_regprocedure('public.data_api_guard()'))
  ),
  'vaultAllowlist', :'vault_allowlist'::jsonb,
  'vaultReaderSettings', (SELECT to_jsonb(proconfig) FROM pg_proc WHERE oid = to_regprocedure('public.get_coach_secret(text)')),
  'activeProof', jsonb_build_object(
    'routineArguments', (SELECT coalesce(jsonb_agg(jsonb_build_array(
      schema_name, proname, identity_arguments, to_jsonb(ARRAY(
        SELECT format_type(argument.type_oid, NULL)
        FROM unnest(proargtypes::oid[]) WITH ORDINALITY AS argument(type_oid, position)
        ORDER BY argument.position
      ))) ORDER BY schema_name COLLATE "C", proname::text COLLATE "C", identity_arguments COLLATE "C"), '[]'::jsonb)
      FROM routines),
    'unprojectedScopedDependencies', (SELECT coalesce(jsonb_agg(jsonb_build_array(name, catalog, deptype, scope, unprojected)
      ORDER BY name COLLATE "C", catalog COLLATE "C", deptype, scope COLLATE "C"), '[]'::jsonb)
      FROM scoped_dependencies WHERE unprojected > 0),
    'scopedRoleSettings', (SELECT coalesce(jsonb_agg(jsonb_build_array(name, scope)
      ORDER BY name COLLATE "C", scope COLLATE "C"), '[]'::jsonb) FROM scoped_role_settings)
  )
);
ROLLBACK;
