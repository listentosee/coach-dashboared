import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { compareAnonLockout, runAnonLockoutDrift } from './anon-lockout-drift'
import { parseCatalog, privilege, type CatalogSnapshot } from './drift'
import { parseActiveGrantManifest } from './render-active'
import activeManifest from '../../deploy/db-roles/coach-role-grants.json'

const roles = ['anon', 'authenticated', 'authenticator', 'service_role', 'postgres', 'supabase_admin',
  'coach_app', 'coach_admin', 'coach_ingress']
const consumers = ['authenticated', 'service_role', 'coach_app', 'coach_admin', 'coach_ingress']
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const predicate = '(actor_id = auth.uid())'

function fixture() {
  const publicPolicy = {
    tablename: 'synthetic_rows', policyname: 'synthetic_actor', cmd: 'SELECT',
    permissive: 'PERMISSIVE', roles: ['public'],
  }
  const oldRoutine = { routine: 'approved_helper', arguments: '', owner: 'postgres', definer: false,
    kind: 'f', grantor: 'postgres', privilege: 'EXECUTE', grantable: false, has_explicit_acl: true }
  const production = {
    ledger_head: '20261202180000',
    catalog: {
      default_acl: [
        { creator: 'postgres', schema: 'public', object_type: 'f', grantor: 'postgres', grantee: 'anon',
          privilege: 'EXECUTE', grantable: false },
        { creator: 'postgres', schema: 'public', object_type: 'f', grantor: 'postgres', grantee: 'authenticated',
          privilege: 'EXECUTE', grantable: false },
        { creator: 'supabase_admin', schema: 'public', object_type: 'f', grantor: 'supabase_admin', grantee: 'anon',
          privilege: 'EXECUTE', grantable: false },
      ],
      relation_acl: [
        ...['anon', 'authenticated', 'service_role'].map(grantee => ({
          relation: 'synthetic_rows', kind: 'r', owner: 'postgres', has_explicit_acl: true,
          rls: true, force_rls: false, grantor: 'postgres', grantee, privilege: 'SELECT', grantable: false,
        })),
      ],
      column_acl: [{
        relation: 'synthetic_rows', column_name: 'actor_id', grantor: 'postgres',
        grantee: 'authenticated', privilege: 'UPDATE', grantable: true,
      }],
      routine_acl: ['PUBLIC', 'authenticated', 'service_role'].map(grantee => ({ ...oldRoutine, grantee })),
      policies: [publicPolicy],
    },
  }
  const policyTargets = [{
    table: publicPolicy.tablename, name: publicPolicy.policyname, command: publicPolicy.cmd, permissive: publicPolicy.permissive,
    oldRoles: publicPolicy.roles, newRoles: ['authenticated'], using: predicate, withCheck: null,
    reason: 'Fixture owner-only predicate',
  }]
  const candidate: CatalogSnapshot = {
    format: 1,
    postgresMajor: 17,
    bootstrapRole: 'supabase_admin',
    effectiveRoles: roles,
    roles: roles.map(role => [
      role, false, false, role === 'supabase_admin', false, false, false, false, -1, null,
    ]),
    memberships: [],
    defaults: [
      ['postgres', 'public', 'f', [['postgres', 'authenticated', privilege.EXECUTE, 0]]],
      ['supabase_admin', 'public', 'f', [['supabase_admin', 'anon', privilege.EXECUTE, 0]]],
    ],
    objects: [
      ['database', null, '@current', null, 'postgres', [true], [], []],
      ['schema', null, 'public', null, 'postgres', [], [], []],
      ['relation', 'public', 'synthetic_rows', null, 'postgres', ['r', true, false, false, false],
        [['postgres', 'authenticated', privilege.SELECT, 0], ['postgres', 'service_role', privilege.SELECT, 0]],
        [['authenticated', privilege.SELECT, 0], ['service_role', privilege.SELECT, 0]]],
      ['column', 'public', 'synthetic_rows', 'actor_id', 'postgres', [1, 'uuid', true],
        [['postgres', 'authenticated', privilege.UPDATE, privilege.UPDATE]],
        [['authenticated', privilege.SELECT | privilege.UPDATE, privilege.UPDATE], ['service_role', privilege.SELECT, 0]]],
      ['routine', 'public', 'approved_helper', '', 'postgres', ['f', false, 'boolean', false, 'sql', 's', false],
        consumers.map(role => ['postgres', role, privilege.EXECUTE, 0]),
        consumers.map(role => [role, privilege.EXECUTE, 0])],
    ],
    routineSources: [['public', 'approved_helper', '', 'a'.repeat(64), false, false, false]],
    postgrestSettings: [],
    policies: [['public', 'synthetic_rows', 'synthetic_actor', 'r', true, ['authenticated'], digest(predicate), null]],
    triggers: [],
    storageRelations: [],
    scopedDependencies: [],
    vaultNameContract: ['coach_dashboard_auth_admin_key'],
    activeProof: { routineArguments: [['public', 'approved_helper', '', []]],
      unprojectedScopedDependencies: [], scopedRoleSettings: [] },
  }
  return {
    candidate, production, policyTargets,
    compare: () => compareAnonLockout(parseCatalog(candidate), production, policyTargets),
  }
}

describe('production-based anonymous lockout drift', () => {
  it('preserves prior direct rights, inherited column access and reviewed implicit workload allows', () => {
    const { compare } = fixture()
    const result = compare()
    expect(result.differences).toEqual([])
    expect(result.managedDefaultExceptions).toHaveLength(1)
  })

  it('rejects direct and inherited anonymous rights for relations, columns and sequences', () => {
    const { candidate, compare } = fixture()
    candidate.objects[2][6].push(['postgres', 'anon', privilege.TRUNCATE, 0])
    candidate.objects[3][7].push(['anon', privilege.SELECT, 0])
    candidate.objects.push(['sequence', 'public', 'unreviewed_seq', null, 'postgres', ['S', false, false, false, false],
      [['postgres', null, privilege.USAGE, 0]], [['anon', privilege.USAGE, 0]]])
    const bad = compare().differences.join('\n')
    expect(bad).toContain('Forbidden direct anon/PUBLIC privilege')
    expect(bad).toContain('Forbidden effective anon privilege')
    expect(bad).toContain('unreviewed_seq')
  })

  it('fails a newly created function with implicit PUBLIC EXECUTE, including trigger returns', () => {
    const { candidate, compare } = fixture()
    candidate.objects.push(['routine', 'public', 'future_trigger', '', 'postgres', ['f', false, 'trigger', false, 'sql', 'v', false],
      [['postgres', null, privilege.EXECUTE, 0]], [['anon', privilege.EXECUTE, 0]]])
    candidate.routineSources.push(['public', 'future_trigger', '', 'b'.repeat(64), false, false, false])
    candidate.activeProof!.routineArguments.push(['public', 'future_trigger', '', []])
    expect(compare().differences.join('\n')).toMatch(/Forbidden direct anon\/PUBLIC privilege.*future_trigger/)
  })

  it('fails missing and extra authenticated or service entitlements, including grant option changes', () => {
    const { candidate, compare } = fixture()
    candidate.objects[2][6].splice(1, 1)
    candidate.objects[3][7][0][1] |= privilege.INSERT
    candidate.objects[3][6][0][3] = 0
    const bad = compare().differences.join('\n')
    expect(bad).toContain('Direct privilege drift for service_role')
    expect(bad).toContain('Direct privilege drift for authenticated')
    expect(bad).toContain('Effective privilege drift for authenticated')
  })

  it('fails workload rights that drift from the exact PUBLIC transfer', () => {
    const { candidate, compare } = fixture()
    candidate.objects[4][6] = candidate.objects[4][6].filter(([,role]) => role !== 'coach_ingress')
    candidate.objects[2][6].push(['postgres', 'coach_admin', privilege.SELECT, 0])
    expect(compare().differences.join('\n')).toContain('Direct privilege drift for coach_ingress')
    expect(compare().differences.join('\n')).toContain('Direct privilege drift for coach_admin')
  })

  it('rejects forbidden policy roles and a formerly public policy redirected to an unreviewed role', () => {
    const { candidate, compare } = fixture()
    candidate.policies[0][5] = [null, 'anon', 'service_role']
    const bad = compare().differences.join('\n')
    expect(bad).toContain('Forbidden anon/PUBLIC policy target')
    expect(bad).toContain('Policy target drift')
  })

  it('rejects unreviewed defaults or known managed defaults when postgres has authority', () => {
    const { candidate, compare } = fixture()
    candidate.defaults[0][3].push(['postgres', 'anon', privilege.EXECUTE, 0])
    candidate.memberships.push(['supabase_admin', 'postgres', 'supabase_admin', false, true, true])
    const result = compare()
    expect(result.managedDefaultExceptions).toEqual([])
    expect(result.differences.join('\n')).toContain('Forbidden anon/PUBLIC creator default')
  })

  it('keeps the reviewed views security invoker', () => {
    const { candidate, production, compare } = fixture()
    production.catalog.relation_acl.push({
      relation: 'coach_competitor_counts', kind: 'v', owner: 'postgres', has_explicit_acl: true,
      rls: false, force_rls: false, grantor: 'postgres', grantee: 'authenticated', privilege: 'SELECT', grantable: false,
    })
    const view: CatalogSnapshot['objects'][number] = ['relation', 'public', 'coach_competitor_counts', null, 'postgres',
      ['v', false, false, false, false], [['postgres', 'authenticated', privilege.SELECT, 0]],
      [['authenticated', privilege.SELECT, 0]]]
    candidate.objects.push(view)

    expect(compare().differences.join('\n')).toContain('Reviewed public view must remain security_invoker')
    view[5][3] = true
    expect(compare().differences).toEqual([])
  })

  it('admits newer workload-only routine grants solely from the exact active manifest signature', () => {
    const { candidate, production, policyTargets } = fixture()
    production.ledger_head = '20261202175000'
    const grant = parseActiveGrantManifest(activeManifest).activeObjectGrants.find((row) => row.object === 'job_enqueue_alert')!
    const overlay = { activeObjectGrants: [grant], legacyPolicyRoleNarrowing: [] }
    const identity = 'p_actor uuid, p_conversation_id uuid'
    candidate.routineSources.push(['public', 'job_enqueue_alert', identity, 'b'.repeat(64), false, false, false])
    candidate.activeProof!.routineArguments.push(['public', 'job_enqueue_alert', identity, ['uuid', 'uuid']])
    const routine: CatalogSnapshot['objects'][number] = ['routine', 'public', 'job_enqueue_alert', identity, 'postgres',
      ['f', true, 'jsonb', false, 'plpgsql', 'v', false], [['postgres', 'coach_app', privilege.EXECUTE, 0]],
      [['coach_app', privilege.EXECUTE, 0]]]
    candidate.objects.push(routine)
    const check = () => compareAnonLockout(parseCatalog(candidate), production, policyTargets, overlay).differences.join('\n')

    expect(check()).toBe('')
    routine[6].push(['postgres', 'authenticated', privilege.EXECUTE, 0])
    routine[7].push(['authenticated', privilege.EXECUTE, 0])
    expect(check()).toContain('Direct privilege drift for authenticated')
    candidate.activeProof!.routineArguments.at(-1)![3] = ['uuid', 'text']
    expect(check()).toContain('Missing post-capture active routine')
  })

  it('keeps the public lockout check independent of a manifest-declared private Storage ACL', () => {
    const { candidate, production, policyTargets } = fixture()
    const grant = parseActiveGrantManifest(activeManifest).activeObjectGrants.find((row) => row.kind === 'storage_insert')!
    const overlay = { activeObjectGrants: [grant], legacyPolicyRoleNarrowing: [] }
    const compare = () => compareAnonLockout(parseCatalog(candidate), production, policyTargets, overlay).differences
    expect(compare()).toEqual([])
    const relation = candidate.objects.find(([kind, schema, name]) =>
      kind === 'relation' && schema === 'public' && name === 'synthetic_rows')!
    relation[6].push(['postgres', 'anon', privilege.SELECT, 0])
    expect(compare().join('\n')).toContain('Forbidden direct anon/PUBLIC privilege')
  })

  it('cannot use a candidate as its own expected input and verifies independent pins', () => {
    const directory = mkdtempSync(join(tmpdir(), 'anon-lockout-drift-'))
    try {
      const { candidate, production, policyTargets } = fixture()
      for (const grant of parseActiveGrantManifest(activeManifest).activeObjectGrants) {
        if (grant.migrationVersion > production.ledger_head) production.ledger_head = grant.migrationVersion
      }
      const catalog = join(directory, 'candidate.json')
      const baseline = join(directory, 'baseline.json')
      const policies = join(directory, 'review.json')
      const baselineBytes = JSON.stringify(production)
      const policyBytes = JSON.stringify(policyTargets)
      writeFileSync(catalog, JSON.stringify(candidate))
      writeFileSync(baseline, baselineBytes)
      writeFileSync(policies, policyBytes)
      const flags = ['--catalog', catalog, '--production', baseline, '--production-sha256', digest(baselineBytes),
        '--policies', policies, '--policies-sha256', digest(policyBytes)]
      expect(runAnonLockoutDrift(flags).differences).toEqual([])
      expect(() => runAnonLockoutDrift([...flags.slice(0,-1), 'a'.repeat(64)])).toThrow(/pinned SHA-256/)
      expect(() => runAnonLockoutDrift(['--catalog', baseline, ...flags.slice(2)])).toThrow(/separate files/)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})

const retirementSchemas = { exposedSchemas: ['public', 'graphql_public'] }
const legacyRoutineSignatures = [
  ['job_queue_health', '', []],
  ['create_cron_job', 'job_name text, job_schedule text, task_type text, task_payload jsonb, max_attempts integer',
    ['text', 'text', 'text', 'jsonb', 'integer']],
  ['get_cron_job_runs', 'limit_count integer', ['integer']],
  ['get_cron_jobs', '', []],
  ['toggle_cron_job', 'job_name text, new_active boolean', ['text', 'boolean']],
  ['update_cron_schedule', 'job_name text, new_schedule text', ['text', 'text']],
] as const

function retirementFixture() {
  const { candidate, production, policyTargets } = fixture()
  const retained = structuredClone(candidate)
  const routine = retained.objects.find(([kind, , name]) => kind === 'routine' && name === 'approved_helper')!
  routine[6] = routine[6].filter(([, role]) => role === 'authenticated' || role === 'service_role')
  routine[7] = routine[7].filter(([role]) => role === 'authenticated' || role === 'service_role')
  retained.defaults.push(['postgres', null, 'f', [['postgres', 'postgres', privilege.EXECUTE, 0]]])
  for (const [name, argumentsText, types] of legacyRoutineSignatures) {
    production.catalog.routine_acl.push({
      routine: name, arguments: argumentsText, owner: 'postgres', definer: true,
      kind: 'f', grantor: 'postgres', grantee: 'service_role',
      privilege: 'EXECUTE', grantable: false, has_explicit_acl: true,
    })
    candidate.objects.push(['routine', 'public', name, argumentsText, 'postgres',
      ['f', true, 'boolean', false, 'plpgsql', 'v', false],
      [['postgres', 'service_role', privilege.EXECUTE, 0]], [['service_role', privilege.EXECUTE, 0]]])
    candidate.routineSources.push(['public', name, argumentsText, 'b'.repeat(64), false, false, false])
    candidate.activeProof!.routineArguments.push(['public', name, argumentsText, [...types]])
  }
  candidate.objects.push(['schema', null, 'net', null, 'postgres', [], [], []])
  retained.objects.push(['schema', null, 'cron', null, 'postgres', [], [], []])
  return { before: candidate, retired: retained, production, policyTargets }
}

describe('pg_net retirement drift', () => {
  it('accepts only the reviewed routine removals, workload revokes and global default after retirement', () => {
    const { before, retired, production, policyTargets } = retirementFixture()
    expect(compareAnonLockout(parseCatalog(before), production, policyTargets).differences).toEqual([])
    expect(compareAnonLockout(parseCatalog(retired), production, policyTargets).differences
      .filter((finding) => finding.startsWith('Missing reviewed public object'))).toHaveLength(6)
    expect(compareAnonLockout(parseCatalog(retired), production, policyTargets, undefined, retirementSchemas).differences)
      .toEqual([])

    const premature = compareAnonLockout(parseCatalog(before), production, policyTargets, undefined, retirementSchemas)
    expect(premature.differences.filter((finding) => finding.startsWith('Retired public routine remains'))).toHaveLength(6)
    expect(premature.differences.join('\n')).toContain('Retired net schema or object remains')
  })

  it('requires the owner global default and rejects a lingering workload transfer', () => {
    const { retired, production, policyTargets } = retirementFixture()
    const globalDefault = retired.defaults.pop()!
    const routine = retired.objects.find(([kind, , name]) => kind === 'routine' && name === 'approved_helper')!
    routine[6].push(['postgres', 'coach_admin', privilege.EXECUTE, 0])
    routine[7].push(['coach_admin', privilege.EXECUTE, 0])
    const findings = () => compareAnonLockout(
      parseCatalog(retired), production, policyTargets, undefined, retirementSchemas,
    ).differences.join('\n')
    expect(findings()).toContain('Missing reviewed creator defaults ["postgres",null,"f"]')
    expect(findings()).toContain('["routine","approved_helper",""]')
    globalDefault[3].push(['postgres', null, privilege.EXECUTE, 0])
    retired.defaults.push(globalDefault)
    expect(findings()).toContain('Forbidden anon/PUBLIC creator default ["postgres",null,"f"]')
    expect(findings()).toContain('Creator default ACL drift on ["postgres",null,"f"]')
  })

  it('rejects a same-named overload and any remaining net object', () => {
    const { retired, production, policyTargets } = retirementFixture()
    retired.objects.push(
      ['schema', null, 'net', null, 'postgres', [], [], []],
      ['relation', 'net', 'synthetic_queue', null, 'postgres', ['r', false, false, false, false], [], []],
      ['routine', 'public', 'job_queue_health', 'details jsonb', 'postgres', ['f', false, 'boolean', false, 'sql', 's', false],
        [], []],
    )
    retired.routineSources.push(['public', 'job_queue_health', 'details jsonb', 'b'.repeat(64), false, false, false])
    retired.activeProof!.routineArguments.push(['public', 'job_queue_health', 'details jsonb', ['jsonb']])
    const findings = compareAnonLockout(parseCatalog(retired), production, policyTargets, undefined, retirementSchemas)
      .differences.join('\n')
    expect(findings).toContain('Retired public routine remains ["routine","job_queue_health","details jsonb"]')
    expect(findings).toContain('Retired net schema or object remains ["relation","synthetic_queue",null]')
  })

  it('rejects an altered retirement baseline and preserves the remaining ACL and policy checks', () => {
    const { retired, production, policyTargets } = retirementFixture()
    production.catalog.routine_acl.find((entry) => entry.routine === 'toggle_cron_job')!.arguments = 'other_name text, new_active boolean'
    retired.policies[0][5] = [null]
    retired.objects.find(([kind, , name]) => kind === 'relation' && name === 'synthetic_rows')![6] = []
    const findings = compareAnonLockout(parseCatalog(retired), production, policyTargets, undefined, retirementSchemas)
      .differences.join('\n')
    expect(findings).toContain('Reviewed retirement signature missing ["routine","toggle_cron_job"')
    expect(findings).toContain('Missing reviewed public object or explicitly granted column ["routine","toggle_cron_job","other_name text')
    expect(findings).toContain('Forbidden anon/PUBLIC policy target')
    expect(findings).toContain('Direct privilege drift for authenticated')
  })

  it('rejects net or cron in operator evidence or captured PostgREST settings', () => {
    const { retired, production, policyTargets } = retirementFixture()
    retired.postgrestSettings.push(['current', 'authenticator', ['public', 'cron']])
    const findings = compareAnonLockout(parseCatalog(retired), production, policyTargets, undefined,
      { exposedSchemas: ['public', 'net'] }).differences.join('\n')
    expect(findings).toContain('Retired PostgREST schema appears in operator evidence: net')
    expect(findings).toContain('Retired PostgREST schema appears in captured settings: cron')
    expect(findings).toContain('Captured PostgREST schemas disagree with operator evidence')
  })

  it('checks the supplied order against captured PostgREST settings', () => {
    const { retired, production, policyTargets } = retirementFixture()
    retired.postgrestSettings.push(['current', 'authenticator', ['graphql_public', 'public']])
    expect(compareAnonLockout(parseCatalog(retired), production, policyTargets, undefined, retirementSchemas).differences)
      .toContain('Captured PostgREST schemas disagree with operator evidence at ["current","authenticator"]')
    retired.postgrestSettings[0][2].reverse()
    expect(compareAnonLockout(parseCatalog(retired), production, policyTargets, undefined, retirementSchemas).differences)
      .toEqual([])
  })

  it('requires explicit schema evidence for the retirement CLI mode only', () => {
    const directory = mkdtempSync(join(tmpdir(), 'anon-lockout-retirement-drift-'))
    try {
      const { retired, production, policyTargets } = retirementFixture()
      for (const grant of parseActiveGrantManifest(activeManifest).activeObjectGrants) {
        if (grant.migrationVersion > production.ledger_head) production.ledger_head = grant.migrationVersion
      }
      const [catalog, baseline, policies] = ['candidate.json', 'baseline.json', 'review.json'].map((file) => join(directory, file))
      const baselineBytes = JSON.stringify(production)
      const policyBytes = JSON.stringify(policyTargets)
      writeFileSync(catalog, JSON.stringify(retired))
      writeFileSync(baseline, baselineBytes)
      writeFileSync(policies, policyBytes)
      const flags = ['--catalog', catalog, '--production', baseline, '--production-sha256', digest(baselineBytes),
        '--policies', policies, '--policies-sha256', digest(policyBytes)]
      expect(() => runAnonLockoutDrift([...flags, '--pg-net-retired'])).toThrow(/--exposed-schemas/)
      expect(() => runAnonLockoutDrift([...flags, '--exposed-schemas', 'public'])).toThrow(/--pg-net-retired/)
      expect(() => runAnonLockoutDrift([...flags, '--pg-net-retired', '--exposed-schemas', 'public,public'])).toThrow(/--exposed-schemas/)
      expect(runAnonLockoutDrift([...flags, '--pg-net-retired', '--exposed-schemas', 'public,graphql_public']).differences)
        .toEqual([])
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
