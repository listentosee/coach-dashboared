import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from './route'

const auth = vi.hoisted(() => ({
  createServerClient: vi.fn(),
  exchangeCodeForSession: vi.fn(),
  verifyOtp: vi.fn(),
  setSession: vi.fn(),
  signOut: vi.fn(),
  updateProfile: vi.fn(),
  readProfile: vi.fn(),
  info: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: auth.createServerClient,
  getServiceRoleSupabaseClient: () => ({ from: () => ({ update: auth.updateProfile }) }),
}))

vi.mock('@/lib/logging/safe-logger', () => ({ logger: { info: auth.info } }))

const origin = 'https://coach.test'
const loginError = `${origin}/auth/login?error=auth_callback_failed`
const user = {
  id: 'fixture-user',
  email: 'fixture@example.invalid',
  email_confirmed_at: '2026-12-01T14:00:00Z',
  app_metadata: { provider: 'email' },
}

function authSuccess(authenticatedUser: typeof user & { app_metadata: Record<string, unknown> } = user) {
  return { data: { user: authenticatedUser, session: { access_token: 'fixture-token' } }, error: null }
}

function makeRequest(params: Record<string, string>) {
  return new NextRequest(`${origin}/auth/callback?${new URLSearchParams(params)}`)
}

describe('GET /auth/callback', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    const success = authSuccess()
    auth.createServerClient.mockReturnValue({
      auth, from: () => ({ select: () => ({ eq: () => ({ single: auth.readProfile }) }) }),
    })
    auth.exchangeCodeForSession.mockResolvedValue(success)
    auth.setSession.mockResolvedValue(success)
    auth.readProfile.mockResolvedValue({ data: { coach_registration_pending: false, must_change_password: false }, error: null })
  })

  it('redirects a failed code exchange to login', async () => {
    auth.exchangeCodeForSession.mockResolvedValueOnce({
      data: { session: null },
      error: new Error('Expired code fixture'),
    })

    const response = await GET(makeRequest({ code: 'expired', next: '/dashboard/admin' }))

    expect(response.headers.get('location')).toBe(loginError)
    expect(auth.info).toHaveBeenCalledExactlyOnceWith('auth_confirm', {
      type: 'pkce', outcome: 'rejected', country: null, region: null,
    })
  })

  it('forwards only the email link fields before attempting other callback credentials', async () => {
    const response = await GET(makeRequest({
      token_hash: 'fixture-recovery',
      type: 'recovery',
      next: '/dashboard?tab=team#roster',
      code: 'fixture-code',
      access_token: 'fixture-access',
      refresh_token: 'fixture-refresh',
    }))

    const location = new URL(response.headers.get('location')!)
    expect(response.status).toBe(307)
    expect(location.origin).toBe(origin)
    expect(location.pathname).toBe('/auth/confirm')
    expect(Object.fromEntries(location.searchParams)).toEqual({
      token_hash: 'fixture-recovery',
      type: 'recovery',
      next: '/dashboard?tab=team#roster',
    })
    expect(response.headers.get('cache-control')).toContain('no-store')
    expect(response.headers.get('referrer-policy')).toBe('no-referrer')
    expect(auth.createServerClient).not.toHaveBeenCalled()
    expect(auth.verifyOtp).not.toHaveBeenCalled()
    expect(auth.exchangeCodeForSession).not.toHaveBeenCalled()
    expect(auth.setSession).not.toHaveBeenCalled()
    expect(auth.updateProfile).not.toHaveBeenCalled()
    expect(auth.info).not.toHaveBeenCalled()
  })

  it.each(['//external.test', 'https://external.test', '/\\external.test', '/\t/external.test', '/.//external.test'])(
    'omits an unsafe next target %j from the email link redirect',
    async next => {
      const response = await GET(makeRequest({ token_hash: 'fixture-sign-in', type: 'magiclink', next }))

      const location = new URL(response.headers.get('location')!)
      expect(location.origin).toBe(origin)
      expect(location.pathname).toBe('/auth/confirm')
      expect(location.searchParams.has('next')).toBe(false)
      expect(auth.createServerClient).not.toHaveBeenCalled()
    },
  )

  it.each(['', 'fixture-hash'])('passes %j to confirmation even with no type', async tokenHash => {
    const response = await GET(makeRequest({ token_hash: tokenHash, code: 'fixture-code' }))

    const location = new URL(response.headers.get('location')!)
    expect(response.status).toBe(307)
    expect(location.pathname).toBe('/auth/confirm')
    expect(Object.fromEntries(location.searchParams)).toEqual({ token_hash: tokenHash })
    expect(auth.createServerClient).not.toHaveBeenCalled()
  })

  it('opens password setup only for a profile-marked pending registration even without next', async () => {
    auth.readProfile.mockResolvedValueOnce({
      data: { coach_registration_pending: true, must_change_password: true }, error: null,
    })

    const response = await GET(makeRequest({ code: 'fixture-registration' }))

    expect(auth.updateProfile).not.toHaveBeenCalled()
    expect(response.headers.get('location')).toBe(`${origin}/auth/set-password?new=1`)
  })

  it('does not reapply the password requirement after the registrant saves a password', async () => {
    auth.readProfile.mockResolvedValueOnce({
      data: { coach_registration_pending: true, must_change_password: false }, error: null,
    })

    const response = await GET(makeRequest({ code: 'fixture-post-setup', next: '/dashboard' }))

    expect(auth.updateProfile).not.toHaveBeenCalled()
    expect(response.headers.get('location')).toBe(`${origin}/dashboard`)
  })

  it('never applies the flag to a code exchange with a caller-supplied recovery or registration destination', async () => {
    await GET(makeRequest({ code: 'fixture-code', type: 'recovery', next: '/auth/set-password?new=1' }))

    expect(auth.verifyOtp).not.toHaveBeenCalled()
    expect(auth.updateProfile).not.toHaveBeenCalled()
  })

  it('accepts a valid code and safe dashboard path', async () => {
    const response = await GET(makeRequest({ code: 'fixture-code', next: '/dashboard' }))

    expect(auth.exchangeCodeForSession).toHaveBeenCalledExactlyOnceWith('fixture-code')
    expect(auth.updateProfile).not.toHaveBeenCalled()
    expect(response.headers.get('location')).toBe(`${origin}/dashboard`)
  })

  it.each(['//external.test', 'https://external.test', '/\\external.test', '/\t/external.test'])(
    'stays on the app origin for redirect target %j',
    async next => {
      const response = await GET(makeRequest({ code: 'fixture-code', next }))

      expect(response.headers.get('location')).toBe(`${origin}/dashboard`)
    },
  )

  it('honors a valid internal next path when restoring a token session', async () => {
    const response = await GET(makeRequest({
      access_token: 'fixture-access',
      refresh_token: 'fixture-refresh',
      next: '/auth/set-password',
    }))

    expect(auth.setSession).toHaveBeenCalledExactlyOnceWith({
      access_token: 'fixture-access',
      refresh_token: 'fixture-refresh',
    })
    expect(response.headers.get('location')).toBe(`${origin}/auth/set-password`)
  })

  it('redirects a failed token session restore to login', async () => {
    auth.setSession.mockResolvedValueOnce({ data: { session: null }, error: new Error('Invalid fixture') })

    const response = await GET(makeRequest({ access_token: 'fixture-access', refresh_token: 'fixture-refresh' }))

    expect(response.headers.get('location')).toBe(loginError)
    expect(auth.info).toHaveBeenCalledExactlyOnceWith('auth_confirm', {
      type: 'session', outcome: 'rejected', country: null, region: null,
    })
  })

  it('redirects to login when no callback credential is present', async () => {
    const response = await GET(makeRequest({ next: '/dashboard' }))

    expect(response.headers.get('location')).toBe(loginError)
  })
})
