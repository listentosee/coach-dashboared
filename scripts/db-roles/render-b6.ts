import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { historicalVaultManifest, historicalVaultReaderSource, historicalVaultWorkloadRoles } from './render-vault'

const repository = resolve(__dirname, '../..')
export const b6Version = '20261203210000'
const migration = 'supabase/migrations/' + b6Version + '_data_api_service_role_enforcement.sql'
export const b6Schemas = ['public', 'student_archive', 'team_image_security'] as const
export const dataApiGuardRoles = ['authenticator', 'anon', 'authenticated', 'service_role', ...historicalVaultWorkloadRoles] as const
export const b6RetiredPolicies = [
  ['admin_alert_queue', 'admin_alert_queue_service_rw'],
  ['agreements', 'service_role_full_access'],
  ['alert_log', 'alert_log_insert_service'],
  ['competitor_announcement_campaigns', 'announcement_campaigns_service_role_full'],
  ['competitor_announcement_recipients', 'announcement_recipients_service_role_full'],
  ['game_platform_sync_runs', 'Service role can manage sync runs'],
  ['job_queue', 'job_queue_service_role_full'],
  ['job_queue_settings', 'job_queue_settings_service_role'],
  ['job_worker_runs', 'job_worker_runs_service_role_full'],
] as const

export function renderDataApiGuardSource(manifest = historicalVaultManifest) {
  historicalVaultReaderSource(manifest)
  const issuerCases = historicalVaultWorkloadRoles.map((role) =>
    "      WHEN '" + role + "' THEN 'https://kms.vercel.com/" + manifest.issuers[role].id + "'").join('\n')
  const workloads = historicalVaultWorkloadRoles.map((role) => "'" + role + "'").join(', ')
  return `
DECLARE
  v_claims jsonb;
  v_claim_role text;
  v_set_role text;
  v_iss text;
  v_expected_iss text;
  v_reason text;
  v_code text;
  v_status integer;
  v_message text;
BEGIN
  v_claims := COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb);
  v_claim_role := v_claims ->> 'role';
  -- Inside SECURITY DEFINER the request role comes from PostgREST's SET ROLE.
  v_set_role := NULLIF(pg_catalog.current_setting('role', true), 'none');
  v_iss := v_claims ->> 'iss';

  IF v_claim_role = 'service_role' OR v_set_role = 'service_role' THEN
    v_reason := 'service_role';
    v_code := 'CD403';
    v_status := 403;
    v_message := 'service_role may not use the Data API';
  ELSIF v_claim_role IN (${workloads}) OR v_set_role IN (${workloads}) THEN
    v_expected_iss := CASE v_claim_role
${issuerCases}
    END;
    IF v_claim_role IS DISTINCT FROM v_set_role OR v_expected_iss IS NULL OR v_iss IS DISTINCT FROM v_expected_iss THEN
      v_reason := 'coach_role_issuer';
    ELSIF (v_claims ->> 'exp') IS NULL OR COALESCE(v_claims ->> 'iat', v_claims ->> 'nbf') IS NULL
        OR (v_claims ->> 'exp')::numeric - COALESCE(v_claims ->> 'iat', v_claims ->> 'nbf')::numeric > 300 THEN
      v_reason := 'coach_role_lifetime';
    END IF;
    IF v_reason IS NOT NULL THEN
      v_code := 'CD401';
      v_status := 401;
      v_message := 'coach role token not issued by its pinned issuer for at most 300 s';
    END IF;
  END IF;

  IF v_reason IS NULL THEN
    RETURN;
  END IF;

  RAISE SQLSTATE 'PGRST' USING
    MESSAGE = pg_catalog.json_build_object('code', v_code, 'message', v_message,
                                           'details', v_reason, 'hint', NULL)::text,
    DETAIL = pg_catalog.json_build_object('status', v_status,
                                          'headers', pg_catalog.json_build_object('X-CD-Guard', v_reason))::text;
END;
`
}

const competitorRoutine = 'public.guard_competitor_server_owned_writes'
const trustedBefore = "current_user IN ('postgres', 'supabase_admin', 'service_role', 'coach_app', 'coach_admin')"
const trustedAfter = "current_user IN ('postgres', 'supabase_admin', 'coach_app', 'coach_admin')"

export function renderCompetitorGuard() {
  const path = 'supabase/migrations/20261202213000_central_workload_access.sql'
  const baseline = readFileSync(resolve(repository, path), 'utf8')
  const definition = baseline.match(/^CREATE OR REPLACE FUNCTION public\.guard_competitor_server_owned_writes\(\)\n[\s\S]+?^\$function\$;/m)?.[0]
  if (!definition || definition.split(trustedBefore).length !== 2) throw new Error('Unexpected shipped competitor trigger definition')
  const before = definition.split('AS $function$')[1].split('$function$;')[0]
  const next = definition.replace(trustedBefore, trustedAfter)
  const source = before.replace(trustedBefore, trustedAfter)
  return { before, next, source }
}

export function renderB6Sql() {
  const guard = renderDataApiGuardSource()
  const guardHash = createHash('sha256').update(guard).digest('hex')
  const { before, next, source } = renderCompetitorGuard()
  const triggerBefore = createHash('sha256').update(before).digest('hex')
  const triggerAfter = createHash('sha256').update(source).digest('hex')
  const policies = b6RetiredPolicies.map(([table, policy]) => "    ('" + table + "', '" + policy + "')").join(',\n')
  const roles = dataApiGuardRoles.join(', ')
  const roleValues = dataApiGuardRoles.map(role => "'" + role + "'").join(', ')
  const schemas = b6Schemas.join(', ')
  const schemaValues = b6Schemas.map(schema => "'" + schema + "'").join(', ')
  const body = `BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

CREATE TEMP VIEW b6_acl AS
SELECT 'relation' AS kind, n.nspname::text AS schema_name, c.oid AS object_id, 0::integer AS subid,
       c.relowner AS owner, x.grantor, x.grantee, x.privilege_type, x.is_grantable
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault(
  CASE WHEN c.relkind = 'S' THEN 's'::"char" ELSE 'r'::"char" END, c.relowner))) x
WHERE n.nspname IN (${schemaValues}) AND c.relkind IN ('r','p','v','m','f','S')
UNION ALL
SELECT 'column', n.nspname, c.oid, a.attnum, c.relowner, x.grantor, x.grantee, x.privilege_type, x.is_grantable
FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
CROSS JOIN LATERAL aclexplode(a.attacl) x
WHERE n.nspname IN (${schemaValues}) AND a.attnum > 0 AND NOT a.attisdropped
UNION ALL
SELECT 'routine', n.nspname, p.oid, 0, p.proowner, x.grantor, x.grantee, x.privilege_type, x.is_grantable
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) x
WHERE n.nspname IN (${schemaValues})
UNION ALL
SELECT 'type', n.nspname, t.oid, 0, t.typowner, x.grantor, x.grantee, x.privilege_type, x.is_grantable
FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
CROSS JOIN LATERAL aclexplode(COALESCE(t.typacl, acldefault('T', t.typowner))) x
WHERE n.nspname IN (${schemaValues})
UNION ALL
SELECT 'schema', n.nspname, n.oid, 0, n.nspowner, x.grantor, x.grantee, x.privilege_type, x.is_grantable
FROM pg_namespace n CROSS JOIN LATERAL aclexplode(COALESCE(n.nspacl, acldefault('n', n.nspowner))) x
WHERE n.nspname IN (${schemaValues})
UNION ALL
SELECT 'default', n.nspname, d.defaclrole, ascii(d.defaclobjtype::text), d.defaclrole,
       x.grantor, x.grantee, x.privilege_type, x.is_grantable
FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
CROSS JOIN LATERAL aclexplode(d.defaclacl) x;

CREATE TEMP VIEW b6_policies AS
SELECT n.nspname::text AS schema_name, c.relname::text AS table_name, p.polname::text AS policy_name,
       c.oid AS relation, c.relrowsecurity AS rls, c.relforcerowsecurity AS force_rls, p.polcmd,
       p.polpermissive, p.polroles, pg_get_expr(p.polqual, p.polrelid) AS using_expr,
       pg_get_expr(p.polwithcheck, p.polrelid) AS check_expr
FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname IN (${schemaValues});

CREATE TEMP TABLE b6_expected_policies ON COMMIT DROP AS
SELECT * FROM (VALUES
${policies}
) AS reviewed(table_name, policy_name);

DO $preflight$
DECLARE
  service_oid oid := 'service_role'::regrole;
  expected_guard oid := to_regprocedure('public.data_api_guard()');
  competitor_source text;
  policy_count integer;
BEGIN
  IF current_user <> 'postgres' OR EXISTS (
    SELECT FROM unnest(ARRAY[${schemaValues}]) AS names(name) WHERE to_regnamespace(name) IS NULL
  ) OR EXISTS (SELECT FROM pg_auth_members WHERE member = service_oid) THEN
    RAISE EXCEPTION 'B6 executor, application schemas, or service_role memberships differ';
  END IF;
  IF EXISTS (
    SELECT FROM pg_db_role_setting s CROSS JOIN LATERAL unnest(s.setconfig) AS cfg(setting)
    WHERE s.setrole IN (0, 'authenticator'::regrole) AND split_part(setting, '=', 1) = 'pgrst.db_pre_request'
      AND (s.setrole <> 'authenticator'::regrole OR s.setdatabase <> 0
        OR setting <> 'pgrst.db_pre_request=public.data_api_guard' OR expected_guard IS NULL)
  ) THEN
    RAISE EXCEPTION 'Unexpected existing PostgREST pre-request hook';
  END IF;
  IF expected_guard IS NOT NULL AND NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid = expected_guard AND p.proowner = 'postgres'::regrole
      AND p.prosecdef AND p.proconfig = ARRAY['search_path=""']
      AND encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex') = '${guardHash}'
  ) THEN
    RAISE EXCEPTION 'Unexpected existing public.data_api_guard() definition';
  END IF;

  SELECT encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex') INTO competitor_source
  FROM pg_proc p WHERE p.oid = to_regprocedure('${competitorRoutine}()');
  IF competitor_source IS NULL OR competitor_source NOT IN ('${triggerBefore}', '${triggerAfter}') THEN
    RAISE EXCEPTION 'Unexpected competitor workflow guard definition';
  END IF;

  IF EXISTS (
    SELECT FROM pg_temp.b6_acl a WHERE a.grantee = service_oid
      AND (a.kind NOT IN ('schema','default') OR a.kind = 'schema' AND a.schema_name <> 'public'
        OR a.kind = 'default' AND a.owner = 'postgres'::regrole
          AND (a.schema_name IS NULL OR a.schema_name IN (${schemaValues})))
      AND (a.grantor <> a.owner OR NOT pg_has_role(current_user, a.owner, 'USAGE'))
  ) THEN
    RAISE EXCEPTION 'B6 found a service_role grant outside the migration executor’s ownership';
  END IF;

  SELECT count(*) INTO policy_count FROM pg_temp.b6_policies WHERE polroles = ARRAY[service_oid];
  IF (policy_count = 0 AND (expected_guard IS NULL OR competitor_source <> '${triggerAfter}'))
    OR (policy_count <> 0 AND policy_count <> 9)
    OR EXISTS (
      SELECT FROM pg_temp.b6_policies p WHERE p.polroles = ARRAY[service_oid] AND (
        p.schema_name <> 'public' OR NOT p.rls OR NOT EXISTS (
          SELECT FROM pg_temp.b6_expected_policies e WHERE (e.table_name,e.policy_name) = (p.table_name,p.policy_name)
        ))
    )
  THEN
    RAISE EXCEPTION 'B6 service_role-only policies differ from the reviewed nine';
  END IF;
END;
$preflight$;

CREATE TEMP TABLE b6_acl_before ON COMMIT DROP AS
SELECT * FROM pg_temp.b6_acl
WHERE (kind <> 'routine' OR object_id IS DISTINCT FROM to_regprocedure('public.data_api_guard()')::oid)
  AND (grantee <> 'service_role'::regrole
    OR kind = 'schema' AND schema_name = 'public'
    OR kind = 'default' AND (owner <> 'postgres'::regrole OR (schema_name IS NOT NULL AND schema_name NOT IN (${schemaValues}))));

CREATE TEMP TABLE b6_policy_before ON COMMIT DROP AS
SELECT * FROM pg_temp.b6_policies WHERE polroles <> ARRAY['service_role'::regrole::oid];

CREATE TEMP TABLE b6_trigger_before ON COMMIT DROP AS
SELECT to_jsonb(p) - 'prosrc' - 'proacl' AS metadata
FROM pg_proc p WHERE p.oid = '${competitorRoutine}()'::regprocedure;

CREATE OR REPLACE FUNCTION public.data_api_guard()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$${guard}$function$;
ALTER FUNCTION public.data_api_guard() OWNER TO postgres;
REVOKE EXECUTE ON FUNCTION public.data_api_guard() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.data_api_guard() TO ${roles};
COMMENT ON FUNCTION public.data_api_guard() IS
  'PostgREST pre-request hook. Denies service_role (CD403) and mismatched or overlong workload identities (CD401).';

-- 481 steps 1 and 2. The hook is service_role's only explicit routine grant.
REVOKE ALL ON ALL TABLES IN SCHEMA ${schemas} FROM service_role;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA ${schemas} FROM service_role;
REVOKE ALL ON ALL ROUTINES IN SCHEMA ${schemas} FROM service_role;
DO $types$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT DISTINCT t.oid::regtype AS typ, t.typtype
           FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
           CROSS JOIN LATERAL aclexplode(t.typacl) x
           WHERE n.nspname IN (${schemaValues}) AND x.grantee = 'service_role'::regrole LOOP
    EXECUTE format('REVOKE ALL ON %s %s FROM service_role',
                   CASE WHEN r.typtype = 'd' THEN 'DOMAIN' ELSE 'TYPE' END, r.typ);
  END LOOP;
END;
$types$;
GRANT EXECUTE ON FUNCTION public.data_api_guard() TO service_role;

-- 481 steps 3 and 4. Preserve public USAGE and defaults outside the approved scopes.
REVOKE ALL ON SCHEMA student_archive, team_image_security FROM service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE ALL ON TABLES FROM service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE ALL ON SEQUENCES FROM service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE ALL ON FUNCTIONS FROM service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE ALL ON TYPES FROM service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE ALL ON SCHEMAS FROM service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA ${schemas} REVOKE ALL ON TABLES FROM service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA ${schemas} REVOKE ALL ON SEQUENCES FROM service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA ${schemas} REVOKE ALL ON FUNCTIONS FROM service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA ${schemas} REVOKE ALL ON TYPES FROM service_role;

-- 481 step 5. Acquire the reviewed locks together before any policy drop.
SET LOCAL lock_timeout = '2s';
DO $drop_policies$
DECLARE
  locked_tables text;
  r record;
BEGIN
  SELECT string_agg(relation::regclass::text, ', ' ORDER BY relation) INTO locked_tables
  FROM pg_temp.b6_policies WHERE polroles = ARRAY['service_role'::regrole::oid];
  IF locked_tables IS NOT NULL THEN
    EXECUTE 'LOCK TABLE ' || locked_tables || ' IN ACCESS EXCLUSIVE MODE';
    FOR r IN SELECT p.relation::regclass AS target, p.policy_name
             FROM pg_temp.b6_policies p JOIN pg_temp.b6_expected_policies e USING (table_name, policy_name)
             WHERE p.schema_name = 'public' AND p.polroles = ARRAY['service_role'::regrole::oid]
             ORDER BY p.relation, p.policy_name LOOP
      EXECUTE format('DROP POLICY %I ON %s', r.policy_name, r.target);
    END LOOP;
  END IF;
END;
$drop_policies$;
SET LOCAL lock_timeout = '5s';

-- 481 step 6. Retire service_role from this trigger's trusted actors.
${next}

ALTER ROLE authenticator SET pgrst.db_pre_request = 'public.data_api_guard';

DO $verify$
DECLARE
  service_oid oid := 'service_role'::regrole;
  guard_oid oid := 'public.data_api_guard()'::regprocedure;
  expected_roles text[] := ARRAY[${roleValues}];
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid = guard_oid AND p.proowner = 'postgres'::regrole AND p.prosecdef
      AND p.proconfig = ARRAY['search_path=""'] AND encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex') = '${guardHash}'
  ) OR EXISTS (
    SELECT FROM pg_temp.b6_acl a WHERE a.kind = 'routine' AND a.object_id = guard_oid
      AND (a.grantor <> 'postgres'::regrole OR a.grantee = 0 OR a.is_grantable
        OR a.grantee::regrole::text <> ALL(expected_roles || ARRAY['postgres']))
  ) OR EXISTS (
    SELECT FROM unnest(expected_roles) AS r(role) WHERE NOT EXISTS (
      SELECT FROM pg_temp.b6_acl a WHERE a.kind = 'routine' AND a.object_id = guard_oid
        AND a.grantee = role::regrole AND a.privilege_type = 'EXECUTE'
    )
  ) OR NOT EXISTS (
    SELECT FROM pg_db_role_setting WHERE setrole = 'authenticator'::regrole AND setdatabase = 0
      AND 'pgrst.db_pre_request=public.data_api_guard' = ANY(setconfig)
  ) THEN
    RAISE EXCEPTION 'B6 hook definition, explicit EXECUTE grants or registration differs';
  END IF;

  IF EXISTS (
    SELECT FROM pg_temp.b6_acl a WHERE a.grantee = service_oid AND (
      a.kind IN ('relation','column','type')
      OR a.kind = 'routine' AND a.object_id <> guard_oid
      OR a.kind = 'default' AND a.owner = 'postgres'::regrole AND (a.schema_name IS NULL OR a.schema_name IN (${schemaValues}))
    )
  ) OR EXISTS (
    SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN (${schemaValues})
      AND CASE WHEN c.relkind = 'S' THEN has_sequence_privilege(service_oid, c.oid, 'USAGE,SELECT,UPDATE')
        WHEN c.relkind IN ('r','p','v','m','f') THEN
          has_table_privilege(service_oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
          OR has_any_column_privilege(service_oid, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
        ELSE false END
  ) OR has_schema_privilege(service_oid, 'student_archive', 'USAGE,CREATE')
    OR has_schema_privilege(service_oid, 'team_image_security', 'USAGE,CREATE')
    OR has_schema_privilege(service_oid, 'public', 'CREATE')
    OR NOT has_schema_privilege(service_oid, 'public', 'USAGE')
  THEN
    RAISE EXCEPTION 'B6 service_role retains out-of-contract application privileges';
  END IF;

  IF EXISTS (
    WITH after AS (
      SELECT * FROM pg_temp.b6_acl
      WHERE (kind <> 'routine' OR object_id <> guard_oid)
        AND (grantee <> service_oid OR kind = 'schema' AND schema_name = 'public'
          OR kind = 'default' AND (owner <> 'postgres'::regrole OR (schema_name IS NOT NULL AND schema_name NOT IN (${schemaValues}))))
    )
    (SELECT * FROM pg_temp.b6_acl_before EXCEPT ALL SELECT * FROM after)
    UNION ALL
    (SELECT * FROM after EXCEPT ALL SELECT * FROM pg_temp.b6_acl_before)
  ) THEN
    RAISE EXCEPTION 'B6 changed ACLs outside the reviewed service_role entries';
  END IF;
  IF EXISTS (
    (SELECT * FROM pg_temp.b6_policy_before EXCEPT ALL SELECT * FROM pg_temp.b6_policies)
    UNION ALL
    (SELECT * FROM pg_temp.b6_policies EXCEPT ALL SELECT * FROM pg_temp.b6_policy_before)
  ) OR EXISTS (
    SELECT FROM pg_temp.b6_expected_policies e JOIN pg_class c ON c.oid = to_regclass(format('public.%I',e.table_name))
    WHERE NOT c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'B6 retained policies or reviewed RLS flags differ';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_proc p JOIN pg_temp.b6_trigger_before b ON b.metadata = to_jsonb(p) - 'prosrc' - 'proacl'
    WHERE p.oid = '${competitorRoutine}()'::regprocedure
      AND encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex') = '${triggerAfter}'
  ) THEN
    RAISE EXCEPTION 'B6 competitor guard changed beyond the trusted actor list';
  END IF;
END;
$verify$;

DROP VIEW pg_temp.b6_policies, pg_temp.b6_acl;
NOTIFY pgrst, 'reload config';
NOTIFY pgrst, 'reload schema';
COMMIT;
`
  const sha256 = createHash('sha256').update(body).digest('hex')
  return { sql: '-- Generated by scripts/db-roles/render-b6.ts.\n-- SQL body SHA-256: ' + sha256 + '\n' + body, sha256 }
}

if (require.main === module) {
  const [flag] = process.argv.slice(2)
  const { sql, sha256 } = renderB6Sql()
  const path = resolve(repository, migration)
  if (flag === '--check') {
    if (readFileSync(path, 'utf8') !== sql) throw new Error(migration + ' differs from the generated enforcement contract')
  } else if (flag === undefined) {
    try {
      writeFileSync(path, sql, { flag: 'wx' })
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST'
        || readFileSync(path, 'utf8') !== sql) throw error
    }
  } else {
    throw new Error('Usage: render-b6.ts [--check]')
  }
  process.stdout.write('Data API enforcement SQL SHA-256 ' + sha256 + '\n')
}
