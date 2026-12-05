import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { centralGrantRows } from './render-central-workload'
import activeManifest from '../../deploy/db-roles/coach-role-grants.json'
import { parseActiveGrantManifest } from './render-active'
import vaultReaders from '../../deploy/db-roles/vault-readers.json'
import { compareActiveCatalogs, compareCatalogs, inspectSingleVaultReader, parseCatalog, privilege, runCatalogDrift, vaultReaderRoles, type CatalogSnapshot } from './drift'
import { vaultAllowlistPairs, vaultReaderSource, vaultWorkloadRoles } from './render-vault'

const baselineRoles = ['anon', 'authenticated', 'authenticator', 'postgres', 'service_role', 'supabase_admin'] as const
const scoped = ['coach_app', 'coach_admin'] as const
const documentedSchemas = ['public', 'graphql_public']

function before(): CatalogSnapshot {
  return {
    format: 1,
    postgresMajor: 17,
    bootstrapRole: 'supabase_admin',
    effectiveRoles: [...baselineRoles],
    roles: baselineRoles.map((role) => [
      role, role === 'postgres', false, role === 'supabase_admin', false, false, role === 'postgres', false, -1, null,
    ]),
    memberships: [],
    defaults: [['postgres', 'public', 'f', [['postgres', 'authenticated', privilege.EXECUTE, 0]]]],
    objects: [
      ['database', null, '@current', null, 'postgres', [true], [], []],
      ['schema', null, 'public', null, 'postgres', [], [['postgres', null, privilege.USAGE, 0]], []],
      ['relation', 'public', 'synthetic_table', null, 'postgres', ['r', true, false, false, false], [], []],
      ['column', 'public', 'synthetic_table', 'id', 'postgres', [1, 'uuid', true], [], []],
      ['routine', 'public', 'probe', '', 'postgres', ['f', true, 'boolean', false, 'sql', 's', false],
        [['postgres', 'authenticated', privilege.EXECUTE, 0]], [['authenticated', privilege.EXECUTE, 0]]],
      ['routine', 'public', 'native_trigger', '', 'postgres', ['f', true, 'trigger', false, 'plpgsql', 'v', false],
        [['postgres', null, privilege.EXECUTE, 0]], []],
    ],
    routineSources: [
      ['public', 'probe', '', '1'.repeat(64), false, false, false],
      ['public', 'native_trigger', '', '2'.repeat(64), false, false, false],
    ],
    postgrestSettings: [],
    policies: [['public', 'synthetic_table', 'own', 'r', true, ['authenticated'], '3'.repeat(64), null]],
    triggers: [['public', 'synthetic_table', 'native', 'public', 'native_trigger', '', 'O', 3, false]],
    storageRelations: [],
    scopedDependencies: [],
    vaultNameContract: [vaultReaders.readers.authAdminKey.secretName],
  }
}

function after(expected = before()): CatalogSnapshot {
  const result = structuredClone(expected)
  for (const role of scoped) {
    result.roles.push([role, false, false, false, false, false, false, false, -1, null])
    result.effectiveRoles.push(role)
    result.memberships.push([role, 'authenticator', 'postgres', false, false, true])
    result.memberships.push([role, 'postgres', 'supabase_admin', true, false, false])
    result.objects[1][7].push([role, privilege.USAGE, 0])
    result.objects[5][7].push([role, privilege.EXECUTE, 0])
  }
  return result
}

function inspect(expected: CatalogSnapshot, candidate: CatalogSnapshot, mode: 'p21' | 'unchanged' = 'p21') {
  return compareCatalogs(parseCatalog(expected), parseCatalog(candidate), mode, documentedSchemas).differences.join('\n')
}

describe('normalized catalog drift', () => {
  it('preserves the exact Phase 1 baseline and permits only the inert P2.1 addition', () => {
    const expected = before()
    expect(inspect(expected, structuredClone(expected), 'unchanged')).toBe('')
    expect(inspect(expected, after(expected))).toBe('')
    const withoutCreatorEdges = after(expected)
    withoutCreatorEdges.memberships = withoutCreatorEdges.memberships.filter((membership) => membership[1] !== 'postgres')
    expect(inspect(expected, withoutCreatorEdges)).toBe('')
  })

  it('rejects implicit PUBLIC execute on an existing callable definer', () => {
    const expected = before()
    const candidate = after(expected)
    candidate.objects[4][6].push(['postgres', null, privilege.EXECUTE, 0])
    for (const role of scoped) candidate.objects[4][7].push([role, privilege.EXECUTE, 0])
    expect(inspect(expected, candidate)).toContain('PUBLIC can execute a SECURITY DEFINER routine')
  })

  it('rejects unsafe PUBLIC relation grants even when present in the pinned baseline', () => {
    const expected = before()
    expected.objects[3][6].push(['postgres', null, privilege.SELECT, 0])
    expect(inspect(expected, structuredClone(expected), 'unchanged')).toContain('PUBLIC has relation privileges with schema USAGE')
  })

  it('classifies raw net grants, allows authenticated parity and refuses excess privileges', () => {
    const expected = before()
    const namespace: CatalogSnapshot['objects'][number] = ['schema', null, 'net', null, 'postgres', [], [], []]
    const managedSequence: CatalogSnapshot['objects'][number] = ['sequence', 'net', 'queue_sequence', null, 'postgres',
      ['S', false, false, false, false], [['postgres', null, privilege.USAGE | privilege.UPDATE, 0]],
      [['authenticated', privilege.USAGE | privilege.UPDATE, 0]]]
    expected.objects.push(namespace, managedSequence)
    let result = compareCatalogs(parseCatalog(expected), parseCatalog(structuredClone(expected)), 'unchanged', documentedSchemas)
    expect(result.differences).toEqual([])
    expect(result.inheritedProviderRelations.join()).toContain('PUBLIC schema USAGE absent')

    namespace[6].push(['postgres', null, privilege.USAGE, 0])
    namespace[7].push(['authenticated', privilege.USAGE, 0])
    const candidate = after(expected)
    candidate.objects.at(-2)![7].push(...scoped.map((role): [string, number, number] => [role, privilege.USAGE, 0]))
    candidate.objects.at(-1)![7].push(...scoped.map((role): [string, number, number] => [role, privilege.USAGE | privilege.UPDATE, 0]))
    result = compareCatalogs(parseCatalog(expected), parseCatalog(candidate), 'p21', documentedSchemas)
    expect(result.differences).toEqual([])
    expect(result.inheritedProviderRelations.join()).toContain('PUBLIC schema USAGE present')
    candidate.objects.at(-1)![7].find(([role]) => role === 'coach_app')![1] |= privilege.SELECT
    expect(inspect(expected, candidate)).toContain('Scoped net privileges exceed authenticated for coach_app')
    expect(inspect(expected, candidate)).toContain('privileges SELECT')
  })

  it('rejects exposed net and conflicts with any captured PostgREST database setting', () => {
    const expected = before()
    const candidate = before()
    candidate.postgrestSettings.push(['current', 'authenticator', ['public', 'net']])
    const disagreement = inspect(expected, candidate, 'unchanged')
    expect(disagreement).toContain('schema evidence disagrees with captured pgrst.db_schemas')
    const result = compareCatalogs(parseCatalog(expected), parseCatalog(expected), 'unchanged', ['public', 'net'])
    expect(result.differences).toContain('PostgREST exposes the net schema')
  })

  it('leaves a known ordinary public invoker alone and refuses an unreviewed callable net path', () => {
    const expected = before()
    const invoker: CatalogSnapshot['objects'][number] = [
      'routine', 'public', 'through_helper', '', 'postgres', ['f', false, 'boolean', false, 'sql', 's', false],
      [['postgres', null, privilege.EXECUTE, 0]], [],
    ]
    expected.objects.push(invoker)
    expected.routineSources.push(['public', 'through_helper', '', '4'.repeat(64), false, false, false])
    const candidate = after(expected)
    candidate.objects.at(-1)![7].push(...scoped.map((role): [string, number, number] => [role, privilege.EXECUTE, 0]))
    expect(inspect(expected, candidate)).toBe('')
    candidate.routineSources.at(-1)![3] = '5'.repeat(64)
    candidate.routineSources.at(-1)![6] = true
    const failed = inspect(expected, candidate)
    expect(failed).toContain('routine source/security signals changed')
    expect(failed).toContain('unreviewed public routine that may write net: coach_app')
  })

  it('rejects memberships and legacy graph paths into workloads', () => {
    const expected = before()
    expected.memberships.push(['authenticator', 'anon', 'postgres', false, false, true])
    const candidate = after(expected)
    candidate.memberships.push(['authenticated', 'coach_app', 'postgres', false, true, false])
    const differences = inspect(expected, candidate)
    expect(differences).toContain('forbidden membership path from anon to coach_app')
    expect(differences).toContain('unexpected scoped membership ["authenticated","coach_app"')
  })

  it('rejects an effective privilege above the public baseline and an out-of-scope named dependency', () => {
    const expected = before()
    const candidate = after(expected)
    candidate.objects[2][7].push(['coach_app', privilege.SELECT, 0])
    candidate.scopedDependencies.push(['coach_app', 'pg_proc', 'a', 'current', 1])
    const differences = inspect(expected, candidate)
    expect(differences).toContain('effective privileges differ from pre-existing PUBLIC')
    expect(differences).toContain('persistent object dependency')
  })

  it('rejects default ACL drift introduced by a second creator', () => {
    const expected = before()
    const candidate = after(expected)
    candidate.defaults.push(['supabase_admin', 'public', 'f', [['supabase_admin', 'anon', privilege.EXECUTE, 0]]])
    expect(inspect(expected, candidate)).toContain('default ACL unexpected ["supabase_admin","public","f"]')
  })

  it('rejects changed definer owner or grantor independently of effective rights', () => {
    const expected = before()
    const owner = after(expected)
    owner.objects[4][4] = 'supabase_admin'
    expect(inspect(expected, owner)).toContain('object owner/ACL/attributes changed ["routine","public","probe",""]')
    const grantor = after(expected)
    grantor.objects[4][6][0][0] = 'supabase_admin'
    expect(inspect(expected, grantor)).toContain('object owner/ACL/attributes changed ["routine","public","probe",""]')
  })

  it('rejects an unexpected exact argument overload and policy shape drift', () => {
    const expected = before()
    const candidate = after(expected)
    const overload = structuredClone(candidate.objects[4])
    overload[3] = 'prefix text'
    candidate.objects.push(overload)
    candidate.routineSources.push(['public', 'probe', 'prefix text', '6'.repeat(64), false, false, false])
    candidate.policies[0][6] = '6'.repeat(64)
    const differences = inspect(expected, candidate)
    expect(differences).toContain('unexpected ["routine","public","probe","prefix text"]')
    expect(differences).toContain('policy changed ["public","synthetic_table","own"]')
  })

  it('rejects malformed section values, role references, duplicate identities and stray Vault fields', () => {
    const missing = { ...before(), bootstrapRole: 'not-a-role' }
    expect(() => parseCatalog(missing)).toThrow(/bootstrapRole/)
    const duplicate = before()
    duplicate.objects.push(duplicate.objects[0])
    expect(() => parseCatalog(duplicate)).toThrow(/duplicate identity/)
    const wrongMask = before()
    wrongMask.objects[1][6][0][2] = privilege.DELETE
    expect(() => parseCatalog(wrongMask)).toThrow(/objects\[1\]/)
    expect(() => parseCatalog({ ...before(), vaultNameContract: ['unapproved-slot'] })).toThrow(/vaultNameContract/)
    expect(() => parseCatalog({ ...before(), liveEnvironment: 'unapproved' })).toThrow(/fields/)
  })

  it('requires separate inputs and the exact independently pinned reviewed digest', () => {
    const directory = mkdtempSync(join(tmpdir(), 'p21-catalog-test-'))
    const previous = join(directory, 'review.json')
    const observed = join(directory, 'candidate.json')
    const expected = before()
    const file = JSON.stringify(expected)
    const digest = createHash('sha256').update(file).digest('hex')
    writeFileSync(previous, file)
    writeFileSync(observed, JSON.stringify(after(expected)))
    const args = ['--catalog', observed, '--expected', previous, '--exposed-schemas', documentedSchemas.join(','),
      '--expected-sha256', digest]
    try {
      expect(runCatalogDrift(args).differences).toEqual([])
      expect(() => runCatalogDrift(['--catalog', observed])).toThrow(/Usage/)
      expect(() => runCatalogDrift(['--catalog', observed, '--expected', previous, '--expected-sha256', digest])).toThrow(/Usage/)
      expect(() => runCatalogDrift([...args.slice(0, -1), 'a'.repeat(64)])).toThrow(/pinned SHA-256/)
      expect(() => runCatalogDrift(['--catalog', previous, ...args.slice(2)])).toThrow(/separate files/)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})

const activeRole = 'coach_app'
const predicateHash = (sql: string) => createHash('sha256').update(sql).digest('hex')

function activeFixture(includeCentral = false) {
  const pinned = after()
  pinned.roles.push(['coach_ingress', false, false, false, false, false, false, false, -1, null])
  pinned.memberships.push(['coach_ingress', 'authenticator', 'postgres', false, false, true])
  pinned.effectiveRoles.push('coach_ingress')
  pinned.objects[1][7].push(['coach_ingress', privilege.USAGE, 0])
  pinned.objects[5][7].push(['coach_ingress', privilege.EXECUTE, 0])
  pinned.objects[3][5][1] = 'integer'
  pinned.objects.push(
    ['schema', null, 'coach_secrets', null, 'postgres', [],
      [['postgres', 'coach_app', privilege.USAGE, 0], ['postgres', 'coach_ingress', privilege.USAGE, 0]],
      [['coach_app', privilege.USAGE, 0], ['coach_ingress', privilege.USAGE, 0]]],
    ['routine', 'coach_secrets', 'read_fixture', '', 'postgres', ['f', false, 'text', false, 'sql', 's', false],
      [['postgres', 'coach_ingress', privilege.EXECUTE, 0]], [['coach_ingress', privilege.EXECUTE, 0]]],
  )
  pinned.routineSources.push(['coach_secrets', 'read_fixture', '', '6'.repeat(64), false, false, false])
  pinned.activeProof = {
    routineArguments: [
      ['public', 'probe', '', []],
      ['public', 'native_trigger', '', []],
      ['coach_secrets', 'read_fixture', '', []],
    ],
    unprojectedScopedDependencies: [],
    scopedRoleSettings: [],
  }
  const historicalColumns = activeManifest.retainedColumnGrants.map(grant => ({
    ...grant,
    kind: 'columns',
    migrationVersion: '20261202174000',
    policy: grant.object === 'job_queue_settings'
      ? { name: 'job_queue_settings_coach_app_select', predicate: { column: 'id', equals: 1 } }
      : {
        name: `job_worker_runs_${grant.role}_${grant.privilege.toLowerCase()}`,
        predicate: { column: 'source', equals: grant.role === 'coach_admin' ? 'admin_manual' : 'vercel_cron_secret' },
      },
  }))
  const historicalRoutines = [
    ['coach_app', 'job_worker_claim', ['integer']],
    ['coach_app', 'game_dashboard_private_rows', ['uuid', 'uuid', 'uuid[]', 'text[]']],
    ['coach_admin', 'game_dashboard_private_rows', ['uuid', 'uuid', 'uuid[]', 'text[]']],
  ].map(([role, object, args]) => ({
    kind: 'routine', migrationVersion: '20261202175000', schema: 'public', object, role, arguments: args, privilege: 'EXECUTE',
  }))
  const historicalStorage = {
    kind: 'storage_insert', migrationVersion: '20261202211000', schema: 'storage', object: 'objects',
    role: 'coach_app', privilege: 'INSERT', policy: 'zoho_webhook_insert_reserved_pdf',
  }
  const manifest = parseActiveGrantManifest(includeCentral ? activeManifest : {
    ...activeManifest,
    activeObjectGrants: [...historicalColumns, ...historicalRoutines, historicalStorage],
    retainedColumnGrants: [],
    centralWorkloadAccess: undefined,
  })
  const grants = [
    ...manifest.activeObjectGrants,
    ...manifest.retainedColumnGrants.map(grant => ({ ...grant, kind: 'columns' as const, policy: undefined })),
  ]
  for (const table of ['job_queue_settings', 'job_worker_runs']) {
    pinned.objects.push(['relation', 'public', table, null, 'postgres', ['r', true, false, false, false], [], []])
    const columns = new Set(grants.flatMap((grant) =>
      grant.kind === 'columns' && grant.object === table ? grant.columns : []))
    for (const [i, column] of [...columns].entries()) {
      pinned.objects.push(['column', 'public', table, column, 'postgres', [i + 1, 'text', false], [], []])
    }
  }
  for (const [i, policy] of manifest.legacyPolicyRoleNarrowing.entries()) {
    pinned.policies.push([policy.schema, policy.table, policy.name, 'r', true, [null], String(i + 5).repeat(64), null])
  }
  pinned.objects.push(
    ['schema', null, 'storage', null, 'postgres', [], [], []],
    ['relation', 'storage', 'objects', null, 'postgres', ['r', true, false, false, false], [], []],
    ['column', 'storage', 'objects', 'name', 'postgres', [1, 'text', true], [], []],
  )
  const candidate = structuredClone(pinned)
  for (const grant of grants) {
    if (grant.kind === 'routine') {
      const identity = grant.arguments.map((type, i) => 'p_arg_' + i + ' ' + type).join(', ')
      const existing = candidate.objects.find(([kind, schema, object, detail]) =>
        kind === 'routine' && schema === grant.schema && object === grant.object && detail === identity)
      if (existing) {
        existing[6].push(['postgres', grant.role, privilege.EXECUTE, 0])
        existing[7].push([grant.role, privilege.EXECUTE, 0])
      } else {
        candidate.objects.push([
          'routine', grant.schema, grant.object, identity, 'postgres',
          ['f', true, 'boolean', false, 'plpgsql', 'v', false],
          [['postgres', grant.role, privilege.EXECUTE, 0]], [[grant.role, privilege.EXECUTE, 0]],
        ])
        candidate.routineSources.push([grant.schema, grant.object, identity, '8'.repeat(64), false, false, false])
        candidate.activeProof!.routineArguments.push([grant.schema, grant.object, identity, grant.arguments])
      }
      continue
    }
    if (grant.kind === 'storage_insert') {
      const ns = candidate.objects.find(([kind, , name]) => kind === 'schema' && name === 'storage')!
      const objects = candidate.objects.find(([kind, schema, name]) =>
        kind === 'relation' && schema === 'storage' && name === 'objects')!
      const objectName = candidate.objects.find(([kind, schema, name]) =>
        kind === 'column' && schema === 'storage' && name === 'objects')!
      ns[6].push(['postgres', grant.role, privilege.USAGE, 0])
      ns[7].push([grant.role, privilege.USAGE, 0])
      objects[6].push(['postgres', grant.role, privilege.INSERT, 0])
      objects[7].push([grant.role, privilege.INSERT, 0])
      objectName[7].push([grant.role, privilege.INSERT, 0])
      candidate.objects.push(
        ['schema', null, 'zoho_webhook_security', null, 'postgres', [], [], []],
        ['routine', 'zoho_webhook_security', 'can_insert_signed_pdf', 'p_name text', 'postgres',
          ['f', true, 'boolean', false, 'sql', 'v', false],
          [['postgres', grant.role, privilege.EXECUTE, 0]], [[grant.role, privilege.EXECUTE, 0]]],
      )
      candidate.routineSources.push(['zoho_webhook_security', 'can_insert_signed_pdf', 'p_name text',
        '8'.repeat(64), false, false, false])
      candidate.activeProof!.routineArguments.push(['zoho_webhook_security', 'can_insert_signed_pdf', 'p_name text', ['text']])
      candidate.policies.push(['storage', 'objects', grant.policy, 'a', true, [grant.role], null,
        predicateHash("((bucket_id = 'signatures'::text) AND zoho_webhook_security.can_insert_signed_pdf(name))")])
      continue
    }
    for (const col of grant.columns) {
      const column = candidate.objects.find(([kind, schema, table, detail]) =>
        kind === 'column' && schema === grant.schema && table === grant.object && detail === col)!
      const acl = column[6].find(([, role]) => role === grant.role)
      const effective = column[7].find(([role]) => role === grant.role)
      if (acl) acl[2] |= privilege[grant.privilege]
      else column[6].push(['postgres', grant.role, privilege[grant.privilege], 0])
      if (effective) effective[1] |= privilege[grant.privilege]
      else column[7].push([grant.role, privilege[grant.privilege], 0])
    }
    if (!grant.policy) continue
    const { column, equals } = grant.policy.predicate
    const hash = predicateHash(typeof equals === 'number' ? `(${column} = ${equals})` : `(${column} = '${equals}'::text)`)
    candidate.policies.push([
      grant.schema, grant.object, grant.policy.name, { SELECT: 'r', INSERT: 'a', UPDATE: 'w' }[grant.privilege], true,
      [grant.role], grant.privilege === 'INSERT' ? null : hash, grant.privilege === 'SELECT' ? null : hash,
    ])
  }
  for (const narrowing of manifest.legacyPolicyRoleNarrowing) {
    candidate.policies.find(([, , name]) => name === narrowing.name)![5] = [narrowing.role]
  }
  if (manifest.centralWorkloadAccess) {
    for (const grant of centralGrantRows(manifest.centralWorkloadAccess)) {
      const kind = grant.kind === 'routine' || grant.kind === 'schema' ? grant.kind : 'relation'
      const types = grant.arguments.map(type => type === 'timestamptz' ? 'timestamp with time zone' : type)
      const identity = kind === 'routine' ? types.map((type, i) => `p_arg_${i} ${type}`).join(', ') : null
      let object = candidate.objects.find(row => row[0] === kind && row[1] === grant.schema
        && row[2] === grant.object && row[3] === identity)
      if (!object) {
        const data = kind === 'routine' ? ['f', false, 'text', false, 'sql', 'v', false]
          : grant.kind === 'view' ? ['v', false, false, true, false] : ['r', true, false, false, false]
        object = [kind, grant.schema, grant.object, identity, 'postgres', data, [], []]
        pinned.objects.push(structuredClone(object))
        candidate.objects.push(object)
        if (kind === 'routine') {
          for (const snapshot of [pinned, candidate]) {
            snapshot.routineSources.push(['public', grant.object, identity!, '8'.repeat(64), false, false, false])
            snapshot.activeProof!.routineArguments.push(['public', grant.object, identity!, types])
          }
        }
      }
      const mask = privilege[grant.privilege as keyof typeof privilege]
      const acl = object[6].find(([, role]) => role === grant.role)
      if (acl) acl[2] |= mask
      else object[6].push(['postgres', grant.role, mask, 0])

      const effective = object[7].find(([role]) => role === grant.role)
      if (effective) effective[1] |= mask
      else object[7].push([grant.role, mask, 0])

      if (kind === 'relation' && ['SELECT','INSERT','UPDATE'].includes(grant.privilege)) {
        for (const column of candidate.objects.filter(row => row[0] === 'column'
          && row[1] === grant.schema && row[2] === grant.object)) {
          const inherited = column[7].find(([role]) => role === grant.role)
          if (inherited) inherited[1] |= mask
          else column[7].push([grant.role, mask, 0])
        }
      }
      if (grant.policy && grant.schema && grant.command) {
        const hash = predicateHash(grant.bucket ? `(bucket_id = '${grant.bucket}'::text)` : 'true')
        candidate.policies.push([grant.schema, grant.object, grant.policy, grant.command, true, [grant.role],
          grant.command === 'a' ? null : hash, ['a','w'].includes(grant.command) ? hash : null])
      }
    }
  }

  return {
    pinned, candidate, manifest,
    inspect: () => compareActiveCatalogs(
      parseCatalog(pinned), parseCatalog(candidate), [...documentedSchemas, 'coach_secrets'], manifest,
    ).differences.join('\n'),
  }
}

describe('active scoped grant drift', () => {
  it('permits only the declared column ACL, routine type signature, and exact legacy/new policy shape', () => {
    const fixture = activeFixture()
    expect(fixture.inspect()).toBe('')
  })

  it('applies cumulative job and dashboard grants from the same independently pinned B2 receipt', () => {
    const { pinned, candidate, manifest } = activeFixture()
    const compare = () => compareActiveCatalogs(parseCatalog(pinned), parseCatalog(candidate), documentedSchemas, manifest)
    const dashboard = candidate.objects.find(([kind, schema, name]) =>
      kind === 'routine' && schema === 'public' && name === 'game_dashboard_private_rows')!
    expect(dashboard).toBeDefined()
    expect(candidate.activeProof!.routineArguments.find(([, name]) => name === dashboard[2])?.[3])
      .toEqual(['uuid', 'uuid', 'uuid[]', 'text[]'])
    expect(dashboard[6].map(([, role]) => role).sort()).toEqual(['coach_admin', 'coach_app'])
    expect(compare().differences).toEqual([])

    const existingJob = candidate.objects.find(([kind, , name]) => kind === 'routine' && name === 'job_worker_claim')!
    existingJob[6] = []
    existingJob[7] = []
    expect(compare().differences.some((difference) => difference.includes('Active direct ACL differs')
      && difference.includes('job_worker_claim'))).toBe(true)
  })

  it('rejects raw dashboard table SELECT, a grant option, and an extra dashboard grantee', () => {
    const { pinned, candidate, manifest } = activeFixture()
    const rawTable: CatalogSnapshot['objects'][number] =
      ['relation', 'public', 'competitors', null, 'postgres', ['r', true, false, false, false], [], []]
    pinned.objects.push(rawTable)
    const broadened = structuredClone(rawTable)
    broadened[6].push(['postgres', 'coach_app', privilege.SELECT, 0])
    broadened[7].push(['coach_app', privilege.SELECT, 0])
    candidate.objects.push(broadened)

    const dashboard = candidate.objects.find(([kind, schema, name]) =>
      kind === 'routine' && schema === 'public' && name === 'game_dashboard_private_rows')!
    expect(dashboard).toBeDefined()
    dashboard[6].find(([, role]) => role === 'coach_admin')![3] = privilege.EXECUTE
    dashboard[7].find(([role]) => role === 'coach_admin')![2] = privilege.EXECUTE
    dashboard[6].push(['postgres', 'coach_ingress', privilege.EXECUTE, 0])
    dashboard[7].push(['coach_ingress', privilege.EXECUTE, 0])

    const differences = compareActiveCatalogs(parseCatalog(pinned), parseCatalog(candidate), documentedSchemas, manifest)
      .differences.join('\n')
    expect(differences).toContain('Active direct ACL differs on "relation" "public" "competitors"')
    expect(differences).toContain('Active effective ACL differs for coach_app on "relation" "public" "competitors"')
    expect(differences).toContain('Active direct ACL differs on "routine" "public" "game_dashboard_private_rows"')
    expect(differences).toContain('Active effective ACL differs for coach_admin on "routine" "public" "game_dashboard_private_rows"')
    expect(differences).toContain('expected grant options none, observed EXECUTE')
    expect(differences).toContain('Active effective ACL differs for coach_ingress on "routine" "public" "game_dashboard_private_rows"')
  })

  it('rejects broader direct and effective ACLs even when the scoped policy is unchanged', () => {
    const fixture = activeFixture()
    const table = fixture.candidate.objects.find(([kind, , name]) => kind === 'relation' && name === 'job_queue_settings')!
    table[6].push(['postgres', activeRole, privilege.SELECT, 0])
    table[7].push([activeRole, privilege.SELECT, 0])
    const differences = fixture.inspect()
    expect(differences).toContain('Active direct ACL differs')
    expect(differences).toContain('Active effective ACL differs')
  })

  it('rejects a named ACL that is redundant with PUBLIC and a same-mask wrong grantor', () => {
    const fixture = activeFixture()
    fixture.candidate.objects[1][6].push(['postgres', activeRole, privilege.USAGE, 0])
    fixture.candidate.objects.find(([kind, , name, column]) =>
      kind === 'column' && name === 'job_queue_settings' && column === 'id')![6][0][0] = 'supabase_admin'
    expect(fixture.inspect().match(/Active direct ACL differs/g)).toHaveLength(2)
  })

  it('rejects unrelated Storage and Realtime effective rights and unprojected scoped dependencies', () => {
    const fixture = activeFixture()
    const storage = fixture.candidate.objects.find(([kind, schema, name]) =>
      kind === 'relation' && schema === 'storage' && name === 'objects')!
    storage[7].find(([role]) => role === activeRole)![1] |= privilege.SELECT
    fixture.candidate.objects.push(
      ['schema', null, 'realtime', null, 'postgres', [], [], []],
      ['relation', 'realtime', 'messages', null, 'postgres', ['r', true, false, false, false], [],
        [[activeRole, privilege.SELECT, 0]]],
    )
    fixture.candidate.activeProof!.unprojectedScopedDependencies.push(['coach_app', 'pg_language', 'a', 'shared', 1])
    const differences = fixture.inspect()
    expect(differences).toContain('Active effective ACL differs for coach_app on "relation" "storage" "objects"')
    expect(differences).toContain('Active effective ACL differs for coach_app on "relation" "realtime" "messages"')
    expect(differences).toContain('Active unprojected scoped dependency')
  })

  it('detects a reset Storage grant or wider worker policy and rejects Data API exposure of Zoho reservations', () => {
    const fixture = activeFixture()
    const storage = fixture.candidate.objects.find(([kind, schema]) => kind === 'relation' && schema === 'storage')!
    storage[6].length = 0
    fixture.candidate.policies.find(([, , name]) => name === 'zoho_webhook_insert_reserved_pdf')![7] = predicateHash('true')
    const differences = compareActiveCatalogs(parseCatalog(fixture.pinned), parseCatalog(fixture.candidate),
      [...documentedSchemas, 'zoho_webhook_security'], fixture.manifest).differences.join('\n')
    expect(differences).toContain('Active direct ACL differs on "relation" "storage" "objects"')
    expect(differences).toContain('Active policy changed ["storage","objects","zoho_webhook_insert_reserved_pdf"]')
    expect(differences).toContain('PostgREST exposes the private Zoho reservation schema')
  })

  it('rejects widened policy predicates, unexpected permissive policies, and disabled RLS', () => {
    const fixture = activeFixture()
    fixture.candidate.policies.at(-1)![6] = predicateHash('true')
    fixture.candidate.policies.push(['public', 'job_queue_settings', 'extra', '*', true, [null], null, null])
    fixture.candidate.objects.find(([kind, , name]) => kind === 'relation' && name === 'job_queue_settings')![5][1] = false
    const differences = fixture.inspect()
    expect(differences).toContain('Active policy changed')
    expect(differences).toContain('Active policy unexpected')
    expect(differences).toContain('Active extra applicable policy')
    expect(differences).toContain('Active scoped policy requires enabled RLS')
  })

  it('rejects missing and substituted routine overloads as well as changes to the pinned Vault boundary', () => {
    const fixture = activeFixture()
    const claim = fixture.candidate.activeProof!.routineArguments.find(
      ([schema, routine]) => schema === 'public' && routine === 'job_worker_claim',
    )!
    claim[3] = ['text']
    fixture.candidate.objects.find((row) => row[1] === 'coach_secrets')![7] = []
    const differences = fixture.inspect()
    expect(differences).toContain('Active manifest routine missing')
    expect(differences).toContain('Active pinned B2 Vault object changed')
  })

  it.each([
    { state: 'before enrollment', schemas: documentedSchemas },
    { state: 'after enrollment', schemas: [...documentedSchemas, 'coach_secrets'] },
  ])('accepts reviewed PostgREST schemas $state', ({ schemas }) => {
      const { pinned, candidate, manifest } = activeFixture()
      expect(compareActiveCatalogs(parseCatalog(pinned), parseCatalog(candidate), schemas, manifest).differences).toEqual([])
    },
  )

  it('rejects exposed raw or private Vault schemas', () => {
    const { pinned, candidate, manifest } = activeFixture()
    const result = compareActiveCatalogs(parseCatalog(pinned), parseCatalog(candidate),
      [...documentedSchemas, 'vault', 'coach_vault_private'], manifest)
    expect(result.differences).toContain('PostgREST exposes a private Vault schema: vault')
    expect(result.differences).toContain('PostgREST exposes a private Vault schema: coach_vault_private')
  })

  it('rejects membership inheritance, role settings and an incomplete active receipt', () => {
    const fixture = activeFixture()
    fixture.candidate.memberships.find(([parent, member]) => parent === activeRole && member === 'authenticator')![4] = true
    fixture.candidate.activeProof!.scopedRoleSettings.push([activeRole, 'current'])
    expect(fixture.inspect()).toContain('Active exact SET-only authenticator membership is missing')
    expect(fixture.inspect()).toContain('Active workload role has unexpected configuration')
    delete fixture.candidate.activeProof
    fixture.candidate.effectiveRoles = fixture.candidate.effectiveRoles.filter((role) => role !== 'coach_ingress')
    for (const row of fixture.candidate.objects) row[7] = row[7].filter(([role]) => role !== 'coach_ingress')
    expect(fixture.inspect()).toContain('Active mode requires a complete B2 and candidate catalog receipt')
  })
})

it('accepts historical mode with an old pre-proof B2 snapshot and a new B2 capture', () => {
  const { pinned } = activeFixture()
  const old = structuredClone(pinned)
  delete old.activeProof
  old.effectiveRoles = old.effectiveRoles.filter((role) => role !== 'coach_ingress')
  for (const row of old.objects) row[7] = row[7].filter(([role]) => role !== 'coach_ingress')
  expect(compareCatalogs(parseCatalog(old), parseCatalog(pinned), 'unchanged',
    [...documentedSchemas, 'coach_secrets']).differences).toEqual([])
})

it('loads the checked-in manifest for --mode active and fails without an independent pin', () => {
  const directory = mkdtempSync(join(tmpdir(), 'active-catalog-test-'))
  const previous = join(directory, 'review.json')
  const observed = join(directory, 'candidate.json')
  const { pinned, candidate } = activeFixture(true)
  const reviewedBytes = JSON.stringify(pinned)
  const digest = createHash('sha256').update(reviewedBytes).digest('hex')
  writeFileSync(previous, reviewedBytes)
  writeFileSync(observed, JSON.stringify(candidate))
  const args = ['--catalog', observed, '--expected', previous, '--exposed-schemas',
    documentedSchemas.join(','), '--mode', 'active', '--expected-sha256', digest]
  try {
    expect(runCatalogDrift(args).differences).toEqual([])
    expect(() => runCatalogDrift([...args.slice(0, -1), 'a'.repeat(64)])).toThrow(/pinned SHA-256/)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('single Vault reader catalog', () => {
  function vaultCatalog() {
    const result = before()
    const execute = privilege.EXECUTE
    result.vaultAllowlist = vaultAllowlistPairs(vaultReaders)
    result.vaultReaderSettings = ['search_path=""']
    for (const role of vaultWorkloadRoles) {
      result.roles.push([role, false, false, false, false, false, false, false, -1, null])
      result.effectiveRoles.push(role)
    }
    result.activeProof = {
      routineArguments: [['public', 'probe', '', []], ['public', 'native_trigger', '', []],
        ['public', 'get_coach_secret', 'p_name text', ['text']]],
      scopedRoleSettings: [],
      unprojectedScopedDependencies: [],
    }
    result.objects.push(
      ['relation', 'public', 'coach_secret_allowlist', null, 'postgres', ['r', true, false, false, false], [], []],
      ['routine', 'public', 'get_coach_secret', 'p_name text', 'postgres', ['f', true, 'text', false, 'plpgsql', 's', false],
        [['postgres', 'postgres', execute, 0], ...vaultReaderRoles.map((role): [string, string, number, number] =>
          ['postgres', role, execute, 0])], vaultReaderRoles.map((role) => [role, execute, 0])],
    )
    result.routineSources.push(['public', 'get_coach_secret', 'p_name text',
      createHash('sha256').update(vaultReaderSource(vaultReaders)).digest('hex'), false, false, false])
    return result
  }

  function check(candidate: CatalogSnapshot) {
    const differences: string[] = []
    inspectSingleVaultReader(parseCatalog(candidate), documentedSchemas, differences)
    return differences.join('\n')
  }

  it('accepts the reviewed 22 pairs and isolated reader', () => {
    expect(check(vaultCatalog())).toBe('')
  })

  it('rejects Vault reader access for the student role before SAML readers are released', () => {
    const candidate = vaultCatalog()
    const reader = candidate.objects.find((row) => row[2] === 'get_coach_secret')!
    reader[6].push(['postgres', 'coach_student', privilege.EXECUTE, 0])
    reader[7].push(['coach_student', privilege.EXECUTE, 0])
    expect(check(candidate)).toContain('Unexpected effective Vault reader privilege for coach_student')
  })

  it('rejects substitutions that preserve the pair count, source drift and expanded Auth Admin access', () => {
    const candidate = vaultCatalog()
    candidate.vaultAllowlist![0][1] = 'UNREVIEWED_SLOT'
    candidate.routineSources.at(-1)![3] = '0'.repeat(64)
    candidate.objects[2][7].push(['coach_auth', privilege.SELECT, 0])
    const differences = check(candidate)
    expect(differences).toContain('Vault allowlist differs')
    expect(differences).toContain('Vault reader signature, identity check, settings or ACL differs')
    expect(differences).toContain('Auth Admin workload has an unexpected public privilege')
  })

  it('rejects an exposed retired schema and any wrong effective reader grant', () => {
    const candidate = vaultCatalog()
    candidate.postgrestSettings.push(['all', 'authenticator', ['public', 'coach_secrets']])
    candidate.objects.at(-1)![7].push(['authenticated', privilege.EXECUTE, 0])
    expect(check(candidate)).toContain('PostgREST exposes a retired or private Vault schema: coach_secrets')
    expect(check(candidate)).toContain('Unexpected effective Vault reader privilege for authenticated')
  })
})
