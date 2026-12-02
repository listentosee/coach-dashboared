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
  const [firstRole, secondRole] = roles
  const gateway = manifest.gatewayRole
  const createRoles = roles.map((role) =>
    `CREATE ROLE ${role} NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;`,
  )
  const body = [
    'BEGIN;',
    '',
    'DO $role_setup$',
    'BEGIN',
    "  IF pg_catalog.current_setting('server_version_num')::integer < 160000 THEN",
    "    RAISE EXCEPTION 'Scoped role setup requires PostgreSQL 16 or later';",
    '  END IF;',
    `  IF pg_catalog.to_regrole('${gateway}') IS NULL THEN`,
    "    RAISE EXCEPTION 'Scoped role setup requires the existing gateway role';",
    '  END IF;',
    `  IF pg_catalog.to_regrole('${firstRole}') IS NOT NULL OR pg_catalog.to_regrole('${secondRole}') IS NOT NULL THEN`,
    "    RAISE EXCEPTION 'Scoped role names must be unused before this migration';",
    '  END IF;',
    'END;',
    '$role_setup$;',
    '',
    ...createRoles,
    `GRANT ${roles.join(', ')} TO ${gateway} WITH ADMIN FALSE, INHERIT FALSE, SET TRUE;`,
    '',
    'COMMIT;',
    '',
  ].join('\n')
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
  const manifest = manifestSchema.parse(input)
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
