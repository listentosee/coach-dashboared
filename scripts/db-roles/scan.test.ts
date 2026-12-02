import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkSnapshots, scan } from './scan'
import { collectLegacyCredentialReferences } from './legacy-credential-ratchet'

const roots: string[] = []

function repo(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'coach-db-scan-'))
  roots.push(root)
  for (const [path, source] of Object.entries(files)) put(root, path, source)
  return root
}

function put(root: string, path: string, source: string) {
  const destination = join(root, path)
  mkdirSync(dirname(destination), { recursive: true })
  writeFileSync(destination, source, 'utf8')
}

function baseline(root: string, refreshAllowlist = true) {
  const { reachability, unresolved } = scan(root)
  put(root, 'deploy/db-roles/reachability.json', JSON.stringify(reachability))
  put(root, 'deploy/db-roles/unresolved.json', JSON.stringify(unresolved))
  if (refreshAllowlist) {
    const direct = reachability.factories.filter(({ origin, factory }) =>
      origin === 'legacy-service' && factory === 'createClient')
    const references = collectLegacyCredentialReferences(root, direct.map(({ path }) => path))
    put(root, 'deploy/db-roles/legacy-credential-allowlist.json', JSON.stringify(references))
  }
}

const factory = 'export function getServiceRoleSupabaseClient(): any { throw new Error() }\nexport function createServerClient(): any { throw new Error() }'
const common = { 'lib/supabase/server.ts': factory }

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('database reachability snapshot', () => {
  it('traces an aliased service factory through an injected object and ignores an unrelated from()', () => {
    const root = repo({
      ...common,
      'app/api/sample/route.ts': `import { getServiceRoleSupabaseClient as service } from '@/lib/supabase/server'
import { load } from '@/lib/read'
export async function GET() { return load({ client: service() }) }`,
      'lib/read.ts': `export function load({ client }: { client: any }) {
  const also = client
  Array.from('unrelated')
  return also.from('teams').select('id, coach:profiles!teams_coach_id_fkey(first_name, links(url)), count()')
}`,
    })
    const result = scan(root)
    expect(result.reachability.operations).toEqual([
      expect.objectContaining({
        kind: 'table', path: 'lib/read.ts', object: 'public.teams', verbs: ['select'],
        projections: ['id, coach:profiles!teams_coach_id_fkey(first_name, links(url)), count()'],
        embeds: [
          { relation: 'profiles', alias: 'coach', hints: ['teams_coach_id_fkey'], projection: 'first_name, links(url)', parent: null },
          { relation: 'links', alias: null, hints: [], projection: 'url', parent: 'profiles' },
        ],
        origins: [expect.objectContaining({ origin: 'legacy-service', path: 'app/api/sample/route.ts' })],
      }),
    ])
  })

  it('excludes proven session-only operations but records a mixed helper with both clients', () => {
    const root = repo({
      ...common,
      'app/api/sample/route.ts': `import { getServiceRoleSupabaseClient, createServerClient } from '@/lib/supabase/server'
import { shared } from '@/lib/read'
export async function GET() { return shared(getServiceRoleSupabaseClient()) }
export async function POST() { const session = createServerClient(); session.from('session_only').select('id'); return shared(session) }`,
      'lib/read.ts': "export function shared(connection: any) { return connection.from('teams').select() }",
    })
    const result = scan(root)
    expect(result.reachability.operations.map((operation) => operation.object)).toEqual(['public.teams'])
    expect(result.reachability.operations[0]?.origins.map((origin) => origin.origin)).toEqual(['legacy-service', 'session'])
  })

  it('traces destructured Auth Admin, a stored Storage client and a CommonJS constructor', () => {
    const root = repo({
      ...common,
      'app/api/sample/route.ts': `import { getServiceRoleSupabaseClient } from '@/lib/supabase/server'
export async function POST() {
  const { admin } = getServiceRoleSupabaseClient().auth
  const holder = new Holder()
  await admin.updateUserById(subject, fields)
  return holder.read()
}
class Holder {
  private database: any
  constructor() { this.database = getServiceRoleSupabaseClient() }
  read() { return this.database.storage.from('bucket').download(path) }
}`,
      'scripts/fixture.js': `const { createClient: make } = require('@supabase/supabase-js')
const client = make(unknown, process.env.DB_SUPABASE_SECRET_KEY)
client.from('fixture').select('id')`,
    })
    const operations = scan(root).reachability.operations
    expect(operations.map(({ object, origins }) => [object, origins[0]?.origin])).toEqual([
      ['auth.admin.updateUserById', 'legacy-service'],
      ['bucket', 'legacy-service'],
      ['public.fixture', 'legacy-service'],
    ])
  })

  it('fails closed when a tracked ingress changes and a new dynamic object has no disposition', () => {
    const route = 'app/api/sample/route.ts'
    const source = `import { getServiceRoleSupabaseClient } from '@/lib/supabase/server'
export async function GET() { return getServiceRoleSupabaseClient().from('teams').select('id') }`
    const root = repo({ ...common, [route]: source })
    baseline(root)
    expect(checkSnapshots(root)).toEqual([])
    put(root, route, source.replace("'teams'", 'chooseTable()'))
    expect(checkSnapshots(root)).toEqual(expect.arrayContaining([
      expect.stringContaining(route),
      expect.stringContaining('dynamic-object'),
    ]))
  })

  it('fails for guard-only edits and a new dynamic projection even with the same table name', () => {
    const route = 'app/api/sample/route.ts'
    const source = `import { getServiceRoleSupabaseClient } from '@/lib/supabase/server'
export async function GET() {
  if (!allowed()) return new Response(null, { status: 401 })
  return getServiceRoleSupabaseClient().from('teams').select('id')
}`
    const root = repo({ ...common, [route]: source })
    baseline(root)
    put(root, route, source.replace('!allowed()', 'false'))
    expect(checkSnapshots(root)).toContain(`Database source changed: ${route}`)
    put(root, route, source.replace("'id'", 'unverifiedProjection'))
    expect(checkSnapshots(root)).toEqual(expect.arrayContaining([expect.stringContaining('dynamic-projection')]))
  })

  it('flags an untraced dynamic call carrying a packed legacy client', () => {
    const root = repo({
      ...common,
      'app/api/sample/route.ts': `import { getServiceRoleSupabaseClient } from '@/lib/supabase/server'
export async function GET() {
  const client = getServiceRoleSupabaseClient()
  return dynamicHandlers[requestKind]({ client })
}`,
    })
    expect(scan(root).unresolved).toContainEqual(expect.objectContaining({
      path: 'app/api/sample/route.ts', issue: 'dynamic-dispatch', disposition: 'pending',
    }))
  })

  it('blocks a newly introduced scoped factory even if a candidate snapshot is copied', () => {
    const root = repo({
      'lib/supabase/scoped-server.ts': 'export function createScopedServerClient(_role: string): any { throw new Error() }',
      'app/api/sample/route.ts': `import { createScopedServerClient } from '@/lib/supabase/scoped-server'
export async function GET() { const scoped = createScopedServerClient; return scoped('coach_app').from('teams').select('id') }`,
    })
    baseline(root)
    expect(checkSnapshots(root)).toEqual(expect.arrayContaining([expect.stringContaining('scoped factory')]))
  })

  it.each(['coach_app', 'coach_admin', 'expression'])('binds the scheduled worker to coach_app when source requests %s', (selected) => {
    const source = selected === 'expression' ? 'requestRole()' : JSON.stringify(selected)
    const root = repo({
      'lib/supabase/scoped-server.ts': 'export function createScopedServerClient(_role: string): any { throw new Error() }',
      'app/api/jobs/run/route.ts': `import { createScopedServerClient as getClient } from '@/lib/supabase/scoped-server'
export async function GET() { return await getClient(${source}) }`,
    })
    baseline(root)

    if (selected === 'coach_app') expect(checkSnapshots(root)).toEqual([])
    else expect(checkSnapshots(root)).toEqual(expect.arrayContaining([expect.stringContaining('scoped factory')]))
  })

  it('admits exactly the two explicitly selected dashboard workload roles', () => {
    const route = 'app/api/game-platform/dashboard/route.ts'
    const root = repo({
      'lib/supabase/scoped-server.ts': 'export function createScopedServerClient(_role: string): any { throw new Error() }',
      [route]: `import { createScopedServerClient } from '@/lib/supabase/scoped-server'
export async function GET() {
  const verifiedAdmin = await checkedAdmin();
  return verifiedAdmin ? createScopedServerClient('coach_admin') : createScopedServerClient('coach_app');
}`,
    })
    baseline(root)
    expect(checkSnapshots(root)).toEqual([])
    put(root, route, `import { createScopedServerClient } from '@/lib/supabase/scoped-server'
export async function GET(request: Request) { return createScopedServerClient(request.headers.get('role')) }`)
    baseline(root)
    expect(checkSnapshots(root)).toEqual([expect.stringContaining('Unexpected scoped factory caller or role')])
  })

  it('rejects a new legacy factory when the reachability and pending snapshots are regenerated', () => {
    const root = repo(common)
    baseline(root)
    put(root, 'app/unsafe.ts', `import { getServiceRoleSupabaseClient as legacy } from '@/lib/supabase/server'
export const database = legacy()`)
    baseline(root, false)
    expect(checkSnapshots(root)).toEqual([
      'New legacy database factory reference: app/unsafe.ts',
    ])
  })

  it('records credential forwarding and unknown direct constructors without echoing a key or endpoint input', () => {
    const root = repo({
      'app/api/sample/route.ts': `import { createClient } from '@supabase/supabase-js'
const key = process.env.DB_SUPABASE_SECRET_KEY
export async function POST() {
  await fetch(destination, { headers: { authorization: \`Bearer \${key}\` } })
  return createClient(target, obtainCredential()).rpc('anything', input)
}`,
    })
    const result = scan(root)
    expect(result.unresolved).toEqual(expect.arrayContaining([
      expect.objectContaining({ issue: 'credential-forwarding', path: 'app/api/sample/route.ts', disposition: 'pending' }),
      expect.objectContaining({ issue: 'factory-key', path: 'app/api/sample/route.ts', disposition: 'pending' }),
      expect.objectContaining({ issue: 'dynamic-rpc-arguments', path: 'app/api/sample/route.ts', disposition: 'pending' }),
    ]))
    expect(JSON.stringify(result)).not.toContain('Bearer')
  })
})
