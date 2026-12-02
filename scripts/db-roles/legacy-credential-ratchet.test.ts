import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { collectLegacyCredentialReferences, checkLegacyCredentialRatchet } from './legacy-credential-ratchet'

const roots: string[] = []
function fixture(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'coach-legacy-ratchet-'))
  roots.push(root)
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content)
  }
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('legacy credential ratchet', () => {
  it('rejects renamed and unused factory imports, reexports, and indirect member references', () => {
    const root = fixture({
      'app/new.ts': "import { getServiceRoleSupabaseClient as make } from '@/lib/supabase/server'",
      'lib/barrel.ts': "export { getServiceRoleSupabaseClient as elevated } from './supabase/server'",
      'workers/new.ts': "const legacy = require('./barrel')['getServiceRoleSupabaseClient']",
    })
    expect(checkLegacyCredentialRatchet({}, collectLegacyCredentialReferences(root))).toEqual([
      'New legacy database factory reference: app/new.ts',
      'New legacy database factory reference: lib/barrel.ts',
      'New legacy database factory reference: workers/new.ts',
    ])
  })

  it('finds direct, aliased, Deno, destructured and statically composed credential names', () => {
    const root = fixture({
      'app/one.ts': 'const key = process.env.DB_SUPABASE_SECRET_KEY',
      'app/two.ts': "const key = readEnv('DB_SUPABASE_SERVICE_ROLE_KEY')",
      'app/three.ts': 'const { SERVICE_ROLE_KEY: key } = process.env',
      'jobs/four.ts': "const key = Deno.env.get('DB_SUPABASE_JWT_SECRET')",
      'supabase/functions/worker/index.ts': "const key = process.env['DB_SUPABASE_' + 'SECRET_KEY']",
    })
    expect(checkLegacyCredentialRatchet({}, collectLegacyCredentialReferences(root))).toHaveLength(5)
  })

  it('counts an additional reference in an existing exception and permits shrinking it', () => {
    const root = fixture({
      'app/legacy.ts': "const key = process.env.SERVICE_ROLE_KEY ?? process.env['SERVICE_ROLE_KEY']",
    })
    const observed = collectLegacyCredentialReferences(root)
    expect(checkLegacyCredentialRatchet({ 'app/legacy.ts': { credential: 1 } }, observed)).toEqual([
      'New legacy database credential reference: app/legacy.ts',
    ])
    expect(checkLegacyCredentialRatchet({ 'app/legacy.ts': { credential: 2 } }, observed)).toEqual([])
    expect(checkLegacyCredentialRatchet({ 'app/legacy.ts': { credential: 2 } }, {})).toEqual([
      'Reduce legacy database credential allowlist: app/legacy.ts',
    ])
  })

  it('uses independently traced direct client constructions and keeps private paths out of the scan', () => {
    const root = fixture({
      'app/send.ts': "const database = createClient(url, config.supabase.secretKey)",
      'app/scoped.ts': "const database = createClient(url, process.env.NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY)",
      'app/session.test.ts': "const fixture = 'DB_SUPABASE_SECRET_KEY'",
      'data/private.ts': "const unused = 'SERVICE_ROLE_KEY'",
      'reports/private.ts': "const unused = 'DB_SUPABASE_JWT_SECRET'",
    })
    const observed = collectLegacyCredentialReferences(root, ['app/send.ts'])
    expect(checkLegacyCredentialRatchet({}, observed)).toEqual([
      'New legacy database client reference: app/send.ts',
    ])
  })

  it('detects a literal modern service key without reproducing its value in diagnostics', () => {
    const root = fixture({ 'scripts/direct.mjs': "createClient(url, 'sb_secret_fixture_only')" })
    const errors = checkLegacyCredentialRatchet({}, collectLegacyCredentialReferences(root))
    expect(errors).toEqual(['New legacy database credential reference: scripts/direct.mjs'])
    expect(errors[0]).not.toContain('fixture_only')
  })
})
