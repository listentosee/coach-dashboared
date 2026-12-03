import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'
import { profileOnboardingDefinitions } from './render-profile-onboarding'
import { sendGridEventDefinition, sendGridEventRelationCheck } from './render-sendgrid-events'
import { centralWorkloadAccessSchema, renderCentralWorkloadAccess } from './render-central-workload'
import { renderFilloutSurveyGrants } from './render-fillout-surveys'
import { renderZohoWebhookGrants } from './render-zoho-webhook'

const repository = resolve(__dirname, '../..')
const manifestPath = 'deploy/db-roles/coach-role-grants.json'
const migrationVersion = '20261202174000'
const dashboardVersion = '20261202175000'
const enqueueVersion = '20261202180000'
const dashboardCoachStatsVersion = '20261202181000'
const gameStatsSyncVersion = '20261202182000'
const announcementDraftsVersion = '20261202185000'
const schoolGeoVersion = '20261202190000'
const niceSeedVersion = '20261202191000'
const seasonArchiveVersion = '20261202192000'
const messageReadStatusVersion = '20261202193000'
const analyticsShareVersion = '20261202194000'
const emailConflictVersion = '20261202195000'
const messageAlertQueueVersion = '20261202200000'
const profileLinkVersion = '20261202201000'
const profileFormReadVersion = '20261202202000'
const profileSaveVersion = '20261202203000'
const participationReservationVersion = '20261202204000'
const profileOnboardingVersion = '20261202205000'
const sendGridEventsVersion = '20261202210000'
const zohoWebhookVersion = '20261202211000'
const filloutSurveysVersion = '20261202212000'
const centralWorkloadVersion = '20261202213000'
const migrationNames = {
  [migrationVersion]: 'scope_job_worker_operations',
  [dashboardVersion]: 'scope_game_dashboard_private_rows',
  [enqueueVersion]: 'scope_job_enqueue',
  [dashboardCoachStatsVersion]: 'scope_game_dashboard_coach_stats',
  [gameStatsSyncVersion]: 'scope_game_stats_sync_runs',
  [announcementDraftsVersion]: 'scope_admin_announcement_drafts',
  [schoolGeoVersion]: 'scope_admin_school_geography',
  [niceSeedVersion]: 'scope_admin_nice_seed',
  [seasonArchiveVersion]: 'scope_admin_season_archive',
  [messageReadStatusVersion]: 'scope_admin_message_read_status',
  [analyticsShareVersion]: 'scope_analytics_share_links',
  [emailConflictVersion]: 'scope_email_conflict_indexes',
  [messageAlertQueueVersion]: 'scope_message_admin_alert_queue',
  [profileLinkVersion]: 'scope_active_competitor_profile_id',
  [profileFormReadVersion]: 'scope_read_competitor_profile_for_update',
  [profileSaveVersion]: 'scope_save_competitor_profile_from_link',
  [participationReservationVersion]: 'scope_competitor_participation_reservations',
  [profileOnboardingVersion]: 'scope_profile_update_onboarding',
  [sendGridEventsVersion]: 'scope_sendgrid_email_events',
  [zohoWebhookVersion]: 'scope_zoho_webhook_completion',
  [filloutSurveysVersion]: 'scope_fillout_surveys',
  [centralWorkloadVersion]: 'central_workload_access',
} as const
type MigrationVersion = keyof typeof migrationNames

function artifactPaths(version: MigrationVersion) {
  return {
    generatedPath: `deploy/db-roles/coach_active_grants_${version}.sql`,
    migrationPath: `supabase/migrations/${version}_${migrationNames[version]}.sql`,
  }
}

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
const dashboardGrant = z.object({
  ...grantCommon,
  migrationVersion: z.literal(dashboardVersion),
  kind: z.literal('routine'),
  object: z.literal('game_dashboard_private_rows'),
  privilege: z.literal('EXECUTE'),
  arguments: z.tuple([z.literal('uuid'), z.literal('uuid'), z.literal('uuid[]'), z.literal('text[]')]),
}).strict()
const enqueueGrant = z.object({
  ...grantCommon,
  migrationVersion: z.literal(enqueueVersion),
  kind: z.literal('routine'),
  object: z.enum(['job_enqueue_roster', 'job_enqueue_admin', 'job_enqueue_alert', 'job_enqueue_child']),
  privilege: z.literal('EXECUTE'),
  arguments: z.array(z.enum(['uuid', 'uuid[]', 'boolean', 'integer', 'text'])),
}).strict()
const gameStatsGrant = z.object({
  ...grantCommon,
  migrationVersion: z.literal(gameStatsSyncVersion),
  role: z.literal('coach_app'),
  kind: z.literal('routine'),
  object: z.enum(['game_stats_begin', 'game_stats_finish', 'game_stats_flash_plan']),
  privilege: z.literal('EXECUTE'),
  arguments: z.array(z.enum(['uuid', 'uuid[]', 'text[]', 'boolean', 'integer'])),
}).strict()
const announcementGrant = z.object({
  ...grantCommon,
  migrationVersion: z.literal(announcementDraftsVersion),
  role: z.literal('coach_admin'),
  kind: z.literal('routine'),
  object: z.enum(['announcement_admin_save_draft', 'announcement_admin_delete_draft', 'announcement_admin_history_stats']),
  privilege: z.literal('EXECUTE'),
  arguments: z.array(z.enum(['uuid', 'uuid[]', 'text'])),
}).strict()
const schoolGeoGrant = z.object({
  ...grantCommon,
  migrationVersion: z.literal(schoolGeoVersion),
  role: z.literal('coach_admin'),
  kind: z.literal('routine'),
  object: z.literal('admin_set_coach_school_geo'),
  privilege: z.literal('EXECUTE'),
  arguments: z.tuple([z.literal('uuid'), z.literal('uuid'), z.literal('jsonb')]),
  source: z.literal('app/api/admin/school-geo/[id]/route.ts'),
}).strict()
const niceSeedGrant = z.object({
  ...grantCommon,
  migrationVersion: z.literal(niceSeedVersion),
  role: z.literal('coach_admin'),
  kind: z.literal('routine'),
  object: z.literal('admin_seed_nice_work_roles'),
  privilege: z.literal('EXECUTE'),
  arguments: z.tuple([z.literal('uuid'), z.literal('jsonb')]),
  source: z.literal('app/api/admin/nice-framework/seed/route.ts'),
}).strict()
const seasonArchiveGrant = z.object({
  ...grantCommon,
  migrationVersion: z.literal(seasonArchiveVersion),
  role: z.literal('coach_admin'),
  kind: z.literal('routine'),
  object: z.literal('admin_run_season_archive'),
  privilege: z.literal('EXECUTE'),
  arguments: z.tuple([z.literal('uuid'), z.literal('text'), z.literal('boolean')]),
  source: z.literal('app/api/admin/archive/run-season/route.ts'),
}).strict()
const messageReadStatusGrant = z.object({
  ...grantCommon,
  migrationVersion: z.literal(messageReadStatusVersion),
  role: z.literal('coach_admin'),
  kind: z.literal('routine'),
  object: z.literal('admin_message_read_status'),
  privilege: z.literal('EXECUTE'),
  arguments: z.tuple([z.literal('uuid'), z.literal('uuid')]),
  source: z.literal('app/api/messaging/read-status/route.ts'),
}).strict()
const analyticsShareCommon = {
  ...grantCommon,
  migrationVersion: z.literal(analyticsShareVersion),
  kind: z.literal('routine'),
  privilege: z.literal('EXECUTE'),
  source: z.literal('lib/analytics/share-links.ts'),
}
const analyticsShareGrant = z.discriminatedUnion('object', [
  z.object({
    ...analyticsShareCommon,
    object: z.literal('admin_create_analytics_share_link'),
    role: z.literal('coach_admin'),
    arguments: z.tuple([z.literal('uuid'), z.literal('text'), z.literal('integer'), z.literal('integer')]),
  }).strict(),
  z.object({
    ...analyticsShareCommon,
    object: z.literal('analytics_share_link_redeem'),
    role: z.literal('coach_app'),
    arguments: z.tuple([z.literal('text')]),
  }).strict(),
])
const emailConflictGrant = z.object({
  ...grantCommon,
  migrationVersion: z.literal(emailConflictVersion),
  role: z.literal('coach_app'),
  kind: z.literal('routine'),
  object: z.literal('email_conflict_indexes'),
  privilege: z.literal('EXECUTE'),
  arguments: z.tuple([z.literal('uuid'), z.literal('text[]'), z.literal('uuid[]'), z.literal('uuid[]')]),
  source: z.literal('app/api/validation/email/route.ts'),
}).strict()
const messageAlertQueueGrant = z.object({
  ...grantCommon,
  migrationVersion: z.literal(messageAlertQueueVersion),
  role: z.literal('coach_app'),
  kind: z.literal('routine'),
  object: z.literal('message_queue_admin_alerts'),
  privilege: z.literal('EXECUTE'),
  arguments: z.tuple([z.literal('uuid'), z.literal('uuid')]),
  source: z.literal('app/api/messaging/conversations/[id]/messages/route.ts'),
}).strict()
const profileLinkGrant = z.object({
  ...grantCommon,
  migrationVersion: z.literal(profileLinkVersion),
  role: z.literal('coach_app'),
  kind: z.literal('routine'),
  object: z.literal('active_competitor_profile_id'),
  privilege: z.literal('EXECUTE'),
  arguments: z.tuple([z.literal('text')]),
  source: z.literal('lib/competitors/profile-update-token.ts'),
}).strict()
const profileFormReadGrant = z.object({
  ...grantCommon,
  migrationVersion: z.literal(profileFormReadVersion),
  role: z.literal('coach_app'),
  kind: z.literal('routine'),
  object: z.literal('read_competitor_profile_for_update'),
  privilege: z.literal('EXECUTE'),
  arguments: z.tuple([z.literal('text')]),
  source: z.literal('lib/competitors/profile-update-token.ts'),
}).strict()
const profileSaveGrant = z.object({
  ...grantCommon,
  migrationVersion: z.literal(profileSaveVersion),
  role: z.literal('coach_app'),
  kind: z.literal('routine'),
  object: z.literal('save_competitor_profile_from_link'),
  privilege: z.literal('EXECUTE'),
  arguments: z.tuple([z.literal('text'), z.literal('jsonb'), z.literal('text'), z.literal('boolean')]),
  source: z.literal('lib/competitors/profile-update-token.ts'),
}).strict()
const participationGrantCommon = {
  ...grantCommon,
  migrationVersion: z.literal(participationReservationVersion),
  role: z.literal('coach_app'),
  kind: z.literal('routine'),
  privilege: z.literal('EXECUTE'),
  source: z.literal('lib/competitors/participation-reservation.ts'),
}
const participationReservationGrant = z.discriminatedUnion('object', [
  z.object({
    ...participationGrantCommon,
    object: z.literal('reserve_competitor_participation'),
    arguments: z.tuple([z.literal('text'), z.literal('text'), z.literal('text')]),
  }).strict(),
  z.object({
    ...participationGrantCommon,
    object: z.literal('complete_competitor_participation'),
    arguments: z.tuple([z.literal('text'), z.literal('text')]),
  }).strict(),
  z.object({
    ...participationGrantCommon,
    object: z.literal('release_competitor_participation'),
    arguments: z.tuple([z.literal('text')]),
  }).strict(),
])
const profileOnboardingGrantCommon = {
  ...grantCommon,
  migrationVersion: z.literal(profileOnboardingVersion),
  role: z.literal('coach_app'),
  kind: z.literal('routine'),
  privilege: z.literal('EXECUTE'),
  source: z.literal('lib/jobs/handlers/profile-update-onboarding.ts'),
}
const profileOnboardingGrant = z.discriminatedUnion('object', [
  z.object({
    ...profileOnboardingGrantCommon,
    object: z.literal('read_profile_onboarding_job'),
    arguments: z.tuple([z.literal('uuid'), z.literal('integer')]),
  }).strict(),
  z.object({
    ...profileOnboardingGrantCommon,
    object: z.literal('record_profile_onboarding_coach'),
    arguments: z.tuple([z.literal('uuid'), z.literal('integer'), z.literal('integer'), z.literal('text'), z.literal('text')]),
  }).strict(),
  z.object({
    ...profileOnboardingGrantCommon,
    object: z.literal('complete_profile_onboarding_job'),
    arguments: z.tuple([z.literal('uuid'), z.literal('integer'), z.literal('integer'), z.literal('text'), z.literal('text'), z.literal('text'), z.literal('text')]),
  }).strict(),
  z.object({
    ...profileOnboardingGrantCommon,
    object: z.literal('record_profile_onboarding_failure'),
    arguments: z.tuple([z.literal('uuid'), z.literal('integer'), z.literal('text')]),
  }).strict(),
])
const sendGridEventsGrant = z.object({
  ...grantCommon,
  migrationVersion: z.literal(sendGridEventsVersion),
  role: z.literal('coach_ingress'),
  object: z.literal('record_sendgrid_email_events'),
  kind: z.literal('routine'),
  privilege: z.literal('EXECUTE'),
  arguments: z.tuple([z.literal('jsonb')]),
  source: z.literal('app/api/sendgrid/events/route.ts'),
}).strict()
const zohoWebhookGrantCommon = {
  ...grantCommon,
  migrationVersion: z.literal(zohoWebhookVersion),
  role: z.literal('coach_ingress'),
  kind: z.literal('routine'),
  privilege: z.literal('EXECUTE'),
  source: z.literal('app/api/zoho/webhook/route.ts'),
}
const zohoWebhookRoutineGrant = z.discriminatedUnion('object', [
  z.object({
    ...zohoWebhookGrantCommon,
    object: z.literal('admit_zoho_webhook_event'),
    arguments: z.tuple([z.literal('text'), z.literal('text')]),
  }).strict(),
  z.object({
    ...zohoWebhookGrantCommon,
    role: z.literal('coach_app'),
    object: z.literal('begin_zoho_agreement_completion'),
    arguments: z.tuple([z.literal('uuid'), z.literal('integer')]),
    source: z.literal('lib/jobs/handlers/zoho-agreement-completion.ts'),
  }).strict(),
  z.object({
    ...zohoWebhookGrantCommon,
    role: z.literal('coach_app'),
    object: z.literal('complete_zoho_agreement_job'),
    arguments: z.tuple([z.literal('uuid'), z.literal('integer')]),
    source: z.literal('lib/jobs/handlers/zoho-agreement-completion.ts'),
  }).strict(),
])
const zohoWebhookUploadGrant = z.object({
  ...zohoWebhookGrantCommon,
  schema: z.literal('storage'),
  role: z.literal('coach_app'),
  source: z.literal('lib/jobs/handlers/zoho-agreement-completion.ts'),
  kind: z.literal('storage_insert'),
  object: z.literal('objects'),
  privilege: z.literal('INSERT'),
  bucket: z.literal('signatures'),
  policy: z.literal('zoho_webhook_insert_reserved_pdf'),
}).strict()
const filloutSurveysGrantCommon = {
  ...grantCommon,
  migrationVersion: z.literal(filloutSurveysVersion),
  kind: z.literal('routine'),
  privilege: z.literal('EXECUTE'),
}
const filloutSurveysGrant = z.discriminatedUnion('object', [
  z.object({
    ...filloutSurveysGrantCommon,
    role: z.literal('coach_ingress'),
    object: z.literal('record_fillout_surveys'),
    arguments: z.tuple([z.literal('jsonb')]),
    source: z.literal('app/api/certificates/fillout/webhook/route.ts'),
  }).strict(),
  z.object({
    ...filloutSurveysGrantCommon,
    role: z.literal('coach_app'),
    object: z.literal('begin_fillout_survey_enrichment'),
    arguments: z.tuple([z.literal('uuid'), z.literal('integer')]),
    source: z.literal('lib/jobs/handlers/fillout-survey-enrichment.ts'),
  }).strict(),
  z.object({
    ...filloutSurveysGrantCommon,
    role: z.literal('coach_app'),
    object: z.literal('complete_fillout_survey_enrichment'),
    arguments: z.tuple([z.literal('uuid'), z.literal('integer'), z.literal('text'), z.literal('text'),
      z.literal('jsonb'), z.literal('text')]),
    source: z.literal('lib/jobs/handlers/fillout-survey-enrichment.ts'),
  }).strict(),
])
const legacyPolicyRoleNarrowing = z.object({
  migrationVersion: z.literal(migrationVersion),
  schema: z.literal('public'),
  table: z.enum(['job_queue_settings', 'job_worker_runs']),
  name: identifier,
  role: z.enum(['authenticated', 'service_role']),
}).strict()
const activeGrantManifest = z.object({
  activeObjectGrants: z.array(z.union([columnGrant, routineGrant, dashboardGrant, enqueueGrant, gameStatsGrant, announcementGrant, schoolGeoGrant, niceSeedGrant, seasonArchiveGrant, messageReadStatusGrant, analyticsShareGrant, emailConflictGrant, messageAlertQueueGrant, profileLinkGrant, profileFormReadGrant, profileSaveGrant, participationReservationGrant, profileOnboardingGrant, sendGridEventsGrant, zohoWebhookRoutineGrant, zohoWebhookUploadGrant, filloutSurveysGrant])),
  legacyPolicyRoleNarrowing: z.array(legacyPolicyRoleNarrowing),
  centralWorkloadAccess: centralWorkloadAccessSchema.optional(),
})
export type ActiveGrant = z.infer<typeof activeGrantManifest>['activeObjectGrants'][number]
export type LegacyPolicyRoleNarrowing = z.infer<typeof legacyPolicyRoleNarrowing>

const signatures: Record<z.infer<typeof routineGrant>['object'], readonly string[]> = {
  job_worker_claim: ['integer'],
  job_worker_succeed: ['uuid', 'integer', 'jsonb'],
  job_worker_fail: ['uuid', 'integer', 'text', 'integer'],
  job_worker_prune_succeeded: ['uuid'],
}
const enqueueContracts: Record<z.infer<typeof enqueueGrant>['object'], { arguments: string[]; roles: string[] }> = {
  job_enqueue_roster: { arguments: ['uuid', 'uuid', 'uuid', 'uuid[]', 'boolean'], roles: ['coach_app', 'coach_admin'] },
  job_enqueue_admin: { arguments: ['uuid', 'text', 'uuid', 'boolean', 'integer', 'boolean', 'uuid'], roles: ['coach_admin'] },
  job_enqueue_alert: { arguments: ['uuid', 'uuid'], roles: ['coach_app'] },
  job_enqueue_child: { arguments: ['uuid', 'integer', 'uuid'], roles: ['coach_app'] },
}
const gameStatsSignatures: Record<z.infer<typeof gameStatsGrant>['object'], readonly string[]> = {
  game_stats_begin: ['uuid', 'boolean', 'boolean'],
  game_stats_finish: ['uuid', 'uuid', 'boolean', 'integer', 'integer'],
  game_stats_flash_plan: ['uuid', 'uuid', 'text[]', 'uuid[]'],
}
const announcementSignatures: Record<z.infer<typeof announcementGrant>['object'], readonly string[]> = {
  announcement_admin_save_draft: ['uuid', 'uuid', 'text', 'text', 'text'],
  announcement_admin_delete_draft: ['uuid', 'uuid'],
  announcement_admin_history_stats: ['uuid', 'uuid[]'],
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
  const dashboardRoles = new Set<string>()
  const enqueueGrants = new Set<string>()
  const gameStatsGrants = new Set<string>()
  const announcementGrants = new Set<string>()
  let schoolGeoGrantCount = 0
  let niceSeedGrantCount = 0
  let seasonArchiveGrantCount = 0
  let messageReadStatusGrantCount = 0
  const analyticsShareGrants = new Set<string>()
  let emailConflictGrantCount = 0
  let messageAlertQueueGrantCount = 0
  let profileLinkGrantCount = 0
  let profileFormReadGrantCount = 0
  let profileSaveGrantCount = 0
  const participationReservationGrants = new Set<string>()
  const profileOnboardingGrants = new Set<string>()
  let sendGridEventsGrantCount = 0
  const zohoWebhookGrants = new Set<string>()
  const filloutSurveysGrants = new Set<string>()
  for (const grant of contract.activeObjectGrants) {
    if (grant.migrationVersion === filloutSurveysVersion) {
      if (filloutSurveysGrants.has(grant.object)) throw new Error('Duplicate Fillout survey grant: ' + grant.object)
      filloutSurveysGrants.add(grant.object)
      continue
    }
    if (grant.migrationVersion === zohoWebhookVersion) {
      if (zohoWebhookGrants.has(grant.object)) throw new Error('Duplicate Zoho webhook grant: ' + grant.object)
      zohoWebhookGrants.add(grant.object)
      continue
    }
    if (grant.migrationVersion === sendGridEventsVersion) {
      sendGridEventsGrantCount++
      continue
    }
    if (grant.migrationVersion === profileOnboardingVersion) {
      if (profileOnboardingGrants.has(grant.object)) throw new Error('Duplicate profile onboarding grant: ' + grant.object)
      profileOnboardingGrants.add(grant.object)
      continue
    }
    if (grant.migrationVersion === participationReservationVersion) {
      if (participationReservationGrants.has(grant.object)) throw new Error('Duplicate participation reservation grant: ' + grant.object)
      participationReservationGrants.add(grant.object)
      continue
    }
    if (grant.migrationVersion === profileSaveVersion) {
      profileSaveGrantCount++
      continue
    }
    if (grant.migrationVersion === profileFormReadVersion) {
      profileFormReadGrantCount++
      continue
    }
    if (grant.migrationVersion === profileLinkVersion) {
      profileLinkGrantCount++
      continue
    }
    if (grant.migrationVersion === messageAlertQueueVersion) {
      messageAlertQueueGrantCount++
      continue
    }
    if (grant.migrationVersion === emailConflictVersion) {
      emailConflictGrantCount++
      continue
    }
    if (grant.migrationVersion === analyticsShareVersion) {
      if (analyticsShareGrants.has(grant.object)) throw new Error('Duplicate analytics share grant: ' + grant.object)
      analyticsShareGrants.add(grant.object)
      continue
    }
    if (grant.migrationVersion === messageReadStatusVersion) {
      messageReadStatusGrantCount++
      continue
    }
    if (grant.migrationVersion === seasonArchiveVersion) {
      seasonArchiveGrantCount++
      continue
    }
    if (grant.migrationVersion === niceSeedVersion) {
      niceSeedGrantCount++
      continue
    }
    if (grant.migrationVersion === schoolGeoVersion) {
      schoolGeoGrantCount++
      continue
    }
    if (grant.migrationVersion === announcementDraftsVersion) {
      if (announcementGrants.has(grant.object)
        || grant.arguments.join(',') !== announcementSignatures[grant.object].join(',')) {
        throw new Error('Unexpected announcement mailer routine grant: ' + grant.object)
      }
      announcementGrants.add(grant.object)
      continue
    }
    if (grant.migrationVersion === gameStatsSyncVersion) {
      if (gameStatsGrants.has(grant.object) || grant.arguments.join(',') !== gameStatsSignatures[grant.object].join(',')) {
        throw new Error('Unexpected Game Platform stats routine grant: ' + grant.object)
      }
      gameStatsGrants.add(grant.object)
      continue
    }
    if (grant.migrationVersion === enqueueVersion) {
      const key = grant.object + ':' + grant.role
      const expected = enqueueContracts[grant.object]
      if (enqueueGrants.has(key) || !expected.roles.includes(grant.role)
        || expected.arguments.join(',') !== grant.arguments.join(',')) {
        throw new Error('Unexpected enqueue routine grant: ' + key)
      }
      enqueueGrants.add(key)
      continue
    }
    if (grant.migrationVersion === dashboardVersion) {
      if (dashboardRoles.has(grant.role)) throw new Error('Duplicate dashboard grant: ' + grant.role)
      dashboardRoles.add(grant.role)
      continue
    }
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
  if (gameStatsGrants.size !== 3) throw new Error('The active Game Platform stats grants are incomplete')
  if (emailConflictGrantCount !== 1) throw new Error('Email conflict indexes require exactly one fixed app routine grant')
  if (messageAlertQueueGrantCount !== 1) throw new Error('Message alert queue requires exactly one fixed app routine grant')
  if (profileLinkGrantCount !== 1) throw new Error('Profile link lookup requires exactly one fixed app routine grant')
  if (profileFormReadGrantCount !== 1) throw new Error('Profile form read requires exactly one fixed app routine grant')
  if (profileSaveGrantCount !== 1) throw new Error('Profile link save requires exactly one fixed app routine grant')
  if (filloutSurveysGrants.size !== 3) throw new Error('The Fillout survey routine grants are incomplete')
  if (zohoWebhookGrants.size !== 4) throw new Error('The Zoho webhook routine and Storage grants are incomplete')
  if (sendGridEventsGrantCount !== 1) throw new Error('SendGrid events require exactly one fixed ingress routine grant')
  if (profileOnboardingGrants.size !== 4) throw new Error('The claimed profile onboarding grants are incomplete')
  if (participationReservationGrants.size !== 3) throw new Error('The participation reservation grants are incomplete')
  if (analyticsShareGrants.size !== 2) throw new Error('The active analytics share grants are incomplete')
  if (messageReadStatusGrantCount !== 1) throw new Error('Message read status requires exactly one fixed admin routine grant')
  if (seasonArchiveGrantCount !== 1) throw new Error('Season archive requires exactly one fixed admin routine grant')
  if (niceSeedGrantCount !== 1) throw new Error('NICE seed requires exactly one fixed admin routine grant')
  if (schoolGeoGrantCount !== 1) throw new Error('School geography requires exactly one fixed admin routine grant')
  if (announcementGrants.size !== 3) throw new Error('The active announcement mailer grants are incomplete')
  if (enqueueGrants.size !== 5) throw new Error('The active enqueue routine grants are incomplete')
  if (dashboardRoles.size !== 2) throw new Error('Dashboard routine requires exactly the app and admin grants')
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
  if (grant.kind !== 'columns') throw new Error('This grant requires its scoped renderer')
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

const dashboardSignature = 'public.game_dashboard_private_rows(uuid, uuid, uuid[], text[])'

function renderDashboardFunction(coachStats: boolean) {
  return `CREATE OR REPLACE FUNCTION public.game_dashboard_private_rows(
  p_actor uuid,
  p_coach_context uuid,
  p_competitor_ids uuid[],
  p_synced_ids text[]
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $dashboard$
DECLARE
  caller_role text := pg_catalog.current_setting('role', true);
  actor_role text;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR caller_role IS NULL OR caller_role NOT IN ('coach_app', 'coach_admin')
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Dashboard scope denied';
  END IF;

  SELECT profile.role INTO actor_role FROM public.profiles profile WHERE profile.id = p_actor;
  IF caller_role = 'coach_app' THEN
    IF actor_role IS DISTINCT FROM 'coach' OR (p_coach_context IS NOT NULL AND p_coach_context <> p_actor) THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Dashboard scope denied';
    END IF;
  ELSIF actor_role IS DISTINCT FROM 'admin' OR (
    p_coach_context IS NOT NULL AND NOT EXISTS (
      SELECT FROM public.profiles selected WHERE selected.id = p_coach_context AND selected.role = 'coach'
    )
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Dashboard scope denied';
  END IF;

  RETURN (
    WITH roster AS MATERIALIZED (
      SELECT competitor.id, competitor.game_platform_id
      FROM public.competitors competitor
      WHERE competitor.id = ANY(p_competitor_ids)
        AND CASE WHEN caller_role = 'coach_app' THEN competitor.coach_id = p_actor
          ELSE p_coach_context IS NULL OR competitor.coach_id = p_coach_context END
    ),
    events AS (
      SELECT event.id, event.synced_user_id, event.event_id, event.flash_ctf_name,
        event.challenges_solved, event.points_earned, event.max_points_possible, event.rank,
        event.started_at,
        CASE pg_catalog.jsonb_typeof(event.raw_payload)
          WHEN 'object' THEN event.raw_payload
          WHEN 'string' THEN CASE
            WHEN pg_catalog.pg_input_is_valid(event.raw_payload #>> '{}', 'jsonb')
              THEN (event.raw_payload #>> '{}')::jsonb
          END
        END AS payload
      FROM public.game_platform_flash_ctf_events event
      JOIN roster ON event.synced_user_id = roster.id::text
        AND roster.game_platform_id = roster.id::text
      WHERE event.synced_user_id = ANY(p_synced_ids)
        AND EXISTS (
          SELECT FROM public.game_platform_profiles binding
          WHERE binding.competitor_id = roster.id AND binding.synced_user_id = roster.id::text
            AND binding.metactf_role = 'user' AND binding.metactf_user_id > 0
        )
      ORDER BY event.started_at DESC, event.id
      LIMIT 1000
    ),
    last_sync AS (
      SELECT COALESCE(
        (SELECT pg_catalog.max(run.completed_at) FROM public.game_platform_sync_runs run
          WHERE run.status = 'completed'),
        (SELECT COALESCE(run.completed_at, run.started_at) FROM public.game_platform_sync_runs run
          ORDER BY run.started_at DESC, run.id LIMIT 1)
      ) AS synced_at
    )
    SELECT pg_catalog.jsonb_build_object(
      'lastSyncAt', (SELECT pg_catalog.to_char(synced_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') FROM last_sync),
      'stats', ${coachStats ? '' : "CASE WHEN caller_role = 'coach_admin' THEN "}COALESCE((
        SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'competitor_id', stat.competitor_id,
          'challenges_completed', stat.challenges_completed,
          'monthly_ctf_challenges', stat.monthly_ctf_challenges,
          'last_activity', stat.last_activity
        ) ORDER BY stat.competitor_id)
        FROM (
          SELECT row.competitor_id, row.challenges_completed, row.monthly_ctf_challenges, row.last_activity
          FROM public.game_platform_stats row JOIN roster ON roster.id = row.competitor_id
          ORDER BY row.competitor_id
          LIMIT 1000
        ) stat
      ), '[]'::jsonb)${coachStats ? '' : " ELSE '[]'::jsonb END"},
      'flashEvents', COALESCE((
        SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'synced_user_id', event.synced_user_id,
          'event_id', event.event_id,
          'flash_ctf_name', event.flash_ctf_name,
          'challenges_solved', event.challenges_solved,
          'points_earned', event.points_earned,
          'max_points_possible', COALESCE(pg_catalog.to_jsonb(event.max_points_possible),
            CASE WHEN pg_catalog.jsonb_typeof(event.payload -> 'max_points_possible') = 'number'
              THEN event.payload -> 'max_points_possible' END),
          'rank', COALESCE(pg_catalog.to_jsonb(event.rank),
            CASE WHEN pg_catalog.jsonb_typeof(event.payload -> 'rank') = 'number' THEN event.payload -> 'rank' END),
          'started_at', event.started_at,
          'challenge_details', COALESCE((
            SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
              'challenge_title', CASE WHEN pg_catalog.jsonb_typeof(challenge.value -> 'challenge_title') = 'string'
                THEN challenge.value -> 'challenge_title' END,
              'challenge_category', CASE WHEN pg_catalog.jsonb_typeof(challenge.value -> 'challenge_category') = 'string'
                THEN challenge.value -> 'challenge_category' END,
              'challenge_points', CASE WHEN pg_catalog.jsonb_typeof(challenge.value -> 'challenge_points') = 'number'
                THEN challenge.value -> 'challenge_points' END,
              'timestamp_unix', CASE WHEN pg_catalog.jsonb_typeof(challenge.value -> 'timestamp_unix') = 'number' THEN
                CASE WHEN (challenge.value ->> 'timestamp_unix')::numeric BETWEEN -8640000000000 AND 8640000000000
                  THEN challenge.value -> 'timestamp_unix' END
              END
            ) ORDER BY challenge.ordinality)
            FROM pg_catalog.jsonb_array_elements(CASE
              WHEN pg_catalog.jsonb_typeof(event.payload -> 'challenge_solves') = 'array'
                THEN event.payload -> 'challenge_solves'
              ELSE '[]'::jsonb END) WITH ORDINALITY AS challenge(value, ordinality)
            WHERE pg_catalog.jsonb_typeof(challenge.value) = 'object'
          ), '[]'::jsonb)
        ) ORDER BY event.started_at DESC, event.id) FROM events event
      ), '[]'::jsonb)
    )
  );
END;
$dashboard$;`
}

function renderDashboardCoachStatsCorrection() {
  const before = renderDashboardFunction(false)
  const after = renderDashboardFunction(true)
  // PostgreSQL prosrc contains exactly the contents between the dollar quotes.
  const bodyHash = (definition: string) => createHash('sha256').update(definition.split('$dashboard$')[1]).digest('hex')
  return `BEGIN;

SET LOCAL search_path = pg_catalog;

DO $preflight$
DECLARE
  target oid := to_regprocedure('${dashboardSignature}');
  owner_role oid := 'postgres'::regrole;
  admitted oid[] := ARRAY['coach_app'::regrole::oid, 'coach_admin'::regrole::oid];
  subject oid;
BEGIN
  IF current_user <> 'postgres' OR target IS NULL OR NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid = target AND p.proowner = owner_role AND p.prokind = 'f'
      AND p.prorettype = 'jsonb'::regtype AND NOT p.proretset AND p.provolatile = 's'
      AND p.prosecdef AND p.proconfig = ARRAY['search_path=""']
      AND p.proargnames = ARRAY['p_actor','p_coach_context','p_competitor_ids','p_synced_ids']
      AND p.pronargdefaults = 0
      AND obj_description(p.oid, 'pg_proc') = 'coach-dashboard B3b scoped dashboard projection'
      AND encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex') IN ('${bodyHash(before)}', '${bodyHash(after)}')
  ) OR (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
    AND p.proname = 'game_dashboard_private_rows') <> 1
  THEN
    RAISE EXCEPTION 'Existing scoped dashboard routine does not match its reviewed definition';
  END IF;

  IF (SELECT count(*) FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) acl
    WHERE p.oid = target) <> 3
    OR (SELECT count(*) FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) acl
      WHERE p.oid = target AND acl.grantor = owner_role AND acl.privilege_type = 'EXECUTE'
        AND NOT acl.is_grantable AND acl.grantee = ANY(array_append(admitted, owner_role))) <> 3
  THEN
    RAISE EXCEPTION 'Existing scoped dashboard routine direct ACL does not match';
  END IF;

  FOREACH subject IN ARRAY ARRAY['anon'::regrole::oid, 'authenticated'::regrole::oid,
    'authenticator'::regrole::oid, 'service_role'::regrole::oid, 'coach_ingress'::regrole::oid,
    'coach_app'::regrole::oid, 'coach_admin'::regrole::oid]
  LOOP
    IF has_function_privilege(subject, target, 'EXECUTE') IS DISTINCT FROM (subject = ANY(admitted))
      OR has_function_privilege(subject, target, 'EXECUTE WITH GRANT OPTION')
    THEN
      RAISE EXCEPTION 'Existing scoped dashboard routine effective ACL does not match';
    END IF;
  END LOOP;
END;
$preflight$;

${after}

COMMIT;
`
}

function renderDashboardGrants(grants: ActiveGrant[]) {
  const signature = dashboardSignature
  const roles = grants.map((grant) => grant.role).sort().join(', ')
  return `BEGIN;

SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR EXISTS (
    SELECT FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname = 'game_dashboard_private_rows'
      AND (p.oid IS DISTINCT FROM to_regprocedure('${signature}')
        OR p.proowner <> 'postgres'::regrole
        OR obj_description(p.oid, 'pg_proc') IS DISTINCT FROM 'coach-dashboard B3b scoped dashboard projection')
  ) THEN
    RAISE EXCEPTION 'Scoped dashboard migration prerequisites do not match';
  END IF;
END;
$preflight$;

${renderDashboardFunction(false)}

REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION ${signature} TO ${roles};
COMMENT ON FUNCTION ${signature} IS 'coach-dashboard B3b scoped dashboard projection';

DO $acl$
DECLARE
  routine oid := '${signature}'::regprocedure;
  owner_role oid := 'postgres'::regrole;
  allowed oid[] := ARRAY['coach_admin'::regrole::oid, 'coach_app'::regrole::oid];
  admitted oid;
BEGIN
  FOREACH admitted IN ARRAY allowed LOOP
    IF NOT has_function_privilege(admitted, routine, 'EXECUTE')
      OR has_function_privilege(admitted, routine, 'EXECUTE WITH GRANT OPTION')
    THEN
      RAISE EXCEPTION 'Scoped dashboard routine effective ACL does not match';
    END IF;
  END LOOP;
  IF EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid = routine AND (acl.grantor <> owner_role OR (
      acl.grantee <> owner_role AND (acl.is_grantable OR acl.grantee <> ALL(allowed))
    ))
  ) THEN
    RAISE EXCEPTION 'Scoped dashboard routine direct ACL does not match';
  END IF;
END;
$acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
`
}

const enqueueSql = `-- The existing invoker enqueue routine resolves its job_queue row type by
-- name. Keep only the trusted catalog and application schemas before pg_temp.
CREATE OR REPLACE FUNCTION public.job_enqueue_roster(
  p_actor uuid, p_coach_context uuid, p_team_id uuid, p_competitor_ids uuid[], p_bulk boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $roster$
DECLARE
  caller_role text := pg_catalog.current_setting('role', true);
  actor_role text;
  admitted integer;
  task_name text;
  task_payload jsonb;
  inserted public.job_queue;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR caller_role IS NULL OR caller_role NOT IN ('coach_app', 'coach_admin')
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
  END IF;

  SELECT profile.role INTO actor_role FROM public.profiles profile WHERE profile.id = p_actor FOR SHARE;
  IF actor_role IS DISTINCT FROM (CASE WHEN caller_role = 'coach_app' THEN 'coach' ELSE 'admin' END)
    OR (caller_role = 'coach_app' AND p_actor IS DISTINCT FROM p_coach_context)
    OR (caller_role <> 'coach_app' AND p_bulk IS TRUE)
    OR p_bulk IS NULL
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
  END IF;
  PERFORM FROM public.profiles profile WHERE profile.id = p_coach_context AND profile.role = 'coach' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
  END IF;

  IF p_team_id IS NOT NULL THEN
    IF COALESCE(cardinality(p_competitor_ids), 0) <> 0 OR p_bulk THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
    END IF;
    PERFORM FROM public.teams team WHERE team.id = p_team_id AND team.coach_id = p_coach_context FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
    END IF;
    task_name := 'game_platform_onboard_coaches';
    task_payload := pg_catalog.jsonb_build_object('coachId', p_coach_context, 'source', 'manual');
  ELSE
    IF p_competitor_ids IS NULL OR cardinality(p_competitor_ids) = 0
      OR array_ndims(p_competitor_ids) IS DISTINCT FROM 1
      OR (NOT p_bulk AND cardinality(p_competitor_ids) <> 1)
    THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
    END IF;
    SELECT count(*) INTO admitted FROM (
      SELECT competitor.id FROM public.competitors competitor
      WHERE competitor.id = ANY(p_competitor_ids) AND competitor.coach_id = p_coach_context
        AND NULLIF(competitor.game_platform_id, '') IS NULL
      ORDER BY competitor.id FOR SHARE
    ) roster;
    IF admitted <> cardinality(p_competitor_ids) THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
    END IF;
    task_name := 'game_platform_onboard_competitors';
    task_payload := pg_catalog.jsonb_build_object('competitorIds', p_competitor_ids, 'coachId', p_coach_context,
      'onlyActive', p_bulk, 'source', CASE WHEN p_bulk THEN 'bulk_import' ELSE 'manual' END);
    IF NOT p_bulk THEN
      task_payload := task_payload || pg_catalog.jsonb_build_object('initiatedByUserId', p_actor);
    END IF;
  END IF;

  inserted := public.job_queue_enqueue(task_name, task_payload, pg_catalog.now(), 5);
  RETURN pg_catalog.jsonb_build_object('id', inserted.id, 'status', inserted.status);
END;
$roster$;

CREATE OR REPLACE FUNCTION public.job_enqueue_admin(
  p_actor uuid, p_task text, p_coach_id uuid, p_dry_run boolean, p_batch_size integer,
  p_force_all boolean, p_campaign_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $admin$
DECLARE
  task_payload jsonb;
  inserted public.job_queue;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator' OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_admin' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
  END IF;
  PERFORM FROM public.profiles profile WHERE profile.id = p_actor AND profile.role = 'admin' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
  END IF;

  CASE p_task
    WHEN 'game_platform_sync' THEN
      IF p_batch_size IS NOT NULL OR p_force_all IS NOT NULL OR p_campaign_id IS NOT NULL THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
      END IF;
      task_payload := pg_catalog.jsonb_build_object('dryRun', COALESCE(p_dry_run, false), 'coachId', p_coach_id);
    WHEN 'game_platform_totals_sweep' THEN
      IF p_batch_size <= 0 OR p_campaign_id IS NOT NULL THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
      END IF;
      task_payload := pg_catalog.jsonb_build_object('dryRun', COALESCE(p_dry_run, false), 'coachId', p_coach_id,
        'batchSize', COALESCE(p_batch_size, 100), 'forceAll', COALESCE(p_force_all, false));
    WHEN 'team_image_bulk_generate' THEN
      IF p_coach_id IS NOT NULL OR p_dry_run IS NOT NULL OR p_batch_size IS NOT NULL
        OR p_force_all IS NOT NULL OR p_campaign_id IS NOT NULL
      THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
      END IF;
      task_payload := pg_catalog.jsonb_build_object('requestedBy', p_actor);
    WHEN 'competitor_announcement_dispatch' THEN
      IF p_coach_id IS NOT NULL OR p_dry_run IS NOT NULL OR p_batch_size IS NOT NULL OR p_force_all IS NOT NULL THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
      END IF;
      PERFORM FROM public.competitor_announcement_campaigns campaign
      WHERE campaign.id = p_campaign_id AND campaign.created_by = p_actor AND campaign.status = 'pending'
      FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
      END IF;
      task_payload := pg_catalog.jsonb_build_object('campaignId', p_campaign_id);
    ELSE
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
  END CASE;

  IF p_coach_id IS NOT NULL THEN
    PERFORM FROM public.profiles profile WHERE profile.id = p_coach_id AND profile.role = 'coach' FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
    END IF;
  END IF;

  IF p_task = 'competitor_announcement_dispatch' THEN
    SELECT job.id, job.status INTO inserted.id, inserted.status FROM public.job_queue job
    WHERE job.task_type = p_task AND job.payload = task_payload AND job.status IN ('pending', 'running')
    ORDER BY job.created_at, job.id LIMIT 1;
    IF FOUND THEN RETURN pg_catalog.jsonb_build_object('id', inserted.id, 'status', inserted.status); END IF;
  END IF;

  inserted := public.job_queue_enqueue(p_task, task_payload, pg_catalog.now(), 5);
  RETURN pg_catalog.jsonb_build_object('id', inserted.id, 'status', inserted.status);
END;
$admin$;

CREATE OR REPLACE FUNCTION public.job_enqueue_alert(p_actor uuid, p_message_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $alert$
DECLARE
  inserted public.job_queue;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator' OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
  END IF;
  PERFORM FROM public.messages message
  JOIN public.admin_alert_queue pending ON pending.message_id = message.id
  JOIN public.profiles recipient ON recipient.id = pending.recipient_id AND recipient.role = 'admin'
  JOIN public.conversation_members member
    ON member.conversation_id = message.conversation_id AND member.user_id = pending.recipient_id
  WHERE message.id = p_message_id AND message.sender_id = p_actor AND message.high_priority IS TRUE
    AND pending.recipient_id <> p_actor
  ORDER BY pending.id LIMIT 1 FOR SHARE OF message, pending, recipient, member;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
  END IF;

  inserted := public.job_queue_enqueue('admin_alert_dispatch',
    pg_catalog.jsonb_build_object('roles', ARRAY['admin'], 'allowSms', false, 'force', true, 'windowMinutes', 5),
    pg_catalog.now(), 5);
  RETURN pg_catalog.jsonb_build_object('id', inserted.id, 'status', inserted.status);
END;
$alert$;

CREATE OR REPLACE FUNCTION public.job_enqueue_child(p_parent_id uuid, p_parent_attempt integer, p_target_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $child$
DECLARE
  parent public.job_queue;
  inserted public.job_queue;
  task_name text;
  task_payload jsonb;
  selected_teams jsonb;
  explicitly_selected boolean := false;
  has_image boolean;
  requested_by uuid;
  parent_coach_id uuid;
  prior_cursor uuid;
  expected_cursor uuid;
  batch_size integer;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app'
    OR p_target_id IS NULL OR p_parent_attempt IS NULL OR p_parent_attempt < 1
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
  END IF;
  SELECT * INTO parent FROM public.job_queue job
  WHERE job.id = p_parent_id AND job.status = 'running' AND job.attempts = p_parent_attempt
  FOR UPDATE;
  IF NOT FOUND OR pg_catalog.jsonb_typeof(parent.payload) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
  END IF;

  CASE parent.task_type
    WHEN 'team_image_bulk_generate' THEN
      selected_teams := parent.payload -> 'teamIds';
      IF selected_teams IS NOT NULL AND selected_teams <> 'null'::jsonb THEN
        IF pg_catalog.jsonb_typeof(selected_teams) IS DISTINCT FROM 'array' OR EXISTS (
          SELECT FROM pg_catalog.jsonb_array_elements(CASE WHEN pg_catalog.jsonb_typeof(selected_teams) = 'array'
            THEN selected_teams ELSE '[]'::jsonb END) team_id(value)
          WHERE pg_catalog.jsonb_typeof(team_id.value) IS DISTINCT FROM 'string'
            OR NOT pg_catalog.pg_input_is_valid(team_id.value #>> '{}', 'uuid')
        ) THEN
          RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
        END IF;
        explicitly_selected := pg_catalog.jsonb_array_length(selected_teams) > 0;
        IF explicitly_selected AND NOT EXISTS (
          SELECT FROM pg_catalog.jsonb_array_elements_text(selected_teams) team_id(value)
          WHERE team_id.value::uuid = p_target_id
        ) THEN
          RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
        END IF;
      END IF;
      IF parent.payload ->> 'requestedBy' IS NOT NULL THEN
        IF pg_catalog.jsonb_typeof(parent.payload -> 'requestedBy') IS DISTINCT FROM 'string'
          OR NOT pg_catalog.pg_input_is_valid(parent.payload ->> 'requestedBy', 'uuid')
        THEN
          RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
        END IF;
        requested_by := (parent.payload ->> 'requestedBy')::uuid;
      END IF;

      SELECT team.image_url IS NOT NULL INTO has_image FROM public.teams team
      WHERE team.id = p_target_id FOR UPDATE;
      IF NOT FOUND OR (has_image AND NOT explicitly_selected) OR EXISTS (
        SELECT FROM public.team_image_candidates candidate
        WHERE candidate.team_id = p_target_id AND candidate.status = 'pending'
      ) THEN RETURN NULL; END IF;

      task_name := 'team_image_generate';
      task_payload := pg_catalog.jsonb_build_object('teamId', p_target_id);
      IF parent.payload ? 'requestedBy' THEN
        task_payload := task_payload || pg_catalog.jsonb_build_object('requestedBy', requested_by);
      END IF;
      SELECT job.id, job.status INTO inserted.id, inserted.status FROM public.job_queue job
      WHERE job.task_type = task_name AND job.payload ->> 'teamId' = p_target_id::text
        AND job.status IN ('pending', 'running')
      ORDER BY job.created_at, job.id LIMIT 1;
      IF FOUND THEN RETURN pg_catalog.jsonb_build_object('id', inserted.id, 'status', inserted.status); END IF;

    WHEN 'game_platform_totals_sweep' THEN
      IF parent.payload -> 'forceAll' IS DISTINCT FROM 'true'::jsonb
        OR (parent.payload ->> 'batchSize' IS NOT NULL AND (
          pg_catalog.jsonb_typeof(parent.payload -> 'batchSize') IS DISTINCT FROM 'number'
          OR NOT pg_catalog.pg_input_is_valid(parent.payload ->> 'batchSize', 'integer')
        ))
        OR (parent.payload ->> 'dryRun' IS NOT NULL AND pg_catalog.jsonb_typeof(parent.payload -> 'dryRun') IS DISTINCT FROM 'boolean')
        OR (parent.payload ->> 'coachId' IS NOT NULL AND (
          pg_catalog.jsonb_typeof(parent.payload -> 'coachId') IS DISTINCT FROM 'string'
          OR NOT pg_catalog.pg_input_is_valid(parent.payload ->> 'coachId', 'uuid')
        ))
        OR (parent.payload ->> 'cursor' IS NOT NULL AND (
          pg_catalog.jsonb_typeof(parent.payload -> 'cursor') IS DISTINCT FROM 'object'
          OR pg_catalog.jsonb_typeof(parent.payload -> 'cursor' -> 'id') IS DISTINCT FROM 'string'
          OR NOT pg_catalog.pg_input_is_valid(parent.payload -> 'cursor' ->> 'id', 'uuid')
        ))
      THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
      END IF;

      batch_size := COALESCE((parent.payload ->> 'batchSize')::integer, 100);
      parent_coach_id := (parent.payload ->> 'coachId')::uuid;
      prior_cursor := (parent.payload -> 'cursor' ->> 'id')::uuid;
      -- PostgREST never returns more than 1,000 rows to the worker. A
      -- larger legacy batch can run once but cannot produce a continuation.
      IF batch_size < 1 OR batch_size > 1000 THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
      END IF;
      SELECT competitor.id INTO expected_cursor FROM public.competitors competitor
      WHERE competitor.game_platform_id IS NOT NULL AND (parent_coach_id IS NULL OR competitor.coach_id = parent_coach_id)
        AND (prior_cursor IS NULL OR competitor.id > prior_cursor)
      ORDER BY competitor.id OFFSET batch_size - 1 LIMIT 1 FOR SHARE;
      IF p_target_id IS DISTINCT FROM expected_cursor THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
      END IF;
      task_name := parent.task_type;
      task_payload := pg_catalog.jsonb_build_object('dryRun', COALESCE((parent.payload ->> 'dryRun')::boolean, false),
        'coachId', parent_coach_id, 'batchSize', batch_size, 'forceAll', true,
        'cursor', pg_catalog.jsonb_build_object('id', p_target_id));
      SELECT job.id, job.status INTO inserted.id, inserted.status FROM public.job_queue job
      WHERE job.task_type = task_name AND job.payload = task_payload AND job.status IN ('pending', 'running')
      ORDER BY job.created_at, job.id LIMIT 1;
      IF FOUND THEN RETURN pg_catalog.jsonb_build_object('id', inserted.id, 'status', inserted.status); END IF;
    ELSE
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
  END CASE;

  inserted := public.job_queue_enqueue(task_name, task_payload, pg_catalog.now(), 5);
  RETURN pg_catalog.jsonb_build_object('id', inserted.id, 'status', inserted.status);
END;
$child$;`

function renderEnqueueGrants(grants: ActiveGrant[]) {
  const marker = 'coach-dashboard B3c scoped job enqueue'
  const definitions = Object.entries(enqueueContracts).map(([name, contract]) => {
    const signature = `public.${name}(${contract.arguments.join(', ')})`
    const allowed = grants.filter((grant) => grant.object === name).map((grant) => grant.role).sort()
    return { name, signature, allowed }
  })
  const clauses = definitions.map(({ signature, allowed }) => `REVOKE ALL ON FUNCTION ${signature}
  FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION ${signature} TO ${allowed.join(', ')};
COMMENT ON FUNCTION ${signature} IS '${marker}';`).join('\n\n')
  const names = definitions.map(({ name }) => "'" + name + "'").join(', ')
  const signatures = definitions.map(({ signature }) => "to_regprocedure('" + signature + "')").join(', ')
  const expected = definitions.map(({ signature, allowed }) =>
    "('" + signature + "'::regprocedure, ARRAY[" + allowed.map((role) => "'" + role + "'::regrole::oid").join(', ') + '])',
  ).join(',\n    ')

  return `BEGIN;

SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid = to_regprocedure('public.job_queue_enqueue(text,jsonb,timestamp with time zone,integer)')
      AND p.proowner = 'postgres'::regrole AND p.prokind = 'f' AND NOT p.prosecdef
      AND p.prorettype = 'public.job_queue'::regtype AND NOT p.proretset
      AND p.proconfig IS NULL
  ) OR EXISTS (
    SELECT FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN (${names})
      AND (NOT COALESCE(p.oid = ANY(ARRAY[${signatures}]), false)
        OR p.proowner <> 'postgres'::regrole
        OR obj_description(p.oid, 'pg_proc') IS DISTINCT FROM '${marker}')
  )
  THEN
    RAISE EXCEPTION 'Scoped enqueue migration prerequisites do not match';
  END IF;
END;
$preflight$;

${enqueueSql}

${clauses}

DO $acl$
DECLARE
  contract record;
  owner_role oid := 'postgres'::regrole;
  subject oid;
BEGIN
  FOR contract IN SELECT * FROM (VALUES
    ${expected}
  ) items(signature, allowed) LOOP
    IF EXISTS (
      SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
      WHERE p.oid = contract.signature AND (acl.grantor <> owner_role OR (
        acl.grantee <> owner_role AND (acl.is_grantable OR acl.grantee <> ALL(contract.allowed))
      ))
    ) THEN
      RAISE EXCEPTION 'Scoped enqueue direct ACL does not match';
    END IF;
    FOREACH subject IN ARRAY ARRAY['anon'::regrole::oid, 'authenticated'::regrole::oid,
      'authenticator'::regrole::oid, 'service_role'::regrole::oid, 'coach_ingress'::regrole::oid,
      'coach_app'::regrole::oid, 'coach_admin'::regrole::oid] LOOP
      IF has_function_privilege(subject, contract.signature, 'EXECUTE') IS DISTINCT FROM (subject = ANY(contract.allowed))
        OR has_function_privilege(subject, contract.signature, 'EXECUTE WITH GRANT OPTION')
      THEN
        RAISE EXCEPTION 'Scoped enqueue effective ACL does not match';
      END IF;
    END LOOP;
  END LOOP;
END;
$acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
`
}

function gameStatsRunKey(handle: string) {
  return `pg_catalog.substr(pg_catalog.encode(pg_catalog.sha256(
    pg_catalog.convert_to('coach-dashboard/game-stats-run/v1', 'UTF8')
    || pg_catalog.uuid_send(${handle})
    || CASE WHEN p_coach_context IS NULL THEN pg_catalog.decode('00', 'hex')
      ELSE pg_catalog.decode('01', 'hex') || pg_catalog.uuid_send(p_coach_context) END
  ), 'hex'), 1, 32)::uuid`
}

const gameStatsRoleCheck = `session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app'`
const gameStatsDenied = `RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Game Platform sync scope denied';`

const gameStatsSyncSql = `-- The returned handle is separate from the stored primary key. A tagged and
-- domain-separated hash binds the derived key to the optional coach scope.
CREATE OR REPLACE FUNCTION public.game_stats_begin(p_coach_context uuid, p_wave boolean, p_read_history boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $begin_sync$
DECLARE
  run_handle uuid;
  run_id uuid;
  last_completed timestamptz;
BEGIN
  IF ${gameStatsRoleCheck} OR p_wave IS NULL OR p_read_history IS NULL THEN
    ${gameStatsDenied}
  END IF;
  IF p_coach_context IS NOT NULL THEN
    PERFORM FROM public.profiles coach WHERE coach.id = p_coach_context AND coach.role = 'coach' FOR SHARE;
    IF NOT FOUND THEN ${gameStatsDenied} END IF;
  END IF;

  run_handle := pg_catalog.gen_random_uuid();
  run_id := ${gameStatsRunKey('run_handle')};
  INSERT INTO public.game_platform_sync_runs (id, status, sync_type)
  VALUES (run_id, 'running', CASE WHEN p_wave THEN 'wave' ELSE 'incremental' END)
  ON CONFLICT (id) DO NOTHING;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Game Platform sync unavailable'; END IF;

  IF p_read_history AND NOT p_wave THEN
    SELECT run.completed_at INTO last_completed FROM public.game_platform_sync_runs run
    WHERE run.status = 'completed' AND run.sync_type <> 'wave'
    ORDER BY run.completed_at DESC NULLS FIRST LIMIT 1;
  END IF;
  RETURN pg_catalog.jsonb_build_object('handle', run_handle,
    'lastCompletedAt', pg_catalog.to_char(last_completed AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
END;
$begin_sync$;

CREATE OR REPLACE FUNCTION public.game_stats_finish(
  p_run_handle uuid, p_coach_context uuid, p_completed boolean, p_synced integer, p_failed integer
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $finish_sync$
DECLARE
  run_id uuid;
BEGIN
  IF ${gameStatsRoleCheck} OR p_run_handle IS NULL OR p_completed IS NULL
    OR (p_completed AND (p_synced IS NULL OR p_failed IS NULL OR p_synced < 0 OR p_failed < 0
      OR p_synced::bigint + p_failed::bigint > 1000))
    OR (NOT p_completed AND (p_synced IS NOT NULL OR p_failed IS NOT NULL))
  THEN
    ${gameStatsDenied}
  END IF;

  run_id := ${gameStatsRunKey('p_run_handle')};
  UPDATE public.game_platform_sync_runs run
  SET status = CASE WHEN p_completed THEN 'completed' ELSE 'failed' END,
      completed_at = CASE WHEN p_completed THEN pg_catalog.now() ELSE run.completed_at END,
      competitors_synced = CASE WHEN p_completed THEN p_synced ELSE run.competitors_synced END,
      competitors_failed = CASE WHEN p_completed THEN p_failed ELSE run.competitors_failed END,
      error_message = CASE WHEN p_completed THEN NULL ELSE 'Game Platform sync failed' END
  WHERE run.id = run_id AND run.status = 'running' AND run.sync_type IN ('incremental','wave');

  IF FOUND THEN RETURN true; END IF;
  IF EXISTS (
    SELECT FROM public.game_platform_sync_runs run
    WHERE run.id = run_id AND run.status IN ('completed','failed') AND run.sync_type IN ('incremental','wave')
  ) THEN RETURN false; END IF;
  ${gameStatsDenied}
END;
$finish_sync$;

CREATE OR REPLACE FUNCTION public.game_stats_flash_plan(
  p_run_handle uuid, p_coach_context uuid, p_event_names text[], p_competitor_ids uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $flash_plan$
DECLARE
  run_id uuid;
  admitted integer;
  persisted_synced_ids text[];
  has_new_event boolean;
  missing_indexes jsonb;
  event_name_count integer;
BEGIN
  IF ${gameStatsRoleCheck} OR p_run_handle IS NULL OR p_event_names IS NULL OR p_competitor_ids IS NULL
    OR COALESCE(pg_catalog.array_ndims(p_event_names), 1) <> 1
    OR COALESCE(pg_catalog.array_ndims(p_competitor_ids), 1) <> 1
    OR pg_catalog.cardinality(p_event_names) > 1000 OR pg_catalog.cardinality(p_competitor_ids) > 1000
    OR EXISTS (SELECT FROM pg_catalog.unnest(p_event_names) names(name)
      WHERE names.name IS NULL OR pg_catalog.octet_length(names.name) NOT BETWEEN 1 AND 1024)
  THEN
    ${gameStatsDenied}
  END IF;

  run_id := ${gameStatsRunKey('p_run_handle')};
  PERFORM FROM public.game_platform_sync_runs run
  WHERE run.id = run_id AND run.status = 'running' AND run.sync_type IN ('incremental','wave')
  FOR SHARE;
  IF NOT FOUND THEN ${gameStatsDenied} END IF;
  IF p_coach_context IS NOT NULL THEN
    PERFORM FROM public.profiles coach WHERE coach.id = p_coach_context AND coach.role = 'coach' FOR SHARE;
    IF NOT FOUND THEN ${gameStatsDenied} END IF;
  END IF;

  -- Resolve provider IDs from the current checked roster, in caller input
  -- order. An unlinked competitor contributes no missing index.
  SELECT count(competitor.id),
    pg_catalog.array_agg(NULLIF(competitor.game_platform_id, '') ORDER BY requested.ordinality)
  INTO admitted, persisted_synced_ids
  FROM pg_catalog.unnest(p_competitor_ids) WITH ORDINALITY requested(id, ordinality)
  JOIN public.competitors competitor ON competitor.id = requested.id
    AND (p_coach_context IS NULL OR competitor.coach_id = p_coach_context);
  IF admitted <> pg_catalog.cardinality(p_competitor_ids) THEN ${gameStatsDenied} END IF;

  event_name_count := pg_catalog.cardinality(p_event_names);
  IF event_name_count = 0 THEN
    RETURN pg_catalog.jsonb_build_object('hasNewEvent', false, 'missingIndexes', '[]'::jsonb);
  END IF;

  SELECT EXISTS (
    SELECT FROM pg_catalog.unnest(p_event_names) names(name) WHERE NOT EXISTS (
      SELECT FROM public.game_platform_flash_ctf_events event WHERE event.flash_ctf_name = names.name
    )
  ) INTO has_new_event;
  IF has_new_event THEN
    RETURN pg_catalog.jsonb_build_object('hasNewEvent', true, 'missingIndexes', '[]'::jsonb);
  END IF;

  -- Count every stored event, not only the sentinel names. The comparison
  -- uses the original name count, including duplicates.
  WITH counts AS (
    SELECT event.synced_user_id, count(*) AS total FROM public.game_platform_flash_ctf_events event
    WHERE event.synced_user_id = ANY(persisted_synced_ids)
    GROUP BY event.synced_user_id
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(requested.ordinality - 1 ORDER BY requested.ordinality), '[]'::jsonb)
  INTO missing_indexes
  FROM pg_catalog.unnest(persisted_synced_ids) WITH ORDINALITY requested(synced_id, ordinality)
  LEFT JOIN counts ON counts.synced_user_id = requested.synced_id
  WHERE requested.synced_id IS NOT NULL AND COALESCE(counts.total, 0) < event_name_count;

  RETURN pg_catalog.jsonb_build_object('hasNewEvent', false, 'missingIndexes', missing_indexes);
END;
$flash_plan$;`

function renderGameStatsSyncGrants(grants: ActiveGrant[]) {
  const marker = 'coach-dashboard B3e scoped game stats sync'
  const definitions = Object.entries(gameStatsSignatures).map(([name, arguments_]) => {
    const signature = `public.${name}(${arguments_.join(', ')})`
    const role = grants.find((grant) => grant.object === name)!.role
    return { name, signature, role }
  })
  const names = definitions.map(({ name }) => "'" + name + "'").join(', ')
  const existing = definitions.map(({ signature }) => "to_regprocedure('" + signature + "')").join(', ')
  const exact = definitions.map(({ signature }) => "'" + signature + "'::regprocedure").join(',\n    ')
  const acl = definitions.map(({ signature, role }) => `REVOKE ALL ON FUNCTION ${signature}
  FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION ${signature} TO ${role};
COMMENT ON FUNCTION ${signature} IS '${marker}';`).join('\n\n')

  return `BEGIN;

SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR EXISTS (
    SELECT FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN (${names})
      AND (NOT COALESCE(p.oid = ANY(ARRAY[${existing}]), false)
        OR p.proowner <> 'postgres'::regrole
        OR obj_description(p.oid, 'pg_proc') IS DISTINCT FROM '${marker}')
  ) THEN
    RAISE EXCEPTION 'Scoped Game Platform stats migration prerequisites do not match';
  END IF;
END;
$preflight$;

${gameStatsSyncSql}

${acl}

DO $acl$
DECLARE
  signature regprocedure;
  subject oid;
  owner_role oid := 'postgres'::regrole;
  worker_role oid := 'coach_app'::regrole;
BEGIN
  FOREACH signature IN ARRAY ARRAY[
    ${exact}
  ] LOOP
    IF EXISTS (
      SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
      WHERE p.oid = signature AND (acl.grantor <> owner_role OR acl.grantee NOT IN (owner_role, worker_role)
        OR (acl.grantee = worker_role AND acl.is_grantable))
    ) THEN
      RAISE EXCEPTION 'Scoped Game Platform stats direct ACL does not match';
    END IF;
    FOREACH subject IN ARRAY ARRAY['anon'::regrole::oid, 'authenticated'::regrole::oid,
      'authenticator'::regrole::oid, 'service_role'::regrole::oid, 'coach_ingress'::regrole::oid,
      'coach_app'::regrole::oid, 'coach_admin'::regrole::oid] LOOP
      IF has_function_privilege(subject, signature, 'EXECUTE') IS DISTINCT FROM (subject = worker_role)
        OR has_function_privilege(subject, signature, 'EXECUTE WITH GRANT OPTION')
      THEN
        RAISE EXCEPTION 'Scoped Game Platform stats effective ACL does not match';
      END IF;
    END LOOP;
  END LOOP;
END;
$acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
`
}

const announcementDenied = "RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Announcement admin scope denied';"
const renderAdminActorCheck = (denied: string) => `  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_admin'
  THEN
    ${denied}
  END IF;

  PERFORM FROM public.profiles profile WHERE profile.id = p_actor AND profile.role = 'admin' FOR SHARE;
  IF NOT FOUND THEN
    ${denied}
  END IF;`

const announcementAdminScope = renderAdminActorCheck(announcementDenied)

const announcementSql = `CREATE OR REPLACE FUNCTION public.announcement_admin_save_draft(
  p_actor uuid, p_draft_id uuid, p_subject text, p_body_markdown text, p_body_html text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $save_draft$
DECLARE
  saved_id uuid;
  saved_subject text;
BEGIN
${announcementAdminScope}

  IF p_subject IS NULL OR p_subject = '' OR p_body_markdown IS NULL OR p_body_markdown = '' OR p_body_html IS NULL THEN
    ${announcementDenied}
  END IF;

  IF p_draft_id IS NULL THEN
    INSERT INTO public.competitor_announcement_campaigns (subject, body_markdown, body_html, created_by, status)
    VALUES (p_subject, p_body_markdown, p_body_html, p_actor, 'draft')
    RETURNING id, subject INTO saved_id, saved_subject;
  ELSE
    UPDATE public.competitor_announcement_campaigns
    SET subject = p_subject, body_markdown = p_body_markdown, body_html = p_body_html
    WHERE id = p_draft_id AND status = 'draft'
    RETURNING id, subject INTO saved_id, saved_subject;
  END IF;
  IF NOT FOUND THEN
    ${announcementDenied}
  END IF;
  RETURN pg_catalog.jsonb_build_object('id', saved_id, 'subject', saved_subject);
END;
$save_draft$;

CREATE OR REPLACE FUNCTION public.announcement_admin_delete_draft(p_actor uuid, p_draft_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $delete_draft$
BEGIN
${announcementAdminScope}

  IF p_draft_id IS NULL THEN
    ${announcementDenied}
  END IF;
  DELETE FROM public.competitor_announcement_campaigns WHERE id = p_draft_id AND status = 'draft';
  RETURN true;
END;
$delete_draft$;

CREATE OR REPLACE FUNCTION public.announcement_admin_history_stats(p_actor uuid, p_campaign_ids uuid[])
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $history_stats$
DECLARE
  campaign_count integer := pg_catalog.cardinality(p_campaign_ids);
  result jsonb;
BEGIN
${announcementAdminScope}

  IF campaign_count IS NULL OR campaign_count > 50 OR pg_catalog.array_ndims(p_campaign_ids) > 1 THEN
    ${announcementDenied}
  END IF;

  WITH admitted AS MATERIALIZED (
    SELECT requested.id, requested.ordinality
    FROM pg_catalog.unnest(p_campaign_ids) WITH ORDINALITY AS requested(id, ordinality)
    JOIN public.competitor_announcement_campaigns campaign ON campaign.id = requested.id AND campaign.status <> 'draft'
  )
  SELECT CASE WHEN (SELECT count(DISTINCT admitted.id) FROM admitted) = campaign_count THEN (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'campaign_id', campaign.id,
      'total_recipients', stats.total_recipients,
      'total_unconfirmed', stats.total_unconfirmed,
      'total_delivered', stats.total_delivered,
      'total_bounced', stats.total_bounced,
      'total_dropped', stats.total_dropped,
      'total_blocked', stats.total_blocked,
      'total_skipped', stats.total_skipped,
      'total_opened', stats.total_opened,
      'total_clicked', stats.total_clicked
    ) ORDER BY campaign.ordinality), '[]'::jsonb)
    FROM admitted campaign
    CROSS JOIN LATERAL public.get_campaign_stats(campaign.id) AS stats
  ) END INTO result;
  IF result IS NULL THEN
    ${announcementDenied}
  END IF;
  RETURN result;
END;
$history_stats$;`

function renderAnnouncementGrants(grants: ActiveGrant[]) {
  const marker = 'coach-dashboard B3f scoped admin announcement mailer'
  const definitions = Object.entries(announcementSignatures).map(([name, arguments_]) => {
    const signature = `public.${name}(${arguments_.join(', ')})`
    const role = grants.find((grant) => grant.object === name)!.role
    return { name, signature, role }
  })
  const names = definitions.map(({ name }) => "'" + name + "'").join(', ')
  const existing = definitions.map(({ signature }) => "to_regprocedure('" + signature + "')").join(', ')
  const exact = definitions.map(({ signature }) => "'" + signature + "'::regprocedure").join(',\n    ')
  const acl = definitions.map(({ signature, role }) => `REVOKE ALL ON FUNCTION ${signature}
  FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION ${signature} TO ${role};
COMMENT ON FUNCTION ${signature} IS '${marker}';`).join('\n\n')

  return `BEGIN;

SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR EXISTS (
    SELECT FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN (${names})
      AND (NOT COALESCE(p.oid = ANY(ARRAY[${existing}]), false)
        OR p.proowner <> 'postgres'::regrole
        OR obj_description(p.oid, 'pg_proc') IS DISTINCT FROM '${marker}')
  ) OR NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid = to_regprocedure('public.get_campaign_stats(uuid)')
      AND p.proowner = 'postgres'::regrole AND p.prokind = 'f' AND p.prosecdef AND p.proretset
      AND p.provolatile = 's' AND p.prorettype = 'record'::regtype
      AND p.proargnames = ARRAY['p_campaign_id', 'total_recipients', 'total_unconfirmed', 'total_delivered',
        'total_bounced', 'total_dropped', 'total_blocked', 'total_skipped', 'total_opened', 'total_clicked']
  ) THEN
    RAISE EXCEPTION 'Scoped announcement mailer migration prerequisites do not match';
  END IF;
END;
$preflight$;

${announcementSql}

${acl}

DO $acl$
DECLARE
  signature regprocedure;
  subject oid;
  owner_role oid := 'postgres'::regrole;
  admin_role oid := 'coach_admin'::regrole;
BEGIN
  FOREACH signature IN ARRAY ARRAY[
    ${exact}
  ] LOOP
    IF EXISTS (
      SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
      WHERE p.oid = signature AND (acl.grantor <> owner_role OR acl.grantee NOT IN (owner_role, admin_role)
        OR (acl.grantee = admin_role AND acl.is_grantable))
    ) THEN
      RAISE EXCEPTION 'Scoped announcement mailer direct ACL does not match';
    END IF;
    FOREACH subject IN ARRAY ARRAY['anon'::regrole::oid, 'authenticated'::regrole::oid,
      'authenticator'::regrole::oid, 'service_role'::regrole::oid, 'coach_ingress'::regrole::oid,
      'coach_app'::regrole::oid, 'coach_admin'::regrole::oid] LOOP
      IF has_function_privilege(subject, signature, 'EXECUTE') IS DISTINCT FROM (subject = admin_role)
        OR has_function_privilege(subject, signature, 'EXECUTE WITH GRANT OPTION')
      THEN
        RAISE EXCEPTION 'Scoped announcement mailer effective ACL does not match';
      END IF;
    END LOOP;
  END LOOP;
END;
$acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
`
}

function renderSingleWorkloadGrant(
  grant: z.infer<typeof schoolGeoGrant> | z.infer<typeof niceSeedGrant> | z.infer<typeof seasonArchiveGrant>
    | z.infer<typeof messageReadStatusGrant> | z.infer<typeof emailConflictGrant> | z.infer<typeof messageAlertQueueGrant> | z.infer<typeof profileLinkGrant> | z.infer<typeof profileFormReadGrant> | z.infer<typeof profileSaveGrant> | z.infer<typeof sendGridEventsGrant>,
  label: string,
  marker: string,
  relationCheck: string,
  definition: string,
) {
  const signature = `public.${grant.object}(${grant.arguments.join(', ')})`
  const roleVariable = {
    coach_app: 'app_role',
    coach_admin: 'admin_role',
    coach_ingress: 'ingress_role',
  }[grant.role]
  return `BEGIN;

SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR NOT EXISTS (
${relationCheck}
  ) OR EXISTS (
    SELECT FROM pg_proc routine
    WHERE routine.pronamespace = 'public'::regnamespace AND routine.proname = '${grant.object}'
      AND (routine.oid IS DISTINCT FROM to_regprocedure('${signature}')::oid
        OR routine.proowner <> 'postgres'::regrole
        OR obj_description(routine.oid, 'pg_proc') IS DISTINCT FROM '${marker}')
  ) THEN
    RAISE EXCEPTION 'Scoped ${label} migration prerequisites do not match';
  END IF;
END;
$preflight$;

${definition}

REVOKE ALL ON FUNCTION ${signature}
  FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION ${signature} TO ${grant.role};
COMMENT ON FUNCTION ${signature} IS '${marker}';

DO $acl$
DECLARE
  routine regprocedure := '${signature}'::regprocedure;
  subject oid;
  owner_role oid := 'postgres'::regrole;
  ${roleVariable} oid := '${grant.role}'::regrole;
BEGIN
  IF EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid = routine AND (acl.grantor <> owner_role OR acl.grantee NOT IN (owner_role, ${roleVariable})
      OR (acl.grantee = ${roleVariable} AND acl.is_grantable))
  ) THEN
    RAISE EXCEPTION 'Scoped ${label} direct ACL does not match';
  END IF;
  FOREACH subject IN ARRAY ARRAY['anon'::regrole::oid, 'authenticated'::regrole::oid,
    'authenticator'::regrole::oid, 'service_role'::regrole::oid, 'coach_ingress'::regrole::oid,
    'coach_app'::regrole::oid, 'coach_admin'::regrole::oid] LOOP
    IF has_function_privilege(subject, routine, 'EXECUTE') IS DISTINCT FROM (subject = ${roleVariable})
      OR has_function_privilege(subject, routine, 'EXECUTE WITH GRANT OPTION')
    THEN
      RAISE EXCEPTION 'Scoped ${label} effective ACL does not match';
    END IF;
  END LOOP;
END;
$acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
`
}

function renderSchoolGeoGrant(grant: z.infer<typeof schoolGeoGrant>) {
  const denied = "RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'School geography admin scope denied';"
  const relationCheck = `    SELECT FROM pg_class profile JOIN pg_attribute geo ON geo.attrelid = profile.oid
    WHERE profile.oid = to_regclass('public.profiles')
      AND profile.relowner = 'postgres'::regrole AND profile.relrowsecurity
      AND geo.attname = 'school_geo' AND geo.atttypid = 'jsonb'::regtype
      AND geo.attnum > 0 AND NOT geo.attisdropped AND geo.attgenerated = ''`
  const definition = `CREATE OR REPLACE FUNCTION public.${grant.object}(p_actor uuid, p_coach uuid, p_school_geo jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $set_school_geo$
DECLARE
  fields constant text[] := ARRAY['lat', 'lon', 'street_address', 'city', 'state', 'county', 'zip'];
  result jsonb;
BEGIN
${renderAdminActorCheck(denied)}

  IF p_coach IS NULL OR jsonb_typeof(p_school_geo) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid school geography';
  END IF;
  IF NOT (p_school_geo ?& fields) OR p_school_geo - fields <> '{}'::jsonb OR EXISTS (
    SELECT FROM jsonb_each(p_school_geo) AS field
    WHERE jsonb_typeof(field.value) NOT IN ('null',
      CASE WHEN field.key IN ('lat', 'lon') THEN 'number' ELSE 'string' END)
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid school geography';
  END IF;

  UPDATE public.profiles AS coach SET school_geo = p_school_geo
  WHERE coach.id = p_coach AND coach.role = 'coach'
  RETURNING jsonb_build_object('id', coach.id, 'school_geo', coach.school_geo) INTO result;
  RETURN result;
END;
$set_school_geo$;`
  return renderSingleWorkloadGrant(
    grant, 'school geography', 'coach-dashboard B3g scoped school geography write', relationCheck, definition,
  )
}

function renderNiceSeedGrant(grant: z.infer<typeof niceSeedGrant>) {
  const denied = "RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'NICE seed admin scope denied';"
  const relationCheck = `    SELECT FROM pg_class roles
    WHERE roles.oid = to_regclass('public.nice_framework_work_roles')
      AND roles.relowner = 'postgres'::regrole AND roles.relrowsecurity
      AND (SELECT count(*) FROM pg_attribute a
        WHERE a.attrelid = roles.oid AND a.atttypid = 'text'::regtype
          AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
          AND a.attname IN ('work_role_id', 'title', 'description', 'category')) = 4
      AND EXISTS (
        SELECT FROM pg_constraint k JOIN pg_attribute a ON a.attrelid = k.conrelid
        WHERE k.conrelid = roles.oid AND k.contype = 'p'
          AND a.attname = 'work_role_id' AND k.conkey = ARRAY[a.attnum]
      )`
  const definition = `CREATE OR REPLACE FUNCTION public.${grant.object}(p_actor uuid, p_roles jsonb)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $seed_nice_roles$
DECLARE
  fields constant text[] := ARRAY['work_role_id', 'title', 'description', 'category'];
  affected integer;
BEGIN
${renderAdminActorCheck(denied)}

  IF jsonb_typeof(p_roles) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid NICE work roles';
  END IF;
  IF jsonb_array_length(p_roles) = 0 OR EXISTS (
    SELECT FROM jsonb_array_elements(p_roles) AS item(value)
    WHERE CASE WHEN jsonb_typeof(item.value) IS DISTINCT FROM 'object' THEN true ELSE
      NOT (item.value ?& fields) OR item.value - fields <> '{}'::jsonb
      OR jsonb_typeof(item.value -> 'work_role_id') IS DISTINCT FROM 'string'
      OR jsonb_typeof(item.value -> 'title') IS DISTINCT FROM 'string'
      OR jsonb_typeof(item.value -> 'description') NOT IN ('null', 'string')
      OR jsonb_typeof(item.value -> 'category') IS DISTINCT FROM 'string'
      OR strpos(item.value ->> 'work_role_id', '-WRL-') = 0
      OR item.value ->> 'category' IS DISTINCT FROM split_part(item.value ->> 'work_role_id', '-', 1)
    END
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid NICE work roles';
  END IF;

  INSERT INTO public.nice_framework_work_roles (work_role_id, title, description, category)
  SELECT input.work_role_id, input.title, input.description, input.category
  FROM jsonb_to_recordset(p_roles) AS input(work_role_id text, title text, description text, category text)
  ON CONFLICT (work_role_id) DO UPDATE
  SET title = EXCLUDED.title, description = EXCLUDED.description, category = EXCLUDED.category;

  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END;
$seed_nice_roles$;`
  return renderSingleWorkloadGrant(grant, 'NICE seed', 'coach-dashboard B3h scoped NICE seed', relationCheck, definition)
}

function renderSeasonArchiveGrant(grant: z.infer<typeof seasonArchiveGrant>) {
  const denied = "RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Season archive admin scope denied';"
  const relationCheck = `    SELECT FROM pg_proc p
    WHERE p.oid = to_regprocedure('public.run_season_archive(text, boolean)')
      AND p.proowner = 'postgres'::regrole AND p.prokind = 'f' AND p.prosecdef
      AND p.provolatile = 'v' AND p.prorettype = 'jsonb'::regtype AND NOT p.proretset
      AND p.pronargdefaults = 1 AND p.proargnames = ARRAY['p_season_label', 'p_dry_run']
      AND p.proconfig = ARRAY['search_path=public, student_archive']
      AND EXISTS (
        SELECT FROM pg_class audit
        WHERE audit.oid = to_regclass('public.activity_logs')
          AND audit.relowner = 'postgres'::regrole AND audit.relrowsecurity
          AND (SELECT count(*) FROM pg_attribute a
            WHERE a.attrelid = audit.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
              AND (a.attname, a.atttypid) IN (('user_id', 'uuid'::regtype), ('action', 'text'::regtype),
                ('entity_type', 'text'::regtype), ('metadata', 'jsonb'::regtype))) = 4
      )`
  const definition = `CREATE OR REPLACE FUNCTION public.${grant.object}(
  p_actor uuid, p_season_label text, p_dry_run boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $run_admin_archive$
DECLARE
  prior_subject text;
  prior_uid uuid;
  dry_run constant boolean := p_dry_run IS DISTINCT FROM false;
  count_keys constant text[] := ARRAY['competitors', 'agreements', 'teams', 'team_members',
    'game_platform_profiles', 'game_platform_stats', 'game_platform_challenge_solves',
    'game_platform_flash_ctf_events', 'competitor_certificates', 'survey_results',
    'competitor_announcement_recipients'];
  result jsonb;
  archive_counts jsonb;
BEGIN
${renderAdminActorCheck(denied)}

  IF p_season_label IS NULL OR btrim(p_season_label) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid archive season label';
  END IF;

  -- The legacy sweep uses auth.uid() only for snapshots.archived_by.
  prior_subject := current_setting('request.jwt.claim.sub', true);
  prior_uid := auth.uid();
  PERFORM set_config('request.jwt.claim.sub', p_actor::text, true);
  IF auth.uid() IS DISTINCT FROM p_actor THEN
    RAISE EXCEPTION 'Season archive actor binding unavailable';
  END IF;

  result := public.run_season_archive(p_season_label, dry_run);

  PERFORM set_config('request.jwt.claim.sub', COALESCE(prior_subject, ''), true);
  IF auth.uid() IS DISTINCT FROM prior_uid THEN
    RAISE EXCEPTION 'Season archive identity restoration failed';
  END IF;

  archive_counts := result -> 'counts';
  IF result -> 'dry_run' IS DISTINCT FROM to_jsonb(dry_run)
    OR result ->> 'season_label' IS DISTINCT FROM p_season_label
    OR jsonb_typeof(archive_counts) IS DISTINCT FROM 'object'
  THEN
    RAISE EXCEPTION 'Season archive report invalid';
  END IF;
  IF NOT (archive_counts ?& count_keys) OR archive_counts - count_keys <> '{}'::jsonb
    OR EXISTS (SELECT FROM jsonb_each(archive_counts) AS entry WHERE jsonb_typeof(entry.value) <> 'number')
  THEN
    RAISE EXCEPTION 'Season archive aggregate counts invalid';
  END IF;

  INSERT INTO public.activity_logs (user_id, action, entity_type, metadata)
  VALUES (p_actor, 'student_archive_run', 'student_archive',
    jsonb_build_object('seasonLabel', p_season_label, 'dryRun', dry_run, 'counts', archive_counts));

  RETURN result;
END;
$run_admin_archive$;`
  return renderSingleWorkloadGrant(grant, 'season archive', 'coach-dashboard B3i scoped season archive', relationCheck, definition)
}

function renderMessageReadStatusGrant(grant: z.infer<typeof messageReadStatusGrant>) {
  const denied = "RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Message read status admin scope denied';"
  const relationCheck = `    SELECT FROM pg_class receipt
    WHERE receipt.oid = to_regclass('public.message_read_receipts')
      AND receipt.relowner = 'postgres'::regrole AND receipt.relrowsecurity
      AND (SELECT count(*) FROM pg_attribute a
        WHERE a.attrelid = receipt.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull
          AND (a.attname, a.atttypid) IN (('message_id', 'uuid'::regtype),
            ('user_id', 'uuid'::regtype), ('read_at', 'timestamptz'::regtype))) = 3
      AND EXISTS (
        SELECT FROM pg_class message JOIN pg_attribute a ON a.attrelid = message.oid
        WHERE message.oid = to_regclass('public.messages')
          AND message.relowner = 'postgres'::regrole AND message.relrowsecurity
          AND a.attname = 'id' AND a.atttypid = 'uuid'::regtype AND NOT a.attisdropped
      )`
  const definition = `CREATE OR REPLACE FUNCTION public.${grant.object}(p_actor uuid, p_message uuid)
RETURNS TABLE (user_id uuid, read_at timestamptz, full_name text, first_name text, last_name text, email text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $admin_message_read_status$
BEGIN
${renderAdminActorCheck(denied)}

  PERFORM FROM public.messages message WHERE message.id = p_message FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Message not found';
  END IF;

  RETURN QUERY
  SELECT receipt.user_id, receipt.read_at, profile.full_name, profile.first_name, profile.last_name, profile.email
  FROM public.message_read_receipts receipt
  LEFT JOIN public.profiles profile ON profile.id = receipt.user_id
  WHERE receipt.message_id = p_message
  ORDER BY receipt.read_at DESC;
END;
$admin_message_read_status$;`
  return renderSingleWorkloadGrant(
    grant, 'message read status', 'coach-dashboard B3j scoped message read status', relationCheck, definition,
  )
}

function renderAnalyticsShareGrants(grants: z.infer<typeof analyticsShareGrant>[]) {
  const marker = 'coach-dashboard B3k scoped analytics sharing'
  const create = grants.find((grant) => grant.object === 'admin_create_analytics_share_link')!
  const redeem = grants.find((grant) => grant.object === 'analytics_share_link_redeem')!
  const signatures = [create, redeem].map((grant) => ({
    name: grant.object,
    signature: `public.${grant.object}(${grant.arguments.join(', ')})`,
    role: grant.role,
  }))
  const names = signatures.map(({ name }) => `'${name}'`).join(', ')
  const exact = signatures.map(({ signature }) => `to_regprocedure('${signature}')`).join(', ')
  const acl = signatures.map(({ signature, role }) => `REVOKE ALL ON FUNCTION ${signature}
  FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION ${signature} TO ${role};
COMMENT ON FUNCTION ${signature} IS '${marker}';`).join('\n\n')
  const aclRows = signatures.map(({ signature, role }) =>
    `('${signature}'::regprocedure, '${role}'::regrole)`,
  ).join(',\n    ')
  const denied = "RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Analytics share admin scope denied';"

  return `BEGIN;

SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR NOT EXISTS (
    SELECT FROM pg_class links
    WHERE links.oid = to_regclass('public.analytics_share_links')
      AND links.relowner = 'postgres'::regrole AND links.relrowsecurity
      AND EXISTS (
        SELECT FROM pg_attribute token JOIN pg_constraint token_key ON token_key.conrelid = token.attrelid
        WHERE token.attrelid = links.oid AND token.attname = 'token' AND token.atttypid = 'text'::regtype
          AND token.attnotnull AND NOT token.attisdropped
          AND token_key.contype = 'u' AND token_key.conkey = ARRAY[token.attnum]
      )
  ) OR EXISTS (
    SELECT FROM pg_proc routine
    WHERE routine.pronamespace = 'public'::regnamespace AND routine.proname IN (${names})
      AND (NOT COALESCE(routine.oid = ANY(ARRAY[${exact}]), false)
        OR routine.proowner <> 'postgres'::regrole
        OR obj_description(routine.oid, 'pg_proc') IS DISTINCT FROM '${marker}')
  ) THEN
    RAISE EXCEPTION 'Scoped analytics share migration prerequisites do not match';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.admin_create_analytics_share_link(
  p_actor uuid, p_token_digest text, p_expires_in_days integer, p_max_uses integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $create_share_link$
DECLARE
  link public.analytics_share_links%ROWTYPE;
BEGIN
${renderAdminActorCheck(denied)}

  IF p_token_digest IS NULL OR p_token_digest !~ '^[a-f0-9]{64}$'
    OR p_expires_in_days IS NULL OR p_expires_in_days NOT BETWEEN 1 AND 365
    OR p_max_uses IS NULL OR p_max_uses NOT BETWEEN 1 AND 500
  THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid analytics share link settings';
  END IF;

  INSERT INTO public.analytics_share_links (token, report_type, expires_at, max_uses, created_by)
  VALUES (p_token_digest, 'analytics_donor', clock_timestamp() + p_expires_in_days * interval '24 hours', p_max_uses, p_actor)
  RETURNING * INTO link;

  RETURN jsonb_build_object('id', link.id, 'report_type', link.report_type,
    'expires_at', link.expires_at, 'max_uses', link.max_uses, 'use_count', link.use_count,
    'last_used_at', link.last_used_at, 'revoked_at', link.revoked_at, 'created_by', link.created_by,
    'created_at', link.created_at);
END;
$create_share_link$;

CREATE OR REPLACE FUNCTION public.analytics_share_link_redeem(p_token_digest text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $redeem_share_link$
DECLARE
  link public.analytics_share_links%ROWTYPE;
  checked_at timestamptz;
  missing constant jsonb := jsonb_build_object('report_type', NULL::text, 'outcome', 'missing');
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app'
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Analytics share redemption scope denied';
  END IF;
  IF p_token_digest IS NULL OR p_token_digest !~ '^[a-f0-9]{64}$' THEN RETURN missing; END IF;

  SELECT existing.* INTO link
  FROM public.analytics_share_links existing
  WHERE existing.token = p_token_digest AND existing.report_type = 'analytics_donor'
  FOR UPDATE;
  IF NOT FOUND THEN RETURN missing; END IF;

  checked_at := clock_timestamp();
  IF link.revoked_at IS NOT NULL THEN RETURN jsonb_build_object('report_type', link.report_type, 'outcome', 'revoked'); END IF;
  IF link.expires_at < checked_at THEN RETURN jsonb_build_object('report_type', link.report_type, 'outcome', 'expired'); END IF;
  IF link.use_count >= link.max_uses THEN RETURN jsonb_build_object('report_type', link.report_type, 'outcome', 'exhausted'); END IF;

  UPDATE public.analytics_share_links existing
  SET use_count = existing.use_count + 1, last_used_at = checked_at
  WHERE existing.id = link.id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Analytics share link was not consumed'; END IF;
  RETURN jsonb_build_object('report_type', link.report_type, 'outcome', 'valid');
END;
$redeem_share_link$;

${acl}

DO $acl$
DECLARE
  rule record;
  subject oid;
  owner_role oid := 'postgres'::regrole;
BEGIN
  FOR rule IN SELECT * FROM (VALUES
    ${aclRows}
  ) rules(signature, allowed_role) LOOP
    IF EXISTS (
      SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
      WHERE p.oid = rule.signature AND (acl.grantor <> owner_role OR acl.grantee NOT IN (owner_role, rule.allowed_role)
        OR (acl.grantee = rule.allowed_role AND acl.is_grantable))
    ) THEN RAISE EXCEPTION 'Scoped analytics share direct ACL does not match'; END IF;

    FOREACH subject IN ARRAY ARRAY['anon'::regrole::oid, 'authenticated'::regrole::oid,
      'authenticator'::regrole::oid, 'service_role'::regrole::oid, 'coach_ingress'::regrole::oid,
      'coach_app'::regrole::oid, 'coach_admin'::regrole::oid] LOOP
      IF has_function_privilege(subject, rule.signature, 'EXECUTE') IS DISTINCT FROM (subject = rule.allowed_role)
        OR has_function_privilege(subject, rule.signature, 'EXECUTE WITH GRANT OPTION')
      THEN RAISE EXCEPTION 'Scoped analytics share effective ACL does not match'; END IF;
    END LOOP;
  END LOOP;
END;
$acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
`
}

function renderEmailConflictGrant(grant: z.infer<typeof emailConflictGrant>) {
  const relationCheck = `    SELECT FROM pg_class profiles, pg_class competitors
    WHERE profiles.oid = to_regclass('public.profiles')
      AND competitors.oid = to_regclass('public.competitors')
      AND profiles.relowner = 'postgres'::regrole AND competitors.relowner = 'postgres'::regrole
      AND profiles.relrowsecurity AND competitors.relrowsecurity
      AND (SELECT count(*) FROM pg_attribute a
        WHERE a.attrelid = profiles.oid AND a.attnum > 0 AND NOT a.attisdropped
          AND (a.attname, a.atttypid) IN (('id', 'uuid'::regtype),
            ('role', 'public.user_role'::regtype), ('email', 'text'::regtype))) = 3
      AND (SELECT count(*) FROM pg_attribute a
        WHERE a.attrelid = competitors.oid AND a.attnum > 0 AND NOT a.attisdropped
          AND (a.attname, a.atttypid) IN (('id', 'uuid'::regtype), ('coach_id', 'uuid'::regtype),
            ('email_school', 'text'::regtype), ('email_personal', 'text'::regtype))) = 4`
  const definition = `CREATE OR REPLACE FUNCTION public.${grant.object}(
  p_actor uuid, p_emails text[], p_ignore_profile_ids uuid[], p_ignore_competitor_ids uuid[]
)
RETURNS integer[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $email_conflict_indexes$
DECLARE
  actor_role public.user_role;
  result integer[];
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app'
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Email conflict scope denied';
  END IF;

  SELECT profile.role INTO actor_role FROM public.profiles profile WHERE profile.id = p_actor FOR SHARE;
  IF actor_role IS NULL OR actor_role NOT IN ('admin', 'coach') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Email conflict scope denied';
  END IF;

  IF p_emails IS NULL OR cardinality(p_emails) NOT BETWEEN 1 AND 2 OR array_ndims(p_emails) <> 1
    OR p_ignore_profile_ids IS NULL OR cardinality(p_ignore_profile_ids) > 2
    OR COALESCE(array_ndims(p_ignore_profile_ids), 1) <> 1
    OR p_ignore_competitor_ids IS NULL OR cardinality(p_ignore_competitor_ids) > 2
    OR COALESCE(array_ndims(p_ignore_competitor_ids), 1) <> 1
  THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid email conflict inputs'; END IF;

  IF array_position(p_ignore_profile_ids, NULL) IS NOT NULL
    OR array_position(p_ignore_competitor_ids, NULL) IS NOT NULL
    OR EXISTS (SELECT FROM unnest(p_emails) AS address(value)
      WHERE address.value IS NULL OR btrim(address.value) = '' OR char_length(address.value) > 254)
  THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid email conflict inputs'; END IF;

  WITH submitted AS (
    SELECT lower(btrim(input.value)) AS email, (input.ordinality - 1)::integer AS position
    FROM unnest(p_emails) WITH ORDINALITY AS input(value, ordinality)
  )
  SELECT COALESCE(array_agg(submitted.position ORDER BY submitted.position), ARRAY[]::integer[]) INTO result
  FROM submitted
  WHERE EXISTS (
    SELECT FROM public.profiles profile
    WHERE lower(btrim(profile.email)) = submitted.email
      AND NOT (profile.id = p_actor AND profile.id = ANY(p_ignore_profile_ids))
  ) OR EXISTS (
    SELECT FROM public.competitors competitor
    WHERE (lower(btrim(competitor.email_school)) = submitted.email
      OR lower(btrim(competitor.email_personal)) = submitted.email)
      AND NOT (competitor.id = ANY(p_ignore_competitor_ids)
        AND (actor_role = 'admin' OR competitor.coach_id = p_actor))
  );
  RETURN result;
END;
$email_conflict_indexes$;`
  return renderSingleWorkloadGrant(
    grant, 'email conflict', 'coach-dashboard B3l scoped email conflict indexes', relationCheck, definition,
  )
}

function renderMessageAlertQueueGrant(grant: z.infer<typeof messageAlertQueueGrant>) {
  const relationCheck = `    SELECT FROM pg_class messages, pg_class members, pg_class profiles, pg_class queue
    WHERE messages.oid = to_regclass('public.messages')
      AND members.oid = to_regclass('public.conversation_members')
      AND profiles.oid = to_regclass('public.profiles')
      AND queue.oid = to_regclass('public.admin_alert_queue')
      AND queue.relowner = 'postgres'::regrole AND queue.relrowsecurity
      AND (SELECT count(*) FROM pg_attribute a
        WHERE a.attrelid = messages.oid AND a.attnum > 0 AND NOT a.attisdropped
          AND (a.attname, a.atttypid) IN (('id', 'uuid'::regtype),
            ('conversation_id', 'uuid'::regtype), ('sender_id', 'uuid'::regtype))) = 3
      AND (SELECT count(*) FROM pg_attribute a
        WHERE a.attrelid = members.oid AND a.attnum > 0 AND NOT a.attisdropped
          AND (a.attname, a.atttypid) IN (('conversation_id', 'uuid'::regtype), ('user_id', 'uuid'::regtype))) = 2
      AND (SELECT count(*) FROM pg_attribute a
        WHERE a.attrelid = profiles.oid AND a.attnum > 0 AND NOT a.attisdropped
          AND (a.attname, a.atttypid) IN (('id', 'uuid'::regtype), ('role', 'public.user_role'::regtype))) = 2
      AND (SELECT count(*) FROM pg_attribute a
        WHERE a.attrelid = queue.oid AND a.attnum > 0 AND NOT a.attisdropped
          AND (a.attname, a.atttypid) IN (('recipient_id', 'uuid'::regtype), ('message_id', 'uuid'::regtype))) = 2
      AND EXISTS (
        SELECT FROM pg_index pair_index
        WHERE pair_index.indrelid = queue.oid AND pair_index.indisunique
          AND pair_index.indisvalid AND pair_index.indimmediate
          AND pair_index.indpred IS NULL AND pair_index.indnkeyatts = 2
          AND pg_get_indexdef(pair_index.indexrelid, 1, true) = 'recipient_id'
          AND pg_get_indexdef(pair_index.indexrelid, 2, true) = 'message_id'
      )`
  const definition = `CREATE OR REPLACE FUNCTION public.${grant.object}(p_actor uuid, p_message_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $message_queue_admin_alerts$
DECLARE
  message_conversation uuid;
  has_recipients boolean;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Message alert queue scope denied'; END IF;

  SELECT message.conversation_id INTO message_conversation
  FROM public.messages message
  WHERE message.id = p_message_id AND message.sender_id = p_actor
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Message alert queue scope denied';
  END IF;

  WITH recipients AS MATERIALIZED (
    SELECT member.user_id
    FROM public.conversation_members member
    JOIN public.profiles recipient ON recipient.id = member.user_id AND recipient.role = 'admin'
    WHERE member.conversation_id = message_conversation AND member.user_id <> p_actor
    FOR SHARE OF member, recipient
  ), queued AS (
    INSERT INTO public.admin_alert_queue(recipient_id, message_id)
    SELECT user_id, p_message_id FROM recipients ORDER BY user_id
    ON CONFLICT (recipient_id, message_id) DO NOTHING
  )
  SELECT EXISTS (SELECT FROM recipients) INTO has_recipients;

  RETURN has_recipients;
END;
$message_queue_admin_alerts$;`
  return renderSingleWorkloadGrant(
    grant, 'message alert queue', 'coach-dashboard B3m scoped message admin alert queue', relationCheck, definition,
  )
}

const activeProfileLinkRelationCheck = `    SELECT FROM pg_class competitors
    WHERE competitors.oid = to_regclass('public.competitors')
      AND competitors.relowner = 'postgres'::regrole AND competitors.relrowsecurity
      AND (SELECT count(*) FROM pg_attribute a
        WHERE a.attrelid = competitors.oid AND a.attnum > 0 AND NOT a.attisdropped
          AND (a.attname, a.atttypid) IN (('id', 'uuid'::regtype), ('profile_update_token', 'text'::regtype),
            ('profile_update_token_expires', 'timestamptz'::regtype))) = 3
      AND EXISTS (
        SELECT FROM pg_constraint token_key
        JOIN pg_attribute token_column ON token_column.attrelid = competitors.oid
          AND token_column.attname = 'profile_update_token' AND NOT token_column.attisdropped
        JOIN pg_collation token_collation ON token_collation.oid = token_column.attcollation
        WHERE token_key.conrelid = competitors.oid AND token_key.contype = 'u'
          AND token_key.convalidated AND NOT token_key.condeferrable
          AND token_key.conkey = ARRAY[token_column.attnum] AND token_collation.collisdeterministic
      )`

function renderProfileLinkGrant(grant: z.infer<typeof profileLinkGrant>) {
  const definition = `CREATE OR REPLACE FUNCTION public.${grant.object}(p_token text)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $active_competitor_profile_id$
DECLARE
  competitor_id uuid;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Profile link lookup scope denied'; END IF;

  IF p_token IS NULL OR pg_catalog.length(p_token) <> 64
    OR p_token COLLATE pg_catalog."C" !~ '^[0-9a-f]{64}$'
  THEN RETURN NULL; END IF;

  SELECT competitor.id INTO competitor_id
  FROM public.competitors competitor
  WHERE competitor.profile_update_token = p_token
    AND competitor.profile_update_token_expires > pg_catalog.statement_timestamp();

  RETURN competitor_id;
END;
$active_competitor_profile_id$;`
  return renderSingleWorkloadGrant(
    grant, 'profile link lookup', 'coach-dashboard B3o scoped active profile link lookup', activeProfileLinkRelationCheck, definition,
  )
}

function renderProfileFormReadGrant(grant: z.infer<typeof profileFormReadGrant>) {
  const relationCheck = `${activeProfileLinkRelationCheck}
      AND (SELECT count(*) FROM pg_attribute a
        WHERE a.attrelid = competitors.oid AND a.attnum > 0 AND NOT a.attisdropped
          AND (a.attname, a.atttypid, a.attnotnull) IN (
            ('first_name', 'text'::regtype, true), ('last_name', 'text'::regtype, true),
            ('grade', 'text'::regtype, false), ('gender', 'text'::regtype, false),
            ('race', 'text'::regtype, false), ('ethnicity', 'text'::regtype, false),
            ('years_competing', 'integer'::regtype, false), ('level_of_technology', 'text'::regtype, false),
            ('is_18_or_over', 'boolean'::regtype, false), ('email_personal', 'text'::regtype, false),
            ('parent_name', 'text'::regtype, false), ('parent_email', 'text'::regtype, false))) = 12`
  const definition = `CREATE OR REPLACE FUNCTION public.${grant.object}(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $read_competitor_profile_for_update$
DECLARE
  profile jsonb;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Profile form read scope denied'; END IF;

  IF p_token IS NULL OR pg_catalog.length(p_token) <> 64
    OR p_token COLLATE pg_catalog."C" !~ '^[0-9a-f]{64}$'
  THEN RETURN NULL; END IF;

  SELECT pg_catalog.jsonb_build_object(
    'first_name', competitor.first_name,
    'last_name', competitor.last_name,
    'grade', competitor.grade,
    'gender', competitor.gender,
    'race', competitor.race,
    'ethnicity', competitor.ethnicity,
    'years_competing', competitor.years_competing,
    'level_of_technology', competitor.level_of_technology,
    'is_18_or_over', competitor.is_18_or_over,
    'email_personal', competitor.email_personal,
    'parent_name', competitor.parent_name,
    'parent_email', competitor.parent_email
  ) INTO profile
  FROM public.competitors competitor
  WHERE competitor.profile_update_token = p_token
    AND competitor.profile_update_token_expires > pg_catalog.statement_timestamp();

  RETURN profile;
END;
$read_competitor_profile_for_update$;`
  return renderSingleWorkloadGrant(
    grant, 'profile form read', 'coach-dashboard B3p scoped profile form projection', relationCheck, definition,
  )
}

function renderProfileSaveGrant(grant: z.infer<typeof profileSaveGrant>) {
  const relationCheck = `${activeProfileLinkRelationCheck}
      AND to_regprocedure('public.derive_competitor_status(public.competitors)') IS NOT NULL
      AND to_regprocedure('public.job_queue_enqueue(text,jsonb,timestamptz,integer)') IS NOT NULL
      AND (SELECT count(*) FROM pg_attribute a
        WHERE a.attrelid = competitors.oid AND a.attnum > 0 AND NOT a.attisdropped
          AND (a.attname, a.atttypid) IN (
            ('coach_id', 'uuid'::regtype), ('status', 'text'::regtype),
            ('grade', 'text'::regtype), ('gender', 'text'::regtype), ('race', 'text'::regtype),
            ('ethnicity', 'text'::regtype), ('years_competing', 'integer'::regtype),
            ('level_of_technology', 'text'::regtype), ('email_personal', 'text'::regtype), ('email_school', 'text'::regtype),
            ('parent_name', 'text'::regtype), ('parent_email', 'text'::regtype), ('parent_email_is_valid', 'boolean'::regtype),
            ('parent_email_validated_at', 'timestamptz'::regtype), ('parent_email_invalid_reason', 'text'::regtype),
            ('updated_at', 'timestamptz'::regtype))) = 16
      AND EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid = to_regclass('public.profiles')
        AND a.attname = 'email' AND a.atttypid = 'text'::regtype AND NOT a.attisdropped)`
  const definition = `CREATE OR REPLACE FUNCTION public.${grant.object}(
  p_token text, p_changes jsonb, p_observed_parent_email text, p_parent_verified boolean
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $save_competitor_profile_from_link$
DECLARE
  competitor public.competitors;
  previous_status text;
  old_parent_email text;
  new_parent_email text;
  normalized_personal_email text;
  years numeric;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Profile link save scope denied'; END IF;

  IF p_token IS NULL OR pg_catalog.length(p_token) <> 64
    OR p_token COLLATE pg_catalog."C" !~ '^[0-9a-f]{64}$'
  THEN RETURN 'link_invalid'; END IF;

  SELECT c.* INTO competitor
  FROM public.competitors c
  WHERE c.profile_update_token = p_token
    AND c.profile_update_token_expires > pg_catalog.statement_timestamp()
  FOR UPDATE;
  IF NOT FOUND OR competitor.profile_update_token_expires <= pg_catalog.clock_timestamp()
  THEN RETURN 'link_invalid'; END IF;

  IF pg_catalog.jsonb_typeof(p_changes) IS DISTINCT FROM 'object' OR p_parent_verified IS NULL
  THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid profile details'; END IF;
  IF NOT (p_changes ?& ARRAY['grade','gender','race','ethnicity','years_competing',
      'level_of_technology','email_personal','parent_name','parent_email'])
    OR (SELECT count(*) FROM pg_catalog.jsonb_object_keys(p_changes)) <> 9
    OR pg_catalog.jsonb_typeof(p_changes->'years_competing') IS DISTINCT FROM 'number'
    OR EXISTS (
      SELECT FROM unnest(ARRAY['grade','gender','race','ethnicity','level_of_technology']) field(name)
      WHERE pg_catalog.jsonb_typeof(p_changes->field.name) IS DISTINCT FROM 'string'
        OR pg_catalog.length(p_changes->>field.name) > 128
        OR (p_changes->>field.name) COLLATE pg_catalog."C" !~ '[^[:space:]]'
    ) OR EXISTS (
      SELECT FROM unnest(ARRAY['email_personal','parent_email']) field(name)
      WHERE pg_catalog.jsonb_typeof(p_changes->field.name) NOT IN ('string','null')
        OR pg_catalog.length(p_changes->>field.name) > 254
        OR (p_changes->>field.name) COLLATE pg_catalog."C" !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
    ) OR pg_catalog.jsonb_typeof(p_changes->'parent_name') NOT IN ('string','null')
    OR pg_catalog.length(p_changes->>'parent_name') > 200
  THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid profile details'; END IF;

  years := (p_changes->>'years_competing')::numeric;
  IF years <> pg_catalog.trunc(years) OR years < 0 OR years > 20
  THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid profile details'; END IF;

  old_parent_email := NULLIF(pg_catalog.lower(pg_catalog.btrim(competitor.parent_email)), '');
  new_parent_email := NULLIF(pg_catalog.lower(pg_catalog.btrim(p_changes->>'parent_email')), '');
  IF old_parent_email IS DISTINCT FROM NULLIF(pg_catalog.lower(pg_catalog.btrim(p_observed_parent_email)), '')
  THEN RETURN 'profile_changed'; END IF;

  normalized_personal_email := pg_catalog.lower(pg_catalog.btrim(p_changes->>'email_personal'));
  IF normalized_personal_email IS NOT NULL AND (
    EXISTS (SELECT FROM public.profiles profile
      WHERE pg_catalog.lower(pg_catalog.btrim(profile.email)) = normalized_personal_email)
    OR EXISTS (SELECT FROM public.competitors other
      WHERE other.id <> competitor.id
        AND (pg_catalog.lower(pg_catalog.btrim(other.email_school)) = normalized_personal_email
          OR pg_catalog.lower(pg_catalog.btrim(other.email_personal)) = normalized_personal_email))
  ) THEN RETURN 'email_conflict'; END IF;

  previous_status := competitor.status;
  competitor.grade := p_changes->>'grade';
  competitor.gender := p_changes->>'gender';
  competitor.race := p_changes->>'race';
  competitor.ethnicity := p_changes->>'ethnicity';
  competitor.years_competing := years::integer;
  competitor.level_of_technology := p_changes->>'level_of_technology';
  competitor.email_personal := p_changes->>'email_personal';
  competitor.parent_name := NULLIF(p_changes->>'parent_name', '');
  competitor.parent_email := new_parent_email;
  IF old_parent_email IS DISTINCT FROM new_parent_email THEN
    competitor.parent_email_is_valid := CASE WHEN p_parent_verified AND new_parent_email IS NOT NULL THEN true END;
    competitor.parent_email_validated_at := CASE WHEN competitor.parent_email_is_valid IS TRUE
      THEN pg_catalog.statement_timestamp() END;
    competitor.parent_email_invalid_reason := NULL;
  END IF;
  competitor.status := public.derive_competitor_status(competitor);

  UPDATE public.competitors c
  SET grade = competitor.grade, gender = competitor.gender, race = competitor.race,
    ethnicity = competitor.ethnicity, years_competing = competitor.years_competing,
    level_of_technology = competitor.level_of_technology, email_personal = competitor.email_personal,
    parent_name = competitor.parent_name, parent_email = competitor.parent_email,
    parent_email_is_valid = competitor.parent_email_is_valid,
    parent_email_validated_at = competitor.parent_email_validated_at,
    parent_email_invalid_reason = competitor.parent_email_invalid_reason,
    status = competitor.status, profile_update_token = NULL, profile_update_token_expires = NULL,
    updated_at = pg_catalog.statement_timestamp()
  WHERE c.id = competitor.id AND c.profile_update_token = p_token;
  IF NOT FOUND THEN RETURN 'link_invalid'; END IF;

  IF competitor.status = 'profile' AND previous_status IS DISTINCT FROM 'profile' THEN
    IF (public.job_queue_enqueue(
      'game_platform_onboard_competitors',
      pg_catalog.jsonb_build_object('competitorIds', ARRAY[competitor.id], 'coachId', competitor.coach_id,
        'onlyActive', false, 'source', 'profile_update'),
      pg_catalog.statement_timestamp(), 5
    )).id IS NULL
    THEN RAISE EXCEPTION 'Profile onboarding queue did not admit the saved row'; END IF;
  END IF;

  RETURN 'updated';
END;
$save_competitor_profile_from_link$;`
  return renderSingleWorkloadGrant(
    grant, 'profile link save', 'coach-dashboard B3q scoped profile link save', relationCheck, definition,
  )
}

function renderParticipationReservationGrants(grants: z.infer<typeof participationReservationGrant>[]) {
  const marker = 'coach-dashboard B3r private participation reservations'
  const signature = (grant: z.infer<typeof participationReservationGrant>) =>
    `public.${grant.object}(${grant.arguments.join(', ')})`
  const roles = 'PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin'
  const routineValues = grants.map((grant) => `      ('${grant.object}', '${signature(grant)}')`).join(',\n')
  const routineSignatures = grants.map(signature).join(',\n  ')
  const grantSql = grants.map((grant) => `GRANT EXECUTE ON FUNCTION ${signature(grant)} TO coach_app;`).join('\n')
  const comments = grants.map((grant) => `COMMENT ON FUNCTION ${signature(grant)} IS '${marker}';`).join('\n')
  return `BEGIN;

SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR NOT EXISTS (
${activeProfileLinkRelationCheck}
  ) OR NOT EXISTS (
    SELECT FROM pg_class c WHERE c.oid = to_regclass('public.agreements')
      AND c.relowner = 'postgres'::regrole AND c.relrowsecurity
  ) OR to_regprocedure('extensions.gen_random_bytes(integer)') IS NULL
    OR to_regprocedure('extensions.digest(text,text)') IS NULL
    OR EXISTS (
      SELECT FROM pg_namespace n WHERE n.nspname = 'participation_security'
        AND (n.nspowner <> 'postgres'::regrole OR obj_description(n.oid, 'pg_namespace') IS DISTINCT FROM '${marker}')
    ) OR EXISTS (
      SELECT FROM pg_class c WHERE c.oid = to_regclass('participation_security.pending_sends')
        AND (c.relkind <> 'r' OR c.relowner <> 'postgres'::regrole OR obj_description(c.oid, 'pg_class') IS DISTINCT FROM '${marker}')
    ) OR EXISTS (
      SELECT FROM pg_proc p JOIN (VALUES
${routineValues}
      ) expected(name, signature) ON expected.name = p.proname
      WHERE p.pronamespace = 'public'::regnamespace
        AND (p.oid IS DISTINCT FROM to_regprocedure(expected.signature)::oid
          OR p.proowner <> 'postgres'::regrole OR obj_description(p.oid, 'pg_proc') IS DISTINCT FROM '${marker}')
    )
  THEN RAISE EXCEPTION 'Scoped participation reservation prerequisites do not match'; END IF;
END;
$preflight$;

CREATE SCHEMA IF NOT EXISTS participation_security AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA participation_security FROM ${roles};
COMMENT ON SCHEMA participation_security IS '${marker}';

CREATE TABLE IF NOT EXISTS participation_security.pending_sends (
  competitor_id uuid PRIMARY KEY REFERENCES public.competitors(id) ON DELETE CASCADE,
  handle_digest bytea NOT NULL UNIQUE CHECK (pg_catalog.octet_length(handle_digest) = 32),
  expires_at timestamptz NOT NULL,
  participant_name text NOT NULL,
  recipient_email text NOT NULL,
  template_id text NOT NULL
);
ALTER TABLE participation_security.pending_sends ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE participation_security.pending_sends FROM ${roles};
COMMENT ON TABLE participation_security.pending_sends IS '${marker}';

CREATE OR REPLACE FUNCTION public.reserve_competitor_participation(
  p_token text, p_email_override text, p_template_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $reserve_participation$
DECLARE
  competitor public.competitors;
  school text;
  recipient text;
  participant text;
  handle text;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Participation reservation scope denied'; END IF;

  IF p_token IS NULL OR pg_catalog.length(p_token) <> 64
    OR p_token COLLATE pg_catalog."C" !~ '^[0-9a-f]{64}$'
  THEN RETURN pg_catalog.jsonb_build_object('outcome', 'link_invalid'); END IF;

  SELECT c.* INTO competitor FROM public.competitors c
  WHERE c.profile_update_token = p_token AND c.profile_update_token_expires > pg_catalog.statement_timestamp()
  FOR UPDATE;
  IF NOT FOUND OR competitor.profile_update_token_expires <= pg_catalog.clock_timestamp()
  THEN RETURN pg_catalog.jsonb_build_object('outcome', 'link_invalid'); END IF;
  IF competitor.is_18_or_over IS NOT TRUE
  THEN RETURN pg_catalog.jsonb_build_object('outcome', 'adult_required'); END IF;
  IF NULLIF(pg_catalog.btrim(competitor.grade), '') IS NULL
  THEN RETURN pg_catalog.jsonb_build_object('outcome', 'grade_required'); END IF;

  recipient := pg_catalog.btrim(COALESCE(NULLIF(p_email_override, ''), NULLIF(competitor.email_personal, ''), competitor.email_school));
  IF recipient IS NULL OR pg_catalog.length(recipient) > 254
    OR recipient COLLATE pg_catalog."C" !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
  THEN RETURN pg_catalog.jsonb_build_object('outcome', 'email_invalid'); END IF;

  SELECT pg_catalog.btrim(profile.school_name) INTO school FROM public.profiles profile WHERE profile.id = competitor.coach_id;
  IF NULLIF(school, '') IS NULL
  THEN RETURN pg_catalog.jsonb_build_object('outcome', 'school_required'); END IF;

  IF p_template_id IS NULL OR pg_catalog.length(p_template_id) NOT BETWEEN 1 AND 128
    OR p_template_id IS DISTINCT FROM pg_catalog.btrim(p_template_id)
  THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid participation template'; END IF;

  DELETE FROM participation_security.pending_sends r
  WHERE r.competitor_id = competitor.id AND r.expires_at <= pg_catalog.clock_timestamp();
  IF EXISTS (SELECT FROM public.agreements a
      WHERE a.competitor_id = competitor.id AND a.status IN ('sent', 'viewed', 'print_ready'))
    OR EXISTS (SELECT FROM participation_security.pending_sends r WHERE r.competitor_id = competitor.id)
  THEN RETURN pg_catalog.jsonb_build_object('outcome', 'active_agreement'); END IF;

  handle := pg_catalog.encode(extensions.gen_random_bytes(32), 'hex');
  participant := competitor.first_name || ' ' || competitor.last_name;
  INSERT INTO participation_security.pending_sends(competitor_id, handle_digest, expires_at,
    participant_name, recipient_email, template_id)
  VALUES (competitor.id, extensions.digest(handle, 'sha256'), pg_catalog.clock_timestamp() + interval '5 minutes',
    participant, recipient, p_template_id);
  RETURN pg_catalog.jsonb_build_object('outcome', 'reserved', 'handle', handle,
    'name', participant, 'grade', competitor.grade, 'school', school, 'email', recipient);
END;
$reserve_participation$;

CREATE OR REPLACE FUNCTION public.complete_competitor_participation(p_handle text, p_provider_request_id text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $complete_participation$
DECLARE
  participant_id uuid;
  digest bytea;
  reservation participation_security.pending_sends;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Participation reservation scope denied'; END IF;

  IF p_handle IS NULL OR pg_catalog.length(p_handle) <> 64 OR p_handle COLLATE pg_catalog."C" !~ '^[0-9a-f]{64}$'
    OR p_provider_request_id IS NULL OR pg_catalog.length(p_provider_request_id) NOT BETWEEN 1 AND 128
    OR p_provider_request_id COLLATE pg_catalog."C" !~ '^[^[:space:][:cntrl:]]+$'
  THEN RETURN false; END IF;

  digest := extensions.digest(p_handle, 'sha256');
  SELECT r.competitor_id INTO participant_id FROM participation_security.pending_sends r WHERE r.handle_digest = digest;
  IF NOT FOUND THEN RETURN false; END IF;

  -- Match the admission lock order before locking the reservation.
  PERFORM FROM public.competitors c WHERE c.id = participant_id FOR KEY SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT r.* INTO reservation FROM participation_security.pending_sends r WHERE r.handle_digest = digest FOR UPDATE;
  IF NOT FOUND OR reservation.expires_at <= pg_catalog.clock_timestamp() THEN RETURN false; END IF;

  INSERT INTO public.agreements(competitor_id, provider, template_kind, request_id, status, signers, metadata)
  VALUES (reservation.competitor_id, 'zoho', 'adult', p_provider_request_id, 'sent',
    pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'role', 'Participant', 'email', reservation.recipient_email, 'name', reservation.participant_name, 'status', 'sent')),
    pg_catalog.jsonb_build_object('templateId', reservation.template_id, 'mode', 'email',
      'notes', 'Please review and sign the Mayors Cup participation agreement.'));
  DELETE FROM participation_security.pending_sends r WHERE r.handle_digest = digest;
  RETURN true;
END;
$complete_participation$;

CREATE OR REPLACE FUNCTION public.release_competitor_participation(p_handle text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $release_participation$
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Participation reservation scope denied'; END IF;

  IF p_handle IS NULL OR pg_catalog.length(p_handle) <> 64 OR p_handle COLLATE pg_catalog."C" !~ '^[0-9a-f]{64}$'
  THEN RETURN false; END IF;

  DELETE FROM participation_security.pending_sends r WHERE r.handle_digest = extensions.digest(p_handle, 'sha256');
  RETURN FOUND;
END;
$release_participation$;

REVOKE ALL ON FUNCTION ${routineSignatures} FROM ${roles};
${grantSql}
${comments}

DO $acl$
DECLARE
  routine oid;
  subject oid;
  owner_role oid := 'postgres'::regrole;
  app_role oid := 'coach_app'::regrole;
BEGIN
  FOREACH subject IN ARRAY ARRAY['anon'::regrole::oid, 'authenticated'::regrole::oid,
    'authenticator'::regrole::oid, 'service_role'::regrole::oid, 'coach_ingress'::regrole::oid,
    'coach_app'::regrole::oid, 'coach_admin'::regrole::oid] LOOP
    IF has_schema_privilege(subject, 'participation_security', 'USAGE,CREATE')
      OR has_any_column_privilege(subject, 'participation_security.pending_sends', 'SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(subject, 'participation_security.pending_sends', 'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
    THEN RAISE EXCEPTION 'A non-owner role can reach participation reservations directly'; END IF;

    FOREACH routine IN ARRAY ARRAY[${grants.map((grant) => `'${signature(grant)}'::regprocedure::oid`).join(', ')}] LOOP
      IF has_function_privilege(subject, routine, 'EXECUTE') IS DISTINCT FROM (subject = app_role)
        OR has_function_privilege(subject, routine, 'EXECUTE WITH GRANT OPTION')
      THEN RAISE EXCEPTION 'Participation routine effective ACL differs'; END IF;
    END LOOP;
  END LOOP;
  IF EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid = ANY(ARRAY[${grants.map((grant) => `'${signature(grant)}'::regprocedure::oid`).join(', ')}])
      AND (acl.grantor <> owner_role OR acl.grantee NOT IN (owner_role, app_role)
        OR (acl.grantee = app_role AND acl.is_grantable))
  ) OR EXISTS (SELECT FROM pg_policy WHERE polrelid = 'participation_security.pending_sends'::regclass)
  THEN RAISE EXCEPTION 'Participation reservation direct ACL or policy differs'; END IF;
END;
$acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
`
}

function renderProfileOnboardingGrants(grants: z.infer<typeof profileOnboardingGrant>[]) {
  const marker = 'coach-dashboard B3s claimed profile onboarding'
  const signature = (grant: z.infer<typeof profileOnboardingGrant>) =>
    `public.${grant.object}(${grant.arguments.join(', ')})`
  const roles = 'PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin'
  const routineValues = grants.map((grant) => `      ('${grant.object}', '${signature(grant)}')`).join(',\n')
  const routineSignatures = grants.map(signature).join(',\n  ')
  const grantSql = grants.map((grant) => `GRANT EXECUTE ON FUNCTION ${signature(grant)} TO coach_app;`).join('\n')
  const comments = grants.map((grant) => `COMMENT ON FUNCTION ${signature(grant)} IS '${marker}';`).join('\n')
  return `BEGIN;

SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR EXISTS (
    SELECT FROM (VALUES ('job_queue'), ('competitors'), ('profiles'), ('game_platform_profiles'),
      ('game_platform_stats'), ('activity_logs')) AS expected(name)
    LEFT JOIN pg_class c ON c.oid = to_regclass('public.' || expected.name)
    WHERE c.oid IS NULL OR c.relowner <> 'postgres'::regrole OR c.relkind <> 'r'
  ) OR to_regprocedure('public.derive_competitor_status(public.competitors)') IS NULL
    OR to_regtype('public.metactf_role') IS NULL OR to_regtype('public.metactf_sync_status') IS NULL
    OR EXISTS (
      SELECT FROM pg_proc p JOIN (VALUES
${routineValues}
      ) expected(name, signature) ON expected.name = p.proname
      WHERE p.pronamespace = 'public'::regnamespace
        AND (p.oid IS DISTINCT FROM to_regprocedure(expected.signature)::oid
          OR p.proowner <> 'postgres'::regrole OR obj_description(p.oid, 'pg_proc') IS DISTINCT FROM '${marker}')
    )
  THEN RAISE EXCEPTION 'Claimed profile onboarding prerequisites do not match'; END IF;
END;
$preflight$;

${profileOnboardingDefinitions}

REVOKE ALL ON FUNCTION ${routineSignatures} FROM ${roles};
${grantSql}
${comments}

DO $acl$
DECLARE
  routine oid;
  subject oid;
  owner_role oid := 'postgres'::regrole;
  app_role oid := 'coach_app'::regrole;
BEGIN
  FOREACH subject IN ARRAY ARRAY['anon'::regrole::oid, 'authenticated'::regrole::oid,
    'authenticator'::regrole::oid, 'service_role'::regrole::oid, 'coach_ingress'::regrole::oid,
    'coach_app'::regrole::oid, 'coach_admin'::regrole::oid] LOOP
    FOREACH routine IN ARRAY ARRAY[${grants.map((grant) => `'${signature(grant)}'::regprocedure::oid`).join(', ')}] LOOP
      IF has_function_privilege(subject, routine, 'EXECUTE') IS DISTINCT FROM (subject = app_role)
        OR has_function_privilege(subject, routine, 'EXECUTE WITH GRANT OPTION')
      THEN RAISE EXCEPTION 'Profile onboarding routine effective ACL differs'; END IF;
    END LOOP;
  END LOOP;
  IF EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid = ANY(ARRAY[${grants.map((grant) => `'${signature(grant)}'::regprocedure::oid`).join(', ')}])
      AND (acl.grantor <> owner_role OR acl.grantee NOT IN (owner_role, app_role)
        OR (acl.grantee = app_role AND acl.is_grantable))
  )
  THEN RAISE EXCEPTION 'Profile onboarding routine direct ACL differs'; END IF;
END;
$acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
`
}

export function renderActiveGrantsSql(input: unknown, version: MigrationVersion = migrationVersion) {
  const { activeObjectGrants, legacyPolicyRoleNarrowing, centralWorkloadAccess } = parseActiveGrantManifest(input)
  if (version === centralWorkloadVersion) {
    if (!centralWorkloadAccess) throw new Error('Central workload grants are missing')
    return fingerprint(renderCentralWorkloadAccess(centralWorkloadAccess))
  }
  const projected = activeObjectGrants.filter((grant) => grant.migrationVersion === version)
  if (version === dashboardVersion) return fingerprint(renderDashboardGrants(projected))
  if (version === enqueueVersion) return fingerprint(renderEnqueueGrants(projected))
  if (version === dashboardCoachStatsVersion) return fingerprint(renderDashboardCoachStatsCorrection())
  if (version === gameStatsSyncVersion) return fingerprint(renderGameStatsSyncGrants(projected))
  if (version === announcementDraftsVersion) return fingerprint(renderAnnouncementGrants(projected))
  if (version === filloutSurveysVersion) {
    const grants = activeObjectGrants.filter((grant) => grant.migrationVersion === filloutSurveysVersion)
    return fingerprint(renderFilloutSurveyGrants(grants))
  }
  if (version === zohoWebhookVersion) {
    const zoho = activeObjectGrants.filter((grant) => grant.migrationVersion === zohoWebhookVersion)
    const routines = zoho.filter((grant) => grant.kind === 'routine')
    const upload = zoho.find((grant) => grant.kind === 'storage_insert')!
    return fingerprint(renderZohoWebhookGrants(routines, upload.policy))
  }
  if (version === sendGridEventsVersion) {
    const grant = activeObjectGrants.find((row) => row.migrationVersion === sendGridEventsVersion)!
    return fingerprint(renderSingleWorkloadGrant(grant, 'SendGrid events', 'coach-dashboard B3t SendGrid events',
      sendGridEventRelationCheck, sendGridEventDefinition))
  }
  if (version === profileOnboardingVersion) {
    const grants = activeObjectGrants.filter((row) => row.migrationVersion === profileOnboardingVersion)
    return fingerprint(renderProfileOnboardingGrants(grants))
  }
  if (version === participationReservationVersion) {
    const grants = activeObjectGrants.filter((row) => row.migrationVersion === participationReservationVersion)
    return fingerprint(renderParticipationReservationGrants(grants))
  }
  if (version === profileSaveVersion) {
    const grant = activeObjectGrants.find((row) => row.migrationVersion === profileSaveVersion)!
    return fingerprint(renderProfileSaveGrant(grant))
  }
  if (version === profileFormReadVersion) {
    const grant = activeObjectGrants.find((row) => row.migrationVersion === profileFormReadVersion)!
    return fingerprint(renderProfileFormReadGrant(grant))
  }
  if (version === profileLinkVersion) {
    const grant = activeObjectGrants.find((row) => row.migrationVersion === profileLinkVersion)!
    return fingerprint(renderProfileLinkGrant(grant))
  }
  if (version === messageAlertQueueVersion) {
    const grant = activeObjectGrants.find((row) => row.migrationVersion === messageAlertQueueVersion)!
    return fingerprint(renderMessageAlertQueueGrant(grant))
  }
  if (version === emailConflictVersion) {
    const grant = activeObjectGrants.find((row) => row.migrationVersion === emailConflictVersion)!
    return fingerprint(renderEmailConflictGrant(grant))
  }
  if (version === analyticsShareVersion) {
    const grants = activeObjectGrants.filter((row) => row.migrationVersion === analyticsShareVersion)
    return fingerprint(renderAnalyticsShareGrants(grants))
  }
  if (version === messageReadStatusVersion) {
    const grant = activeObjectGrants.find((row) => row.migrationVersion === messageReadStatusVersion)!
    return fingerprint(renderMessageReadStatusGrant(grant))
  }
  if (version === seasonArchiveVersion) {
    const grant = activeObjectGrants.find((row) => row.migrationVersion === seasonArchiveVersion)!
    return fingerprint(renderSeasonArchiveGrant(grant))
  }
  if (version === niceSeedVersion) {
    const grant = activeObjectGrants.find((row) => row.migrationVersion === niceSeedVersion)!
    return fingerprint(renderNiceSeedGrant(grant))
  }
  if (version === schoolGeoVersion) {
    const grant = activeObjectGrants.find((row) => row.migrationVersion === schoolGeoVersion)!
    return fingerprint(renderSchoolGeoGrant(grant))
  }
  const legacy = order(legacyPolicyRoleNarrowing, (policy) => policy.name).map(
    ({ schema, table, name, role }) => `ALTER POLICY ${name} ON ${schema}.${table} TO ${role};`,
  ).join('\n')
  const grants = order(projected, (grant) => [grant.kind, grant.object, grant.role, grant.privilege].join(':'))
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
  return fingerprint(body)
}

function fingerprint(body: string) {
  const sha256 = createHash('sha256').update(body).digest('hex')
  return {
    sql: `-- Generated from ${manifestPath} by scripts/db-roles/render-active.ts.\n-- SQL body SHA-256: ${sha256}\n${body}`,
    sha256,
  }
}

export function checkActiveGrantArtifacts(
  input: unknown, generated: string, migration: string, version: MigrationVersion = migrationVersion,
) {
  const { generatedPath, migrationPath } = artifactPaths(version)
  const { sql } = renderActiveGrantsSql(input, version)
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
  // Phase A removed these callers. Their deployed grants remain in the manifest until Phase C.
  const sourcesPendingPhaseC = new Set([
    'lib/competitors/participation-reservation.ts',
    'lib/jobs/handlers/fillout-survey-enrichment.ts',
    'lib/jobs/handlers/profile-update-onboarding.ts',
    'lib/jobs/handlers/zoho-agreement-completion.ts',
  ])
  for (const { source } of parseActiveGrantManifest(input).activeObjectGrants) {
    if (!sourcesPendingPhaseC.has(source) && !existsSync(resolve(repository, source))) {
      throw new Error('Active grant source is missing: ' + source)
    }
  }
  for (const version of [migrationVersion, dashboardVersion, enqueueVersion, dashboardCoachStatsVersion, gameStatsSyncVersion, announcementDraftsVersion, schoolGeoVersion, niceSeedVersion, seasonArchiveVersion, messageReadStatusVersion, analyticsShareVersion, emailConflictVersion, messageAlertQueueVersion, profileLinkVersion, profileFormReadVersion, profileSaveVersion, participationReservationVersion, profileOnboardingVersion, sendGridEventsVersion, zohoWebhookVersion, filloutSurveysVersion, centralWorkloadVersion] as const) {
    const { sql, sha256 } = renderActiveGrantsSql(input, version)
    const { generatedPath, migrationPath } = artifactPaths(version)
    const generated = resolve(repository, generatedPath)
    const migration = resolve(repository, migrationPath)
    if (args[0] === '--check') {
      const problems = checkActiveGrantArtifacts(input, readFileSync(generated, 'utf8'), readFileSync(migration, 'utf8'), version)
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
    process.stdout.write(`Active role grants ${version} SQL SHA-256 ${sha256}\n`)
  }
}

if (require.main === module) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Active role grants rendering failed')
    process.exitCode = 1
  }
}
