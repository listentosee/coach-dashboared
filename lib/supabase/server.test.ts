// lib/supabase/server.test.ts
// Unit tests for the @supabase/ssr server wrapper. Mocks next/headers to
// run in vitest's node environment without a real Next.js request context.
import { describe, it, expect, vi, beforeEach, afterAll, afterEach } from 'vitest'

vi.mock('next/headers', () => ({
  cookies: vi.fn(() =>
    Promise.resolve({
      getAll: () => [],
      set: vi.fn(),
    }),
  ),
}))

vi.mock('./scoped-token', () => ({ getScopedRoleToken: vi.fn(async () => 'fixture-workload-token') }))

afterEach(() => vi.unstubAllGlobals())

describe('lib/supabase/server', () => {
  const originalEnv = process.env

  beforeEach(() => {
    vi.resetModules()
    process.env = { ...originalEnv }
    delete process.env.NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY
    delete process.env.NEXT_PUBLIC_DB_SUPABASE_ANON_KEY
    delete process.env.DB_SUPABASE_SECRET_KEY
    delete process.env.DB_SUPABASE_SERVICE_ROLE_KEY
    process.env.NEXT_PUBLIC_DB_SUPABASE_URL = 'https://test.supabase.co'
  })

  afterAll(() => {
    process.env = originalEnv
  })

  it('createServerClient returns a usable Supabase client', async () => {
    process.env.NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test'
    const { createServerClient } = await import('./server')
    const client = createServerClient()
    expect(client).toBeDefined()
    expect(typeof client.from).toBe('function')
    expect(client.auth).toBeDefined()
  })

  it('createServerClient works with anon-key fallback when publishable is unset', async () => {
    process.env.NEXT_PUBLIC_DB_SUPABASE_ANON_KEY = 'eyJlegacyanon'
    const { createServerClient } = await import('./server')
    const client = createServerClient()
    expect(client).toBeDefined()
  })

  it('uses the publishable key and a scoped token without the service-role key', async () => {
    process.env.NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test'
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json([]))
    vi.stubGlobal('fetch', fetch)

    const { getServiceRoleSupabaseClient } = await import('./server')
    const { getScopedRoleToken } = await import('./scoped-token')
    const client = getServiceRoleSupabaseClient()
    expect(getServiceRoleSupabaseClient()).toBe(client)
    expect((await client.from('profiles').select('id')).error).toBeNull()

    const headers = new Headers(fetch.mock.calls[0][1]?.headers)
    expect(headers.get('apikey')).toBe('sb_publishable_test')
    expect(headers.get('authorization')).toBe('Bearer fixture-workload-token')
    expect(getScopedRoleToken).toHaveBeenCalledWith('coach_app')
    expect(() => client.auth.admin).toThrow(/accessToken/)
  })

  it('ignores the former elevated key names when the public key is missing', async () => {
    process.env.DB_SUPABASE_SECRET_KEY = 'sb_secret_test'
    process.env.DB_SUPABASE_SERVICE_ROLE_KEY = 'eyJlegacysvc'
    process.env.NEXT_PUBLIC_DB_SUPABASE_ANON_KEY = 'eyJlegacyanon'

    const { getServiceRoleSupabaseClient } = await import('./server')
    expect(() => getServiceRoleSupabaseClient()).toThrow(/Missing Supabase workload client configuration/)
  })
})
