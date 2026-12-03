import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from './route'

const mocks = vi.hoisted(() => ({
  createServerClient: vi.fn(),
  getServiceRoleSupabaseClient: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: mocks.createServerClient,
}))

vi.mock('@/lib/jobs/supabase', () => ({
  getServiceRoleSupabaseClient: mocks.getServiceRoleSupabaseClient,
}))

const actorEmail = 'fixture-actor@example.invalid'
const activity = {
  id: 'fixture-log',
  user_id: 'fixture-actor',
  action: 'create',
  entity_type: 'team',
  entity_id: 'fixture-team',
  metadata: { source: 'fixture', details: { count: 3 } },
  ip_address: '192.0.2.1',
  created_at: '2026-10-10T12:00:00Z',
}

function request(params = '') {
  return new NextRequest(`http://localhost/api/admin/activity-logs${params}`)
}

describe('GET /api/admin/activity-logs', () => {
  const getUser = vi.fn()
  const profile = vi.fn()
  const selectLog = vi.fn()
  const from = vi.fn()
  const query = {
    order: vi.fn().mockReturnThis(),
    in: vi.fn().mockReturnThis(),
    gte: vi.fn().mockReturnThis(),
    lte: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    range: vi.fn(),
  }

  beforeEach(() => {
    vi.clearAllMocks()
    getUser.mockResolvedValue({ data: { user: { id: 'fixture-admin' } }, error: null })
    profile.mockResolvedValue({ data: { role: 'admin' }, error: null })
    selectLog.mockReturnValue(query)
    query.range.mockResolvedValue({
      data: [{ ...activity, profiles: { email: actorEmail } }],
      count: 37,
      error: null,
    })
    from.mockImplementation((table: string) => {
      if (table === 'profiles') {
        return { select: () => ({ eq: () => ({ single: profile }) }) }
      }
      if (table === 'activity_logs') return { select: selectLog }
      throw new Error('Unexpected query')
    })
    mocks.createServerClient.mockReturnValue({ auth: { getUser }, from })
    mocks.getServiceRoleSupabaseClient.mockImplementation(() => {
      throw new Error('Unexpected service-role client')
    })
  })

  it('rejects a signed-out request before reading the database', async () => {
    getUser.mockResolvedValue({ data: { user: null }, error: null })

    expect((await GET(request(), {})).status).toBe(401)
    expect(from).not.toHaveBeenCalled()
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })

  it('rejects an ordinary coach before querying other actors’ activity', async () => {
    profile.mockResolvedValue({ data: { role: 'coach' }, error: null })

    expect((await GET(request(), {})).status).toBe(403)
    expect(from).toHaveBeenCalledExactlyOnceWith('profiles')
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })

  it('lists activity with actor embed as admin', async () => {
    const response = await GET(request(
      '?page=2&perPage=10&action=create,%20update&dateFrom=2026-10-01&dateTo=2026-10-31&entityType=team',
    ), {})

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: {
      logs: [{ ...activity, user_email: actorEmail }],
      total: 37,
      page: 2,
      perPage: 10,
    }, error: null })
    expect(from.mock.calls).toEqual([['profiles'], ['activity_logs']])
    expect(selectLog).toHaveBeenCalledExactlyOnceWith(
      'id, user_id, action, entity_type, entity_id, metadata, ip_address, created_at, profiles!activity_logs_user_id_fkey(email)',
      { count: 'exact' },
    )
    expect(query.order).toHaveBeenCalledWith('created_at', { ascending: false })
    expect(query.in).toHaveBeenCalledWith('action', ['create', 'update'])
    expect(query.gte).toHaveBeenCalledWith('created_at', '2026-10-01')
    expect(query.lte).toHaveBeenCalledWith('created_at', '2026-10-31T23:59:59.999Z')
    expect(query.eq).toHaveBeenCalledWith('entity_type', 'team')
    expect(query.range).toHaveBeenCalledWith(10, 19)
    const callOrder = [query.order, query.in, query.gte, query.lte, query.eq, query.range]
      .map((method) => method.mock.invocationCallOrder[0])
    expect(callOrder).toEqual([...callOrder].sort((a, b) => a - b))
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })

  it('applies a single action filter and caps page size', async () => {
    const response = await GET(request('?page=3&perPage=600&action=update'), {})

    expect(response.status).toBe(200)
    expect(query.eq).toHaveBeenCalledWith('action', 'update')
    expect(query.in).not.toHaveBeenCalled()
    expect(query.range).toHaveBeenCalledWith(400, 599)
  })

  it('returns a generic body for a failed activity query', async () => {
    query.range.mockResolvedValue({ data: null, error: { message: 'Synthetic upstream detail' } })

    const response = await GET(request(), {})

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Internal server error" } })
    expect(query.range).toHaveBeenCalledOnce()
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })
})
