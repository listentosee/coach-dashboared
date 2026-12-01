import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from './route'

const mocks = vi.hoisted(() => ({
  createServerClient: vi.fn(),
  getServiceRoleSupabaseClient: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => mocks)

describe('GET /api/admin/nice-framework/stats', () => {
  const getUser = vi.fn()
  const profile = vi.fn()
  const from = vi.fn()
  const select = vi.fn()
  const order = vi.fn()
  const limit = vi.fn()
  const latest = vi.fn()
  const createdAt = '2026-10-10T12:00:00Z'

  beforeEach(() => {
    vi.clearAllMocks()
    getUser.mockResolvedValue({ data: { user: { id: 'fixture-admin' } }, error: null })
    profile.mockResolvedValue({ data: { role: 'admin' }, error: null })
    latest.mockResolvedValue({ data: { created_at: createdAt }, error: null })
    limit.mockReturnValue({ maybeSingle: latest })
    order.mockReturnValue({ limit })
    select.mockReset()
    select
      .mockResolvedValueOnce({ count: 17, error: null })
      .mockReturnValueOnce({ order })
    from.mockImplementation((table: string) => {
      if (table === 'profiles') {
        return { select: () => ({ eq: () => ({ single: profile }) }) }
      }
      if (table === 'nice_framework_work_roles') return { select }
      throw new Error('Unexpected query')
    })
    mocks.createServerClient.mockReturnValue({ auth: { getUser }, from })
    mocks.getServiceRoleSupabaseClient.mockImplementation(() => {
      throw new Error('Unexpected service-role client')
    })
  })

  it('rejects a signed-out request before reading the database', async () => {
    getUser.mockResolvedValue({ data: { user: null }, error: null })

    expect((await GET()).status).toBe(401)
    expect(from).not.toHaveBeenCalled()
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })

  it('rejects an ordinary coach before querying reference statistics', async () => {
    profile.mockResolvedValue({ data: { role: 'coach' }, error: null })

    expect((await GET()).status).toBe(403)
    expect(from).toHaveBeenCalledExactlyOnceWith('profiles')
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })

  it('counts NICE work roles as admin', async () => {
    const response = await GET()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ count: 17, lastUpdated: createdAt })
    expect(from.mock.calls).toEqual([
      ['profiles'],
      ['nice_framework_work_roles'],
      ['nice_framework_work_roles'],
    ])
    expect(select.mock.calls).toEqual([
      ['work_role_id', { count: 'exact', head: true }],
      ['created_at'],
    ])
    expect(order).toHaveBeenCalledWith('created_at', { ascending: false })
    expect(limit).toHaveBeenCalledWith(1)
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })

  it('preserves empty reference statistics', async () => {
    select.mockReset()
      .mockResolvedValueOnce({ count: 0, error: null })
      .mockReturnValueOnce({ order })
    latest.mockResolvedValue({ data: null, error: null })

    const response = await GET()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ count: 0, lastUpdated: null })
  })

  it('returns a generic body for a failed reference query', async () => {
    latest.mockResolvedValue({ data: null, error: new Error('Synthetic upstream detail') })

    const response = await GET()

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'Failed to fetch stats' })
    expect(latest).toHaveBeenCalledOnce()
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })
})
