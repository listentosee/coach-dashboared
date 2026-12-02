import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { compareCatalogs, parseCatalog, privilege, runCatalogDrift, type CatalogSnapshot } from './drift'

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
    vaultNameContract: ['coach_dashboard_auth_admin_key'],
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
