import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from './route'

const mocks = vi.hoisted(() => ({
  createServerClient: vi.fn(),
  getServiceRoleSupabaseClient: vi.fn(),
  getUser: vi.fn(),
  refreshSession: vi.fn(),
  signInWithPassword: vi.fn(),
  getUserById: vi.fn(),
  updateUserById: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: mocks.createServerClient,
  getServiceRoleSupabaseClient: mocks.getServiceRoleSupabaseClient,
}))

const user = { id: 'fixture-user', email: 'fixture@example.invalid' }
const metadata = { role: 'coach', must_change_password: true, providers: ['email'] }
const password = 'fixture-password'
const session = { access_token: 'fixture-session' }
const captchaToken = 'set-password-fixture-token'

function request(body: Record<string, unknown>) {
  return new NextRequest('https://coach.test/api/auth/set-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('POST /api/auth/set-password', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.createServerClient.mockReturnValue({
      auth: {
        getUser: mocks.getUser,
        refreshSession: mocks.refreshSession,
        signInWithPassword: mocks.signInWithPassword,
      },
    })
    mocks.getServiceRoleSupabaseClient.mockReturnValue({
      auth: { admin: { getUserById: mocks.getUserById, updateUserById: mocks.updateUserById } },
    })
    mocks.getUser.mockResolvedValue({ data: { user }, error: null })
    mocks.getUserById.mockResolvedValue({ data: { user: { ...user, app_metadata: metadata } }, error: null })
    mocks.updateUserById.mockResolvedValue({ error: null })
    mocks.refreshSession.mockResolvedValue({ data: { session }, error: null })
    mocks.signInWithPassword.mockResolvedValue({ data: { session }, error: null })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('requires a verified user before obtaining a service-role client', async () => {
    mocks.getUser.mockResolvedValueOnce({ data: { user: null }, error: null })

    const result = await POST(request({ password }))

    expect(result.status).toBe(401)
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })

  it.each([undefined, 'short', 123456])('returns 400 for an invalid password (%j)', async invalid => {
    const result = await POST(request({ password: invalid }))

    expect(result.status).toBe(400)
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })

  it('rejects a password POST that is not sent as JSON', async () => {
    const result = await POST(new NextRequest('https://coach.test/api/auth/set-password', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ password }),
    }))

    expect(result.status).toBe(400)
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })

  it('keeps the service-role password write scoped to accounts with setup pending', async () => {
    mocks.getUserById.mockResolvedValueOnce({
      data: { user: { ...user, app_metadata: { ...metadata, must_change_password: false } } },
      error: null,
    })

    const result = await POST(request({ password }))

    expect(result.status).toBe(403)
    expect(mocks.updateUserById).not.toHaveBeenCalled()
  })

  it('writes the password and clears the flag atomically for the verified caller', async () => {
    const result = await POST(request({ id: 'untrusted-target', password, captchaToken }))

    expect(mocks.getUserById).toHaveBeenCalledExactlyOnceWith(user.id)
    expect(mocks.updateUserById).toHaveBeenCalledExactlyOnceWith(user.id, {
      password,
      app_metadata: { ...metadata, must_change_password: false },
    })
    expect(mocks.updateUserById).toHaveBeenCalledBefore(mocks.refreshSession)
    expect(mocks.signInWithPassword).not.toHaveBeenCalled()
    expect(result.status).toBe(200)
    expect(await result.json()).toEqual({ success: true })
  })

  it('returns a generic 400 for a write failure without logging the password or refreshing', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warnLog = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const infoLog = vi.spyOn(console, 'info').mockImplementation(() => {})
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    mocks.updateUserById.mockResolvedValueOnce({ error: new Error(password) })

    const result = await POST(request({ password }))

    expect(result.status).toBe(400)
    expect(await result.json()).toEqual({ error: 'Could not update your password' })
    for (const logger of [errorLog, warnLog, infoLog, log]) expect(logger).not.toHaveBeenCalled()
    expect(mocks.refreshSession).not.toHaveBeenCalled()
    expect(mocks.signInWithPassword).not.toHaveBeenCalled()
  })

  it('restores a session through ordinary sign-in when the update revoked the old session', async () => {
    mocks.refreshSession.mockResolvedValueOnce({
      data: { session: null },
      error: new Error('Session revoked fixture'),
    })

    const result = await POST(request({ password, captchaToken }))

    expect(mocks.signInWithPassword).toHaveBeenCalledExactlyOnceWith({
      email: user.email, password, options: { captchaToken },
    })
    expect(result.status).toBe(200)
    expect(await result.json()).toEqual({ success: true })
  })

  it.each([undefined, '', ' ', 123])('skips fallback sign-in without a usable token (%j)', async token => {
    mocks.refreshSession.mockResolvedValueOnce({ data: { session: null }, error: null })

    const result = await POST(request({ password, captchaToken: token }))

    expect(mocks.updateUserById).toHaveBeenCalledOnce()
    expect(mocks.signInWithPassword).not.toHaveBeenCalled()
    expect(result.status).toBe(200)
    expect(await result.json()).toEqual({ success: true, requiresSignIn: true })
  })

  it('reports that the saved password requires sign-in when neither session restore works', async () => {
    mocks.refreshSession.mockRejectedValueOnce(new Error('Refresh failed fixture'))
    mocks.signInWithPassword.mockResolvedValueOnce({ data: { session: null }, error: new Error('Sign-in failed fixture') })

    const result = await POST(request({ password, captchaToken }))

    expect(mocks.updateUserById).toHaveBeenCalledOnce()
    expect(result.status).toBe(200)
    expect(await result.json()).toEqual({ success: true, requiresSignIn: true })
  })
})
