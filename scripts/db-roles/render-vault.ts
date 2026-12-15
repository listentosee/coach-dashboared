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
// Inputs for the already-applied scheduler-retirement and B6 renders.
export const historicalVaultManifest = {
  formatVersion: 1,
  migrationVersion: '20261203190900',
  gatewayRole: 'authenticator',
  definerOwner: 'postgres',
  audience: 'authenticated',
  issuers: {
    coach_app: { id: 'cee292e6-a611-4282-8b6d-04ae1c3f71f3', subject: 'e5b33835-4f37-46e6-96f2-397fe15c92b9' },
    coach_admin: { id: '4f54d39d-a664-4401-9440-cb3ccfb7e5c3', subject: '5dbdf99b-90f8-457e-bbc6-a02bee8700de' },
    coach_ingress: { id: 'c053a77e-5841-462f-bf1d-35c63d440b3e', subject: 'bd6b2755-98b8-42e3-aba8-ada6f16ac234' },
    coach_auth: { id: 'bac3f85a-3bc9-4ade-8677-11dc0027b950', subject: 'c30e9d00-14c6-4abc-bea4-f88360fa96e0' },
  },
  readers: {
    authAdminKey: { secretName: 'DB_SUPABASE_AUTH_ADMIN_KEY', roles: ['coach_auth'] },
    abstractEmail: { secretName: 'ABSTRACT_EMAIL_API_KEY', environmentVariable: 'ABSTRACT_EMAIL_API_KEY', roles: ['coach_app'] },
    adminCreationHash: { secretName: 'ADMIN_CREATION_KEY_HASH', environmentVariable: 'ADMIN_CREATION_KEY_HASH', roles: ['coach_ingress'] },
    archiveExecutionHash: { secretName: 'ARCHIVE_EXECUTION_KEY_HASH', environmentVariable: 'ARCHIVE_EXECUTION_KEY_HASH', roles: ['coach_admin'] },
    cybernuggetsSso: { secretName: 'CYBERNUGGETS_PARTNER_SECRET', environmentVariable: 'CYBERNUGGETS_PARTNER_SECRET', roles: ['coach_app'] },
    filloutEnrichment: { secretName: 'FILLOUT_API_KEY', environmentVariable: 'FILLOUT_API_KEY', roles: ['coach_app'] },
    filloutVerify: { secretName: 'FILLOUT_WEBHOOK_SECRET', environmentVariable: 'FILLOUT_WEBHOOK_SECRET', roles: ['coach_ingress'] },
    gamePlatformApi: { secretName: 'GAME_PLATFORM_API_TOKEN', environmentVariable: 'GAME_PLATFORM_API_TOKEN', roles: ['coach_app'] },
    gamePlatformSso: { secretName: 'GAME_PLATFORM_SSO_KEY', environmentVariable: 'GAME_PLATFORM_SSO_KEY', roles: ['coach_app'] },
    googleImage: { secretName: 'GOOGLE_API_KEY', environmentVariable: 'GOOGLE_API_KEY', roles: ['coach_app', 'coach_admin'] },
    internalAutomation: { secretName: 'INTERNAL_AUTOMATION_SECRET', environmentVariable: 'INTERNAL_AUTOMATION_SECRET', roles: ['coach_app', 'coach_ingress'] },
    mondayApi: { secretName: 'MONDAY_API_TOKEN', environmentVariable: 'MONDAY_API_TOKEN', roles: ['coach_app'] },
    sendgridMail: { secretName: 'SENDGRID_API_KEY', environmentVariable: 'SENDGRID_API_KEY', roles: ['coach_app', 'coach_admin'] },
    sendgridVerify: { secretName: 'SENDGRID_EVENT_WEBHOOK_TOKEN', environmentVariable: 'SENDGRID_EVENT_WEBHOOK_TOKEN', roles: ['coach_ingress'] },
    turnstileVerify: { secretName: 'TURNSTILE_SECRET_KEY', environmentVariable: 'TURNSTILE_SECRET_KEY', roles: ['coach_ingress'] },
    zohoClientId: { secretName: 'ZOHO_CLIENT_ID', environmentVariable: 'ZOHO_CLIENT_ID', roles: ['coach_app'] },
    zohoClientSecret: { secretName: 'ZOHO_CLIENT_SECRET', environmentVariable: 'ZOHO_CLIENT_SECRET', roles: ['coach_app'] },
    zohoRefreshToken: { secretName: 'ZOHO_REFRESH_TOKEN', environmentVariable: 'ZOHO_REFRESH_TOKEN', roles: ['coach_app'] },
    zohoVerify: { secretName: 'ZOHO_WEBHOOK_SECRET', environmentVariable: 'ZOHO_WEBHOOK_SECRET', roles: ['coach_ingress'] },
  },
}

export const historicalVaultWorkloadRoles = ['coach_admin', 'coach_app', 'coach_ingress', 'coach_auth'] as const
export const vaultWorkloadRoles = [...historicalVaultWorkloadRoles, 'coach_student'] as const
const historicalRoleSchema = z.enum(historicalVaultWorkloadRoles)
const roleSchema = z.enum(vaultWorkloadRoles)
const samlRoleMigrationVersion = '20261205120400'
const samlRoleMigration = 'supabase/migrations/' + samlRoleMigrationVersion + '_saml_vault_readers.sql'
const samlRoles = ['coach_admin', 'coach_app', 'coach_student'] as const
const samlReaders = {
  gamePlatformSamlKey: {
    secretName: 'GAME_PLATFORM_SAML_PRIVATE_KEY', environmentVariable: 'GAME_PLATFORM_SAML_PRIVATE_KEY', roles: samlRoles,
  },
  gamePlatformSamlCertificate: {
    secretName: 'GAME_PLATFORM_SAML_CERTIFICATE', environmentVariable: 'GAME_PLATFORM_SAML_CERTIFICATE', roles: samlRoles,
  },
}
const mondayMigrationVersion = '20261206180000'
const mondayMigrationPath = 'supabase/migrations/' + mondayMigrationVersion + '_monday_webhook_vault_reader.sql'
const mondayReaders = {
  mondayWebhookVerify: {
    secretName: 'MONDAY_WEBHOOK_SECRET', environmentVariable: 'MONDAY_WEBHOOK_SECRET', roles: ['coach_ingress'],
  },
}
const flashCtfMigrationVersion = '20261215010100'
const flashCtfMigrationPath = 'supabase/migrations/' + flashCtfMigrationVersion + '_flash_ctf_vault_reader.sql'
const flashCtfReaders = {
  gamePlatformCtfApi: {
    secretName: 'GAME_PLATFORM_CTF_API_TOKEN', environmentVariable: 'GAME_PLATFORM_CTF_API_TOKEN', roles: ['coach_app'],
  },
}
// Each later single-name grant ships as its own generated migration.
const addedReaderMigrations = [[mondayMigrationPath, mondayReaders], [flashCtfMigrationPath, flashCtfReaders]] as const
const studentRoleMigrationVersion = '20261205120350'
const studentRoleMigration = 'supabase/migrations/' + studentRoleMigrationVersion + '_coach_student_role.sql'
const issuerIdentity = z.object({ id: z.string().uuid(), subject: z.string().uuid() }).strict()
const secretName = z.string().regex(/^[A-Z][A-Z0-9_]*$/)
const readerSchema = z.object({
  secretName,
  environmentVariable: secretName.optional(),
  roles: z.array(historicalRoleSchema).min(1).refine((allowed) => new Set(allowed).size === allowed.length),
}).strict()
const historicalManifestFields = z.object({
  formatVersion: z.literal(1),
  migrationVersion: z.literal(migrationVersion),
  gatewayRole: z.literal('authenticator'),
  definerOwner: z.literal('postgres'),
  audience: z.literal('authenticated'),
  issuers: z.object({
    coach_admin: issuerIdentity, coach_app: issuerIdentity, coach_ingress: issuerIdentity, coach_auth: issuerIdentity,
  }).strict(),
  readers: z.record(z.string().regex(/^[a-z][a-zA-Z0-9]*$/), readerSchema),
}).strict()
const manifestSchema = historicalManifestFields.superRefine((manifest, context) => {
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
    if (new Set(Object.values(manifest.issuers).map((issuer) => issuer[field].toLowerCase())).size !== historicalVaultWorkloadRoles.length) {
      context.addIssue({ code: 'custom', path: ['issuers'], message: 'Duplicate workload issuer ' + field })
    }
  }
})

const liveManifestSchema = historicalManifestFields.extend({
  migrationVersion: z.literal(flashCtfMigrationVersion),
  readers: z.record(z.string().regex(/^[a-z][a-zA-Z0-9]*$/), readerSchema.extend({
    roles: z.array(roleSchema).min(1).refine((allowed) => new Set(allowed).size === allowed.length),
  })),
  issuers: historicalManifestFields.shape.issuers.extend({ coach_student: issuerIdentity }),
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

function readShippedReader(manifest: { issuers: Record<string, { id: string; subject: string }> }, baseline: string) {
  const definition = baseline.split('FUNCTION public.get_coach_secret(p_name text)')[1]
  const source = definition?.match(/^AS \$function\$([\s\S]*?)^\$function\$;/m)?.[1]
  if (!source) throw new Error('Missing shipped Vault reader definition')
  for (const [role, { id, subject }] of Object.entries(manifest.issuers)) {
    if (!source.includes("('" + role + "', 'https://kms.vercel.com/" + id + "', '" + subject + "')")) {
      throw new Error('Vault issuer differs from the shipped reader for ' + role)
    }
  }
  return source
}

export function historicalVaultReaderSource(input: unknown) {
  return readShippedReader(manifestSchema.parse(input), historicalSql().get(singleReaderMigration)!)
}

export function vaultReaderSource(input: unknown) {
  const manifest = liveManifestSchema.parse(input)
  const { coach_student, ...historicalIssuers } = manifest.issuers
  const expectedReaders = Object.entries({ ...historicalVaultManifest.readers, ...samlReaders, ...mondayReaders, ...flashCtfReaders }).sort()
  if (JSON.stringify(Object.entries(manifest.readers).sort()) !== JSON.stringify(expectedReaders)) {
    throw new Error('Live Vault allowlist differs from the shipped readers plus the approved SAML, Monday and Flash CTF readers')
  }
  const historical = historicalSql().get(singleReaderMigration)!
  readShippedReader(manifestSchema.parse({ ...historicalVaultManifest, issuers: historicalIssuers }), historical)
  for (const field of ['id', 'subject'] as const) {
    if (Object.values(historicalIssuers).some((issuer) => issuer[field].toLowerCase() === coach_student[field].toLowerCase())) {
      throw new Error('Duplicate workload issuer ' + field)
    }
  }
  const migration = readFileSync(resolve(repository, studentRoleMigration), 'utf8')
  if (!migration.includes("WHEN 'coach_student' THEN 'https://kms.vercel.com/" + coach_student.id + "'")) {
    throw new Error('Student Data API issuer differs from the forward migration')
  }
  const samlSql = readFileSync(resolve(repository, samlRoleMigration), 'utf8')
  const values = vaultAllowlistPairs({ readers: samlReaders })
    .map(([role, name]) => "  ('" + role + "', '" + name + "')").join(',\n')
  const expectedSamlSql = `BEGIN;

SET LOCAL search_path = pg_catalog;
LOCK TABLE public.coach_secret_allowlist IN SHARE ROW EXCLUSIVE MODE;

INSERT INTO public.coach_secret_allowlist (db_role, secret_name) VALUES
${values}
ON CONFLICT (db_role, secret_name) DO NOTHING;

GRANT EXECUTE ON FUNCTION public.get_coach_secret(text) TO coach_student;

COMMIT;
`
  if (samlSql !== expectedSamlSql) {
    throw new Error('SAML Vault allowlist or routine grant differs from the forward migration')
  }
  return readShippedReader(manifest, migration)
}

export function renderVaultSql(input: unknown) {
  const manifest = manifestSchema.parse(input)
  const baseline = historicalSql().get(singleReaderMigration)!
  readShippedReader(manifest, baseline)
  const previous = baseline.match(/expected_pairs jsonb := '([^']+)'::jsonb;/)?.[1]
  if (!previous) throw new Error('Missing shipped Vault allowlist')
  const previousPairs = z.array(z.tuple([historicalRoleSchema, secretName])).parse(JSON.parse(previous))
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

function renderAddedReaderSql(readers: Parameters<typeof vaultAllowlistPairs>[0]['readers']) {
  const [[role, name]] = vaultAllowlistPairs({ readers })
  return `-- Generated from ${manifestPath} by scripts/db-roles/render-vault.ts.
BEGIN;

SET LOCAL search_path = pg_catalog;

INSERT INTO public.coach_secret_allowlist (db_role, secret_name)
VALUES ('${role}', '${name}')
ON CONFLICT (db_role, secret_name) DO NOTHING;

COMMIT;
`
}

export function checkVaultArtifacts(input: unknown, generated: string, migration: string): string[] {
  const { sql } = renderVaultSql(input)
  return [
    ...(sql === generated ? [] : [generatedPath + ' differs from the Vault reader manifest']),
    ...(sql === migration ? [] : [migrationPath + ' differs from the Vault reader manifest']),
  ]
}

function writeMigration(sql: string, migration: string) {
  try {
    writeFileSync(migration, sql, { flag: 'wx' })
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw error
    if (readFileSync(migration, 'utf8') !== sql) {
      throw new Error('Refusing to overwrite an existing Vault reader migration. Use a new migration for a changed contract.')
    }
  }
}

export function writeVaultArtifacts(sql: string, generated: string, migration: string) {
  writeMigration(sql, migration)
  writeFileSync(generated, sql)
}

function main(args: string[]) {
  if (args.length > 1 || (args.length === 1 && args[0] !== '--check')) {
    throw new Error('Usage: render-vault.ts [--check]')
  }
  const manifest: unknown = JSON.parse(readFileSync(resolve(repository, manifestPath), 'utf8'))
  vaultReaderSource(manifest)
  const { sql, sha256 } = renderVaultSql(historicalVaultManifest)
  const generated = resolve(repository, generatedPath)
  const migration = resolve(repository, migrationPath)
  if (args[0] === '--check') {
    const problems = checkVaultArtifacts(historicalVaultManifest, readFileSync(generated, 'utf8'), readFileSync(migration, 'utf8'))
    for (const [path, readers] of addedReaderMigrations) {
      if (readFileSync(resolve(repository, path), 'utf8') !== renderAddedReaderSql(readers)) {
        problems.push(path + ' differs from the Vault reader manifest')
      }
    }
    if (problems.length > 0) throw new Error(problems.join('\n'))
  } else {
    writeVaultArtifacts(sql, generated, migration)
    for (const [path, readers] of addedReaderMigrations) {
      writeMigration(renderAddedReaderSql(readers), resolve(repository, path))
    }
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
