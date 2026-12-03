import { AuthApiError, AuthSessionMissingError } from '@supabase/supabase-js'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as sendAnnouncement } from '@/app/api/messaging/announcements/send/route'
import { POST as sendMessage } from '@/app/api/messaging/conversations/[id]/messages/route'
import { logMessagingFailure } from './log-operation-failure'

const mocks = vi.hoisted(() => ({
  createServerClient: vi.fn(),
  createScopedServerClient: vi.fn(),
  getUser: vi.fn(),
  insert: vi.fn(),
  isUserAdmin: vi.fn(),
  rpc: vi.fn(),
  logError: vi.fn(),
}))
vi.mock('@/lib/supabase/server', () => ({ createServerClient: mocks.createServerClient }))
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: mocks.createScopedServerClient }))
vi.mock('@/lib/utils/admin-check', () => ({ isUserAdmin: mocks.isUserAdmin }))
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: mocks.logError } }))
vi.mock('@/lib/jobs/queue', () => ({ enqueueMessageAlert: vi.fn() }))

function request(path: string) {
  return new NextRequest('https://dashboard.invalid' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ body: 'synthetic message' }),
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

const send = () => sendMessage(request('/api/messaging/conversations/fixture/messages'), {
  params: Promise.resolve({ id: 'fixture' }),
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
    { operation: 'announcement', run: () => sendAnnouncement(request('/api/messaging/announcements/send')) },
  ])('$operation authentication', ({ operation, run }) => {
    it('quietly returns 401 for a missing session', async () => {
      mocks.getUser.mockResolvedValue({ data: { user: null }, error: new AuthSessionMissingError() })

      const response = await run()

      expect(response.status).toBe(401)
      expect(await response.json()).toEqual({ error: 'Unauthorized' })
      expect(mocks.logError).not.toHaveBeenCalled()
      expect(mocks.insert).not.toHaveBeenCalled()
      expect(mocks.rpc).not.toHaveBeenCalled()
    })

    it('logs an unexpected auth error with only safe diagnostics', async () => {
      const error = new AuthApiError('Synthetic private auth error', 503, 'fixture-private-code')
      mocks.getUser.mockResolvedValue({ data: { user: null }, error })

      const response = await run()

      expect(response.status).toBe(401)
      expect(await response.json()).toEqual({ error: 'Unauthorized' })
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
    expect(await response.json()).toEqual({ error: 'Failed to send message' })
    expect(mocks.logError).toHaveBeenCalledExactlyOnceWith('Messaging message insert failed', {
      errorName: 'PostgrestError', errorCode: '22023',
    })
    expect(mocks.createScopedServerClient).not.toHaveBeenCalled()
  })

  it('logs only the allowlisted name and code for rejected announcement sends', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: privateError })

    const response = await sendAnnouncement(request('/api/messaging/announcements/send'))

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Failed to send announcement' })
    expect(mocks.logError).toHaveBeenCalledExactlyOnceWith('Messaging announcement send failed', {
      errorName: 'PostgrestError', errorCode: '22023',
    })
  })

  it('keeps alert failure diagnostics separate from a successful send', async () => {
    mocks.insert.mockResolvedValue({ data: { id: 'fixture-message', created_at: 'fixture-date' }, error: null })
    mocks.createScopedServerClient.mockResolvedValue({
      rpc: vi.fn().mockResolvedValue({ data: null, error: privateError }),
    })

    const response = await send()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      ok: true, id: 'fixture-message', created_at: 'fixture-date', alertDispatch: 'unavailable',
    })
    expect(mocks.logError).toHaveBeenCalledExactlyOnceWith('Messaging message alert queue failed', {
      errorName: 'PostgrestError', errorCode: '22023',
    })
  })
})
