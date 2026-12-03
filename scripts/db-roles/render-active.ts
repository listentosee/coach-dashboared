import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'
import { centralWorkloadAccessSchema, renderCentralWorkloadAccess } from './render-central-workload'

const repository = resolve(__dirname, '../..')
const manifestPath = 'deploy/db-roles/coach-role-grants.json'
const version = '20261202213000'
const generatedPath = `deploy/db-roles/coach_active_grants_${version}.sql`
const migrationPath = `supabase/migrations/${version}_central_workload_access.sql`

const archivedMigrations = [
  '20261202174000_scope_job_worker_operations',
  '20261202175000_scope_game_dashboard_private_rows',
  '20261202180000_scope_job_enqueue',
  '20261202181000_scope_game_dashboard_coach_stats',
  '20261202182000_scope_game_stats_sync_runs',
  '20261202185000_scope_admin_announcement_drafts',
  '20261202190000_scope_admin_school_geography',
  '20261202191000_scope_admin_nice_seed',
  '20261202192000_scope_admin_season_archive',
  '20261202193000_scope_admin_message_read_status',
  '20261202194000_scope_analytics_share_links',
  '20261202195000_scope_email_conflict_indexes',
  '20261202200000_scope_message_admin_alert_queue',
  '20261202201000_scope_active_competitor_profile_id',
  '20261202202000_scope_read_competitor_profile_for_update',
  '20261202203000_scope_save_competitor_profile_from_link',
  '20261202204000_scope_competitor_participation_reservations',
  '20261202205000_scope_profile_update_onboarding',
  '20261202210000_scope_sendgrid_email_events',
  '20261202211000_scope_zoho_webhook_completion',
  '20261202212000_scope_fillout_surveys',
]

const identifier = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/)
const workload = z.enum(['coach_app', 'coach_admin', 'coach_ingress'])
const jobTable = z.enum(['job_queue_settings', 'job_worker_runs'])
const columnAcl = z.object({
  schema: z.literal('public'),
  object: jobTable,
  role: z.enum(['coach_app', 'coach_admin']),
  privilege: z.enum(['SELECT', 'INSERT', 'UPDATE']),
  columns: z.array(identifier).min(1).refine(columns => new Set(columns).size === columns.length),
}).strict()

// The catalog comparison API still accepts historical overlays. The current
// manifest uses retained column ACLs and the central workload matrix.
const historicalGrant = z.discriminatedUnion('kind', [
  columnAcl.extend({
    kind: z.literal('columns'),
    migrationVersion: z.string().regex(/^\d{14}$/),
    policy: z.object({
      name: identifier,
      predicate: z.discriminatedUnion('column', [
        z.object({ column: z.literal('id'), equals: z.literal(1) }).strict(),
        z.object({ column: z.literal('source'), equals: z.enum(['admin_manual', 'vercel_cron_secret']) }).strict(),
      ]),
    }).strict(),
  }),
  z.object({
    kind: z.literal('routine'),
    migrationVersion: z.string().regex(/^\d{14}$/),
    schema: z.literal('public'),
    object: identifier,
    role: workload,
    privilege: z.literal('EXECUTE'),
    arguments: z.array(z.enum(['boolean', 'integer', 'jsonb', 'text', 'text[]', 'uuid', 'uuid[]'])),
  }).strict(),
  z.object({
    kind: z.literal('storage_insert'),
    migrationVersion: z.string().regex(/^\d{14}$/),
    schema: z.literal('storage'),
    object: z.literal('objects'),
    role: z.literal('coach_app'),
    privilege: z.literal('INSERT'),
    policy: z.literal('zoho_webhook_insert_reserved_pdf'),
  }).strict(),
])

const activeGrantManifest = z.object({
  activeObjectGrants: z.array(historicalGrant),
  retainedColumnGrants: z.array(columnAcl).default([]),
  legacyPolicyRoleNarrowing: z.array(z.object({
    migrationVersion: z.literal('20261202174000'),
    schema: z.literal('public'),
    table: jobTable,
    name: identifier,
    role: z.enum(['authenticated', 'service_role']),
  }).strict()),
  centralWorkloadAccess: centralWorkloadAccessSchema.optional(),
})

export function parseActiveGrantManifest(input: unknown) {
  const manifest = activeGrantManifest.parse(input)
  const columnTargets = manifest.retainedColumnGrants.map(row => [row.object, row.role, row.privilege].join(':'))
  if (new Set(columnTargets).size !== columnTargets.length) throw new Error('Duplicate retained column ACL')
  return manifest
}

const digest = (body: string) => createHash('sha256').update(body).digest('hex')

export function renderActiveGrantsSql(input: unknown) {
  const manifest = parseActiveGrantManifest(input)
  if (manifest.activeObjectGrants.length) throw new Error('Current manifest contains a retired grant')
  if (!manifest.centralWorkloadAccess) throw new Error('Central workload grants are missing')
  const body = renderCentralWorkloadAccess(manifest.centralWorkloadAccess)
  const sha256 = digest(body)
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

function verifyArchivedMigrations() {
  for (const name of archivedMigrations) {
    const archive = readFileSync(resolve(repository, `deploy/db-roles/coach_active_grants_${name.slice(0, 14)}.sql`), 'utf8')
    const migration = readFileSync(resolve(repository, `supabase/migrations/${name}.sql`), 'utf8')
    const [, fingerprint, ...body] = migration.split('\n')
    if (archive !== migration || fingerprint !== `-- SQL body SHA-256: ${digest(body.join('\n'))}`) {
      throw new Error('Historical active grant artifacts differ for ' + name)
    }
  }
}

function main(args: string[]) {
  if (args.length > 1 || (args.length === 1 && args[0] !== '--check')) {
    throw new Error('Usage: render-active.ts [--check]')
  }
  verifyArchivedMigrations()
  const input: unknown = JSON.parse(readFileSync(resolve(repository, manifestPath), 'utf8'))
  const { sql, sha256 } = renderActiveGrantsSql(input)
  const migration = readFileSync(resolve(repository, migrationPath), 'utf8')
  const generated = resolve(repository, generatedPath)
  if (args[0] === '--check') {
    const problems = checkActiveGrantArtifacts(input, readFileSync(generated, 'utf8'), migration)
    if (problems.length) throw new Error(problems.join('\n'))
  } else {
    if (migration !== sql) throw new Error('Refusing to overwrite the central workload migration')
    writeFileSync(generated, sql)
  }
  process.stdout.write(`Active role grants ${version} SQL SHA-256 ${sha256}\n`)
}

if (require.main === module) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : 'Unable to render active grants') + '\n')
    process.exitCode = 1
  }
}
