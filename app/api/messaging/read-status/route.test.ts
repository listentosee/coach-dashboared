import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from './route'

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  from: vi.fn(),
  message: vi.fn(),
  role: vi.fn(),
  member: vi.fn(),
  receipts: vi.fn(),
  profiles: vi.fn(),
  scoped: vi.fn(),
  rpc: vi.fn(),
  ordered: vi.fn(),
  legacy: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ auth: { getUser: mocks.getUser }, from: mocks.from }),
  getServiceRoleSupabaseClient: mocks.legacy,
}))

vi.mock('@/lib/supabase/scoped-server', () => ({
  createScopedServerClient: mocks.scoped,
}))

const actor = 'b3a00000-0000-4000-8000-000000000071'
const message = 'b3a00000-0000-4000-8000-000000000072'
const conversation = 'b3a00000-0000-4000-8000-000000000073'
const first = 'b3a00000-0000-4000-8000-000000000074'
const second = 'b3a00000-0000-4000-8000-000000000075'

function get(id?: string) {
  const query = id === undefined ? '' : '?messageId=' + encodeURIComponent(id)
  return GET(new NextRequest('http://localhost/api/messaging/read-status' + query))
}

const displayRows = [
  { full_name: ' Reader One ', first_name: null, last_name: null, email: null, user_id: first, read_at: '2026-01-01T00:03:00Z' },
  { full_name: '', first_name: ' Reader ', last_name: 'Two', email: null, user_id: second, read_at: '2026-01-01T00:02:00Z' },
  { full_name: null, first_name: null, last_name: null, email: 'fixture@test.invalid', user_id: first, read_at: '2026-01-01T00:01:00Z' },
  { full_name: null, first_name: null, last_name: null, email: null, user_id: second, read_at: '2026-01-01T00:00:00Z' },
]

beforeEach(() => {
  vi.resetAllMocks()
  mocks.getUser.mockResolvedValue({ data: { user: { id: actor } }, error: null })
  mocks.from.mockImplementation((table: string) => ({
    select: (columns: string) => {
      if (table === 'messages') return { eq: () => ({ maybeSingle: mocks.message }) }
      if (table === 'conversation_members') return { eq: () => ({ eq: () => ({ maybeSingle: mocks.member }) }) }
      if (table === 'message_read_receipts') return { eq: () => ({ order: mocks.receipts }) }
      if (table === 'profiles' && columns === 'role') return { eq: () => ({ single: mocks.role }) }
      if (table === 'profiles') return { in: mocks.profiles }
      throw new Error('Unexpected query')
    },
  }))
  mocks.message.mockResolvedValue({ data: { id: message, conversation_id: conversation }, error: null })
  mocks.role.mockResolvedValue({ data: { role: 'admin' }, error: null })
  mocks.member.mockResolvedValue({ data: { user_id: actor }, error: null })
  mocks.receipts.mockResolvedValue({ data: [{ user_id: first }, { user_id: second }], error: null })
  mocks.profiles.mockResolvedValue({ data: [{ id: first, full_name: ' Member Reader ' }], error: null })
  mocks.scoped.mockResolvedValue({ rpc: mocks.rpc })
  mocks.rpc.mockReturnValue({ order: mocks.ordered })
  mocks.ordered.mockResolvedValue({ data: displayRows, error: null })
  mocks.legacy.mockImplementation(() => { throw new Error('Unexpected legacy service client') })
})

describe('GET message read status', () => {
  it('uses a scoped projection only after the session message read and current admin check', async () => {
    const response = await get(message)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ seen: ['Reader One', 'Reader Two', 'fixture@test.invalid', 'Unknown'] })
    expect(mocks.scoped).toHaveBeenCalledExactlyOnceWith('coach_admin')
    expect(mocks.message.mock.invocationCallOrder[0]).toBeLessThan(mocks.scoped.mock.invocationCallOrder[0])
    expect(mocks.role.mock.invocationCallOrder[0]).toBeLessThan(mocks.scoped.mock.invocationCallOrder[0])
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('admin_message_read_status', { p_actor: actor, p_message: message })
    expect(mocks.ordered).toHaveBeenCalledExactlyOnceWith('read_at', { ascending: false })
    expect(mocks.member).not.toHaveBeenCalled()
    expect(mocks.receipts).not.toHaveBeenCalled()
    expect(mocks.profiles).not.toHaveBeenCalled()
    expect(mocks.legacy).not.toHaveBeenCalled()
  })

  it('preserves the cookie-bound member receipt and profile reads', async () => {
    mocks.role.mockResolvedValueOnce({ data: { role: 'coach' }, error: null })
    const response = await get(message)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ seen: ['Member Reader', 'Unknown'] })
    expect(mocks.member).toHaveBeenCalledTimes(1)
    expect(mocks.profiles).toHaveBeenCalledExactlyOnceWith('id', [first, second])
    expect(mocks.scoped).not.toHaveBeenCalled()
  })

  it('rejects an invalid session before querying a message', async () => {
    mocks.getUser.mockResolvedValueOnce({ data: { user: { id: actor } }, error: { message: 'invalid session' } })
    expect((await get(message)).status).toBe(401)
    expect(mocks.from).not.toHaveBeenCalled()
    expect(mocks.scoped).not.toHaveBeenCalled()
  })

  it('keeps missing and invisible messages outside the scoped branch', async () => {
    expect((await get()).status).toBe(400)
    expect((await get('invalid-id')).status).toBe(404)
    mocks.message.mockResolvedValueOnce({ data: null, error: { message: 'private detail' } })
    expect((await get(message)).status).toBe(404)
    expect(mocks.scoped).not.toHaveBeenCalled()
  })

  it('rejects a non-admin without conversation membership', async () => {
    mocks.role.mockResolvedValueOnce({ data: { role: 'coach' }, error: null })
    mocks.member.mockResolvedValueOnce({ data: null, error: null })
    expect((await get(message)).status).toBe(403)
    expect(mocks.receipts).not.toHaveBeenCalled()
    expect(mocks.scoped).not.toHaveBeenCalled()
  })

  it('preserves the empty receipt result', async () => {
    mocks.ordered.mockResolvedValueOnce({ data: [], error: null })
    const response = await get(message)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ seen: [] })
  })

  it.each([
    { data: null, error: { message: 'private denial' } },
    { data: [{ ...displayRows[0], inappropriate: 'private detail' }], error: null },
  ])('returns a fixed error for a denied or malformed scoped reply', async (reply) => {
    mocks.ordered.mockResolvedValueOnce(reply)
    const response = await get(message)
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Failed to load read status' })
  })

  it('returns 404 when the scoped recheck finds that the message disappeared', async () => {
    mocks.ordered.mockResolvedValueOnce({ data: null, error: { code: 'P0002', message: 'private detail' } })
    const response = await get(message)
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'Message not found' })
  })

  it('keeps member read failures private', async () => {
    mocks.role.mockResolvedValueOnce({ data: { role: 'coach' }, error: null })
    mocks.receipts.mockResolvedValueOnce({ data: null, error: { message: 'private session denial' } })
    const response = await get(message)
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Failed to load read status' })
    expect(mocks.scoped).not.toHaveBeenCalled()
  })
})
