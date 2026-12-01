import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { issueRecoveryPurpose } from '@/lib/coach-registration/recovery-purpose'
import { GET } from './route'

const auth = vi.hoisted(() => ({
  exchangeCodeForSession: vi.fn(),
  verifyOtp: vi.fn(),
  setSession: vi.fn(),
  signOut: vi.fn(),
  updateUserById: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ auth }),
  getServiceRoleSupabaseClient: () => ({ auth: { admin: { updateUserById: auth.updateUserById } } }),
}))

const origin = 'https://coach.test'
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
    vi.stubEnv('AUTH_RECOVERY_SIGNING_KEY', 'synthetic-recovery-test-key-0123456789abcdef')
    const success = authSuccess()
    auth.exchangeCodeForSession.mockResolvedValue(success)
    auth.verifyOtp.mockResolvedValue(success)
    auth.setSession.mockResolvedValue(success)
    auth.updateUserById.mockResolvedValue({ error: null })
  })

  afterEach(() => vi.unstubAllEnvs())

  it('redirects a failed code exchange to login', async () => {
    auth.exchangeCodeForSession.mockResolvedValueOnce({
      data: { session: null },
      error: new Error('Expired code fixture'),
    })

    const response = await GET(makeRequest({ code: 'expired', next: '/dashboard/admin' }))

    expect(response.headers.get('location')).toBe(`${origin}/auth/login`)
  })

  it('verifies a recovery token hash and sends the session to set-password', async () => {
    const response = await GET(makeRequest({
      token_hash: 'fixture-recovery',
      type: 'recovery',
      purpose: issueRecoveryPurpose(user.email, origin)!,
      next: '/dashboard',
    }))

    expect(auth.verifyOtp).toHaveBeenCalledExactlyOnceWith({
      token_hash: 'fixture-recovery',
      type: 'recovery',
    })
    expect(auth.updateUserById).toHaveBeenCalledExactlyOnceWith(user.id, {
      app_metadata: { must_change_password: true },
    })
    expect(response.headers.get('location')).toBe(`${origin}/auth/set-password`)
  })

  it('ends the recovered session when the trusted password requirement cannot be saved', async () => {
    auth.updateUserById.mockResolvedValueOnce({ error: new Error('Update failed') })
    const response = await GET(makeRequest({
      token_hash: 'fixture-recovery', type: 'recovery', purpose: issueRecoveryPurpose(user.email, origin)!,
    }))

    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' })
    expect(response.headers.get('location')).toBe(`${origin}/auth/login`)
  })

  it('rejects an unsigned recovery request before creating a session', async () => {
    const response = await GET(makeRequest({ token_hash: 'fixture-token', type: 'recovery' }))

    expect(auth.verifyOtp).not.toHaveBeenCalled()
    expect(auth.updateUserById).not.toHaveBeenCalled()
    expect(response.headers.get('location')).toBe(`${origin}/auth/login`)
  })

  it('ends the session if the signed purpose belongs to a different account', async () => {
    const response = await GET(makeRequest({
      token_hash: 'fixture-token', type: 'recovery', purpose: issueRecoveryPurpose('other@example.invalid', origin)!,
    }))

    expect(auth.verifyOtp).toHaveBeenCalledOnce()
    expect(auth.updateUserById).not.toHaveBeenCalled()
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' })
    expect(response.headers.get('location')).toBe(`${origin}/auth/login`)
  })

  it('opens password setup only for an Auth-marked pending registration even without next', async () => {
    auth.exchangeCodeForSession.mockResolvedValueOnce(authSuccess({
      ...user,
      app_metadata: { ...user.app_metadata, coach_registration_pending: true, must_change_password: true },
    }))

    const response = await GET(makeRequest({ code: 'fixture-registration' }))

    expect(auth.updateUserById).not.toHaveBeenCalled()
    expect(response.headers.get('location')).toBe(`${origin}/auth/set-password?new=1`)
  })

  it('does not reapply the password requirement after the registrant saves a password', async () => {
    auth.exchangeCodeForSession.mockResolvedValueOnce(authSuccess({
      ...user,
      app_metadata: { ...user.app_metadata, coach_registration_pending: true, must_change_password: false },
    }))

    const response = await GET(makeRequest({ code: 'fixture-post-setup', next: '/dashboard' }))

    expect(auth.updateUserById).not.toHaveBeenCalled()
    expect(response.headers.get('location')).toBe(`${origin}/dashboard`)
  })

  it('never applies the flag to a code exchange with a caller-supplied recovery or registration destination', async () => {
    await GET(makeRequest({ code: 'fixture-code', type: 'recovery', next: '/auth/set-password?new=1' }))

    expect(auth.verifyOtp).not.toHaveBeenCalled()
    expect(auth.updateUserById).not.toHaveBeenCalled()
  })

  it('redirects a failed token verification to login', async () => {
    auth.verifyOtp.mockResolvedValueOnce({ data: { session: null }, error: new Error('Invalid fixture') })

    const response = await GET(makeRequest({
      token_hash: 'invalid', type: 'recovery', purpose: issueRecoveryPurpose(user.email, origin)!,
    }))

    expect(response.headers.get('location')).toBe(`${origin}/auth/login`)
  })

  it('accepts a valid code and safe dashboard path', async () => {
    const response = await GET(makeRequest({ code: 'fixture-code', next: '/dashboard' }))

    expect(auth.exchangeCodeForSession).toHaveBeenCalledExactlyOnceWith('fixture-code')
    expect(auth.updateUserById).not.toHaveBeenCalled()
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

  it('redirects to login when the OTP type is invalid', async () => {
    const response = await GET(makeRequest({ token_hash: 'fixture', type: 'sms', next: '/dashboard' }))

    expect(auth.verifyOtp).not.toHaveBeenCalled()
    expect(response.headers.get('location')).toBe(`${origin}/auth/login`)
  })

  it('redirects to login when no callback credential is present', async () => {
    const response = await GET(makeRequest({ next: '/dashboard' }))

    expect(response.headers.get('location')).toBe(`${origin}/auth/login`)
  })
})
