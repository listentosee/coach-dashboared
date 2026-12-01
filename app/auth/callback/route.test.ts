import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from './route'

const auth = vi.hoisted(() => ({
  exchangeCodeForSession: vi.fn(),
  verifyOtp: vi.fn(),
  setSession: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ auth }),
}))

const origin = 'https://coach.test'

function makeRequest(params: Record<string, string>) {
  return new NextRequest(`${origin}/auth/callback?${new URLSearchParams(params)}`)
}

describe('GET /auth/callback', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    const success = { data: { session: { access_token: 'fixture-token' } }, error: null }
    auth.exchangeCodeForSession.mockResolvedValue(success)
    auth.verifyOtp.mockResolvedValue(success)
    auth.setSession.mockResolvedValue(success)
  })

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
      next: '/dashboard',
    }))

    expect(auth.verifyOtp).toHaveBeenCalledExactlyOnceWith({
      token_hash: 'fixture-recovery',
      type: 'recovery',
    })
    expect(response.headers.get('location')).toBe(`${origin}/auth/set-password`)
  })

  it('redirects a failed token verification to login', async () => {
    auth.verifyOtp.mockResolvedValueOnce({ data: { session: null }, error: new Error('Invalid fixture') })

    const response = await GET(makeRequest({ token_hash: 'invalid', type: 'recovery' }))

    expect(response.headers.get('location')).toBe(`${origin}/auth/login`)
  })

  it('accepts a valid code and safe dashboard path', async () => {
    const response = await GET(makeRequest({ code: 'fixture-code', next: '/dashboard' }))

    expect(auth.exchangeCodeForSession).toHaveBeenCalledExactlyOnceWith('fixture-code')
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
