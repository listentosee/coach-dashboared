import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'

const repository = resolve(__dirname, '../..')
const catalogPath = 'deploy/db-roles/anon-lockout-reviewed-catalog.json'
const targetsPath = 'deploy/db-roles/anon-lockout-policy-targets.json'
const generatedPath = 'deploy/db-roles/anon_lockout_20261202183000.sql'
const migrationPath = 'supabase/migrations/20261202183000_lock_out_anon_in_public.sql'

const identifier = z.string().min(1).max(63)
const policyCommand = { ALL: '*', SELECT: 'r', INSERT: 'a', UPDATE: 'w', DELETE: 'd' } as const
const command = z.enum(['ALL', 'SELECT', 'INSERT', 'UPDATE', 'DELETE'])
const mode = z.enum(['PERMISSIVE', 'RESTRICTIVE'])
const capture = z.object({
  ledger_head: z.string().regex(/^\d{14}$/),
  catalog: z.object({
    default_acl: z.array(z.object({ creator: identifier, schema: z.string(), object_type: z.string(), grantee: identifier }).passthrough()),
    relation_acl: z.array(z.object({ relation: identifier, grantor: identifier, grantee: identifier }).passthrough()),
    column_acl: z.array(z.object({ relation: identifier, column_name: identifier, grantor: identifier, grantee: identifier }).passthrough()),
    routine_acl: z.array(z.object({
      routine: identifier,
      arguments: z.string(),
      owner: identifier,
      kind: z.enum(['f', 'p', 'a', 'w']),
      definer: z.boolean(),
      grantor: identifier,
      grantee: identifier,
      privilege: z.literal('EXECUTE'),
      grantable: z.boolean(),
    }).passthrough()),
    policies: z.array(z.object({
      tablename: identifier,
      policyname: identifier,
      permissive: mode,
      roles: z.array(identifier),
      cmd: command,
    }).strict()),
  }).strict(),
}).strict()

const targets = z.array(z.object({
  table: identifier,
  name: identifier,
  command,
  permissive: mode,
  oldRoles: z.array(identifier),
  newRoles: z.array(z.enum(['authenticated', 'service_role', 'coach_app', 'coach_admin', 'coach_ingress'])).min(1),
  using: z.string().nullable(),
  withCheck: z.string().nullable(),
  reason: z.string().min(1),
}).strict())

const roleSort = (roles: string[]) => roles.map((role) => role === 'PUBLIC' ? 'public' : role).sort()
const containsRetiredRole = (roles: string[]) => roleSort(roles).some((role) => role === 'public' || role === 'anon')
const sqlText = (value: string | null) => value === null ? 'NULL' : "'" + value.replaceAll("'", "''") + "'"
const sqlNames = (values: string[]) => 'ARRAY[' + roleSort(values).map(sqlText).join(', ') + ']::text[]'
const key = (...values: string[]) => JSON.stringify(values)
const compare = (a: string, b: string) => a < b ? -1 : Number(a > b)

export function parseAnonLockoutInputs(catalogInput: unknown, policyInput: unknown) {
  const { ledger_head, catalog } = capture.parse(catalogInput)
  const policies = targets.parse(policyInput)
  if ([...catalog.relation_acl, ...catalog.column_acl].some((row) =>
    row.grantee === 'PUBLIC' || (row.grantee === 'anon' && row.grantor !== 'postgres'))) {
    throw new Error('Reviewed relation ACLs have incompatible PUBLIC or non-owner grants')
  }
  const routines = catalog.routine_acl.filter((row) => row.grantee === 'PUBLIC').sort(
    (a, b) => compare(key(a.routine, a.arguments), key(b.routine, b.arguments)),
  )
  const routineKeys = new Set<string>()
  for (const routine of routines) {
    const signature = key(routine.routine, routine.arguments)
    if (routineKeys.has(signature) || routine.owner !== 'postgres' || routine.grantor !== 'postgres' || routine.grantable
      || ['authenticated', 'service_role'].some((role) => !catalog.routine_acl.some((row) =>
        key(row.routine, row.arguments) === signature && row.grantor === 'postgres' && row.grantee === role
          && !row.grantable))) {
      throw new Error('Reviewed PUBLIC routine lacks its required existing direct ACL: ' + signature)
    }
    routineKeys.add(signature)
  }
  if (routines.length === 0) throw new Error('The production review contains no PUBLIC routine identities')

  const requiredPolicies = new Map(catalog.policies.filter((policy) => containsRetiredRole(policy.roles))
    .map((policy) => [key(policy.tablename, policy.policyname), policy]))
  for (const policy of policies) {
    const identity = key(policy.table, policy.name)
    const prior = requiredPolicies.get(identity)
    if (!prior || key(...roleSort(prior.roles)) !== key(...roleSort(policy.oldRoles))
      || prior.cmd !== policy.command || prior.permissive !== policy.permissive
      || new Set(policy.newRoles).size !== policy.newRoles.length) {
      throw new Error('Unexpected retargeted policy: ' + identity)
    }
    requiredPolicies.delete(identity)
  }
  if (requiredPolicies.size > 0) throw new Error('Reviewed public policy retargeting is incomplete')
  return { ledger_head, routines, policies: policies.sort((a, b) => compare(key(a.table, a.name), key(b.table, b.name))) }
}

const invokerViews = [
  'coach_competitor_counts',
  'comp_team_view',
  'release_eligible_competitors',
  'v_conversation_members_with_profile',
  'v_messages_with_sender',
] as const

const replayOnlyRoutine = 'fetch_unread_alert_candidates'
const replayOnlyArguments = 'p_window_minutes integer, p_coach_id uuid, p_force boolean'

export function renderAnonLockoutSql(catalogInput: unknown, policyInput: unknown) {
  const { ledger_head, routines, policies } = parseAnonLockoutInputs(catalogInput, policyInput)
  const rows = routines.map(({ routine, arguments: args, kind, definer }) => `(${sqlText(routine)}, ${sqlText(args)}, ${sqlText(kind)}, ${definer})`).join(',\n  ')
  const policyRows = policies.map((policy) => `(${sqlText(policy.table)}, ${sqlText(policy.name)}, ${sqlText(policyCommand[policy.command])}, ${policy.permissive === 'PERMISSIVE'},
    ${sqlNames(policy.oldRoles)}, ${sqlNames(policy.newRoles)}, ${sqlText(policy.using)}, ${sqlText(policy.withCheck)})`).join(',\n  ')
  const viewNames = invokerViews.map(sqlText).join(', ')
  const body = `-- Reviewed production catalog ledger head: ${ledger_head}.
BEGIN;

SET LOCAL search_path = pg_catalog;
SET LOCAL standard_conforming_strings = on;

CREATE TEMP TABLE b3x_reviewed_routines (name text, arguments text, kind text, definer boolean) ON COMMIT DROP;
INSERT INTO b3x_reviewed_routines VALUES
  ${rows};

CREATE TEMP TABLE b3x_reviewed_policies (
  relation_name text, policy_name text, command text, permissive boolean,
  old_roles text[], new_roles text[], using_expression text, check_expression text
) ON COMMIT DROP;
INSERT INTO b3x_reviewed_policies VALUES
  ${policyRows};

DO $preflight$
BEGIN
  IF current_user <> 'postgres'
    OR EXISTS (
      SELECT FROM pg_temp.b3x_reviewed_routines r
      WHERE NOT EXISTS (
        SELECT FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = r.name
          AND pg_get_function_identity_arguments(p.oid) = r.arguments AND p.proowner = 'postgres'::regrole
          AND p.prokind::text = r.kind AND p.prosecdef = r.definer
      )
    ) OR EXISTS (
      SELECT FROM pg_proc p
      CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f',p.proowner))) acl
      WHERE p.pronamespace = 'public'::regnamespace AND acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
        AND (
          p.proowner <> 'postgres'::regrole OR acl.grantor <> 'postgres'::regrole OR acl.is_grantable
          OR NOT (
            EXISTS (SELECT FROM pg_temp.b3x_reviewed_routines r WHERE p.proname = r.name
              AND pg_get_function_identity_arguments(p.oid) = r.arguments)
            OR (p.proname = '${replayOnlyRoutine}' AND pg_get_function_identity_arguments(p.oid) = '${replayOnlyArguments}')
          )
        )
    ) OR EXISTS (
      SELECT FROM pg_class relation
      CROSS JOIN LATERAL aclexplode(relation.relacl) acl
      WHERE relation.relnamespace = 'public'::regnamespace AND relation.relkind IN ('r','p','v','m','f','S') AND acl.grantee = 0
    ) OR EXISTS (
      SELECT FROM pg_class relation JOIN pg_attribute col ON col.attrelid = relation.oid
      CROSS JOIN LATERAL aclexplode(col.attacl) acl
      WHERE relation.relnamespace = 'public'::regnamespace AND col.attnum > 0 AND NOT col.attisdropped AND acl.grantee = 0
    )
  THEN
    RAISE EXCEPTION 'Anonymous lockout catalog differs from reviewed prerequisites';
  END IF;
END;
$preflight$;

-- Record every effective allowed verb and grant option for the application
-- principals before mutations. The extra local-only overload does not carry
-- ambient rights forward to scoped roles.
CREATE TEMP VIEW b3x_preserved_effective_acl AS
WITH relevant_relations AS MATERIALIZED (
  SELECT oid, relkind FROM pg_class WHERE relnamespace = 'public'::regnamespace
    AND relkind IN ('r','p','v','m','f','S')
), preserved_roles(name) AS (VALUES ('authenticated'),('service_role'),('coach_app'),('coach_admin'),('coach_ingress'))
SELECT 'relation'::text scope, r.oid object_id, 0 column_no, subject.name role_name, operation.verb,
  has_table_privilege(subject.name, r.oid, operation.verb) allowed
FROM relevant_relations r CROSS JOIN preserved_roles subject
CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) v(verb)
CROSS JOIN LATERAL (VALUES (v.verb), (v.verb || ' WITH GRANT OPTION')) operation(verb)
WHERE r.relkind <> 'S'
UNION ALL
SELECT 'column', r.oid, a.attnum, subject.name, operation.verb,
  has_column_privilege(subject.name, r.oid, a.attnum, operation.verb)
FROM relevant_relations r JOIN pg_attribute a ON a.attrelid = r.oid AND a.attnum > 0 AND NOT a.attisdropped
CROSS JOIN preserved_roles subject
CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) v(verb)
CROSS JOIN LATERAL (VALUES (v.verb), (v.verb || ' WITH GRANT OPTION')) operation(verb)
WHERE r.relkind <> 'S'
UNION ALL
SELECT 'sequence', r.oid, 0, subject.name, operation.verb,
  has_sequence_privilege(subject.name, r.oid, operation.verb)
FROM relevant_relations r CROSS JOIN preserved_roles subject
CROSS JOIN unnest(ARRAY['SELECT','UPDATE','USAGE']) v(verb)
CROSS JOIN LATERAL (VALUES (v.verb), (v.verb || ' WITH GRANT OPTION')) operation(verb)
WHERE r.relkind = 'S'
UNION ALL
SELECT 'routine', p.oid, 0, subject.name, v.verb, has_function_privilege(subject.name, p.oid, v.verb)
FROM pg_proc p CROSS JOIN preserved_roles subject
CROSS JOIN unnest(ARRAY['EXECUTE','EXECUTE WITH GRANT OPTION']) v(verb)
WHERE p.pronamespace = 'public'::regnamespace
  AND NOT (subject.name IN ('coach_app','coach_admin','coach_ingress') AND p.proname = '${replayOnlyRoutine}'
    AND pg_get_function_identity_arguments(p.oid) = '${replayOnlyArguments}');

CREATE TEMP TABLE b3x_acl_before ON COMMIT DROP AS SELECT * FROM pg_temp.b3x_preserved_effective_acl;

DO $routines$
DECLARE
  reviewed record;
  observed record;
  role_name name;
BEGIN
  FOR reviewed IN SELECT * FROM pg_temp.b3x_reviewed_routines ORDER BY name, arguments LOOP
    SELECT p.oid, p.oid::regprocedure signature, p.proowner, p.proacl
    INTO STRICT observed FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = reviewed.name
      AND pg_get_function_identity_arguments(p.oid) = reviewed.arguments;
    FOREACH role_name IN ARRAY ARRAY['authenticated','service_role']::name[] LOOP
      IF NOT EXISTS (
        SELECT FROM aclexplode(observed.proacl) acl
        WHERE acl.grantee = to_regrole(role_name) AND acl.grantor = observed.proowner
          AND acl.privilege_type = 'EXECUTE' AND NOT acl.is_grantable
      ) THEN
        RAISE EXCEPTION 'Reviewed routine lost its existing signed-in or legacy EXECUTE privilege';
      END IF;
    END LOOP;
    IF EXISTS (SELECT FROM aclexplode(COALESCE(observed.proacl, acldefault('f',observed.proowner))) acl
      WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE') THEN
      EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO coach_admin, coach_app, coach_ingress', observed.signature);
      EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', observed.signature);
    END IF;
    FOREACH role_name IN ARRAY ARRAY['coach_admin','coach_app','coach_ingress']::name[] LOOP
      IF NOT has_function_privilege(role_name,observed.oid,'EXECUTE') THEN
        RAISE EXCEPTION 'Reviewed routine workload EXECUTE preservation failed';
      END IF;
    END LOOP;
  END LOOP;

  -- Historical replay-only overload. It is absent in the reviewed production
  -- catalog and gains no named workload entry.
  FOR observed IN SELECT p.oid::regprocedure signature, p.proowner
    FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = '${replayOnlyRoutine}'
      AND pg_get_function_identity_arguments(p.oid) = '${replayOnlyArguments}'
  LOOP
    IF observed.proowner <> 'postgres'::regrole THEN RAISE EXCEPTION 'Unexpected replay-only routine owner'; END IF;
    EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', observed.signature);
  END LOOP;
END;
$routines$;

REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM anon;
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM anon;
REVOKE EXECUTE ON ALL ROUTINES IN SCHEMA public FROM anon;

DO $columns$
DECLARE
  target record;
BEGIN
  FOR target IN SELECT r.relname, string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum) AS column_names
    FROM pg_class r JOIN pg_attribute a ON a.attrelid = r.oid
    WHERE r.relnamespace = 'public'::regnamespace AND r.relkind IN ('r','p','v','m','f')
      AND a.attnum > 0 AND NOT a.attisdropped AND EXISTS (
        SELECT FROM aclexplode(a.attacl) acl WHERE acl.grantee = 'anon'::regrole
      )
    GROUP BY r.relname
  LOOP
    EXECUTE format('REVOKE ALL PRIVILEGES (%s) ON TABLE public.%I FROM anon', target.column_names, target.relname);
  END LOOP;
END;
$columns$;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL PRIVILEGES ON TABLES FROM anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL PRIVILEGES ON SEQUENCES FROM anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM anon;

DO $managed_creator$
BEGIN
  IF pg_has_role(current_user,'supabase_admin','USAGE') THEN
    ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public REVOKE ALL PRIVILEGES ON TABLES FROM anon;
    ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public REVOKE ALL PRIVILEGES ON SEQUENCES FROM anon;
    ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM anon;
  ELSE
    RAISE NOTICE 'Managed supabase_admin creator defaults require a separate authorized operator';
  END IF;
END;
$managed_creator$;

-- Match pg_policies deparsing used in the reviewed predicate inventory.
SET LOCAL search_path = pg_catalog, public, extensions, pg_temp;

DO $policies$
DECLARE
  reviewed record;
  observed record;
BEGIN
  FOR reviewed IN SELECT * FROM pg_temp.b3x_reviewed_policies ORDER BY relation_name,policy_name LOOP
    SELECT p.polcmd::text AS command, p.polpermissive, pg_get_expr(p.polqual,p.polrelid) AS using_expression,
      pg_get_expr(p.polwithcheck,p.polrelid) AS check_expression,
      ARRAY(SELECT CASE WHEN role_oid = 0 THEN 'public' ELSE pg_get_userbyid(role_oid)::text END
        FROM unnest(p.polroles) role_oid ORDER BY 1) AS roles
    INTO observed FROM pg_policy p JOIN pg_class r ON r.oid = p.polrelid
    WHERE r.relnamespace = 'public'::regnamespace AND r.relname = reviewed.relation_name AND p.polname = reviewed.policy_name;

    IF NOT FOUND OR observed.command IS DISTINCT FROM reviewed.command
      OR observed.polpermissive IS DISTINCT FROM reviewed.permissive
      OR observed.using_expression IS DISTINCT FROM reviewed.using_expression
      OR observed.check_expression IS DISTINCT FROM reviewed.check_expression
      OR (observed.roles IS DISTINCT FROM reviewed.old_roles AND observed.roles IS DISTINCT FROM reviewed.new_roles)
    THEN
      RAISE EXCEPTION 'Reviewed policy definition differs for %.%', reviewed.relation_name, reviewed.policy_name;
    END IF;
    IF observed.roles IS DISTINCT FROM reviewed.new_roles THEN
      EXECUTE format('ALTER POLICY %I ON public.%I TO %s', reviewed.policy_name, reviewed.relation_name,
        (SELECT string_agg(quote_ident(role_name), ', ') FROM unnest(reviewed.new_roles) role_name));
    END IF;
  END LOOP;
END;
$policies$;

SET LOCAL search_path = pg_catalog;

DO $view_identity$
BEGIN
  IF (SELECT count(*) FROM pg_class r WHERE r.relnamespace = 'public'::regnamespace
    AND r.relname IN (${viewNames}) AND r.relkind = 'v' AND r.relowner = 'postgres'::regrole) <> 5
  THEN
    RAISE EXCEPTION 'Reviewed public invoker view ownership or identity differs';
  END IF;
END;
$view_identity$;

${invokerViews.map((view) => 'ALTER VIEW public.' + view + ' SET (security_invoker = true);').join('\n')}

DROP EXTENSION IF EXISTS pg_graphql;

DO $verify$
BEGIN
  IF EXISTS (SELECT FROM pg_extension WHERE extname = 'pg_graphql')
    OR EXISTS (SELECT FROM pg_class r WHERE r.relnamespace = 'public'::regnamespace
      AND r.relname IN (${viewNames})
      AND NOT EXISTS (SELECT FROM pg_options_to_table(r.reloptions) opt
        WHERE opt.option_name = 'security_invoker' AND opt.option_value::boolean))
  THEN
    RAISE EXCEPTION 'GraphQL retirement or view invoker assertion failed';
  END IF;

  IF EXISTS (
    SELECT FROM pg_class r WHERE r.relnamespace = 'public'::regnamespace AND CASE
      WHEN r.relkind = 'S' THEN has_sequence_privilege('anon',r.oid,'USAGE,SELECT,UPDATE')
      WHEN r.relkind IN ('r','p','v','m','f') THEN has_table_privilege('anon',r.oid,
        'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
        OR has_any_column_privilege('anon',r.oid,'SELECT,INSERT,UPDATE,REFERENCES')
      ELSE false END
  ) OR EXISTS (
    SELECT FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
      AND (has_function_privilege('anon',p.oid,'EXECUTE') OR EXISTS (
        SELECT FROM aclexplode(COALESCE(p.proacl, acldefault('f',p.proowner))) acl WHERE acl.grantee = 0
      ))
  ) OR EXISTS (
    SELECT FROM pg_policy p JOIN pg_class r ON r.oid = p.polrelid
    WHERE r.relnamespace = 'public'::regnamespace AND p.polroles && ARRAY[0::oid,'anon'::regrole::oid]
  ) OR EXISTS (
    SELECT FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) acl
    WHERE d.defaclnamespace = 'public'::regnamespace AND d.defaclrole = 'postgres'::regrole
      AND d.defaclobjtype IN ('r','S','f') AND acl.grantee = 'anon'::regrole
  ) THEN
    RAISE EXCEPTION 'Anonymous application privileges or policy targets remain';
  END IF;

  IF EXISTS (
    (SELECT * FROM pg_temp.b3x_acl_before EXCEPT SELECT * FROM pg_temp.b3x_preserved_effective_acl)
    UNION ALL
    (SELECT * FROM pg_temp.b3x_preserved_effective_acl EXCEPT SELECT * FROM pg_temp.b3x_acl_before)
  ) THEN
    RAISE EXCEPTION 'Signed-in, legacy, or scoped effective privileges changed';
  END IF;
END;
$verify$;

DROP VIEW pg_temp.b3x_preserved_effective_acl;
NOTIFY pgrst, 'reload schema';
COMMIT;
`
  const sha256 = createHash('sha256').update(body).digest('hex')
  return {
    sql: `-- Generated from the reviewed anon-lockout catalog and policy targets by scripts/db-roles/render-anon-lockout.ts.\n-- SQL body SHA-256: ${sha256}\n${body}`,
    sha256,
  }
}

export function checkAnonLockoutArtifacts(catalogInput: unknown, policyInput: unknown, generated: string, migration: string) {
  const { sql } = renderAnonLockoutSql(catalogInput, policyInput)
  return [
    ...(sql === generated ? [] : [`${generatedPath} differs from the anon lockout review`]),
    ...(sql === migration ? [] : [`${migrationPath} differs from the anon lockout review`]),
  ]
}

function main(args: string[]) {
  if (args.length > 1 || (args.length === 1 && args[0] !== '--check')) throw new Error('Usage: render-anon-lockout.ts [--check]')
  const catalogInput: unknown = JSON.parse(readFileSync(resolve(repository, catalogPath), 'utf8'))
  const policyInput: unknown = JSON.parse(readFileSync(resolve(repository, targetsPath), 'utf8'))
  const { sql, sha256 } = renderAnonLockoutSql(catalogInput, policyInput)
  const generated = resolve(repository, generatedPath)
  const migration = resolve(repository, migrationPath)
  if (args[0] === '--check') {
    const problems = checkAnonLockoutArtifacts(catalogInput, policyInput, readFileSync(generated, 'utf8'), readFileSync(migration, 'utf8'))
    if (problems.length > 0) throw new Error(problems.join('\n'))
  } else {
    try {
      writeFileSync(migration, sql, { flag: 'wx' })
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw error
      if (readFileSync(migration, 'utf8') !== sql) {
        throw new Error('Refusing to overwrite an existing anon lockout migration. Use a new version for a changed contract.')
      }
    }
    writeFileSync(generated, sql)
  }
  process.stdout.write(`Public anon lockout SQL SHA-256 ${sha256}\n`)
}

if (require.main === module) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Anon lockout rendering failed')
    process.exitCode = 1
  }
}
