import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'

const repository = resolve(__dirname, '../..')
const manifestPath = 'deploy/db-roles/coach-role-grants.json'
const migrationVersion = '20261202174000'
const generatedPath = `deploy/db-roles/coach_active_grants_${migrationVersion}.sql`
const migrationPath = `supabase/migrations/${migrationVersion}_scope_job_worker_operations.sql`

const role = z.enum(['coach_app', 'coach_admin'])
const identifier = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/)
const grantCommon = {
  migrationVersion: z.literal(migrationVersion),
  schema: z.literal('public'),
  role,
  source: z.string().regex(/^(app|lib)\/[a-zA-Z0-9_./\[\]-]+\.tsx?$/).refine(
    (path) => !path.split('/').some((part) => part === '.' || part === '..'),
  ),
  operation: z.string().trim().min(1),
}
const columnGrant = z.object({
  ...grantCommon,
  kind: z.literal('columns'),
  object: z.enum(['job_queue_settings', 'job_worker_runs']),
  privilege: z.enum(['SELECT', 'INSERT', 'UPDATE']),
  columns: z.array(identifier).min(1).refine((columns) => new Set(columns).size === columns.length),
  policy: z.object({
    name: identifier,
    predicate: z.discriminatedUnion('column', [
      z.object({ column: z.literal('id'), equals: z.literal(1) }).strict(),
      z.object({ column: z.literal('source'), equals: z.enum(['admin_manual', 'vercel_cron_secret']) }).strict(),
    ]),
  }).strict(),
}).strict()
const routineGrant = z.object({
  ...grantCommon,
  role: z.literal('coach_app'),
  kind: z.literal('routine'),
  object: z.enum(['job_worker_claim', 'job_worker_succeed', 'job_worker_fail', 'job_worker_prune_succeeded']),
  privilege: z.literal('EXECUTE'),
  arguments: z.array(z.enum(['integer', 'uuid', 'jsonb', 'text'])),
}).strict()
const legacyPolicyRoleNarrowing = z.object({
  migrationVersion: z.literal(migrationVersion),
  schema: z.literal('public'),
  table: z.enum(['job_queue_settings', 'job_worker_runs']),
  name: identifier,
  role: z.enum(['authenticated', 'service_role']),
}).strict()
const activeGrantManifest = z.object({
  activeObjectGrants: z.array(z.discriminatedUnion('kind', [columnGrant, routineGrant])),
  legacyPolicyRoleNarrowing: z.array(legacyPolicyRoleNarrowing),
})
export type ActiveGrant = z.infer<typeof activeGrantManifest>['activeObjectGrants'][number]
export type LegacyPolicyRoleNarrowing = z.infer<typeof legacyPolicyRoleNarrowing>

const signatures: Record<z.infer<typeof routineGrant>['object'], readonly string[]> = {
  job_worker_claim: ['integer'],
  job_worker_succeed: ['uuid', 'integer', 'jsonb'],
  job_worker_fail: ['uuid', 'integer', 'text', 'integer'],
  job_worker_prune_succeeded: ['uuid'],
}
const oldPolicyTargets = {
  job_queue_settings_admin: ['job_queue_settings', 'authenticated'],
  job_queue_settings_service_role: ['job_queue_settings', 'service_role'],
  job_worker_runs_admin_read: ['job_worker_runs', 'authenticated'],
  job_worker_runs_service_role_full: ['job_worker_runs', 'service_role'],
} as const

export function parseActiveGrantManifest(input: unknown) {
  const contract = activeGrantManifest.parse(input)
  const seen = new Set<string>()
  const policies = new Set<string>()
  for (const grant of contract.activeObjectGrants) {
    const key = [grant.kind, grant.object, grant.role, grant.privilege].join(':')
    if (seen.has(key)) throw new Error('Duplicate active grant: ' + key)
    seen.add(key)
    if (grant.kind === 'routine') {
      if (grant.arguments.join(',') !== signatures[grant.object].join(',')) {
        throw new Error('Unexpected active routine signature: ' + grant.object)
      }
      continue
    }
    const { name, predicate } = grant.policy
    if (policies.has(name)) throw new Error('Duplicate active policy: ' + name)
    policies.add(name)
    if (grant.object === 'job_queue_settings') {
      if (grant.role !== 'coach_app' || grant.privilege !== 'SELECT' || predicate.column !== 'id') {
        throw new Error('Unexpected job queue settings policy')
      }
    } else if (predicate.column !== 'source'
      || predicate.equals !== (grant.role === 'coach_admin' ? 'admin_manual' : 'vercel_cron_secret')) {
      throw new Error('Unexpected job worker run source policy')
    }
  }
  if (seen.size !== 11 || policies.size !== 7 || !seen.has('columns:job_queue_settings:coach_app:SELECT')) {
    throw new Error('Active queue grant set must cover four routines and seven column policies')
  }
  const narrowed = new Set<string>()
  for (const policy of contract.legacyPolicyRoleNarrowing) {
    if (!Object.hasOwn(oldPolicyTargets, policy.name)) throw new Error('Unknown legacy policy: ' + policy.name)
    const [table, role] = oldPolicyTargets[policy.name as keyof typeof oldPolicyTargets]
    if (narrowed.has(policy.name) || [table, role].join(':') !== [policy.table, policy.role].join(':')) {
      throw new Error('Unexpected legacy policy target: ' + policy.name)
    }
    narrowed.add(policy.name)
  }
  if (narrowed.size !== Object.keys(oldPolicyTargets).length) throw new Error('Incomplete legacy policy role narrowing')
  return contract
}

const wrapperSql = `CREATE OR REPLACE FUNCTION public.job_worker_claim(p_limit integer)
RETURNS SETOF public.job_queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $claim$
DECLARE
  enabled boolean;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 10 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid job worker claim limit';
  END IF;

  SELECT processing_enabled INTO enabled
  FROM public.job_queue_settings WHERE id = 1 FOR SHARE;
  IF enabled IS DISTINCT FROM true THEN RETURN; END IF;

  RETURN QUERY SELECT * FROM public.job_queue_claim(p_limit, interval '30 minutes');
END;
$claim$;

-- The legacy settlement routines use unqualified job_queue references.
-- Pin these wrappers to trusted schemas with the temporary schema last.
CREATE OR REPLACE FUNCTION public.job_worker_succeed(p_job_id uuid, p_attempts integer, p_output jsonb)
RETURNS public.job_queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $succeed$
BEGIN
  PERFORM 1 FROM public.job_queue WHERE id = p_job_id AND status = 'running' AND attempts = p_attempts
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Job claim is no longer active';
  END IF;
  RETURN public.job_queue_mark_succeeded(p_job_id, p_output);
END;
$succeed$;

CREATE OR REPLACE FUNCTION public.job_worker_fail(p_job_id uuid, p_attempts integer, p_error text, p_retry_in_ms integer)
RETURNS public.job_queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fail$
BEGIN
  PERFORM 1 FROM public.job_queue WHERE id = p_job_id AND status = 'running' AND attempts = p_attempts
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Job claim is no longer active';
  END IF;
  RETURN public.job_queue_mark_failed(p_job_id, p_error, p_retry_in_ms);
END;
$fail$;

CREATE OR REPLACE FUNCTION public.job_worker_prune_succeeded(p_job_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $prune$
BEGIN
  DELETE FROM public.job_queue
  WHERE id = p_job_id AND status = 'succeeded' AND is_recurring = false;
  RETURN FOUND;
END;
$prune$;`

function order<T>(items: T[], key: (item: T) => string) {
  return [...items].sort((left, right) => {
    const a = key(left)
    const b = key(right)
    return a < b ? -1 : Number(a > b)
  })
}

function renderGrant(grant: ActiveGrant): string {
  const target = `${grant.schema}.${grant.object}`
  if (grant.kind === 'routine') {
    const signature = `${target}(${grant.arguments.join(', ')})`
    return `REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_admin, coach_app, coach_ingress;
GRANT EXECUTE ON FUNCTION ${signature} TO ${grant.role};
COMMENT ON FUNCTION ${signature} IS 'coach-dashboard B3a scoped job worker operation';`
  }
  const { name, predicate } = grant.policy
  const condition = predicate.column === 'source'
    ? `(source = '${predicate.equals}')`
    : '(id = 1)'
  const using = grant.privilege === 'INSERT' ? '' : ` USING ${condition}`
  const check = grant.privilege === 'SELECT' ? '' : ` WITH CHECK ${condition}`
  return `GRANT ${grant.privilege} (${[...grant.columns].sort().join(', ')}) ON TABLE ${target} TO ${grant.role};
DROP POLICY IF EXISTS ${name} ON ${target};
CREATE POLICY ${name} ON ${target} FOR ${grant.privilege} TO ${grant.role}${using}${check};`
}

export function renderActiveGrantsSql(input: unknown) {
  const { activeObjectGrants, legacyPolicyRoleNarrowing } = parseActiveGrantManifest(input)
  const legacy = order(legacyPolicyRoleNarrowing, (policy) => policy.name).map(
    ({ schema, table, name, role }) => `ALTER POLICY ${name} ON ${schema}.${table} TO ${role};`,
  ).join('\n')
  const grants = order(activeObjectGrants, (grant) => [grant.kind, grant.object, grant.role, grant.privilege].join(':'))
  const expectedRoutines = grants.flatMap((grant) => grant.kind === 'routine'
    ? [`'public.${grant.object}(${grant.arguments.join(', ')})'::regprocedure`]
    : [])
  const reservedNames = Object.keys(signatures).map((name) => "'" + name + "'").join(', ')
  const body = `BEGIN;

SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR to_regrole('coach_app') IS NULL OR to_regrole('coach_admin') IS NULL
    OR to_regprocedure('public.job_queue_claim(integer, interval)') IS NULL
    OR to_regprocedure('public.job_queue_mark_succeeded(uuid, jsonb)') IS NULL
    OR to_regprocedure('public.job_queue_mark_failed(uuid, text, integer)') IS NULL
    OR (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relrowsecurity
          AND c.relname IN ('job_queue_settings', 'job_worker_runs')) <> 2
  THEN
    RAISE EXCEPTION 'Scoped job worker prerequisites do not match';
  END IF;
  IF EXISTS (
    SELECT FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname IN (${reservedNames})
      AND (p.proowner <> 'postgres'::regrole
        OR obj_description(p.oid, 'pg_proc') IS DISTINCT FROM 'coach-dashboard B3a scoped job worker operation')
  ) THEN
    RAISE EXCEPTION 'Unexpected pre-existing job worker routine';
  END IF;
END;
$preflight$;

${wrapperSql}

-- Preserve legacy policy expressions and commands while keeping them out
-- of the new roles' permissive policy evaluation.
${legacy}

${grants.map(renderGrant).join('\n\n')}

DO $exact_rpc_acl$
DECLARE
  signature regprocedure;
  owner_role oid := 'postgres'::regrole;
  worker_role oid := 'coach_app'::regrole;
BEGIN
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname IN (${reservedNames})) <> 4 THEN
    RAISE EXCEPTION 'Unexpected scoped job worker routine overload';
  END IF;
  FOREACH signature IN ARRAY ARRAY[
    ${expectedRoutines.join(',\n    ')}
  ] LOOP
    IF NOT has_function_privilege(worker_role, signature, 'EXECUTE')
      OR has_function_privilege(worker_role, signature, 'EXECUTE WITH GRANT OPTION')
      OR EXISTS (
        SELECT FROM pg_proc p
        CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
        WHERE p.oid = signature AND (
          acl.grantor <> owner_role OR acl.grantee NOT IN (owner_role, worker_role)
          OR (acl.grantee = worker_role AND acl.is_grantable)
        )
      ) THEN
      RAISE EXCEPTION 'Scoped job worker routine ACL does not match';
    END IF;
  END LOOP;
END;
$exact_rpc_acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
`
  const sha256 = createHash('sha256').update(body).digest('hex')
  return {
    sql: `-- Generated from ${manifestPath} by scripts/db-roles/render-active.ts.\n-- SQL body SHA-256: ${sha256}\n${body}`,
    sha256,
  }
}

export function checkActiveGrantArtifacts(input: unknown, generated: string, migration: string) {
  const { sql } = renderActiveGrantsSql(input)
  return [
    ...(sql === generated ? [] : [`${generatedPath} differs from the active role grant manifest`]),
    ...(sql === migration ? [] : [`${migrationPath} differs from the active role grant manifest`]),
  ]
}

function main(args: string[]) {
  if (args.length > 1 || (args.length === 1 && args[0] !== '--check')) {
    throw new Error('Usage: render-active.ts [--check]')
  }
  const input: unknown = JSON.parse(readFileSync(resolve(repository, manifestPath), 'utf8'))
  for (const { source } of parseActiveGrantManifest(input).activeObjectGrants) {
    if (!existsSync(resolve(repository, source))) throw new Error('Active grant source is missing: ' + source)
  }
  const { sql, sha256 } = renderActiveGrantsSql(input)
  const generated = resolve(repository, generatedPath)
  const migration = resolve(repository, migrationPath)
  if (args[0] === '--check') {
    const problems = checkActiveGrantArtifacts(input, readFileSync(generated, 'utf8'), readFileSync(migration, 'utf8'))
    if (problems.length > 0) throw new Error(problems.join('\n'))
  } else {
    try {
      writeFileSync(migration, sql, { flag: 'wx' })
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw error
      if (readFileSync(migration, 'utf8') !== sql) {
        throw new Error('Refusing to overwrite an existing active grants migration. Use a new migration for a changed contract.')
      }
    }
    writeFileSync(generated, sql)
  }
  process.stdout.write(`Active role grants ${migrationVersion} SQL SHA-256 ${sha256}\n`)
}

if (require.main === module) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Active role grants rendering failed')
    process.exitCode = 1
  }
}
