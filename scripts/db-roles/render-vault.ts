import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'

const repository = resolve(__dirname, '../..')
const manifestPath = 'deploy/db-roles/vault-readers.json'
const generatedPath = 'deploy/db-roles/coach_vault_readers.sql'
const migrationVersion = '20261203190900'
const migrationPath = 'supabase/migrations/' + migrationVersion + '_retire_scheduler_vault_entries.sql'
const singleReaderMigration = 'supabase/migrations/20261203183300_single_vault_reader.sql'
const retiredNames = ['CRON_SECRET', 'INTERNAL_SYNC_SECRET'] as const
const baselineMigration = 'supabase/migrations/20261202173000_prepare_named_vault_readers.sql'
const authMigration = 'supabase/migrations/20261203145911_auth_admin_workload.sql'
const historicalMigrations = [
  [baselineMigration, 'd47606b63f8ac983624159d740e76a1f44640539ab905111bbf35065b855f2ca'],
  [authMigration, 'a55eb5c06059e23cf6247c13fb1e1a652fc3075ddfd8359f99a269772b7249f6'],
  ['supabase/migrations/20261203160824_vault_env_secret_names.sql', '853a9ef2e2b5121d111de4aafd230d0e2e8096d3a6f6e1d17d732e373dbde487'],
  [singleReaderMigration, '300dc596eb0077859db29909bad2a8d5fd951ca56abbe5f013c45ac01228d8ca'],
] as const
export const vaultWorkloadRoles = ['coach_admin', 'coach_app', 'coach_ingress', 'coach_auth'] as const
const roleSchema = z.enum(vaultWorkloadRoles)
const issuerIdentity = z.object({ id: z.string().uuid(), subject: z.string().uuid() }).strict()
const secretName = z.string().regex(/^[A-Z][A-Z0-9_]*$/)
const readerSchema = z.object({
  secretName,
  environmentVariable: secretName.optional(),
  roles: z.array(roleSchema).min(1).refine((allowed) => new Set(allowed).size === allowed.length),
}).strict()
const manifestSchema = z.object({
  formatVersion: z.literal(1),
  migrationVersion: z.literal(migrationVersion),
  gatewayRole: z.literal('authenticator'),
  definerOwner: z.literal('postgres'),
  audience: z.literal('authenticated'),
  issuers: z.object({
    coach_admin: issuerIdentity, coach_app: issuerIdentity, coach_ingress: issuerIdentity, coach_auth: issuerIdentity,
  }).strict(),
  readers: z.record(z.string().regex(/^[a-z][a-zA-Z0-9]*$/), readerSchema),
}).strict().superRefine((manifest, context) => {
  const readers = Object.entries(manifest.readers)
  function issue(message: string) {
    context.addIssue({ code: 'custom', path: ['readers'], message })
  }
  if (readers.length !== 19 || readers.reduce((count, [, reader]) => count + reader.roles.length, 0) !== 22
    || new Set(readers.map(([, reader]) => reader.secretName)).size !== readers.length) {
    issue('Expected 19 distinct Vault names and 22 role/name pairs')
  }
  for (const [operation, reader] of readers) {
    if (operation === 'authAdminKey') {
      if (reader.secretName !== 'DB_SUPABASE_AUTH_ADMIN_KEY' || reader.environmentVariable !== undefined
        || reader.roles.length !== 1 || reader.roles[0] !== 'coach_auth') {
        issue('Invalid Auth Admin reader boundary')
      }
    } else if (reader.environmentVariable !== reader.secretName || reader.roles.includes('coach_auth')) {
      issue('Vault secret name must equal its environment variable and exclude coach_auth')
    }
  }
  if (!manifest.readers.authAdminKey) issue('Missing Auth Admin reader')
  for (const field of ['id', 'subject'] as const) {
    if (new Set(Object.values(manifest.issuers).map((issuer) => issuer[field].toLowerCase())).size !== vaultWorkloadRoles.length) {
      context.addIssue({ code: 'custom', path: ['issuers'], message: 'Duplicate workload issuer ' + field })
    }
  }
})

export function vaultAllowlistPairs(manifest: {
  readers: Record<string, { secretName: string; roles: readonly string[] }>
}) {
  return Object.values(manifest.readers).flatMap((reader) =>
    reader.roles.map((role): [string, string] => [role, reader.secretName]))
    .sort(([leftRole, leftName], [rightRole, rightName]) =>
      leftRole.localeCompare(rightRole, 'en') || leftName.localeCompare(rightName, 'en'))
}

function historicalSql() {
  return new Map<string, string>(historicalMigrations.map(([path, sha256]) => {
    const sql = readFileSync(resolve(repository, path), 'utf8')
    if (createHash('sha256').update(sql).digest('hex') !== sha256) {
      throw new Error('Shipped Vault migration changed: ' + path)
    }
    return [path, sql]
  }))
}

function readShippedReader(manifest: z.infer<typeof manifestSchema>, baseline: string) {
  const source = baseline.match(/^AS \$function\$([\s\S]*?)^\$function\$;/m)?.[1]
  if (!source) throw new Error('Missing shipped Vault reader definition')
  for (const [role, { id, subject }] of Object.entries(manifest.issuers)) {
    if (!source.includes("('" + role + "', 'https://kms.vercel.com/" + id + "', '" + subject + "')")) {
      throw new Error('Vault issuer differs from the shipped reader for ' + role)
    }
  }
  return source
}

export function vaultReaderSource(input: unknown) {
  return readShippedReader(manifestSchema.parse(input), historicalSql().get(singleReaderMigration)!)
}

export function renderVaultSql(input: unknown) {
  const manifest = manifestSchema.parse(input)
  const baseline = historicalSql().get(singleReaderMigration)!
  readShippedReader(manifest, baseline)
  const previous = baseline.match(/expected_pairs jsonb := '([^']+)'::jsonb;/)?.[1]
  if (!previous) throw new Error('Missing shipped Vault allowlist')
  const previousPairs = z.array(z.tuple([roleSchema, secretName])).parse(JSON.parse(previous))
  const retired = new Set<string>(retiredNames)
  const retainedPairs = previousPairs.filter(([role, name]) => role !== 'coach_ingress' || !retired.has(name))
  const nextPairs = vaultAllowlistPairs(manifest)
  if (previousPairs.length - retainedPairs.length !== 2 || JSON.stringify(nextPairs) !== JSON.stringify(retainedPairs)) {
    throw new Error('Vault manifest differs from the shipped allowlist beyond the two approved removals')
  }

  const names = retiredNames.map((name) => "'" + name + "'").join(', ')
  const body = `BEGIN;

SET LOCAL search_path = pg_catalog;

-- Serialize the retirement with other allowlist writes while allowing reads.
LOCK TABLE public.coach_secret_allowlist IN SHARE ROW EXCLUSIVE MODE;

DO $retire_scheduler$
DECLARE
  removed integer;
  expected_pairs jsonb := '${JSON.stringify(nextPairs)}'::jsonb;
BEGIN
  DELETE FROM public.coach_secret_allowlist
  WHERE db_role = 'coach_ingress' AND secret_name IN (${names});
  GET DIAGNOSTICS removed = ROW_COUNT;

  IF removed NOT IN (0, 2)
    OR (SELECT count(*) FROM public.coach_secret_allowlist) <> 22
    OR (SELECT count(DISTINCT secret_name) FROM public.coach_secret_allowlist) <> 19
    OR EXISTS (
      (SELECT db_role, secret_name FROM public.coach_secret_allowlist
       EXCEPT SELECT pair->>0, pair->>1 FROM jsonb_array_elements(expected_pairs) AS pair)
      UNION ALL
      (SELECT pair->>0, pair->>1 FROM jsonb_array_elements(expected_pairs) AS pair
       EXCEPT SELECT db_role, secret_name FROM public.coach_secret_allowlist)
    )
  THEN
    RAISE EXCEPTION 'Vault allowlist differs from the 22 approved role/name pairs after scheduler retirement';
  END IF;
END;
$retire_scheduler$;

COMMIT;
`
  const sha256 = createHash('sha256').update(body).digest('hex')
  const sql = '-- Generated from ' + manifestPath + ' by scripts/db-roles/render-vault.ts.\n'
    + '-- SQL body SHA-256: ' + sha256 + '\n' + body
  return { sql, sha256 }
}

export function checkVaultArtifacts(input: unknown, generated: string, migration: string): string[] {
  const { sql } = renderVaultSql(input)
  return [
    ...(sql === generated ? [] : [generatedPath + ' differs from the Vault reader manifest']),
    ...(sql === migration ? [] : [migrationPath + ' differs from the Vault reader manifest']),
  ]
}

export function writeVaultArtifacts(sql: string, generated: string, migration: string) {
  try {
    writeFileSync(migration, sql, { flag: 'wx' })
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw error
    if (readFileSync(migration, 'utf8') !== sql) {
      throw new Error('Refusing to overwrite an existing Vault reader migration. Use a new migration for a changed contract.')
    }
  }
  writeFileSync(generated, sql)
}

function main(args: string[]) {
  if (args.length > 1 || (args.length === 1 && args[0] !== '--check')) {
    throw new Error('Usage: render-vault.ts [--check]')
  }
  const manifest: unknown = JSON.parse(readFileSync(resolve(repository, manifestPath), 'utf8'))
  const { sql, sha256 } = renderVaultSql(manifest)
  const generated = resolve(repository, generatedPath)
  const migration = resolve(repository, migrationPath)
  if (args[0] === '--check') {
    const problems = checkVaultArtifacts(manifest, readFileSync(generated, 'utf8'), readFileSync(migration, 'utf8'))
    if (problems.length > 0) throw new Error(problems.join('\n'))
  } else {
    writeVaultArtifacts(sql, generated, migration)
  }
  process.stdout.write('Vault reader migration SQL SHA-256 ' + sha256 + '\n')
}

if (require.main === module) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Vault reader rendering failed')
    process.exitCode = 1
  }
}
