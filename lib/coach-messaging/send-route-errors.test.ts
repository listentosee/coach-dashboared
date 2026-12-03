import { AuthApiError, AuthSessionMissingError } from '@supabase/supabase-js'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as sendAnnouncement } from '@/app/api/messaging/announcements/send/route'
import { POST as sendMessage } from '@/app/api/messaging/conversations/[id]/messages/route'
import { logMessagingFailure } from './log-operation-failure'

const mocks = vi.hoisted(() => ({
  createServerClient: vi.fn(),
  getServiceRoleSupabaseClient: vi.fn(),
  getUser: vi.fn(),
  insert: vi.fn(),
  isUserAdmin: vi.fn(),
  rpc: vi.fn(),
  logError: vi.fn(),
}))
vi.mock('@/lib/supabase/server', () => mocks)
vi.mock('@/lib/utils/admin-check', () => ({ isUserAdmin: mocks.isUserAdmin }))
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: mocks.logError } }))
vi.mock('@/lib/jobs/queue', () => ({ enqueueJob: vi.fn() }))

const conversationId = 'a1a2a3a4-a5a6-4a7a-8a9a-a1a2a3a4a5a6'

function request(path: string, input: { body: string; title?: string } = { body: 'synthetic message' }) {
  return new NextRequest('https://dashboard.invalid' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  })
}

const privateError = {
  name: 'PostgrestError',
  code: '22023',
  message: 'fixture private error',
  details: 'fixture private details',
  hint: 'fixture private hint',
  status: 422,
}

const send = () => sendMessage(request(`/api/messaging/conversations/${conversationId}/messages`), {
  params: Promise.resolve({ id: conversationId }),
})

describe('messaging send failure diagnostics', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-sender' } }, error: null })
    mocks.isUserAdmin.mockResolvedValue(true)
    mocks.createServerClient.mockReturnValue({
      auth: { getUser: mocks.getUser },
      from: () => ({
        insert: () => ({ select: () => ({ single: mocks.insert }) }),
      }),
      rpc: mocks.rpc,
    })
  })

  describe.each([
    { operation: 'message', run: send },
    { operation: 'announcement', run: () => sendAnnouncement(request('/api/messaging/announcements/send', { title: 'Fixture title', body: 'Fixture body' }), {}) },
  ])('$operation authentication', ({ operation, run }) => {
    it('quietly returns 401 for a missing session', async () => {
      mocks.getUser.mockResolvedValue({ data: { user: null }, error: new AuthSessionMissingError() })

      const response = await run()

      expect(response.status).toBe(401)
      expect(await response.json()).toEqual({ data: null, error: { code: 'NOT_AUTHENTICATED', message: "Authentication required" } })
      expect(mocks.logError).not.toHaveBeenCalled()
      expect(mocks.insert).not.toHaveBeenCalled()
      expect(mocks.rpc).not.toHaveBeenCalled()
    })

    it('logs an unexpected auth error with only safe diagnostics', async () => {
      const error = new AuthApiError('Synthetic private auth error', 503, 'fixture-private-code')
      mocks.getUser.mockResolvedValue({ data: { user: null }, error })

      const response = await run()

      expect(response.status).toBe(401)
      expect(await response.json()).toEqual({ data: null, error: { code: 'NOT_AUTHENTICATED', message: "Authentication required" } })
      expect(mocks.logError).toHaveBeenCalledExactlyOnceWith(`Messaging ${operation} authentication failed`, {
        errorName: 'AuthApiError',
      })
      expect(mocks.insert).not.toHaveBeenCalled()
      expect(mocks.rpc).not.toHaveBeenCalled()
    })
  })

  it('allowlists the missing-session error name for other messaging failures', () => {
    logMessagingFailure('message unexpected', new AuthSessionMissingError())

    expect(mocks.logError).toHaveBeenCalledExactlyOnceWith('Messaging message unexpected failed', {
      errorName: 'AuthSessionMissingError',
    })
  })

  it('logs only the allowlisted name and code for rejected message inserts', async () => {
    mocks.insert.mockResolvedValue({ data: null, error: privateError })

    const response = await send()

    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Failed to send message" } })
    expect(mocks.logError).toHaveBeenCalledExactlyOnceWith('Messaging message insert failed', {
      errorName: 'PostgrestError', errorCode: '22023',
    })
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })

  it('logs only the allowlisted name and code for rejected announcement sends', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: privateError })

    const response = await sendAnnouncement(request('/api/messaging/announcements/send', { title: 'Fixture title', body: 'Fixture body' }), {})

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Failed to send announcement" } })
    expect(mocks.logError).toHaveBeenCalledExactlyOnceWith('Messaging announcement send failed', {
      errorName: 'PostgrestError', errorCode: '22023',
    })
  })

  it('keeps alert failure diagnostics separate from a successful send', async () => {
    mocks.insert.mockResolvedValue({ data: { id: 'fixture-message', created_at: 'fixture-date' }, error: null })
    mocks.getServiceRoleSupabaseClient.mockImplementation(() => { throw privateError })

    const response = await send()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: { ok: true, id: 'fixture-message', created_at: 'fixture-date' }, error: null })
    expect(mocks.logError).toHaveBeenCalledExactlyOnceWith('Messaging message alert queue failed', {
      errorName: 'PostgrestError', errorCode: '22023',
    })
  })
})
