import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DELETE as restore } from '@/app/api/messaging/conversations/[id]/archive/route'
import { POST as reply } from '@/app/api/messaging/conversations/[id]/messages/route'
import { POST as pin, DELETE as unpin } from '@/app/api/messaging/conversations/[id]/pin/route'
import { POST as flag, DELETE as unflag } from '@/app/api/messaging/messages/[id]/flag/route'
import { POST as readReceipts } from '@/app/api/messaging/read-receipts/route'

const mocks = vi.hoisted(() => ({
  createServerClient: vi.fn(),
  getServiceRoleSupabaseClient: vi.fn(),
  rpc: vi.fn(),
  upsert: vi.fn(),
  insert: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => mocks)
vi.mock('@/lib/jobs/queue', () => ({ enqueueJob: vi.fn() }))

const conversationId = '11111111-1111-4111-8111-111111111111'
const messageId = '22222222-2222-4222-8222-222222222222'
const replyId = '33333333-3333-4333-8333-333333333333'
const userId = '44444444-4444-4444-8444-444444444444'
const context = (id = conversationId) => ({ params: Promise.resolve({ id }) })

function request(path: string, method: string, payload?: object) {
  return new NextRequest('https://dashboard.invalid/api/messaging' + path, {
    method,
    body: payload === undefined ? undefined : JSON.stringify(payload),
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.rpc.mockResolvedValue({ error: null })
  mocks.upsert.mockReturnValue({
    select: vi.fn().mockResolvedValue({ data: [{ message_id: messageId }], error: null }),
  })
  mocks.insert.mockReturnValue({
    select: () => ({ single: () => ({ data: { id: replyId, created_at: 'fixture-date' }, error: null }) }),
  })
  mocks.createServerClient.mockReturnValue({
    auth: { getUser: () => ({ data: { user: { id: userId } }, error: null }) },
    from: () => ({ upsert: mocks.upsert, insert: mocks.insert }),
    rpc: mocks.rpc,
  })
  mocks.getServiceRoleSupabaseClient.mockReturnValue({
    from: () => ({ select: () => ({ eq: () => ({ neq: () => ({ data: [] }) }) }) }),
  })
})

describe('messaging accepts deployed message UUIDs', () => {
  it('stores a UUID read receipt for the verified user', async () => {
    const response = await readReceipts(request('/read-receipts', 'POST', { messageIds: [messageId] }), {})
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: { success: true, marked_count: 1 }, error: null })
    expect(mocks.upsert).toHaveBeenCalledWith(
      [{ message_id: messageId, user_id: userId }],
      { onConflict: 'message_id,user_id', ignoreDuplicates: true },
    )
  })

  it('preserves a UUID reply parent', async () => {
    const response = await reply(request(`/conversations/${conversationId}/messages`, 'POST', {
      parentMessageId: messageId, body: 'Synthetic reply',
    }), context())

    expect(response.status).toBe(200)
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({
      parent_message_id: messageId, sender_id: userId,
    }))
  })

  it('restores a single message by UUID', async () => {
    const response = await restore(request(`/conversations/${conversationId}/archive?messageId=${messageId}`, 'DELETE'), context())
    expect(response.status).toBe(200)
    expect(mocks.rpc).toHaveBeenCalledWith('unarchive_message_user', { p_message_id: messageId })
  })

  it.each([
    { method: 'POST', run: pin, procedure: 'pin_message' },
    { method: 'DELETE', run: unpin, procedure: 'unpin_message' },
  ])('accepts the UUID when pinning or unpinning a message ($method)', async ({ method, run, procedure }) => {
    const response = await run(request(`/conversations/${conversationId}/pin`, method, { messageId }), context())
    expect(response.status).toBe(200)
    expect(mocks.rpc).toHaveBeenCalledWith(procedure, { p_conversation_id: conversationId, p_message_id: messageId })
  })

  it.each([
    { method: 'POST', run: flag, flagged: true },
    { method: 'DELETE', run: unflag, flagged: false },
  ])('accepts the UUID when flagging or unflagging a message ($method)', async ({ method, run, flagged }) => {
    const response = await run(request(`/messages/${messageId}/flag`, method), context(messageId))
    expect(response.status).toBe(200)
    expect(mocks.rpc).toHaveBeenCalledWith('toggle_message_flag', { p_message_id: messageId, p_flagged: flagged })
  })

  it.each([
    { name: 'read receipts', run: (id: string) => readReceipts(request('/read-receipts', 'POST', { messageIds: [id] }), {}) },
    { name: 'reply', run: (id: string) => reply(request(`/conversations/${conversationId}/messages`, 'POST', {
      parentMessageId: id, body: 'Synthetic reply',
    }), context()) },
    { name: 'restore', run: (id: string) => restore(request(`/conversations/${conversationId}/archive?messageId=${id}`, 'DELETE'), context()) },
    { name: 'pin', run: (id: string) => pin(request(`/conversations/${conversationId}/pin`, 'POST', { messageId: id }), context()) },
    { name: 'unpin', run: (id: string) => unpin(request(`/conversations/${conversationId}/pin`, 'DELETE', { messageId: id }), context()) },
    { name: 'flag', run: (id: string) => flag(request(`/messages/${id}/flag`, 'POST'), context(id)) },
    { name: 'unflag', run: (id: string) => unflag(request(`/messages/${id}/flag`, 'DELETE'), context(id)) },
  ])('rejects a decimal message ID before the database call ($name)', async ({ run }) => {
    const response = await run('42')
    expect(response.status).toBe(422)
    expect(await response.json()).toMatchObject({ data: null, error: { code: 'VALIDATION_ERROR' } })
    expect(mocks.upsert).not.toHaveBeenCalled()
    expect(mocks.insert).not.toHaveBeenCalled()
    expect(mocks.rpc).not.toHaveBeenCalled()
  })
})
