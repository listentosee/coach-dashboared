import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { inspectSingleVaultReader, parseCatalog, privilege, vaultReaderRoles, type CatalogSnapshot } from './drift'
import { parseActiveGrantManifest } from './render-active'
import { centralGrantRows } from './render-central-workload'
import { b6RetiredPolicies, b6Schemas, dataApiGuardRoles } from './render-b6'

const currentDataApiGuardRoles = [...dataApiGuardRoles, 'coach_student'] as const
const preservedSessionRoles = ['authenticated', 'service_role'] as const
const preservedRoles = [...preservedSessionRoles, 'coach_app', 'coach_admin', 'coach_ingress'] as const
const preserved = new Set<string>(preservedRoles)
const defaultCreators = new Set(['postgres', 'supabase_admin'])
const publicObjectKinds = new Set(['relation', 'column', 'sequence', 'routine'])
const securityInvokerViews = new Set([
  'coach_competitor_counts', 'comp_team_view', 'release_eligible_competitors',
  'v_conversation_members_with_profile', 'v_messages_with_sender',
])
const defaultKinds = new Set(['r', 'S', 'f'])
const columnPrivilegeMask = privilege.SELECT | privilege.INSERT | privilege.UPDATE | privilege.REFERENCES
const sha256 = /^[a-f0-9]{64}$/
const maxFileSize = 32 * 1024 * 1024
const schemaIdentifier = /^[a-zA-Z_][a-zA-Z_0-9]{0,62}$/
const retiredPublicRoutines = new Map([
  ['job_queue_health', ''],
  ['create_cron_job', 'job_name text, job_schedule text, task_type text, task_payload jsonb, max_attempts integer'],
  ['get_cron_job_runs', 'limit_count integer'],
  ['get_cron_jobs', ''],
  ['toggle_cron_job', 'job_name text, new_active boolean'],
  ['update_cron_schedule', 'job_name text, new_schedule text'],
])
const retiredExposedSchemas = new Set(['net', 'cron'])
const enforcementSchemas = new Set<string>(b6Schemas)
const guardObjectKey = JSON.stringify(['routine', 'data_api_guard', ''])
// These fingerprints track the latest reviewed forward migrations.
const dataApiGuardHash = '046987c5cb4a60c5142a57ce8a75971ec201d201312be5ca68ec6583a0ffd51e'
const competitorGuardHash = 'c25bff3a590c8932eb717bc8aeb018a8fb924abb11c1577337a3644720bdf9ab'
type PgNetRetirement = { exposedSchemas: readonly string[] }

type CatalogObject = CatalogSnapshot['objects'][number]
type Acl = CatalogObject[6][number]
type Mask = [privileges: number, grantOptions: number]
type ActiveManifest = Pick<ReturnType<typeof parseActiveGrantManifest>, 'activeObjectGrants' | 'centralWorkloadAccess'>
type PhaseCCleanup = {
  publicRoutines: Map<string, string[]>
  publicPolicies: Set<string>
  privateSchemas: Set<string>
}

function readPhaseCCleanup(): PhaseCCleanup {
  const sql = readFileSync(new URL(
    '../../supabase/migrations/20261202214000_cleanup_retired_workload_objects.sql', import.meta.url,
  ), 'utf8')
  const publicRoutines = new Map([...sql.matchAll(/^DROP FUNCTION IF EXISTS public\.(\w+)\(([^)]+)\) RESTRICT;$/gm)]
    .map(([, routine, types]) => [routine, types.split(',')]))
  const publicPolicies = new Set([...sql.matchAll(/^DROP POLICY IF EXISTS (\w+) ON public\.(\w+) RESTRICT;$/gm)]
    .map(([, policy, table]) => policyKey(table, policy)))
  const privateSchemas = new Set([...sql.matchAll(/^DROP SCHEMA IF EXISTS (\w+) RESTRICT;$/gm)]
    .map(([, schema]) => schema))
  if (publicRoutines.size !== 40 || publicPolicies.size !== 7 || privateSchemas.size !== 3) {
    throw new Error('Unexpected Phase C cleanup identities')
  }
  return { publicRoutines, publicPolicies, privateSchemas }
}

const name = z.string().min(1).max(256).regex(/^[^\x00-\x1f\x7f]+$/)
const argumentsText = z.string().max(4096).regex(/^[^\x00-\x1f\x7f]*$/)
const verb = z.string().refine((value): value is keyof typeof privilege => Object.hasOwn(privilege, value))
const grant = z.object({ grantor: name, grantee: name, privilege: verb, grantable: z.boolean() })
const commands = { ALL: '*', SELECT: 'r', INSERT: 'a', UPDATE: 'w', DELETE: 'd' } as const
const command = z.enum(['ALL', 'SELECT', 'INSERT', 'UPDATE', 'DELETE'])
const permissive = z.enum(['PERMISSIVE', 'RESTRICTIVE'])
const roles = z.array(name).min(1).refine((values) => new Set(values).size === values.length)

const productionSchema = z.object({
  ledger_head: z.string().regex(/^\d{14}$/),
  catalog: z.object({
    default_acl: z.array(grant.extend({
      creator: name, schema: z.enum(['public', '(global)']), object_type: z.enum(['r', 'S', 'f', 'T', 'n']),
    }).strict()),
    relation_acl: z.array(grant.extend({
      relation: name, kind: z.enum(['r', 'p', 'v', 'm', 'f', 'S']), owner: name,
      rls: z.boolean(), force_rls: z.boolean(), has_explicit_acl: z.boolean(),
    }).strict()),
    column_acl: z.array(grant.extend({ relation: name, column_name: name }).strict()),
    routine_acl: z.array(grant.extend({
      routine: name, arguments: argumentsText, owner: name, definer: z.boolean(),
      kind: z.enum(['f', 'p', 'a', 'w']), has_explicit_acl: z.boolean(),
    }).strict()),
    policies: z.array(z.object({
      tablename: name, policyname: name, cmd: command, permissive, roles,
    }).strict()),
  }).strict(),
}).strict()
const policyReviewSchema = z.array(z.object({
  table: name, name, command, permissive, oldRoles: roles, newRoles: roles,
  using: z.string().nullable(), withCheck: z.string().nullable(), reason: z.string().min(1),
}).strict())

type Production = z.infer<typeof productionSchema>
type ReviewedPolicy = z.infer<typeof policyReviewSchema>[number]
type RawGrant = z.infer<typeof grant>

const key = (parts: readonly unknown[]) => JSON.stringify(parts)
const canonicalSet = (values: readonly unknown[]) => key(values.map((value) => JSON.stringify(value)).sort())
const equals = (left: readonly unknown[], right: readonly unknown[]) => canonicalSet(left) === canonicalSet(right)
const objectKey = (row: CatalogObject) => key([row[0], row[2], row[3]])
const policyKey = (table: string, policy: string) => key([table, policy])
const forbidden = (role: string | null) => role === null || role === 'anon' || role.toLowerCase() === 'public'
const normalizedRole = (role: string) => role.toLowerCase() === 'public' ? null : role
const privilegeNames = (mask: number) => Object.entries(privilege)
  .filter(([, bit]) => Boolean(bit & mask)).map(([verb]) => verb).join(', ') || 'none'

function groupGrant(acl: Acl[], raw: RawGrant) {
  const grantee = normalizedRole(raw.grantee)
  const bit = privilege[raw.privilege]
  const row = acl.find(([grantor, role]) => grantor === raw.grantor && role === grantee)
  if (!row) {
    acl.push([raw.grantor, grantee, bit, raw.grantable ? bit : 0])
    return
  }
  if (row[2] & bit) throw new Error('Duplicate production ACL entry')
  row[2] |= bit
  if (raw.grantable) row[3] |= bit
}

function effective(acl: Acl[], role: string): Mask {
  return acl.reduce<Mask>(([allow, options], [, grantee, allowed, grantable]) =>
    grantee === role || grantee === null ? [allow | allowed, options | grantable] : [allow, options], [0, 0])
}

type ExpectedObject = { grantRows: Acl[]; metadata: readonly unknown[] | null }

function compileObjects(production: Production, pgNetRetired: boolean) {
  const transferRoles = pgNetRetired ? preservedSessionRoles : preservedRoles
  const objects = new Map<string, ExpectedObject>()
  function add(id: string, raw: RawGrant, metadata: readonly unknown[] | null) {
    const expected = objects.get(id) ?? { grantRows: [], metadata }
    if (key(expected.metadata ?? []) !== key(metadata ?? [])) throw new Error('Inconsistent production metadata for ' + id)
    groupGrant(expected.grantRows, raw)
    objects.set(id, expected)
  }
  for (const row of production.catalog.relation_acl) {
    if (normalizedRole(row.grantee) === null) throw new Error('Production PUBLIC relation ACL requires separate review')
    add(key([row.kind === 'S' ? 'sequence' : 'relation', row.relation, null]), row,
      [row.owner, row.kind, row.rls, row.force_rls])
  }
  for (const row of production.catalog.column_acl) {
    if (normalizedRole(row.grantee) === null) throw new Error('Production PUBLIC column ACL requires separate review')
    if (!objects.has(key(['relation', row.relation, null]))) throw new Error('Production column lacks captured relation')
    add(key(['column', row.relation, row.column_name]), row, null)
  }
  for (const row of production.catalog.routine_acl) {
    add(key(['routine', row.routine, row.arguments]), row, [row.owner, row.kind, row.definer])
  }

  for (const [id, record] of objects) {
    const publicGrant = record.grantRows.find(([, grantee]) => grantee === null)
    record.grantRows = record.grantRows.filter(([, role]) => !forbidden(role))
    if (!publicGrant) continue
    if (!record.metadata || publicGrant[2] !== privilege.EXECUTE || publicGrant[3] !== 0
      || publicGrant[0] !== record.metadata[0]) {
      throw new Error('Production PUBLIC EXECUTE requires exact owner review on ' + id)
    }
    for (const role of transferRoles) {
      if (!(effective(record.grantRows, role)[0] & privilege.EXECUTE)) {
        record.grantRows.push([publicGrant[0], role, privilege.EXECUTE, 0])
      }
    }
  }
  return objects
}

function addApprovedActiveRoutines(
  snapshot: CatalogSnapshot, objects: Map<string, ExpectedObject>, baseline: string,
  active: ActiveManifest | undefined, differences: string[],
) {
  for (const grant of active?.activeObjectGrants ?? []) {
    // This receipt pins the public schema. The active catalog check owns Storage ACLs.
    if (grant.migrationVersion <= baseline || grant.schema !== 'public') continue
    if (grant.kind !== 'routine') {
      differences.push('Post-capture active grant requires a new reviewed ACL baseline for ' + grant.object)
      continue
    }
    const typeMatch = snapshot.activeProof?.routineArguments.find(([schema, name, , types]) =>
      schema === grant.schema && name === grant.object && key(types) === key(grant.arguments))
    if (!typeMatch) {
      differences.push('Missing post-capture active routine ' + key([grant.schema, grant.object, grant.arguments]))
      continue
    }
    const id = key(['routine', grant.object, typeMatch[2]])
    const expected = objects.get(id) ?? { grantRows: [], metadata: ['postgres', 'f', true] }
    if (!expected.grantRows.some(([, role]) => role === grant.role)) {
      expected.grantRows.push(['postgres', grant.role, privilege.EXECUTE, 0])
    }
    objects.set(id, expected)
  }
}

function addCentralPublicGrants(
  snapshot: CatalogSnapshot, objects: Map<string, ExpectedObject>,
  active: NonNullable<ActiveManifest['centralWorkloadAccess']>, differences: string[],
) {
  for (const grant of centralGrantRows(active)) {
    if (grant.schema !== 'public') continue
    const routine = grant.kind === 'routine'
    const args = grant.arguments.map(type => type === 'timestamptz' ? 'timestamp with time zone' : type)
    const identity = routine ? snapshot.activeProof?.routineArguments.find(([schema, name, , types]) =>
      schema === 'public' && name === grant.object && key(types) === key(args))?.[2] : null
    const id = key([routine ? 'routine' : 'relation', grant.object, identity])
    const source = identity === undefined ? undefined : objects.get(id)
    if (!source) {
      differences.push('Central public grant lacks a reviewed object ' + id)
      continue
    }
    const allowed = privilege[grant.privilege as keyof typeof privilege]
    const existing = source.grantRows.find(([grantor, role]) => grantor === 'postgres' && role === grant.role)
    if (existing) existing[2] |= allowed
    else source.grantRows.push(['postgres', grant.role, allowed, 0])
  }
}

function inspectObjects(
  snapshot: CatalogSnapshot, expected: Map<string, ExpectedObject>, differences: string[], b6Enforcement: boolean,
) {
  const seen = new Set<string>()
  for (const row of snapshot.objects) {
    const [kind, schema, name, , owner, attrs, acl, effectiveRows] = row
    if (schema !== 'public' || !publicObjectKinds.has(kind)) continue
    const id = objectKey(row)
    const review = expected.get(id)
    const required = review?.grantRows ?? []
    seen.add(id)
    const allowsAnonHook = b6Enforcement && id === guardObjectKey
    if (owner === 'anon' || acl.some(([, role]) => forbidden(role) && !(allowsAnonHook && role === 'anon'))) {
      differences.push('Forbidden direct anon/PUBLIC privilege on ' + id)
    }
    const anonymous = effectiveRows.find(([role]) => role === 'anon')
    if (anonymous && !allowsAnonHook) differences.push('Forbidden effective anon privilege on ' + id + ': ' + privilegeNames(anonymous[1]))
    if (!review && kind !== 'column') differences.push('Unexpected unreviewed public object ' + id)
    if (kind === 'relation' && securityInvokerViews.has(name) && (attrs[0] !== 'v' || attrs[3] !== true)) {
      differences.push('Reviewed public view must remain security_invoker: ' + name)
    }
    if (review?.metadata) {
      const observed = kind === 'routine'
        ? [owner, ...attrs.slice(0, 2)] : [owner, ...attrs.slice(0, 3)]
      if (key(observed) !== key(review.metadata)) differences.push('Public object owner, kind, or security mode drift on ' + id)
    }
    const parent = kind === 'column' ? expected.get(key(['relation', name, null]))?.grantRows ?? [] : []
    for (const role of preservedRoles) {
      if (!equals(acl.filter(([, grantee]) => grantee === role), required.filter(([, grantee]) => grantee === role))) {
        differences.push('Direct privilege drift for ' + role + ' on ' + id)
      }
      const [direct, options] = effective(required, role)
      const [parentPrivileges, parentOptions] = effective(parent, role)
      const expectedMask = [direct | (parentPrivileges & columnPrivilegeMask), options | (parentOptions & columnPrivilegeMask)]
      const effectiveGrant = effectiveRows.find(([principal]) => principal === role)
      const observed: Mask = effectiveGrant ? [effectiveGrant[1], effectiveGrant[2]] : [0, 0]
      if (key(observed) !== key(expectedMask)) {
        differences.push('Effective privilege drift for ' + role + ' on ' + id
          + ': expected ' + privilegeNames(expectedMask[0]) + ', observed ' + privilegeNames(observed[0])
          + '; grant options expected ' + privilegeNames(expectedMask[1]) + ', observed ' + privilegeNames(observed[1]))
      }
    }
  }
  for (const id of expected.keys()) {
    if (!seen.has(id)) differences.push('Missing reviewed public object or explicitly granted column ' + id)
  }
}

function canAlterManagedDefaults(snapshot: CatalogSnapshot) {
  if (snapshot.roles.find(([role]) => role === 'postgres')?.[3]) return true
  // ALTER DEFAULT PRIVILEGES FOR ROLE requires the executor to have the
  // role's privileges via inheritance. A SET-only membership is insufficient.
  const reachable = new Set(['postgres'])
  for (const member of reachable) {
    for (const [role, child, , , inherits] of snapshot.memberships) {
      if (member === child && inherits) reachable.add(role)
    }
  }
  return reachable.has('supabase_admin')
}

function inspectDefaults(
  snapshot: CatalogSnapshot, production: Production, differences: string[], pgNetRetired: boolean, b6Enforcement: boolean,
) {
  const canAlter = canAlterManagedDefaults(snapshot)
  const defaults = new Map<string, Acl[]>()
  for (const row of production.catalog.default_acl) {
    const schema = row.schema === '(global)' ? null : row.schema
    const id = key([row.creator, schema, row.object_type])
    const scoped = row.schema === 'public' && defaultKinds.has(row.object_type)
    const held = scoped && row.creator === 'supabase_admin' && !canAlter && row.grantee === 'anon'
    const retire = scoped && defaultCreators.has(row.creator) && row.grantee === 'anon' && !held
    if (retire || (b6Enforcement && row.creator === 'postgres' && row.grantee === 'service_role')) continue
    const acl = defaults.get(id) ?? []
    groupGrant(acl, row)
    defaults.set(id, acl)
  }

  if (pgNetRetired) {
    const postgresFunctionDefault = key(['postgres', null, 'f'])
    if (defaults.has(postgresFunctionDefault)) throw new Error('Expected no reviewed postgres global function default')
    defaults.set(postgresFunctionDefault, [['postgres', 'postgres', privilege.EXECUTE, 0]])
  }

  const exceptions: string[] = []
  for (const [creator, schema, kind, acl] of snapshot.defaults) {
    if (schema !== 'public' && schema !== null) continue
    const id = key([creator, schema, kind])
    const reviewed = defaults.get(id) ?? []
    for (const row of acl) {
      if (!defaultKinds.has(kind) || !forbidden(row[1])) continue
      if (creator === 'supabase_admin' && schema === 'public' && row[1] === 'anon'
        && !canAlter && reviewed.some((entry) => key(entry) === key(row))) {
        exceptions.push(id + ': ' + privilegeNames(row[2]))
      } else {
        differences.push('Forbidden anon/PUBLIC creator default ' + id + ': ' + privilegeNames(row[2]))
      }
    }
    if (defaultCreators.has(creator) && !equals(reviewed, acl)) differences.push('Creator default ACL drift on ' + id)
    defaults.delete(id)
  }
  for (const [id, rows] of defaults) {
    if (rows.length) differences.push('Missing reviewed creator defaults ' + id)
  }
  return exceptions
}

function inspectPolicies(
  snapshot: CatalogSnapshot, production: Production, review: ReviewedPolicy[], differences: string[],
  central?: ActiveManifest['centralWorkloadAccess'], cleanup?: PhaseCCleanup, b6Enforcement = false,
) {
  const targets = new Map<string, ReviewedPolicy>()
  for (const row of review) {
    const id = policyKey(row.table, row.name)
    if (targets.has(id) || row.newRoles.some(forbidden)) throw new Error('Invalid or duplicate reviewed policy target ' + id)
    targets.set(id, row)
  }

  const expected = new Map<string, [command: string, permissive: boolean, roles: (string | null)[]]>()
  for (const row of production.catalog.policies) {
    const id = policyKey(row.tablename, row.policyname)
    if (expected.has(id)) throw new Error('Duplicate production policy ' + id)
    const next = targets.get(id)
    const requiresReview = row.roles.some(forbidden)
    if (requiresReview !== Boolean(next) || (next && (!equals(next.oldRoles, row.roles)
      || next.command !== row.cmd || next.permissive !== row.permissive))) {
      throw new Error('Reviewed policy target disagrees with the production capture for ' + id)
    }
    expected.set(id, [commands[row.cmd], row.permissive === 'PERMISSIVE', (next?.newRoles ?? row.roles).map(normalizedRole)])
    targets.delete(id)
  }
  if (targets.size) throw new Error('Reviewed policy target lacks a production policy ' + [...targets.keys()][0])

  for (const id of cleanup?.publicPolicies ?? []) expected.delete(id)
  if (b6Enforcement) {
    for (const [table, policy] of b6RetiredPolicies) expected.delete(policyKey(table, policy))
  }

  const centralPolicies = new Map<string, [string | null, string | null]>()
  if (central) {
    const trueHash = createHash('sha256').update('true').digest('hex')
    for (const grant of centralGrantRows(central)) {
      if (grant.schema !== 'public' || !grant.policy || !grant.command) continue
      const id = policyKey(grant.object, grant.policy)
      if (expected.has(id)) throw new Error('Central policy collides with a reviewed policy ' + id)
      expected.set(id, [grant.command, true, [grant.role]])
      centralPolicies.set(id, [
        grant.command === 'a' ? null : trueHash,
        ['a', 'w'].includes(grant.command) ? trueHash : null,
      ])
    }
  }
  for (const [schema, table, name, command, permissive, roles, using, withCheck] of snapshot.policies) {
    if (schema !== 'public') continue
    const id = policyKey(table, name)
    if (roles.some(forbidden)) differences.push('Forbidden anon/PUBLIC policy target on ' + id)
    const approved = expected.get(id)
    if (!approved || command !== approved[0] || permissive !== approved[1] || !equals(roles, approved[2])) {
      differences.push('Policy target drift on ' + id)
    }
    const centralPredicate = centralPolicies.get(id)
    if (centralPredicate && key(centralPredicate) !== key([using, withCheck])) {
      differences.push('Central workload policy predicate drift on ' + id)
    }
    expected.delete(id)
  }
  for (const id of expected.keys()) differences.push('Missing reviewed policy ' + id)
}

function validExposedSchemas(schemas: readonly string[]) {
  return schemas.length > 0 && new Set(schemas).size === schemas.length
    && schemas.every((schema) => schemaIdentifier.test(schema))
}

function inspectPgNetRetirement(
  snapshot: CatalogSnapshot, objects: Map<string, ExpectedObject>, { exposedSchemas }: PgNetRetirement,
  differences: string[],
) {
  if (!validExposedSchemas(exposedSchemas)) throw new Error('--pg-net-retired requires valid --exposed-schemas evidence')
  for (const [routine, argumentsText] of retiredPublicRoutines) {
    const id = key(['routine', routine, argumentsText])
    if (!objects.delete(id)) differences.push('Reviewed retirement signature missing ' + id)
  }

  for (const row of snapshot.objects) {
    const [kind, schema, name] = row
    if (schema === 'net' || (kind === 'schema' && name === 'net')) {
      differences.push('Retired net schema or object remains ' + objectKey(row))
    }
    if (kind === 'routine' && schema === 'public' && retiredPublicRoutines.has(name)) {
      differences.push('Retired public routine remains ' + objectKey(row))
    }
  }

  for (const schema of exposedSchemas) {
    if (retiredExposedSchemas.has(schema)) {
      differences.push('Retired PostgREST schema appears in operator evidence: ' + schema)
    }
  }
  for (const [database, role, schemas] of snapshot.postgrestSettings) {
    for (const schema of schemas) {
      if (retiredExposedSchemas.has(schema)) {
        differences.push('Retired PostgREST schema appears in captured settings: ' + schema)
      }
    }
    if (key(schemas) !== key(exposedSchemas)) {
      differences.push('Captured PostgREST schemas disagree with operator evidence at ' + key([database, role]))
    }
  }
}

function inspectPhaseCCleanup(
  snapshot: CatalogSnapshot, production: Production, objects: Map<string, ExpectedObject>,
  retirement: PgNetRetirement | undefined, cleanup: PhaseCCleanup, differences: string[],
) {
  for (const { routine, arguments: identity } of production.catalog.routine_acl) {
    const types = cleanup.publicRoutines.get(routine)
    // The production pin records the same identity with published argument names.
    const simpleTypes = identity.split(', ').map(argument => argument.split(' ').at(-1))
    if (types && key(types) === key(simpleTypes)) objects.delete(key(['routine', routine, identity]))
  }
  for (const row of snapshot.objects) {
    const [kind, schema, name] = row
    if ((schema === 'public' && kind === 'routine' && cleanup.publicRoutines.has(name))
      || (schema !== null && cleanup.privateSchemas.has(schema))
      || (kind === 'schema' && cleanup.privateSchemas.has(name))) {
      differences.push('Phase C cleanup object remains ' + objectKey(row))
    }
  }
  for (const schema of retirement?.exposedSchemas ?? []) {
    if (cleanup.privateSchemas.has(schema)) differences.push('Phase C private schema appears in API evidence: ' + schema)
  }
}

function inspectB6Enforcement(candidate: CatalogSnapshot, differences: string[]) {
  const guards = candidate.objects.filter(([kind, schema, name]) => kind === 'routine' && schema === 'public' && name === 'data_api_guard')
  const guard = guards[0]
  const expectedGrants = ['postgres', ...currentDataApiGuardRoles].map(role => ['postgres', role, privilege.EXECUTE, 0])
  if (guards.length !== 1 || !guard || guard[3] !== '' || guard[4] !== 'postgres'
    || !equals(guard[6], expectedGrants) || key(guard[5]) !== key(['f', true, 'void', false, 'plpgsql', 'v', false])
    || key(candidate.dataApiGuard?.settings ?? []) !== key([['all', 'authenticator', 'pgrst.db_pre_request=public.data_api_guard']])
    || key(candidate.dataApiGuard?.functionSettings ?? []) !== key(['search_path=""'])
    || !candidate.routineSources.some(([schema, name, signature, hash]) =>
      schema === 'public' && name === 'data_api_guard' && signature === '' && hash === dataApiGuardHash)
    || currentDataApiGuardRoles.some((role) => !guard[7].some((entry) => key(entry) === key([role, privilege.EXECUTE, 0])))) {
    differences.push('B6 Data API hook definition, ACL or registration drift')
  }
  if (!candidate.routineSources.some(([schema, name, signature, hash]) =>
    schema === 'public' && name === 'guard_competitor_server_owned_writes' && signature === '' && hash === competitorGuardHash)) {
    differences.push('B6 competitor workflow trigger guard drift')
  }
  for (const row of candidate.objects) {
    const [kind, schema, name, , , , acl, effectiveRows] = row
    if (kind === 'schema' && enforcementSchemas.has(name)) {
      const effective = effectiveRows.find(([role]) => role === 'service_role')
      if (name === 'public' ? key(effective ?? []) !== key(['service_role', privilege.USAGE, 0]) : effective !== undefined) {
        differences.push('B6 service_role schema access drift on ' + name)
      }
    }
    if (!enforcementSchemas.has(schema ?? '') || row === guard) continue
    if (acl.some(([, role]) => role === 'service_role')
      || (['relation', 'column', 'sequence'].includes(kind) && effectiveRows.some(([role]) => role === 'service_role'))) {
      differences.push('B6 service_role application object privilege on ' + key(row.slice(0, 4)))
    }
  }
  if (candidate.memberships.some(([, member]) => member === 'service_role')) {
    differences.push('B6 service_role inherits another database role')
  }
  if (candidate.defaults.some(([owner, schema, , acl]) => owner === 'postgres'
    && (schema === null || enforcementSchemas.has(schema)) && acl.some(([, role]) => role === 'service_role'))) {
    differences.push('B6 postgres application default still grants service_role')
  }
  if (candidate.policies.some(([schema, , , , , roles]) =>
    enforcementSchemas.has(schema) && key(roles) === key(['service_role']))) {
    differences.push('B6 service_role-only application policy remains')
  }
}

export function compareAnonLockout(
  candidate: CatalogSnapshot, productionInput: unknown, policyReviewInput: unknown, active?: ActiveManifest,
  retirement?: PgNetRetirement, cleanup?: PhaseCCleanup, singleVaultReader = false, b6Enforcement = false,
): { differences: string[]; managedDefaultExceptions: string[] } {
  const production = productionSchema.parse(productionInput)
  const policies = policyReviewSchema.parse(policyReviewInput)
  const differences: string[] = []
  for (const role of ['anon', ...preservedRoles]) {
    if (!candidate.effectiveRoles.includes(role)) differences.push('Missing effective privilege observation for ' + role)
  }
  const objects = compileObjects(production, Boolean(retirement))
  if (retirement) inspectPgNetRetirement(candidate, objects, retirement, differences)
  if (cleanup) inspectPhaseCCleanup(candidate, production, objects, retirement, cleanup, differences)
  addApprovedActiveRoutines(candidate, objects, production.ledger_head, active, differences)
  const central = active?.centralWorkloadAccess
  if (central) addCentralPublicGrants(candidate, objects, central, differences)
  if (singleVaultReader) {
    // Extend the reviewed public contract without rewriting the historical production receipt.
    objects.set(key(['relation', 'coach_secret_allowlist', null]), { grantRows: [], metadata: ['postgres', 'r', true, false] })
    objects.set(key(['routine', 'get_coach_secret', 'p_name text']), {
      grantRows: vaultReaderRoles.map((role) => ['postgres', role, privilege.EXECUTE, 0]),
      metadata: ['postgres', 'f', true],
    })
    inspectSingleVaultReader(candidate, retirement?.exposedSchemas ?? [], differences, b6Enforcement)
  }
  if (b6Enforcement) {
    for (const object of objects.values()) object.grantRows = object.grantRows.filter(([, role]) => role !== 'service_role')
    objects.set(guardObjectKey, {
      grantRows: currentDataApiGuardRoles.map((role) => ['postgres', role, privilege.EXECUTE, 0]),
      metadata: ['postgres', 'f', true],
    })
    inspectB6Enforcement(candidate, differences)
  }
  inspectObjects(candidate, objects, differences, b6Enforcement)
  inspectPolicies(candidate, production, policies, differences, central, cleanup, b6Enforcement)
  const managedDefaultExceptions = inspectDefaults(candidate, production, differences, Boolean(retirement), b6Enforcement)
  return { differences, managedDefaultExceptions }
}

const usage = 'Usage: tsx scripts/db-roles/anon-lockout-drift.ts --catalog <candidate.json>'
  + ' --production <reviewed-catalog.json> --production-sha256 <digest>'
  + ' --policies <reviewed-policy-targets.json> --policies-sha256 <digest>'
  + ' [--pg-net-retired --exposed-schemas <operator-verified,csv> [--central-workload [--phase-c-cleanup [--vault-single-reader [--b6-enforcement]]]]]'

function readJson(path: string, kind: string, expectedDigest?: string): unknown {
  const stats = statSync(path)
  if (!stats.isFile() || stats.size > maxFileSize) throw new Error(kind + ' must be a file of at most 32 MiB')
  const bytes = readFileSync(path)
  if (bytes.length > maxFileSize) throw new Error(kind + ' exceeds 32 MiB')
  if (expectedDigest && createHash('sha256').update(bytes).digest('hex') !== expectedDigest) {
    throw new Error(kind + ' differs from its pinned SHA-256')
  }
  try {
    return JSON.parse(bytes.toString('utf8'))
  } catch {
    throw new Error(kind + ' is not valid JSON')
  }
}

export function runAnonLockoutDrift(args: string[]) {
  const input = args[0] === '--' ? args.slice(1) : args
  const required = ['--catalog', '--production', '--production-sha256', '--policies', '--policies-sha256']
  const allowedValues = new Set([...required, '--exposed-schemas'])
  const flags = new Map<string, string>()
  let pgNetRetired = false
  let centralWorkload = false
  let phaseCCleanup = false
  let singleVaultReader = false
  let b6Enforcement = false
  for (let i = 0; i < input.length; i++) {
    const flag = input[i]
    if (flag === '--pg-net-retired') {
      if (pgNetRetired) throw new Error(usage)
      pgNetRetired = true
      continue
    }
    if (flag === '--central-workload') {
      if (centralWorkload) throw new Error(usage)
      centralWorkload = true
      continue
    }
    if (flag === '--phase-c-cleanup') {
      if (phaseCCleanup) throw new Error(usage)
      phaseCCleanup = true
      continue
    }
    if (flag === '--vault-single-reader') {
      if (singleVaultReader) throw new Error(usage)
      singleVaultReader = true
      continue
    }
    if (flag === '--b6-enforcement') {
      if (b6Enforcement) throw new Error(usage)
      b6Enforcement = true
      continue
    }
    const value = input[++i]
    if (!allowedValues.has(flag) || flags.has(flag) || !value || value.startsWith('--')) throw new Error(usage)
    flags.set(flag, value)
  }
  if (!required.every((flag) => flags.has(flag)) || !sha256.test(flags.get('--production-sha256')!)
    || !sha256.test(flags.get('--policies-sha256')!)) throw new Error(usage)
  const exposedSchemas = flags.get('--exposed-schemas')?.split(',').map((schema) => schema.trim())
  if (pgNetRetired && (!exposedSchemas || !validExposedSchemas(exposedSchemas))) {
    throw new Error('--pg-net-retired requires valid --exposed-schemas evidence')
  }
  if (!pgNetRetired && exposedSchemas) throw new Error('--exposed-schemas is only accepted with --pg-net-retired')
  if (centralWorkload && !pgNetRetired) throw new Error('--central-workload requires --pg-net-retired')
  if (phaseCCleanup && !centralWorkload) throw new Error('--phase-c-cleanup requires --central-workload')
  if (singleVaultReader && !phaseCCleanup) throw new Error('--vault-single-reader requires --phase-c-cleanup')
  if (b6Enforcement && !singleVaultReader) throw new Error('--b6-enforcement requires --vault-single-reader')
  const files = ['--catalog', '--production', '--policies'].map((flag) => realpathSync(flags.get(flag)!))
  const identities = files.map((file) => {
    const { dev, ino } = statSync(file)
    return key([dev, ino])
  })
  if (new Set(identities).size !== files.length) throw new Error('Candidate and pinned review inputs must be separate files')
  const [catalog, production, policies] = files
  const productionInput = readJson(production, 'Production-derived review', flags.get('--production-sha256'))
  const policyInput = readJson(policies, 'Policy review', flags.get('--policies-sha256'))
  const active = parseActiveGrantManifest(JSON.parse(
    readFileSync(new URL('../../deploy/db-roles/coach-role-grants.json', import.meta.url), 'utf8'),
  ))
  if (centralWorkload && !active.centralWorkloadAccess) throw new Error('Missing reviewed central workload grants')
  return compareAnonLockout(
    parseCatalog(readJson(catalog, 'Candidate catalog')), productionInput, policyInput,
    { ...active, centralWorkloadAccess: centralWorkload ? active.centralWorkloadAccess : undefined },
    exposedSchemas ? { exposedSchemas } : undefined, phaseCCleanup ? readPhaseCCleanup() : undefined, singleVaultReader, b6Enforcement,
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = runAnonLockoutDrift(process.argv.slice(2))
    for (const exception of result.managedDefaultExceptions) {
      process.stderr.write('Recorded supabase_admin default outside postgres authority: ' + exception + '\n')
    }
    if (result.differences.length) {
      for (const difference of result.differences.slice(0, 40)) process.stderr.write(difference + '\n')
      process.stderr.write('Anon lockout drift failed with ' + result.differences.length + ' difference(s).\n')
      process.exitCode = 1
    } else {
      process.stdout.write('Anon lockout agrees with independently pinned ACL and policy reviews.\n')
    }
  } catch (error) {
    process.stderr.write((error instanceof z.ZodError ? 'Invalid production ACL or policy review input.'
      : error instanceof Error ? error.message : 'Invalid anon lockout inputs.') + '\n')
    process.exitCode = 1
  }
}
