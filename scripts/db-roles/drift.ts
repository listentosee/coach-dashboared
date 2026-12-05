import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { centralGrantRows } from './render-central-workload'
import vaultReaders from '../../deploy/db-roles/vault-readers.json'
import { parseActiveGrantManifest } from './render-active'
import { vaultAllowlistPairs, vaultReaderSource, vaultWorkloadRoles } from './render-vault'

const subjectRoles = ['anon', 'authenticated', 'authenticator', 'service_role', 'postgres', 'supabase_admin'] as const
const readerPairs = vaultAllowlistPairs(vaultReaders)
export const vaultReaderRoles = vaultWorkloadRoles.filter((role) => readerPairs.some(([allowed]) => allowed === role))

const workloadRoles = ['coach_app', 'coach_admin'] as const
const isWorkload = (name: string) => name === 'coach_app' || name === 'coach_admin'
const activeRoles = [...workloadRoles, 'coach_ingress'] as const
const isActiveWorkload = (name: string) => isWorkload(name) || name === 'coach_ingress'

export const privilege = {
  SELECT: 1, INSERT: 2, UPDATE: 4, DELETE: 8, TRUNCATE: 16, REFERENCES: 32, TRIGGER: 64,
  MAINTAIN: 128, USAGE: 256, EXECUTE: 512, CREATE: 1024, CONNECT: 2048, TEMPORARY: 4096,
} as const

const masks = {
  database: privilege.CREATE | privilege.CONNECT | privilege.TEMPORARY,
  schema: privilege.USAGE | privilege.CREATE,
  type: privilege.USAGE,
  relation: privilege.SELECT | privilege.INSERT | privilege.UPDATE | privilege.DELETE | privilege.TRUNCATE
    | privilege.REFERENCES | privilege.TRIGGER | privilege.MAINTAIN,
  sequence: privilege.USAGE | privilege.SELECT | privilege.UPDATE,
  column: privilege.SELECT | privilege.INSERT | privilege.UPDATE | privilege.REFERENCES,
  routine: privilege.EXECUTE,
} as const

const defaultMasks = {
  r: masks.relation, S: masks.sequence, f: masks.routine, T: masks.type, n: masks.schema,
} as const

type Kind = keyof typeof masks
type DefaultKind = keyof typeof defaultMasks
type Role = [
  name: string, login: boolean, inherit: boolean, superuser: boolean, bypassRls: boolean,
  createDb: boolean, createRole: boolean, replication: boolean, connectionLimit: number, validUntil: string | null,
]
type Membership = [
  grantedRole: string, member: string, grantor: string, admin: boolean, inherit: boolean, set: boolean,
]
type Grant = [grantor: string, grantee: string | null, privileges: number, grantOptions: number]
type Effective = [role: string, privileges: number, grantOptions: number]
type DefaultAcl = [creator: string, schema: string | null, kind: DefaultKind, grants: Grant[]]
type Metadata = string | number | boolean
type CatalogObject = [
  kind: Kind, schema: string | null, name: string, detail: string | null, owner: string,
  attributes: Metadata[], grants: Grant[], effective: Effective[],
]
type Policy = [
  schema: string, table: string, name: string, command: string, permissive: boolean, roles: (string | null)[],
  usingHash: string | null, checkHash: string | null,
]
type Trigger = [
  schema: string, table: string, name: string, routineSchema: string, routine: string, arguments: string,
  enabled: string, kind: number, hasCondition: boolean,
]
type StorageRelation = [schema: string, table: string, constraint: string, kind: string, definitionHash: string]
type Dependency = [role: string, catalog: string, kind: string, scope: 'shared' | 'current' | 'other', count: number]
type RoutineSource = [
  schema: string, name: string, arguments: string, sourceHash: string,
  directNetReference: boolean, dynamicSql: boolean, mayReachNet: boolean,
]
type RoutineArguments = [schema: string, name: string, identity: string, types: string[]]
type ScopeKind = 'shared' | 'current' | 'other'
type ActiveProof = {
  routineArguments: RoutineArguments[]
  unprojectedScopedDependencies: Dependency[]
  scopedRoleSettings: [role: string, scope: ScopeKind][]
}
type PostgrestSetting = [databaseScope: 'all' | 'current', roleScope: 'all' | 'authenticator', schemas: string[]]

export interface CatalogSnapshot {
  format: 1
  postgresMajor: 16 | 17
  bootstrapRole: string
  effectiveRoles: string[]
  roles: Role[]
  memberships: Membership[]
  defaults: DefaultAcl[]
  objects: CatalogObject[]
  routineSources: RoutineSource[]
  postgrestSettings: PostgrestSetting[]
  policies: Policy[]
  triggers: Trigger[]
  storageRelations: StorageRelation[]
  scopedDependencies: Dependency[]
  vaultNameContract: [string]
  vaultAllowlist?: [string, string][] | null
  vaultReaderSettings?: string[] | null
  dataApiGuard?: {
    settings: [databaseScope: 'all' | 'current', roleScope: 'all' | 'authenticator', setting: string][]
    functionSettings: string[] | null
  }
  activeProof?: ActiveProof
}

type Mode = 'p21' | 'unchanged'
const fields = [
  'format', 'postgresMajor', 'bootstrapRole', 'effectiveRoles', 'roles', 'memberships', 'defaults', 'objects',
  'policies', 'triggers', 'storageRelations', 'scopedDependencies', 'vaultNameContract', 'routineSources', 'postgrestSettings',
]
const sha256 = /^[0-9a-f]{64}$/
const vaultNameContract = [vaultReaders.readers.authAdminKey.secretName]
const schemaIdentifier = /^[a-zA-Z_][a-zA-Z_0-9]{0,62}$/
// Entries must bind [schema, name, identity arguments, definer owner, source SHA-256].
const reviewedNetDefiners: ReadonlySet<string> = new Set()

function requireShape(condition: unknown, where: string): asserts condition {
  if (!condition) throw new Error('Invalid catalog snapshot at ' + where)
}

function text(value: unknown, min = 1, max = 4096): value is string {
  return typeof value === 'string' && value.length >= min && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value)
}

function integer(value: unknown, minimum = 0): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum
}

function tuple(value: unknown, length: number): value is unknown[] {
  return Array.isArray(value) && value.length === length
}

function enumValue<T extends Record<string, number>>(values: T, key: unknown): key is keyof T {
  return typeof key === 'string' && Object.hasOwn(values, key)
}

function bool(value: unknown): value is boolean {
  return typeof value === 'boolean'
}

const keyOf = (value: readonly unknown[]) => JSON.stringify(value)
const ordered = (values: readonly unknown[]) => values.map((value) => JSON.stringify(value)).sort()
const sameSet = (one: readonly unknown[], other: readonly unknown[]) => keyOf(ordered(one)) === keyOf(ordered(other))

function section(value: unknown, where: string, check: (row: unknown) => boolean, key: (row: unknown[]) => string) {
  requireShape(Array.isArray(value), where)
  const seen = new Set<string>()
  for (const [index, row] of value.entries()) {
    requireShape(Array.isArray(row) && check(row), where + '[' + index + ']')
    const identity = key(row)
    requireShape(!seen.has(identity), where + ' duplicate identity')
    seen.add(identity)
  }
}

function access(allowed: unknown, grantable: unknown, mask: number): boolean {
  return integer(allowed, 1) && allowed <= mask && (allowed & mask) === allowed
    && integer(grantable) && grantable <= allowed && (grantable & allowed) === grantable
}

function roleExists(ids: ReadonlySet<string>, value: unknown): value is string {
  return text(value) && ids.has(value)
}

function grants(value: unknown, mask: number, roles: ReadonlySet<string>): boolean {
  if (!Array.isArray(value)) return false
  const principals = new Set<string>()
  for (const row of value) {
    if (!tuple(row, 4) || !roleExists(roles, row[0]) || !(row[1] === null || roleExists(roles, row[1]))
      || !access(row[2], row[3], mask) || (row[1] === null && row[3] !== 0)) return false
    const identity = keyOf(row.slice(0, 2))
    if (principals.has(identity)) return false
    principals.add(identity)
  }
  return true
}

function effective(value: unknown, mask: number, roles: ReadonlySet<string>): boolean {
  if (!Array.isArray(value)) return false
  const principals = new Set<string>()
  for (const row of value) {
    if (!tuple(row, 3) || !roleExists(roles, row[0]) || !access(row[1], row[2], mask) || principals.has(row[0])) {
      return false
    }
    principals.add(row[0])
  }
  return true
}

function attributes(kind: Kind, value: unknown): boolean {
  switch (kind) {
    case 'database': return tuple(value, 1) && bool(value[0])
    case 'schema': return tuple(value, 0)
    case 'type': return tuple(value, 1) && typeof value[0] === 'string' && /^[bcdeprm]$/.test(value[0])
    case 'relation': return tuple(value, 5) && typeof value[0] === 'string'
      && /^[rpvmf]$/.test(value[0]) && value.slice(1).every(bool)
    case 'sequence': return tuple(value, 5) && value[0] === 'S' && value.slice(1).every(bool)
    case 'column': return tuple(value, 3) && integer(value[0], 1) && text(value[1]) && bool(value[2])
    case 'routine': return tuple(value, 7) && typeof value[0] === 'string' && /^[fpaw]$/.test(value[0])
      && bool(value[1]) && text(value[2]) && bool(value[3]) && text(value[4])
      && typeof value[5] === 'string' && /^[isv]$/.test(value[5]) && bool(value[6])
  }
}

function scopeKind(value: unknown): value is ScopeKind {
  return value === 'shared' || value === 'current' || value === 'other'
}

function nullableHash(value: unknown): boolean {
  return value === null || (typeof value === 'string' && sha256.test(value))
}

function objectKey(kind: Kind, schema: string | null, name: string, detail: string | null) {
  return keyOf([kind, schema, name, detail])
}

function objectKeyFromRow(row: CatalogObject) {
  return objectKey(row[0], row[1], row[2], row[3])
}

function validateReferences(snapshot: CatalogSnapshot) {
  const byKey = new Map(snapshot.objects.map((row) => [objectKeyFromRow(row), row]))
  requireShape(byKey.has(objectKey('database', null, '@current', null)), 'objects current database')
  requireShape(byKey.has(objectKey('schema', null, 'public', null)), 'objects public schema')
  for (const row of snapshot.objects) {
    const [kind, schema, name, , owner] = row
    if (schema !== null) {
      requireShape(byKey.has(objectKey('schema', null, schema, null)), 'objects schema reference')
    }
    if (kind === 'column') {
      const parent = byKey.get(objectKey('relation', schema, name, null))
      requireShape(parent?.[4] === owner, 'objects column parent/owner')
    }
  }
  const sourceKeys = new Set(snapshot.routineSources.map(([schema, name, args]) => objectKey('routine', schema, name, args)))
  requireShape(snapshot.objects.filter(([kind]) => kind === 'routine').length === sourceKeys.size
    && [...sourceKeys].every((key) => byKey.has(key)), 'routineSources object references')
  for (const row of [...snapshot.policies, ...snapshot.triggers, ...snapshot.storageRelations]) {
    requireShape(byKey.has(objectKey('relation', row[0], row[1], null)), 'table metadata reference')
  }
}

export function parseCatalog(raw: unknown): CatalogSnapshot {
  requireShape(raw !== null && typeof raw === 'object' && !Array.isArray(raw), 'root')
  const value = raw as Record<string, unknown>
  const hasActiveProof = Object.hasOwn(value, 'activeProof')
  const hasVault = Object.hasOwn(value, 'vaultAllowlist')
  const hasGuard = Object.hasOwn(value, 'dataApiGuard')
  requireShape(sameSet(Object.keys(value), [
    ...fields, ...(hasActiveProof ? ['activeProof'] : []),
    ...(hasVault ? ['vaultAllowlist', 'vaultReaderSettings'] : []),
    ...(hasGuard ? ['dataApiGuard'] : []),
  ]), 'fields')
  requireShape(value.format === 1 && (value.postgresMajor === 16 || value.postgresMajor === 17), 'format/version')
  const major = value.postgresMajor
  const supportedMask = (mask: number) => major === 16 ? mask & ~privilege.MAINTAIN : mask
  section(value.roles, 'roles', (row) => tuple(row, 10) && text(row[0]) && row.slice(1, 8).every(bool)
    && integer(row[8], -1) && (row[9] === null || text(row[9], 1, 64)), (row) => keyOf(row.slice(0, 1)))
  const roles = value.roles as Role[]
  const roleIds = new Set(roles.map(([name]) => name))
  requireShape(roles.some(([name, , , superuser]) => name === value.bootstrapRole && superuser), 'bootstrapRole')
  requireShape(subjectRoles.every((role) => roleIds.has(role)), 'observed legacy roles')
  const observedWorkloads = hasActiveProof ? activeRoles : workloadRoles
  const observers = new Set<string>([...subjectRoles, ...observedWorkloads.filter((role) => roleIds.has(role))])
  if (Array.isArray(value.vaultAllowlist) && roleIds.has('coach_auth')) observers.add('coach_auth')
  if (roleIds.has('coach_student')) observers.add('coach_student')
  if (hasVault && value.vaultAllowlist !== null) {
    section(value.vaultAllowlist, 'vaultAllowlist', (row) => tuple(row, 2) && text(row[0]) && text(row[1]), keyOf)
  }
  if (hasVault && value.vaultReaderSettings !== null) {
    requireShape(Array.isArray(value.vaultReaderSettings) && value.vaultReaderSettings.every((setting) => text(setting)), 'vaultReaderSettings')
  }
  if (hasGuard) {
    const guard = value.dataApiGuard as Record<string, unknown>
    requireShape(guard !== null && typeof guard === 'object'
      && sameSet(Object.keys(guard), ['settings', 'functionSettings']), 'dataApiGuard fields')
    section(guard.settings, 'dataApiGuard settings', (row) => tuple(row, 3)
      && (row[0] === 'all' || row[0] === 'current') && (row[1] === 'all' || row[1] === 'authenticator')
      && text(row[2]), (row) => keyOf(row.slice(0, 2)))
    requireShape(guard.functionSettings === null || Array.isArray(guard.functionSettings)
      && guard.functionSettings.every((setting) => text(setting)), 'dataApiGuard functionSettings')
  }
  requireShape(Array.isArray(value.effectiveRoles) && sameSet(value.effectiveRoles, [...observers]), 'effectiveRoles')

  section(value.memberships, 'memberships', (row) => tuple(row, 6)
    && row.slice(0, 3).every((name) => roleExists(roleIds, name)) && row.slice(3).every(bool),
  (row) => keyOf(row.slice(0, 3)))
  section(value.defaults, 'defaults', (row) => tuple(row, 4) && roleExists(roleIds, row[0])
    && (row[1] === null || text(row[1])) && enumValue(defaultMasks, row[2])
    && grants(row[3], supportedMask(defaultMasks[row[2]]), roleIds), (row) => keyOf(row.slice(0, 3)))
  section(value.objects, 'objects', (row) => {
    if (!tuple(row, 8) || !enumValue(masks, row[0]) || !text(row[2]) || !roleExists(roleIds, row[4])) return false
    const [kind, schema, name, detail] = row
    const schemaOk = kind === 'database' || kind === 'schema' ? schema === null : text(schema)
    const detailOk = kind === 'routine' ? text(detail, 0) : kind === 'column' ? text(detail) : detail === null
    const mask = supportedMask(masks[kind])
    return schemaOk && detailOk && (kind !== 'database' || name === '@current') && attributes(kind, row[5])
      && grants(row[6], mask, roleIds) && effective(row[7], mask, observers)
  }, (row) => keyOf(row.slice(0, 4)))
  section(value.routineSources, 'routineSources', (row) => tuple(row, 7)
    && text(row[0]) && text(row[1]) && text(row[2], 0) && typeof row[3] === 'string' && sha256.test(row[3])
    && row.slice(4).every(bool) && (!(row[4] || row[5]) || row[6] === true), (row) => keyOf(row.slice(0, 3)))
  section(value.postgrestSettings, 'postgrestSettings', (row) => tuple(row, 3)
    && (row[0] === 'all' || row[0] === 'current') && (row[1] === 'all' || row[1] === 'authenticator')
    && Array.isArray(row[2]) && row[2].length > 0 && new Set(row[2]).size === row[2].length
    && row[2].every((schema) => typeof schema === 'string' && schemaIdentifier.test(schema)),
  (row) => keyOf(row.slice(0, 2)))
  section(value.policies, 'policies', (row) => tuple(row, 8) && row.slice(0, 3).every((name) => text(name))
    && typeof row[3] === 'string' && /^[*rawd]$/.test(row[3]) && bool(row[4])
    && Array.isArray(row[5]) && row[5].length > 0 && new Set(row[5]).size === row[5].length
    && row[5].every((role) => role === null || roleExists(roleIds, role))
    && nullableHash(row[6]) && nullableHash(row[7]), (row) => keyOf(row.slice(0, 3)))
  section(value.triggers, 'triggers', (row) => tuple(row, 9) && row.slice(0, 5).every((name) => text(name))
    && text(row[5], 0) && typeof row[6] === 'string' && /^[ODRA]$/.test(row[6])
    && integer(row[7], 1) && bool(row[8]), (row) => keyOf(row.slice(0, 3)))
  section(value.storageRelations, 'storageRelations', (row) => tuple(row, 5)
    && (row[0] === 'storage' || row[0] === 'realtime') && row.slice(1, 4).every((name) => text(name))
    && typeof row[4] === 'string' && sha256.test(row[4]), (row) => keyOf(row.slice(0, 3)))
  const dependency = (row: unknown) => tuple(row, 5)
    && roleExists(roleIds, row[0]) && (hasActiveProof ? isActiveWorkload(row[0]) : isWorkload(row[0]))
    && text(row[1]) && text(row[2], 1, 1) && scopeKind(row[3]) && integer(row[4], 1)
  const dependencyKey = (row: readonly unknown[]) => keyOf(row.slice(0, 4))
  section(value.scopedDependencies, 'scopedDependencies', dependency, dependencyKey)
  if (hasActiveProof) {
    requireShape(value.activeProof !== null && typeof value.activeProof === 'object', 'activeProof')
    const proof = value.activeProof as Record<string, unknown>
    requireShape(sameSet(Object.keys(proof), [
      'routineArguments', 'unprojectedScopedDependencies', 'scopedRoleSettings',
    ]), 'activeProof fields')
    section(proof.routineArguments, 'activeProof routineArguments', (row) => tuple(row, 4)
      && text(row[0]) && text(row[1]) && text(row[2], 0) && Array.isArray(row[3])
      && row[3].every((type) => text(type)), firstThree)
    const signatures = proof.routineArguments as RoutineArguments[]
    requireShape(sameSet(signatures.map(firstThree), (value.routineSources as RoutineSource[]).map(firstThree)),
      'activeProof routineArguments references')
    requireShape(new Set(signatures.map(([schema, name, , types]) => keyOf([schema, name, types]))).size === signatures.length,
      'activeProof duplicate routine signature')
    section(proof.unprojectedScopedDependencies, 'activeProof unprojectedScopedDependencies', dependency, dependencyKey)
    section(proof.scopedRoleSettings, 'activeProof scopedRoleSettings', (row) => tuple(row, 2)
      && roleExists(roleIds, row[0]) && isActiveWorkload(row[0]) && scopeKind(row[1]), keyOf)
  }
  requireShape(Array.isArray(value.vaultNameContract) && sameSet(value.vaultNameContract, vaultNameContract), 'vaultNameContract')

  const snapshot = raw as CatalogSnapshot
  validateReferences(snapshot)
  return snapshot
}

function indexCatalog(snapshot: CatalogSnapshot) {
  return new Map(snapshot.objects.map((row) => [objectKeyFromRow(row), row]))
}

function publicMasks(row: CatalogObject | undefined): [number, number] {
  let allowed = 0
  let grantable = 0
  for (const [, grantee, privileges, grantOptions] of row?.[6] ?? []) {
    if (grantee === null) {
      allowed |= privileges
      grantable |= grantOptions
    }
  }
  return [allowed, grantable]
}

function expectedPublic(row: CatalogObject, index: ReturnType<typeof indexCatalog>): [number, number] {
  const [allowed, grantable] = publicMasks(row)
  if (row[0] !== 'column') return [allowed, grantable]
  // PostgreSQL's column check includes the corresponding table privilege.
  const [parentAllowed, parentGrantable] = publicMasks(index.get(objectKey('relation', row[1], row[2], null)))
  return [allowed | (parentAllowed & masks.column), grantable | (parentGrantable & masks.column)]
}

function objectLabel(row: CatalogObject) {
  return row.slice(0, 4).filter((part) => part !== null).map((part) => JSON.stringify(part)).join(' ')
}

function privilegeNames(mask: number) {
  return Object.entries(privilege).filter(([, bit]) => (mask & bit) !== 0).map(([name]) => name).join(', ') || 'none'
}

function roleMasks(
  snapshot: CatalogSnapshot, row: CatalogObject | undefined, role: string, index: ReturnType<typeof indexCatalog>,
): [number, number] {
  if (!row) return [0, 0]
  if (!snapshot.effectiveRoles.includes(role)) return expectedPublic(row, index)
  const observed = row[7].find(([principal]) => principal === role)
  return observed ? [observed[1], observed[2]] : [0, 0]
}

function isDataObject(kind: Kind) {
  return kind === 'relation' || kind === 'column' || kind === 'sequence'
}

function reviewedDefiner(row: CatalogObject, source: RoutineSource | undefined) {
  return row[0] === 'routine' && row[5][1] === true && source !== undefined
    && reviewedNetDefiners.has(keyOf([row[1], row[2], row[3], row[4], source[3]]))
}

function exposureChecks(
  snapshot: CatalogSnapshot, exposedSchemas: readonly string[],
): { violations: string[]; providerRelations: string[] } {
  const index = indexCatalog(snapshot)
  const sources = new Map(snapshot.routineSources.map((source) => [firstThree(source), source]))
  const violations: string[] = []
  const providerRelations: string[] = []
  const providerSchemas = new Set(['extensions', 'graphql', 'graphql_public', 'net'])
  if (exposedSchemas.includes('net')) violations.push('PostgREST exposes the net schema')
  for (const [database, role, dbSetting] of snapshot.postgrestSettings) {
    if (!sameSet(dbSetting, exposedSchemas)) {
      violations.push('PostgREST schema evidence disagrees with captured pgrst.db_schemas at '
        + keyOf([database, role]))
    }
  }

  for (const row of snapshot.objects) {
    const [kind, schema, name, detail, , properties] = row
    const ns = schema === null ? undefined : index.get(objectKey('schema', null, schema, null))
    const rawSchemaUsage = (publicMasks(ns)[0] & privilege.USAGE) !== 0
    const publicMask = publicMasks(row)[0]
    if (schema === 'net' || (kind === 'schema' && name === 'net')) {
      const authenticated = roleMasks(snapshot, row, 'authenticated', index)
      for (const role of workloadRoles) {
        const observed = roleMasks(snapshot, row, role, index)
        const excess = observed[0] & ~authenticated[0]
        const excessGrant = observed[1] & ~authenticated[1]
        if (excess || excessGrant) {
          violations.push('Scoped net privileges exceed authenticated for ' + role + ' on ' + objectLabel(row)
            + '; privileges ' + privilegeNames(excess) + '; grant options ' + privilegeNames(excessGrant))
        }
      }
      if (isDataObject(kind) && publicMask) {
        providerRelations.push('PUBLIC ACL ' + privilegeNames(publicMask) + ' on ' + objectLabel(row)
          + '; PUBLIC schema USAGE ' + (rawSchemaUsage ? 'present' : 'absent'))
      }
    }

    if (isDataObject(kind) && schema !== null && schema !== 'net' && rawSchemaUsage && publicMask) {
      const target = providerSchemas.has(schema) ? providerRelations : violations
      target.push('PUBLIC has relation privileges with schema USAGE on ' + objectLabel(row))
    }
    if (kind !== 'routine' || properties[2] === 'trigger' || properties[2] === 'event_trigger') continue
    const source = sources.get(keyOf([schema, name, detail]))
    const approvedSender = reviewedDefiner(row, source)
    if (!approvedSender && rawSchemaUsage && publicMask && properties[1] === true) {
      violations.push('PUBLIC can execute a SECURITY DEFINER routine with schema USAGE on ' + objectLabel(row))
    }
    if (schema === 'public' && !approvedSender && source?.[6]) {
      for (const role of workloadRoles) {
        const canUseSchema = (roleMasks(snapshot, ns, role, index)[0] & privilege.USAGE) !== 0
        const canExecute = (roleMasks(snapshot, row, role, index)[0] & privilege.EXECUTE) !== 0
        if (canUseSchema && canExecute) {
          violations.push('Scoped role can execute an unreviewed public routine that may write net: '
            + role + ' on ' + objectLabel(row))
        }
      }
    }
  }
  return { violations, providerRelations }
}

function compareRows<Row extends readonly unknown[]>(
  name: string,
  expected: Row[],
  candidate: Row[],
  identity: (row: Row) => string,
  normalized: (row: Row) => readonly unknown[],
  differences: string[],
) {
  const after = new Map(candidate.map((row) => [identity(row), row]))
  for (const row of expected) {
    const id = identity(row)
    const observed = after.get(id)
    if (!observed) differences.push(name + ' missing ' + id)
    else if (keyOf(normalized(row)) !== keyOf(normalized(observed))) differences.push(name + ' changed ' + id)
    after.delete(id)
  }
  for (const id of after.keys()) differences.push(name + ' unexpected ' + id)
}

const plain = <Row extends readonly unknown[]>(row: Row) => row
const first = (row: readonly unknown[]) => keyOf(row.slice(0, 1))
const firstThree = (row: readonly unknown[]) => keyOf(row.slice(0, 3))

function isScopedMembership(row: Membership) {
  return row.slice(0, 3).some((part) => typeof part === 'string' && isWorkload(part))
}

function reachableMemberships(edges: Membership[], member: string) {
  const reachable = new Set([member])
  const pending = [member]
  for (const principal of pending) {
    for (const [parent, child] of edges) {
      if (child !== principal || reachable.has(parent)) continue
      reachable.add(parent)
      pending.push(parent)
    }
  }
  reachable.delete(member)
  return reachable
}

function checkScopeAddition(expected: CatalogSnapshot, candidate: CatalogSnapshot, creator: string) {
  const differences: string[] = []
  if (expected.roles.some(([role]) => isWorkload(role))) differences.push('P2.1 expected catalog must precede workload role creation')
  const creatorRole = expected.roles.find(([role]) => role === creator)
  if (!creatorRole || isWorkload(creator) || !(creatorRole[3] || creatorRole[6])) {
    differences.push('P2.1 creator must be an existing role-creation principal in the reviewed catalog')
  }
  const scopedEdges = candidate.memberships.filter(isScopedMembership)
  const knownEdges = new Set<string>()
  for (const name of workloadRoles) {
    const inert: Role = [name, false, false, false, false, false, false, false, -1, null]
    if (keyOf(candidate.roles.find(([role]) => role === name) ?? []) !== keyOf(inert)) {
      differences.push('P2.1 role attributes are missing or differ for ' + name)
    }
    const gateway: Membership = [name, 'authenticator', creator, false, false, true]
    const ownerAdmin: Membership = [name, creator, expected.bootstrapRole, true, false, false]
    knownEdges.add(keyOf(gateway))
    if (creator !== expected.bootstrapRole && creator !== 'authenticator') knownEdges.add(keyOf(ownerAdmin))
    if (!scopedEdges.some((row) => keyOf(row) === keyOf(gateway))) {
      differences.push('P2.1 exact SET-only authenticator membership is missing for ' + name)
    }
  }
  for (const edge of scopedEdges) {
    if (!knownEdges.has(keyOf(edge))) differences.push('P2.1 unexpected scoped membership ' + keyOf(edge))
  }
  for (const member of ['anon', 'authenticated', ...workloadRoles]) {
    const path = reachableMemberships(candidate.memberships, member)
    for (const destination of [...workloadRoles, ...(isWorkload(member) ? ['service_role'] : [])]) {
      if (path.has(destination)) differences.push('P2.1 forbidden membership path from ' + member + ' to ' + destination)
    }
  }
  for (const dependency of candidate.scopedDependencies) {
    differences.push('P2.1 scoped role has a persistent object dependency ' + keyOf(dependency))
  }

  const index = indexCatalog(expected)
  for (const row of candidate.objects) {
    const previous = index.get(objectKeyFromRow(row))
    if (!previous) continue
    const publicOnly = expectedPublic(previous, index)
    for (const role of workloadRoles) {
      const observed = row[7].find(([subject]) => subject === role)?.slice(1) ?? [0, 0]
      if (keyOf(observed) !== keyOf(publicOnly)) {
        differences.push('P2.1 effective privileges differ from pre-existing PUBLIC for ' + role + ' on ' + objectLabel(row))
      }
    }
  }
  return differences
}

export function compareCatalogs(
  expected: CatalogSnapshot, candidate: CatalogSnapshot, mode: Mode,
  exposedSchemas: readonly string[], creator = 'postgres',
): { differences: string[]; inheritedProviderRelations: string[] } {
  const differences: string[] = []
  if (expected.postgresMajor !== candidate.postgresMajor || expected.bootstrapRole !== candidate.bootstrapRole) {
    differences.push('PostgreSQL major or bootstrap role changed')
  }
  const projection = mode === 'p21'
  // An older format-1 receipt did not observe ingress effective ACLs. Compare
  // the observation shared by both inputs in the historical modes.
  const observeIngress = Boolean(expected.activeProof && candidate.activeProof)
  const candidateRoles = candidate.roles.filter(([name]) => !projection || !isWorkload(name))
  const candidateMemberships = candidate.memberships.filter((row) => !projection || !isScopedMembership(row))
  compareRows('role', expected.roles, candidateRoles, first, plain, differences)
  compareRows('membership', expected.memberships, candidateMemberships, firstThree, plain, differences)
  compareRows('default ACL', expected.defaults, candidate.defaults, firstThree,
    (row) => [...row.slice(0, 3), ordered(row[3])], differences)
  compareRows('object owner/ACL/attributes', expected.objects, candidate.objects, objectKeyFromRow,
    (row) => [...row.slice(0, 6), ordered(row[6]), ordered(row[7].filter(([role]) => (!projection || !isWorkload(role))
      && (role !== 'coach_ingress' || observeIngress)))],
    differences)
  compareRows('routine source/security signals', expected.routineSources, candidate.routineSources, firstThree, plain, differences)
  compareRows('PostgREST DB setting', expected.postgrestSettings, candidate.postgrestSettings,
    (row) => keyOf(row.slice(0, 2)), (row) => [...row.slice(0, 2), ordered(row[2])], differences)
  compareRows('policy', expected.policies, candidate.policies, firstThree,
    (row) => [...row.slice(0, 5), ordered(row[5]), ...row.slice(6)], differences)
  compareRows('trigger', expected.triggers, candidate.triggers, firstThree, plain, differences)
  compareRows('Storage/Realtime relation', expected.storageRelations, candidate.storageRelations, firstThree, plain, differences)
  if (projection) differences.push(...checkScopeAddition(expected, candidate, creator))
  else compareRows('scoped object dependency',
    expected.scopedDependencies.filter(([role]) => role !== 'coach_ingress' || observeIngress),
    candidate.scopedDependencies.filter(([role]) => role !== 'coach_ingress' || observeIngress),
    (row) => keyOf(row.slice(0, 4)), plain, differences)
  const exposure = exposureChecks(candidate, exposedSchemas)
  differences.push(...exposure.violations)
  return { differences, inheritedProviderRelations: exposure.providerRelations }
}

type ActiveManifest = ReturnType<typeof parseActiveGrantManifest>
type ActiveGrant = ActiveManifest['activeObjectGrants'][number]
type ActiveColumnGrant = Extract<ActiveGrant, { kind: 'columns' }>
type ActiveStorageGrant = Extract<ActiveGrant, { kind: 'storage_insert' }>
type ActiveDirectGrants = Map<string, Map<string, number>>

function requireActiveRoleGraph(expected: CatalogSnapshot, candidate: CatalogSnapshot, creator: string, differences: string[]) {
  compareRows('Active role', expected.roles, candidate.roles, first, plain, differences)
  compareRows('Active membership', expected.memberships, candidate.memberships, firstThree, plain, differences)
  for (const role of activeRoles) {
    const inert: Role = [role, false, false, false, false, false, false, false, -1, null]
    if (keyOf(candidate.roles.find(([name]) => name === role) ?? []) !== keyOf(inert)) {
      differences.push('Active inert role attributes are missing or differ for ' + role)
    }
    const gatewayEdge: Membership = [role, 'authenticator', creator, false, false, true]
    const ownerAdmin: Membership = [role, creator, candidate.bootstrapRole, true, false, false]
    const edges = candidate.memberships.filter((membership) => membership.slice(0, 3).includes(role))
    if (!edges.some((edge) => keyOf(edge) === keyOf(gatewayEdge))) {
      differences.push('Active exact SET-only authenticator membership is missing for ' + role)
    }
    for (const edge of edges) {
      if (keyOf(edge) !== keyOf(gatewayEdge)
        && !(creator !== candidate.bootstrapRole && creator !== 'authenticator' && keyOf(edge) === keyOf(ownerAdmin))) {
        differences.push('Active unexpected workload membership ' + keyOf(edge))
      }
    }
  }
  for (const member of ['anon', 'authenticated', 'service_role', ...activeRoles]) {
    const reachable = reachableMemberships(candidate.memberships, member)
    for (const target of [...activeRoles, ...(isActiveWorkload(member) ? ['service_role'] : [])]) {
      if (reachable.has(target)) differences.push('Active forbidden membership path from ' + member + ' to ' + target)
    }
  }
}

// The old comparison API can still read historical policy receipts.
const zohoStoragePolicyRoutine = {
  schema: 'zoho_webhook_security', name: 'can_insert_signed_pdf', arguments: ['text'],
}
const zohoStoragePolicyExpression = "((bucket_id = 'signatures'::text) AND zoho_webhook_security.can_insert_signed_pdf(name))"

const policyCommand = { SELECT: 'r', INSERT: 'a', UPDATE: 'w', DELETE: 'd' } as const
const hashSql = (sql: string) => createHash('sha256').update(sql, 'utf8').digest('hex')

function expectedActivePolicy(grant: ActiveColumnGrant | ActiveStorageGrant): Policy {
  if (grant.kind === 'storage_insert') {
    return [grant.schema, grant.object, grant.policy, 'a', true, [grant.role], null, hashSql(zohoStoragePolicyExpression)]
  }
  const { column, equals } = grant.policy.predicate
  // Match pg_get_expr with pg_catalog-only search path. The renderer's
  // approved predicate is an equality against an integer or a text literal.
  const literal = typeof equals === 'number' ? String(equals) : "'" + equals.replaceAll("'", "''") + "'::text"
  const hash = hashSql('(' + column + ' = ' + literal + ')')
  const command = policyCommand[grant.privilege]
  return [grant.schema, grant.object, grant.policy.name, command, true, [grant.role],
    command === 'a' ? null : hash, command === 'a' || command === 'w' ? hash : null]
}

function activePolicies(
  baseline: Policy[], candidate: Policy[], manifest: ActiveManifest, differences: string[],
) {
  const reviewed = new Map(baseline.map((policy) => [firstThree(policy), policy]))
  for (const { schema, table, name, role } of manifest.legacyPolicyRoleNarrowing) {
    const key = keyOf([schema, table, name])
    const policy = reviewed.get(key)
    if (!policy || !sameSet(policy[5], [null])) {
      differences.push('Active legacy policy role narrowing must target a pinned PUBLIC policy ' + key)
      continue
    }
    reviewed.set(key, [policy[0], policy[1], policy[2], policy[3], policy[4], [role], policy[6], policy[7]])
  }
  const scopedPolicyKeys = new Set<string>()
  const policyRows = manifest.activeObjectGrants.filter((grant) =>
    grant.kind === 'columns' || grant.kind === 'storage_insert')
  const policies = policyRows.map(expectedActivePolicy)
  if (manifest.centralWorkloadAccess) {
    for (const grant of centralGrantRows(manifest.centralWorkloadAccess)) {
      if (!grant.policy || !grant.schema || !grant.command) continue
      const check = hashSql(grant.bucket ? `(bucket_id = '${grant.bucket}'::text)` : 'true')
      policies.push([grant.schema, grant.object, grant.policy, grant.command, true, [grant.role],
        grant.command === 'a' ? null : check, grant.command === 'a' || grant.command === 'w' ? check : null])
    }
  }
  for (const policy of policies) {
    const key = firstThree(policy)
    if (reviewed.has(key)) {
      differences.push('Active manifest scoped policy collides with a pinned policy ' + key)
      continue
    }
    reviewed.set(key, policy)
    scopedPolicyKeys.add(key)
  }
  compareRows('Active policy', [...reviewed.values()], candidate, firstThree,
    (row) => [...row.slice(0, 5), ordered(row[5]), ...row.slice(6)], differences)
  // A matching policy does not close another permissive policy on that
  // operation. Unknown memberships have already been rejected independently.
  for (const policy of candidate) {
    const [schema, table, , command, , roles] = policy
    if (!scopedPolicyKeys.has(firstThree(policy)) && policies.some(([expectedSchema, expectedTable, ,
      expectedCommand, , expectedRoles]) => expectedSchema === schema && expectedTable === table
      && (command === '*' || command === expectedCommand)
      && (roles.includes(null) || expectedRoles.some(role => roles.includes(role))))) {
      differences.push('Active extra applicable policy for a manifest operation ' + firstThree(policy))
    }
  }
}

function manifestDirectGrants(candidate: CatalogSnapshot, manifest: ActiveManifest, creator: string, differences: string[]) {
  const direct: ActiveDirectGrants = new Map()
  const index = indexCatalog(candidate)
  const routineTypes = new Map(candidate.activeProof!.routineArguments.map(([schema, name, identity, types]) =>
    [keyOf([schema, name, types]), objectKey('routine', schema, name, identity)]))
  function add(key: string, role: string, mask: number) {
    const grants = direct.get(key) ?? new Map<string, number>()
    grants.set(role, (grants.get(role) ?? 0) | mask)
    direct.set(key, grants)
  }
  function addRoutine(schema: string, object: string, args: readonly string[], role: string, requireDefiner = true) {
    const signature = keyOf([schema, object, args])
    const key = routineTypes.get(signature)
    const routine = key === undefined ? undefined : index.get(key)
    if (!key || !routine) {
      differences.push('Active manifest routine missing ' + signature)
      return
    }
    if (routine[4] !== creator || routine[5][0] !== 'f' || (requireDefiner && routine[5][1] !== true)) {
      differences.push('Active manifest routine must be a reviewed owner function'
        + (requireDefiner ? ' with SECURITY DEFINER ' : ' ') + signature)
    }
    add(key, role, privilege.EXECUTE)
  }
  for (const grant of [...manifest.activeObjectGrants, ...manifest.retainedColumnGrants]) {
    const { schema, object, role } = grant
    if ('kind' in grant && grant.kind === 'routine') {
      addRoutine(schema, object, grant.arguments, role)
      continue
    }
    const relationKey = objectKey('relation', schema, object, null)
    const relation = index.get(relationKey)
    if (!relation || !['r', 'p'].includes(String(relation[5][0])) || relation[5][1] !== true) {
      differences.push('Active scoped policy requires enabled RLS on ' + keyOf([schema, object]))
    }
    if ('kind' in grant && grant.kind === 'storage_insert') {
      const storageSchema = objectKey('schema', null, schema, null)
      if (!index.has(storageSchema)) differences.push('Active manifest Storage schema missing ' + schema)
      add(storageSchema, role, privilege.USAGE)
      add(relationKey, role, privilege.INSERT)
      const helper = zohoStoragePolicyRoutine
      addRoutine(helper.schema, helper.name, helper.arguments, role)
      continue
    }
    for (const column of grant.columns) {
      const key = objectKey('column', schema, object, column)
      if (!index.has(key)) differences.push('Active manifest column missing ' + key)
      else add(key, role, privilege[grant.privilege])
    }
  }
  if (manifest.centralWorkloadAccess) {
    for (const grant of centralGrantRows(manifest.centralWorkloadAccess)) {
      const { schema, object, role } = grant
      if (grant.kind === 'routine') {
        const args = grant.arguments.map(type => type === 'timestamptz' ? 'timestamp with time zone' : type)
        addRoutine('public', object, args, role, false)
        continue
      }
      const key = objectKey(grant.kind === 'schema' ? 'schema' : 'relation', schema, object, null)
      const row = index.get(key)
      if (!row) {
        differences.push('Central workload grant target missing ' + key)
        continue
      }
      if (grant.kind === 'view' && (row[5][0] !== 'v' || row[5][3] !== true)) {
        differences.push('Central workload view must use security_invoker ' + key)
      } else if ((grant.kind === 'table' || grant.kind === 'storage')
        && (!['r', 'p'].includes(String(row[5][0])) || row[5][1] !== true)) {
        differences.push('Central workload table requires enabled RLS ' + key)
      }
      add(key, role, privilege[grant.privilege as keyof typeof privilege])
    }
  }
  return direct
}

export function inspectSingleVaultReader(
  snapshot: CatalogSnapshot, exposedSchemas: readonly string[], differences: string[], allowDataApiGuard = false,
) {
  const retiredSchemas = new Set(['coach_secrets', 'coach_vault_private'])
  if (!snapshot.vaultAllowlist || !sameSet(snapshot.vaultAllowlist, vaultAllowlistPairs(vaultReaders))) {
    differences.push('Vault allowlist differs from the approved role/name pairs')
  }
  const routines = snapshot.objects.filter(([kind, schema, name]) =>
    kind === 'routine' && schema === 'public' && name === 'get_coach_secret')
  const reader = routines[0]
  const expectedGrants = ['postgres', ...vaultReaderRoles].map((role) => ['postgres', role, privilege.EXECUTE, 0])
  const expectedSource = createHash('sha256').update(vaultReaderSource(vaultReaders)).digest('hex')
  if (routines.length !== 1 || !reader || reader[3] !== 'p_name text' || reader[4] !== 'postgres'
    || !sameSet(reader[6], expectedGrants)
    || keyOf(reader[5]) !== keyOf(['f', true, 'text', false, 'plpgsql', 's', false])
    || keyOf(snapshot.vaultReaderSettings ?? []) !== keyOf(['search_path=""'])
    || !snapshot.routineSources.some(([schema, name, signature, hash]) =>
      schema === 'public' && name === 'get_coach_secret' && signature === 'p_name text' && hash === expectedSource)) {
    differences.push('Vault reader signature, identity check, settings or ACL differs from the approved function')
  }
  for (const role of [...vaultWorkloadRoles, 'anon', 'authenticated', 'service_role', 'authenticator']) {
    const allowed = reader?.[7].find(([principal]) => principal === role)
    const expected = vaultReaderRoles.some((workload) => workload === role) ? [role, privilege.EXECUTE, 0] : undefined
    if (!snapshot.effectiveRoles.includes(role) || keyOf(allowed ?? []) !== keyOf(expected ?? [])) {
      differences.push('Unexpected effective Vault reader privilege for ' + role)
    }
  }
  const table = snapshot.objects.find(([kind, schema, name]) =>
    kind === 'relation' && schema === 'public' && name === 'coach_secret_allowlist')
  if (!table || table[4] !== 'postgres' || table[5][0] !== 'r' || table[5][1] !== true || table[5][2] !== false
    || snapshot.policies.some(([schema, name]) => schema === 'public' && name === 'coach_secret_allowlist')) {
    differences.push('Vault allowlist table owner, RLS or policies differ from the approved table')
  }
  for (const row of snapshot.objects) {
    const [kind, schema, name, detail, , , acl, effective] = row
    if (retiredSchemas.has(schema ?? '') || (kind === 'schema' && retiredSchemas.has(name))) {
      differences.push('Retired Vault object remains: ' + objectLabel(row))
    }
    if (schema === 'public' && name === 'coach_secret_allowlist' && ['relation', 'column'].includes(kind)
      && (acl.some(([, role]) => role !== 'postgres')
        || effective.some(([role]) => role !== 'postgres' && role !== snapshot.bootstrapRole))) {
      differences.push('Unexpected Vault allowlist access: ' + objectLabel(row))
    }
    if ((schema === 'vault' && ['relation', 'column', 'sequence', 'routine'].includes(kind)
      || kind === 'schema' && name === 'vault')
      && effective.some(([role]) => vaultWorkloadRoles.some((workload) => workload === role))) {
      differences.push('Workload has direct Vault privilege: ' + objectLabel(row))
    }
    const isGuard = allowDataApiGuard && kind === 'routine' && name === 'data_api_guard' && detail === ''
    if (schema === 'public' && row !== reader && !isGuard && ['relation', 'column', 'sequence', 'routine'].includes(kind)
      && effective.some(([role]) => role === 'coach_auth')) {
      differences.push('Auth Admin workload has an unexpected public privilege: ' + objectLabel(row))
    }
  }
  for (const schema of [...exposedSchemas, ...snapshot.postgrestSettings.flatMap(([, , schemas]) => schemas)]) {
    if (retiredSchemas.has(schema) || schema === 'vault') differences.push('PostgREST exposes a retired or private Vault schema: ' + schema)
  }
}

function isVaultObject(row: CatalogObject) {
  return row[1] === 'coach_secrets' || row[1] === 'coach_vault_private'
    || (row[0] === 'schema' && (row[2] === 'coach_secrets' || row[2] === 'coach_vault_private'))
    || (row[1] === 'public' && (
      (row[0] === 'routine' && row[2] === 'get_coach_secret' && row[3] === 'p_name text')
      || (['relation', 'column'].includes(row[0]) && row[2] === 'coach_secret_allowlist')
    ))
}

function baselineVaultUnchanged(expected: CatalogSnapshot, candidate: CatalogSnapshot, differences: string[]) {
  compareRows('Active pinned B2 Vault object', expected.objects.filter(isVaultObject), candidate.objects.filter(isVaultObject),
    objectKeyFromRow, (row) => [...row.slice(0, 6), ordered(row[6]), ordered(row[7])], differences)
  const isVaultSource = ([schema]: RoutineSource) => schema === 'coach_secrets' || schema === 'coach_vault_private'
  compareRows('Active pinned B2 Vault routine source', expected.routineSources.filter(isVaultSource),
    candidate.routineSources.filter(isVaultSource), firstThree, plain, differences)
}

function scopedObjectAcls(
  expected: CatalogSnapshot, candidate: CatalogSnapshot, direct: ActiveDirectGrants, creator: string, differences: string[],
) {
  const before = indexCatalog(expected)
  const after = indexCatalog(candidate)
  for (const row of expected.objects) {
    if (!isVaultObject(row) && row[6].some(([, grantee]) => grantee !== null && isActiveWorkload(grantee))) {
      differences.push('Active B2 pin contains a named workload grant outside Vault on ' + objectLabel(row))
    }
  }

  for (const row of candidate.objects) {
    if (isVaultObject(row)) continue
    const key = objectKeyFromRow(row)
    const previous = before.get(key)
    const declared = direct.get(key)
    const scopedGrant = ([, grantee]: Grant) => grantee !== null && isActiveWorkload(grantee)
    if (isActiveWorkload(row[4])) differences.push('Active workload owns ' + objectLabel(row))
    if (previous && !sameSet(previous[6].filter((grant) => !scopedGrant(grant)), row[6].filter((grant) => !scopedGrant(grant)))) {
      differences.push('Active legacy/PUBLIC ACL differs on ' + objectLabel(row))
    }
    if (!previous && (declared || row[0] === 'routine') && row[6].some((grant) =>
      !scopedGrant(grant) && grant[1] !== row[4])) {
      differences.push('Active non-owner legacy/PUBLIC grant on a new routine or manifest object ' + objectLabel(row))
    }
    const expectedDirect = [...(declared ?? [])].map(([role, mask]): Grant => [creator, role, mask, 0])
    if (!sameSet(row[6].filter(scopedGrant), expectedDirect)) {
      differences.push('Active direct ACL differs on ' + objectLabel(row))
    }
    const ambient = previous ? expectedPublic(previous, before) : [0, 0]
    const tableGrants = row[0] === 'column' ? direct.get(objectKey('relation', row[1], row[2], null)) : undefined
    for (const role of activeRoles) {
      const [allowed, grantable] = roleMasks(candidate, row, role, after)
      const expectedAllowed = ambient[0] | (declared?.get(role) ?? 0) | ((tableGrants?.get(role) ?? 0) & masks.column)
      if (allowed !== expectedAllowed || grantable !== ambient[1]) {
        differences.push('Active effective ACL differs for ' + role + ' on ' + objectLabel(row)
          + '; expected ' + privilegeNames(expectedAllowed) + ', observed ' + privilegeNames(allowed)
          + '; expected grant options ' + privilegeNames(ambient[1]) + ', observed ' + privilegeNames(grantable))
      }
    }
  }
}

export function compareActiveCatalogs(
  expected: CatalogSnapshot, candidate: CatalogSnapshot, exposedSchemas: readonly string[],
  manifestInput: unknown, creator = 'postgres',
): { differences: string[]; inheritedProviderRelations: string[] } {
  const differences: string[] = []
  if (!expected.activeProof || !candidate.activeProof
    || !activeRoles.every((role) => expected.effectiveRoles.includes(role) && candidate.effectiveRoles.includes(role))) {
    return { differences: ['Active mode requires a complete B2 and candidate catalog receipt'], inheritedProviderRelations: [] }
  }
  const manifest = parseActiveGrantManifest(manifestInput)
  if (expected.postgresMajor !== candidate.postgresMajor || expected.bootstrapRole !== candidate.bootstrapRole) {
    differences.push('PostgreSQL major or bootstrap role changed')
  }
  requireActiveRoleGraph(expected, candidate, creator, differences)
  for (const [role, scope] of candidate.activeProof.scopedRoleSettings) {
    differences.push('Active workload role has unexpected configuration ' + keyOf([role, scope]))
  }
  for (const dependency of candidate.activeProof.unprojectedScopedDependencies) {
    differences.push('Active unprojected scoped dependency ' + keyOf(dependency))
  }
  compareRows('Active default ACL', expected.defaults, candidate.defaults, firstThree,
    (row) => [...row.slice(0, 3), ordered(row[3])], differences)
  if (candidate.vaultAllowlist) inspectSingleVaultReader(candidate, exposedSchemas, differences)
  else baselineVaultUnchanged(expected, candidate, differences)
  for (const schema of ['vault', 'coach_vault_private']) {
    if (exposedSchemas.includes(schema)) differences.push('PostgREST exposes a private Vault schema: ' + schema)
  }
  if (exposedSchemas.includes(zohoStoragePolicyRoutine.schema)) {
    differences.push('PostgREST exposes the private Zoho reservation schema')
  }
  if (exposedSchemas.includes('fillout_survey_security')) {
    differences.push('PostgREST exposes the private Fillout enrichment schema')
  }
  activePolicies(expected.policies, candidate.policies, manifest, differences)

  const direct = manifestDirectGrants(candidate, manifest, creator, differences)
  scopedObjectAcls(expected, candidate, direct, creator, differences)
  const exposure = exposureChecks(candidate, exposedSchemas)
  differences.push(...exposure.violations)
  return { differences, inheritedProviderRelations: exposure.providerRelations }
}

const usage = 'Usage: tsx scripts/db-roles/drift.ts --catalog <candidate.json> --expected <reviewed-before.json> '
  + '--expected-sha256 <digest> --exposed-schemas <operator-verified,csv> [--mode p21|unchanged|active] [--creator <role>]'

const maxSnapshotBytes = 32 * 1024 * 1024

function readSnapshot(path: string, kind: string) {
  if (!statSync(path).isFile() || statSync(path).size > maxSnapshotBytes) {
    throw new Error(kind + ' snapshot must be a file of at most 32 MiB')
  }
  const bytes = readFileSync(path)
  if (bytes.length > maxSnapshotBytes) throw new Error(kind + ' snapshot exceeds 32 MiB')
  return bytes
}

export function runCatalogDrift(args: string[]) {
  const flags = new Map<string, string>()
  const supported = new Set(['--catalog', '--expected', '--expected-sha256', '--exposed-schemas', '--mode', '--creator'])
  const input = args[0] === '--' ? args.slice(1) : args
  for (let index = 0; index < input.length; index += 2) {
    const [flag, value] = input.slice(index, index + 2)
    if (!supported.has(flag) || flags.has(flag) || !value || value.startsWith('--')) throw new Error(usage)
    flags.set(flag, value)
  }
  const catalogPath = flags.get('--catalog')
  const expectedPath = flags.get('--expected')
  const digest = flags.get('--expected-sha256')
  const schemas = flags.get('--exposed-schemas')?.split(',').map((value) => value.trim()) ?? []
  const mode = flags.get('--mode') ?? 'p21'
  const creator = flags.get('--creator') ?? 'postgres'
  if (!catalogPath || !expectedPath || !digest || !sha256.test(digest) || (mode !== 'p21' && mode !== 'unchanged' && mode !== 'active')
    || schemas.length === 0 || schemas.some((schema) => !schemaIdentifier.test(schema))
    || new Set(schemas).size !== schemas.length || !text(creator)
    || (mode === 'unchanged' && flags.has('--creator'))) throw new Error(usage)
  const reviewed = realpathSync(expectedPath)
  const candidate = realpathSync(catalogPath)
  const reviewedStat = statSync(reviewed)
  const candidateStat = statSync(candidate)
  if (reviewed === candidate || (reviewedStat.dev === candidateStat.dev && reviewedStat.ino === candidateStat.ino)) {
    throw new Error('Candidate and pinned review must be separate files')
  }
  const expectedBytes = readSnapshot(reviewed, 'Reviewed')
  if (createHash('sha256').update(expectedBytes).digest('hex') !== digest) {
    throw new Error('Reviewed snapshot differs from its pinned SHA-256')
  }
  const expected = parseCatalog(JSON.parse(expectedBytes.toString('utf8')))
  const observed = parseCatalog(JSON.parse(readSnapshot(candidate, 'Candidate').toString('utf8')))
  if (mode === 'active') {
    const path = new URL('../../deploy/db-roles/coach-role-grants.json', import.meta.url)
    const manifest: unknown = JSON.parse(readFileSync(path, 'utf8'))
    return compareActiveCatalogs(expected, observed, schemas, manifest, creator)
  }
  return compareCatalogs(expected, observed, mode, schemas, creator)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = runCatalogDrift(process.argv.slice(2))
    if (result.differences.length > 0) {
      for (const difference of result.differences.slice(0, 40)) process.stderr.write(difference + '\n')
      process.stderr.write('Catalog drift check failed with ' + result.differences.length + ' difference(s).\n')
      process.exitCode = 1
    } else {
      process.stdout.write('Catalog matches the independently pinned review and selected mode.\n')
    }
    for (const entry of result.inheritedProviderRelations.slice(0, 10)) process.stderr.write('Managed baseline: ' + entry + '\n')
    if (result.inheritedProviderRelations.length > 10) {
      process.stderr.write('Additional managed baseline entries: ' + (result.inheritedProviderRelations.length - 10) + '\n')
    }
  } catch (error) {
    const diagnostic = error instanceof SyntaxError ? 'Catalog snapshot is not valid JSON.' :
      error instanceof Error ? error.message : 'Catalog drift check could not read its inputs.'
    process.stderr.write(diagnostic + '\n')
    process.exitCode = 1
  }
}
