import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as sendMessage } from '@/app/api/messaging/conversations/[id]/messages/route'

const mocks = vi.hoisted(() => ({
  createServerClient: vi.fn(),
  getServiceRoleSupabaseClient: vi.fn(),
  enqueueJob: vi.fn(),
  upsert: vi.fn(),
  members: [] as Array<{ user_id: string; muted_until: string | null }>,
  admins: [] as Array<{ id: string; role: string }>,
  adminLookupIds: [] as string[][],
}))
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: mocks.createServerClient,
  getServiceRoleSupabaseClient: mocks.getServiceRoleSupabaseClient,
}))
vi.mock('@/lib/jobs/queue', () => ({ enqueueJob: mocks.enqueueJob }))
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: vi.fn() } }))

const conversationId = 'a1a2a3a4-a5a6-4a7a-8a9a-a1a2a3a4a5a6'
const sender = 'fixture-sender'
const future = '2126-12-06T00:00:00.000Z'
const past = '2026-01-01T00:00:00.000Z'

function workloadClient() {
  return {
    from: (table: string) => {
      if (table === 'conversation_members') {
        return { select: () => ({ eq: () => ({ neq: async () => ({ data: mocks.members, error: null }) }) }) }
      }
      if (table === 'profiles') {
        return {
          select: () => ({
            in: (_column: string, ids: string[]) => {
              mocks.adminLookupIds.push(ids)
              return { eq: async () => ({ data: mocks.admins.filter((a) => ids.includes(a.id)), error: null }) }
            },
          }),
        }
      }
      if (table === 'admin_alert_queue') return { upsert: mocks.upsert }
      throw new Error(`unexpected table ${table}`)
    },
  }
}

const send = (highPriority: boolean) => sendMessage(
  new NextRequest(`https://dashboard.invalid/api/messaging/conversations/${conversationId}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ body: 'synthetic message', highPriority }),
  }),
  { params: Promise.resolve({ id: conversationId }) },
)

describe('message send admin alerts', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.adminLookupIds = []
    mocks.upsert.mockResolvedValue({ error: null })
    mocks.createServerClient.mockReturnValue({
      auth: { getUser: async () => ({ data: { user: { id: sender } }, error: null }) },
      from: () => ({
        insert: () => ({ select: () => ({ single: async () => ({ data: { id: 'message-1', created_at: past }, error: null }) }) }),
      }),
    })
    mocks.getServiceRoleSupabaseClient.mockReturnValue(workloadClient())
  })

  it('queues and immediately dispatches a high-priority alert for an admin who has not muted', async () => {
    mocks.members = [{ user_id: 'admin-a', muted_until: null }, { user_id: 'admin-b', muted_until: past }]
    mocks.admins = [{ id: 'admin-a', role: 'admin' }, { id: 'admin-b', role: 'admin' }]

    const response = await send(true)

    expect(response.status).toBe(200)
    expect(mocks.upsert).toHaveBeenCalledExactlyOnceWith(
      [{ recipient_id: 'admin-a', message_id: 'message-1' }, { recipient_id: 'admin-b', message_id: 'message-1' }],
      { onConflict: 'recipient_id,message_id' },
    )
    expect(mocks.enqueueJob).toHaveBeenCalledExactlyOnceWith({
      taskType: 'admin_alert_dispatch',
      payload: { roles: ['admin'], force: true, windowMinutes: 5 },
    })
  })

  it('skips an admin who muted the conversation', async () => {
    mocks.members = [{ user_id: 'admin-muted', muted_until: future }, { user_id: 'admin-open', muted_until: null }]
    mocks.admins = [{ id: 'admin-muted', role: 'admin' }, { id: 'admin-open', role: 'admin' }]

    await send(false)

    expect(mocks.adminLookupIds).toEqual([['admin-open']])
    expect(mocks.upsert).toHaveBeenCalledExactlyOnceWith(
      [{ recipient_id: 'admin-open', message_id: 'message-1' }],
      { onConflict: 'recipient_id,message_id' },
    )
    expect(mocks.enqueueJob).not.toHaveBeenCalled()
  })

  it('sends no alert when every admin muted, even for high priority', async () => {
    mocks.members = [{ user_id: 'admin-muted', muted_until: future }]
    mocks.admins = [{ id: 'admin-muted', role: 'admin' }]

    const response = await send(true)

    expect(response.status).toBe(200)
    expect(mocks.upsert).not.toHaveBeenCalled()
    expect(mocks.enqueueJob).not.toHaveBeenCalled()
  })
})
