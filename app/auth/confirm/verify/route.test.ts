import type { CookieMethodsServer } from '@supabase/ssr'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from './route'
import { CredentialUnavailableError } from '@/lib/secrets/errors'

const mocks = vi.hoisted(() => ({
  createServerClient: vi.fn(),
  verifyOtp: vi.fn(),
  verifyTurnstile: vi.fn(),
  requestHostnames: vi.fn(),
  signOut: vi.fn(),
  updateProfile: vi.fn(),
  updatedProfile: vi.fn(),
  readProfile: vi.fn(),
  info: vi.fn(),
}))

vi.mock('@supabase/ssr', () => ({ createServerClient: mocks.createServerClient }))
vi.mock('@/lib/supabase/server', () => ({
  getServiceRoleSupabaseClient: () => ({ from: () => ({ update: mocks.updateProfile }) }),
}))
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { info: mocks.info } }))
vi.mock('@/lib/auth/turnstile', () => ({
  verifyTurnstile: mocks.verifyTurnstile,
  requestHostnames: mocks.requestHostnames,
}))

const origin = 'https://coach.test'
const loginError = `${origin}/auth/login?error=auth_callback_failed`
const user = {
  id: 'fixture-user',
  email_confirmed_at: '2026-12-02T14:00:00Z',
  app_metadata: {},
}
const sessionCookies = [
  { name: 'sb-demo-auth-token.0', value: 'fixture-session-1', options: { path: '/', sameSite: 'lax' as const, secure: true } },
  { name: 'sb-demo-auth-token.1', value: 'fixture-session-2', options: { path: '/', httpOnly: true, maxAge: 3600 } },
]
const authResponseHeaders = {
  'Cache-Control': 'private, no-cache, no-store, must-revalidate, max-age=0',
  'Expires': '0',
  'Pragma': 'no-cache',
}

function makeRequest(params: Record<string, string>, headers?: HeadersInit) {
  return new NextRequest(`${origin}/auth/confirm/verify`, {
    method: 'POST', headers, body: new URLSearchParams({ captchaToken: 'fixture-challenge', ...params }),
  })
}

describe('POST /auth/confirm/verify', () => {
  let adapter: CookieMethodsServer

  beforeEach(() => {
    vi.resetAllMocks()
    mocks.requestHostnames.mockReturnValue(['coach.test'])
    mocks.verifyTurnstile.mockResolvedValue(true)
    vi.stubEnv('NEXT_PUBLIC_DB_SUPABASE_URL', 'https://db.example.invalid')
    vi.stubEnv('NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY', 'fixture-publishable-key')
    vi.stubEnv('NEXT_PUBLIC_DB_SUPABASE_ANON_KEY', 'fixture-anon-key')
    mocks.createServerClient.mockImplementation((_url, _key, options: { cookies: CookieMethodsServer }) => {
      adapter = options.cookies
      return {
        auth: { verifyOtp: mocks.verifyOtp, signOut: mocks.signOut },
        from: () => ({ select: () => ({ eq: () => ({ single: mocks.readProfile }) }) }),
      }
    })
    mocks.verifyOtp.mockImplementation(async () => {
      await adapter.setAll!(sessionCookies, authResponseHeaders)
      return { data: { user, session: { user } }, error: null }
    })
    mocks.updateProfile.mockReturnValue({ eq: () => ({ select: () => ({ single: mocks.updatedProfile }) }) })
    mocks.updatedProfile.mockResolvedValue({ error: null })
    mocks.readProfile.mockResolvedValue({ data: { coach_registration_pending: false, must_change_password: false }, error: null })
    mocks.signOut.mockResolvedValue({ error: null })
  })

  afterEach(() => vi.unstubAllEnvs())

  it('leaves the email token untouched when the challenge credential is unavailable', async () => {
    mocks.verifyTurnstile.mockRejectedValueOnce(new CredentialUnavailableError())
    const response = await POST(makeRequest({ token_hash: 'fixture-secret', type: 'recovery' }))

    expect(response.status).toBe(503)
    expect(response.headers.get('cache-control')).toContain('no-store')
    expect(response.headers.get('referrer-policy')).toBe('no-referrer')
    expect(response.headers.has('set-cookie')).toBe(false)
    expect(mocks.createServerClient).not.toHaveBeenCalled()
    expect(mocks.verifyOtp).not.toHaveBeenCalled()
  })

  it('sets the recovery flag first and carries all session cookies from the verified request', async () => {
    const request = makeRequest(
      { token_hash: 'fixture-secret', type: 'recovery', next: '/dashboard', unrelated: 'discarded' },
      { cookie: 'sb-code-verifier=fixture-verifier', 'x-vercel-ip-country': 'US', 'x-vercel-ip-country-region': 'CA' },
    )
    const response = await POST(request)

    expect(mocks.createServerClient).toHaveBeenCalledExactlyOnceWith(
      'https://db.example.invalid', 'fixture-publishable-key', expect.anything(),
    )
    expect(mocks.verifyTurnstile).toHaveBeenCalledExactlyOnceWith('fixture-challenge', {
      hostnames: ['coach.test'], action: 'confirm-email',
    })
    expect(mocks.verifyOtp).toHaveBeenCalledExactlyOnceWith({ token_hash: 'fixture-secret', type: 'recovery' })
    expect(mocks.verifyTurnstile.mock.invocationCallOrder[0]).toBeLessThan(mocks.verifyOtp.mock.invocationCallOrder[0])
    expect(mocks.updateProfile).toHaveBeenCalledExactlyOnceWith({ must_change_password: true })
    expect(await adapter.getAll()).toEqual(expect.arrayContaining([
      { name: 'sb-code-verifier', value: 'fixture-verifier' },
      ...sessionCookies.map(({ name, value }) => ({ name, value })),
    ]))
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe(`${origin}/auth/set-password`)
    expect(response.cookies.get('sb-demo-auth-token.0')).toMatchObject({
      value: 'fixture-session-1', path: '/', sameSite: 'lax', secure: true,
    })
    expect(response.cookies.get('sb-demo-auth-token.1')).toMatchObject({
      value: 'fixture-session-2', path: '/', httpOnly: true, maxAge: 3600,
    })
    expect(response.headers.get('cache-control')).toContain('no-store')
    expect(response.headers.get('expires')).toBe('0')
    expect(response.headers.get('referrer-policy')).toBe('no-referrer')
    expect(mocks.info).toHaveBeenCalledExactlyOnceWith('auth_confirm', {
      type: 'recovery', outcome: 'verified', country: 'US', region: 'CA',
    })
  })

  it.each(['', 'fixture-wrong-action'])('retains the email link when the challenge is absent or rejected', async captchaToken => {
    mocks.verifyTurnstile.mockResolvedValueOnce(false)
    const response = await POST(makeRequest({
      token_hash: 'fixture-secret', type: 'recovery', next: '/dashboard?tab=coach', captchaToken,
    }, { 'x-vercel-ip-country': 'US', 'x-vercel-ip-country-region': 'CA' }))

    expect(response.status).toBe(303)
    const destination = new URL(response.headers.get('location')!)
    expect(destination.origin + destination.pathname).toBe(`${origin}/auth/confirm`)
    expect(Object.fromEntries(destination.searchParams)).toEqual({
      token_hash: 'fixture-secret', type: 'recovery', next: '/dashboard?tab=coach', retry: '1',
    })
    expect(response.headers.get('cache-control')).toContain('no-store')
    expect(response.headers.get('referrer-policy')).toBe('no-referrer')
    expect(response.cookies.getAll()).toEqual([])
    expect(mocks.createServerClient).not.toHaveBeenCalled()
    expect(mocks.verifyOtp).not.toHaveBeenCalled()
    expect(mocks.info).toHaveBeenCalledExactlyOnceWith('auth_confirm', {
      type: 'recovery', outcome: 'challenge_failed', country: 'US', region: 'CA',
    })
  })

  it('redirects a non-form submission without reaching either verifier', async () => {
    const response = await POST(new NextRequest(`${origin}/auth/confirm/verify`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    }))

    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe(loginError)
    expect(mocks.verifyTurnstile).not.toHaveBeenCalled()
    expect(mocks.verifyOtp).not.toHaveBeenCalled()
    expect(mocks.info).toHaveBeenCalledExactlyOnceWith('auth_confirm', {
      type: 'unknown', outcome: 'malformed', country: null, region: null,
    })
  })

  it('signs out locally and returns only cookie deletions after a flag failure', async () => {
    mocks.updatedProfile.mockResolvedValueOnce({ error: new Error('sensitive provider detail') })
    mocks.signOut.mockImplementationOnce(async () => {
      await adapter.setAll!([{
        name: sessionCookies[0].name, value: '', options: { path: '/', maxAge: 0 },
      }], authResponseHeaders)
      return { error: null }
    })
    const response = await POST(makeRequest({ token_hash: 'fixture-secret', type: 'recovery' }))

    expect(mocks.signOut).toHaveBeenCalledExactlyOnceWith({ scope: 'local' })
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe(loginError)
    expect(response.cookies.getAll()).toEqual([
      expect.objectContaining({ name: sessionCookies[0].name, value: '', maxAge: 0 }),
    ])
    expect(mocks.info).toHaveBeenCalledExactlyOnceWith('auth_confirm', {
      type: 'recovery', outcome: 'flag_failed', country: null, region: null,
    })
  })

  it('withholds verified cookies even when local sign-out throws', async () => {
    mocks.updatedProfile.mockRejectedValueOnce(new Error('fixture flag failure'))
    mocks.signOut.mockRejectedValueOnce(new Error('fixture sign-out failure'))
    const response = await POST(makeRequest({ token_hash: 'fixture-secret', type: 'recovery' }))

    expect(mocks.signOut).toHaveBeenCalledExactlyOnceWith({ scope: 'local' })
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe(loginError)
    expect(response.cookies.getAll()).toEqual([])
    expect(mocks.info).toHaveBeenCalledExactlyOnceWith('auth_confirm', {
      type: 'recovery', outcome: 'flag_failed', country: null, region: null,
    })
  })

  it('opens password setup for a verified pending registration', async () => {
    mocks.readProfile.mockResolvedValueOnce({
      data: { coach_registration_pending: true, must_change_password: true }, error: null,
    })
    const response = await POST(makeRequest({ token_hash: 'fixture-secret', type: 'email', next: '/dashboard' }))

    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe(`${origin}/auth/set-password?new=1`)
    expect(response.cookies.getAll()).toHaveLength(2)
    expect(mocks.updateProfile).not.toHaveBeenCalled()
  })

  it.each(['//other.test', 'https://other.test', '/\\other.test', '/\t/other.test'])(
    'falls back to dashboard for hostile next %j',
    async next => {
      const sessionUser = { ...user, app_metadata: {} }
      mocks.verifyOtp.mockResolvedValueOnce({ data: { user: null, session: { user: sessionUser } }, error: null })
      const response = await POST(makeRequest({ token_hash: 'fixture-secret', type: 'magiclink', next }))

      expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe(`${origin}/dashboard`)
      expect(mocks.updateProfile).not.toHaveBeenCalled()
    },
  )

  it('retains an internal destination query and fragment and removes auth parameters', async () => {
    mocks.verifyOtp.mockResolvedValueOnce({
      data: { user: { ...user, app_metadata: { must_change_password: false } }, session: { user } }, error: null,
    })
    const response = await POST(makeRequest({
      token_hash: 'fixture-secret', type: 'email', next: '/dashboard?filter=open&token_hash=discard&type=email&next=skip#results',
    }))

    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe(`${origin}/dashboard?filter=open#results`)
  })

  it('redirects a rejected token without exposing auth details or untrusted header values', async () => {
    mocks.verifyOtp.mockResolvedValueOnce({ data: { user: null, session: null }, error: new Error('fixture provider detail') })
    const response = await POST(makeRequest(
      { token_hash: 'fixture-secret', type: 'email' },
      { 'x-vercel-ip-country': '192.0.2.1', 'x-vercel-ip-country-region': 'fixture@example.invalid', 'user-agent': 'sensitive' },
    ))

    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe(loginError)
    expect(response.cookies.getAll()).toEqual([])
    expect(mocks.info).toHaveBeenCalledExactlyOnceWith('auth_confirm', {
      type: 'email', outcome: 'rejected', country: null, region: null,
    })
  })

  it('uses the login error when verification throws', async () => {
    mocks.verifyOtp.mockRejectedValueOnce(new Error('fixture provider detail'))
    const response = await POST(makeRequest({ token_hash: 'fixture-secret', type: 'email' }))

    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe(loginError)
    expect(mocks.info).toHaveBeenCalledExactlyOnceWith('auth_confirm', {
      type: 'email', outcome: 'rejected', country: null, region: null,
    })
  })

  it.each([
    { type: 'email', token_hash: '' },
    { type: '', token_hash: 'fixture-secret' },
    { type: 'sms', token_hash: 'fixture-secret' },
  ])('redirects a malformed link with type $type without submitting it', async params => {
    const response = await POST(makeRequest(params))

    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe(loginError)
    expect(mocks.createServerClient).not.toHaveBeenCalled()
    expect(mocks.verifyTurnstile).not.toHaveBeenCalled()
    expect(mocks.verifyOtp).not.toHaveBeenCalled()
    expect(mocks.info).toHaveBeenCalledExactlyOnceWith('auth_confirm', {
      type: params.type === 'email' ? 'email' : 'unknown',
      outcome: 'malformed', country: null, region: null,
    })
  })
})
