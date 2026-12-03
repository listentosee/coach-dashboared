import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CredentialUnavailableError } from '@/lib/secrets'
import { POST } from './route'

const mocks = vi.hoisted(() => ({
  scoped: vi.fn(), rpc: vi.fn(), legacy: vi.fn(), getZohoAccessToken: vi.fn(),
  verifyTurnstile: vi.fn(), requestHostnames: vi.fn(), fetch: vi.fn(), logError: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/secrets', () => ({
  CredentialUnavailableError: class CredentialUnavailableError extends Error {},
}))
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: mocks.logError } }))
vi.mock('@/lib/supabase/server', () => ({ getServiceRoleSupabaseClient: mocks.legacy }))
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: mocks.scoped }))
vi.mock('@/app/api/zoho/_lib/token', () => ({ getZohoAccessToken: mocks.getZohoAccessToken }))
vi.mock('@/lib/auth/turnstile', () => ({ verifyTurnstile: mocks.verifyTurnstile, requestHostnames: mocks.requestHostnames }))

const token = 'a'.repeat(64)
const handle = 'b'.repeat(64)
const requestId = 'fixture-request'
const email = 'participant@example.invalid'
const templateId = 'fixture-template'
const reservation = { outcome: 'reserved', handle, name: 'Fixture Student', grade: '12', school: 'Fixture School', email }

async function send(captchaToken: string | null = 'fixture-captcha', profileToken = token) {
  const response = await POST(new NextRequest('https://dashboard.example.invalid/api/competitors/profile/fixture/send-participation', {
    method: 'POST', body: JSON.stringify({ captchaToken, email_personal: email, competitor_id: 'ignored-fixture' }),
  }), { params: Promise.resolve({ token: profileToken }) })
  expect(response.headers.get('cache-control')).toBe('no-store')
  return { status: response.status, body: await response.json() }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('fetch', mocks.fetch)
  vi.stubEnv('ZOHO_SIGN_BASE_URL', 'https://zoho.example.invalid')
  vi.stubEnv('ZOHO_SIGN_TEMPLATE_ID_ADULT', templateId)
  mocks.requestHostnames.mockReturnValue(['dashboard.example.invalid'])
  mocks.verifyTurnstile.mockResolvedValue(true)
  mocks.getZohoAccessToken.mockResolvedValue('fixture-provider-token')
  mocks.legacy.mockImplementation(() => { throw new Error('Legacy service client used') })
  mocks.scoped.mockResolvedValue({ rpc: mocks.rpc })
  mocks.rpc.mockImplementation(async (routine: string) => ({
    data: routine === 'reserve_competitor_participation' ? reservation : true,
    error: null,
  }))
  mocks.fetch.mockImplementation(async (_url: string, request: RequestInit) =>
    request.method === 'POST'
      ? Response.json({ status: 'success', requests: { request_id: requestId } })
      : Response.json({ templates: { actions: [{ action_id: 'fixture-action' }] } }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('POST send-participation', () => {
  it.each([null, 'wrong-action'])('requires Turnstile before any database or provider work (%s)', async (captchaProof) => {
    mocks.verifyTurnstile.mockResolvedValue(false)
    expect(await send(captchaProof)).toEqual({ status: 403, body: { error: 'Verification failed. Please try again.' } })
    expect(mocks.scoped).not.toHaveBeenCalled()
    expect(mocks.getZohoAccessToken).not.toHaveBeenCalled()
    expect(mocks.fetch).not.toHaveBeenCalled()
    if (captchaProof) expect(mocks.verifyTurnstile).toHaveBeenCalledExactlyOnceWith(captchaProof, {
      hostnames: ['dashboard.example.invalid'], action: 'send-participation',
    })
  })

  it('rejects a malformed profile link before minting', async () => {
    expect(await send('fixture-captcha', 'bad-token')).toEqual({
      status: 404, body: { error: 'Profile not found or token expired' },
    })
    expect(mocks.scoped).not.toHaveBeenCalled()
  })

  it.each([
    ['link_invalid', 404, 'Profile not found or token expired'],
    ['adult_required', 400, 'Participation agreement is only available for 18+ participants.'],
    ['grade_required', 400, 'Grade is required before sending.'],
    ['email_invalid', 400, 'Please enter a valid personal email on the form before sending.'],
    ['school_required', 400, 'Coach school is missing; contact your coach.'],
    ['active_agreement', 409, 'An active release already exists. Please complete or cancel it before sending another.'],
  ])('keeps %s out of Zoho', async (outcome, status, error) => {
    mocks.rpc.mockResolvedValueOnce({ data: { outcome }, error: null })
    expect(await send()).toEqual({ status, body: { error } })
    expect(mocks.getZohoAccessToken).not.toHaveBeenCalled()
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('reserves before calling Zoho, then completes by handle alone and returns only success', async () => {
    expect(await send()).toEqual({ status: 200, body: { ok: true } })
    expect(mocks.verifyTurnstile).toHaveBeenCalledBefore(mocks.scoped)
    expect(mocks.rpc.mock.calls).toEqual([
      ['reserve_competitor_participation', { p_token: token, p_email_override: email, p_template_id: templateId }],
      ['complete_competitor_participation', { p_handle: handle, p_provider_request_id: requestId }],
    ])
    expect(mocks.rpc.mock.invocationCallOrder[0]).toBeLessThan(mocks.fetch.mock.invocationCallOrder[0])
    expect(mocks.rpc.mock.invocationCallOrder[1]).toBeGreaterThan(mocks.fetch.mock.invocationCallOrder[1])
    const posted = new URLSearchParams(mocks.fetch.mock.calls[1][1].body)
    expect(posted.get('is_quicksend')).toBe('true')
    expect(JSON.parse(posted.get('data') || '{}')).toMatchObject({
      templates: {
        actions: [{ recipient_email: email, recipient_name: reservation.name, verify_recipient: true }],
        field_data: { field_text_data: { participant_name: reservation.name, school: reservation.school, grade: reservation.grade } },
      },
    })
    expect(mocks.legacy).not.toHaveBeenCalled()
  })

  it('releases after a failed template lookup without exposing provider data', async () => {
    mocks.fetch.mockResolvedValueOnce(Response.json({ private: 'fixture' }, { status: 400 }))
    expect(await send()).toEqual({ status: 502, body: { error: 'Failed to load template' } })
    expect(mocks.rpc).toHaveBeenLastCalledWith('release_competitor_participation', { p_handle: handle })
    expect(mocks.logError).toHaveBeenCalledExactlyOnceWith('Participation template lookup failed')
  })

  it('releases after an unsuccessful provider send', async () => {
    mocks.fetch.mockResolvedValueOnce(Response.json({ templates: { actions: [{ action_id: 'fixture' }] } }))
      .mockResolvedValueOnce(Response.json({ status: 'failure', private: 'fixture' }))
    expect(await send()).toEqual({ status: 502, body: { error: 'Zoho Sign create failed' } })
    expect(mocks.rpc).toHaveBeenLastCalledWith('release_competitor_participation', { p_handle: handle })
  })

  it('releases and returns the fixed 503 when a credential is unavailable', async () => {
    mocks.getZohoAccessToken.mockRejectedValue(new CredentialUnavailableError())
    expect(await send()).toEqual({ status: 503, body: { error: 'Participation agreement service is temporarily unavailable.' } })
    expect(mocks.fetch).not.toHaveBeenCalled()
    expect(mocks.rpc).toHaveBeenLastCalledWith('release_competitor_participation', { p_handle: handle })
  })

  it('keeps the reservation after Zoho succeeds and completion fails', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: reservation, error: null })
      .mockResolvedValueOnce({ data: null, error: new Error('private fixture') })
    expect(await send()).toEqual({ status: 500, body: { error: 'Failed to create agreement record' } })
    expect(mocks.rpc).toHaveBeenCalledTimes(2)
    expect(mocks.logError).toHaveBeenCalledExactlyOnceWith('Participation agreement completion failed')
  })

  it('treats a successful provider reply without a request ID as untracked', async () => {
    mocks.fetch.mockResolvedValueOnce(Response.json({ templates: { actions: [{ action_id: 'fixture' }] } }))
      .mockResolvedValueOnce(Response.json({ status: 'success' }))
    expect(await send()).toEqual({ status: 500, body: { error: 'Failed to create agreement record' } })
    expect(mocks.rpc).toHaveBeenCalledTimes(1)
    expect(mocks.logError).toHaveBeenCalledExactlyOnceWith('Participation agreement completion failed')
  })
})
