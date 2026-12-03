import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'

const repository = resolve(__dirname, '../..')
const manifestPath = 'deploy/db-roles/coach-role-grants.json'
const generatedPath = 'deploy/db-roles/coach_roles.sql'
const migrationVersion = '20261202170000'
const migrationPath = `supabase/migrations/${migrationVersion}_prepare_scoped_database_roles.sql`
const roleName = z.enum(['coach_admin', 'coach_app'])
const manifestSchema = z.object({
  formatVersion: z.literal(1),
  roleSetupMigration: z.literal(migrationVersion),
  gatewayRole: z.literal('authenticator'),
  roles: z.tuple([roleName, roleName]).refine(([first, second]) => first !== second, 'Both workload roles are required'),
  activeObjectGrants: z.tuple([]),
  namedVaultReaders: z.tuple([]),
  proposedConsumers: z.array(z.object({
    role: roleName,
    ingress: z.string().min(1),
    source: z.string().regex(/^(app|lib)\/[a-zA-Z0-9_./\[\]-]+\.tsx?$/),
    operation: z.string().min(1),
    resource: z.string().min(1),
    proof: z.string().min(1),
  }).strict()),
}).strict()

export function renderSql(input: unknown) {
  const manifest = manifestSchema.parse(input)
  const roles = [...manifest.roles].sort()
  const gateway = manifest.gatewayRole
  const body = `BEGIN;

SET LOCAL search_path = pg_catalog;

DO $role_setup$
DECLARE
  workload text;
  workload_id oid;
  gateway_id oid := to_regrole('${gateway}');
  executor_id oid := (SELECT oid FROM pg_roles WHERE rolname = current_user);
  bootstrap_grantor CONSTANT oid := 10;
BEGIN
  IF current_setting('server_version_num')::integer < 160000 THEN
    RAISE EXCEPTION 'Scoped role setup requires PostgreSQL 16 or later';
  END IF;
  IF gateway_id IS NULL THEN
    RAISE EXCEPTION 'Scoped role setup requires the existing gateway role';
  END IF;

  FOREACH workload IN ARRAY ARRAY[${roles.map((role) => `'${role}'`).join(', ')}] LOOP
    workload_id := to_regrole(workload);
    IF workload_id IS NULL THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS', workload);
      EXECUTE format('GRANT %I TO ${gateway} WITH ADMIN FALSE, INHERIT FALSE, SET TRUE', workload);
      CONTINUE;
    END IF;

    IF NOT EXISTS (
      SELECT FROM pg_roles
      WHERE oid = workload_id
        AND NOT (rolcanlogin OR rolinherit OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
        AND rolconnlimit = -1 AND rolvaliduntil IS NULL
    ) OR EXISTS (SELECT FROM pg_db_role_setting WHERE setrole = workload_id) THEN
      RAISE EXCEPTION 'Existing scoped role attributes do not match: %', workload;
    END IF;

    IF NOT EXISTS (
      SELECT FROM pg_auth_members
      WHERE roleid = workload_id AND member = gateway_id AND grantor = executor_id
        AND NOT admin_option AND NOT inherit_option AND set_option
    ) OR EXISTS (
      SELECT FROM pg_auth_members
      WHERE member = workload_id OR (
        roleid = workload_id AND NOT (
          (member = gateway_id AND grantor = executor_id
            AND NOT admin_option AND NOT inherit_option AND set_option)
          -- PostgreSQL records a non-superuser creator's automatic ADMIN-only edge.
          OR (member = executor_id AND grantor = bootstrap_grantor
            AND admin_option AND NOT inherit_option AND NOT set_option)
        )
      )
    ) THEN
      RAISE EXCEPTION 'Existing scoped role memberships do not match: %', workload;
    END IF;

    IF EXISTS (
      SELECT FROM pg_shdepend
      WHERE refclassid = 'pg_authid'::regclass AND refobjid = workload_id
        AND deptype IN ('o', 'a', 'i', 'r')
    ) THEN
      RAISE EXCEPTION 'Existing scoped role has an object dependency: %', workload;
    END IF;
  END LOOP;
END;
$role_setup$;

COMMIT;
`
  const sha256 = createHash('sha256').update(body).digest('hex')
  return {
    sql: `-- Generated from ${manifestPath} by scripts/db-roles/render.ts.
-- SQL body SHA-256: ${sha256}
${body}`,
    sha256,
  }
}

export function checkedArtifacts(input: unknown, generated: string, migration: string): string[] {
  const { sql } = renderSql(input)
  return [
    ...(sql === generated ? [] : [`${generatedPath} differs from the role manifest`]),
    ...(sql === migration ? [] : [`${migrationPath} differs from the role manifest`]),
  ]
}

function main(args: string[]) {
  if (args.length > 1 || (args.length === 1 && args[0] !== '--check')) {
    throw new Error('Usage: render.ts [--check]')
  }
  const input: unknown = JSON.parse(readFileSync(resolve(repository, manifestPath), 'utf8'))
  // The original migration only creates roles. Later grants have their own versioned renderer.
  const { legacyPolicyRoleNarrowing: _policyOverlay, centralWorkloadAccess: _centralOverlay,
    retainedColumnGrants: _columnOverlay, ...current } =
    z.object({
      activeObjectGrants: z.array(z.unknown()),
      legacyPolicyRoleNarrowing: z.array(z.unknown()).optional(),
      centralWorkloadAccess: z.unknown().optional(),
      retainedColumnGrants: z.unknown().optional(),
    })
      .passthrough().parse(input)
  const manifest = manifestSchema.parse({ ...current, activeObjectGrants: [] })
  for (const { source } of manifest.proposedConsumers) {
    if (source.split('/').some((part) => part === '..' || part === '.') || !existsSync(resolve(repository, source))) {
      throw new Error(`Proposed consumer has no source file: ${source}`)
    }
  }
  const { sql, sha256 } = renderSql(manifest)
  const generated = resolve(repository, generatedPath)
  if (args[0] === '--check') {
    const problems = checkedArtifacts(
      manifest,
      readFileSync(generated, 'utf8'),
      readFileSync(resolve(repository, migrationPath), 'utf8'),
    )
    if (problems.length > 0) throw new Error(problems.join('\n'))
  } else {
    writeFileSync(generated, sql)
  }
  process.stdout.write(`Scoped role SQL SHA-256 ${sha256}
`)
}

if (require.main === module) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Scoped role rendering failed')
    process.exitCode = 1
  }
}
