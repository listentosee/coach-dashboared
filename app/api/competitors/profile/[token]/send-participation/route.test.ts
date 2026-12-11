import { captureMessage } from '@sentry/nextjs';
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CredentialUnavailableError } from '@/lib/secrets'
import { POST } from './route'

vi.mock('@sentry/nextjs', () => ({ captureMessage: vi.fn() }));

const mocks = vi.hoisted(() => ({
  serviceClient: vi.fn(),
  scopedClient: vi.fn(),
  getZohoAccessToken: vi.fn(),
  verifyTurnstile: vi.fn(),
  requestHostnames: vi.fn(),
  fetch: vi.fn(),
}))

vi.mock('@/lib/secrets', () => ({
  CredentialUnavailableError: class CredentialUnavailableError extends Error {},
}));

vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: vi.fn() } }))
vi.mock('@/lib/supabase/server', () => ({ getServiceRoleSupabaseClient: mocks.serviceClient }))
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: mocks.scopedClient }))
vi.mock('@/app/api/zoho/_lib/token', () => ({ getZohoAccessToken: mocks.getZohoAccessToken }))
vi.mock('@/lib/auth/turnstile', () => ({ verifyTurnstile: mocks.verifyTurnstile, requestHostnames: mocks.requestHostnames }))

const readApproval = vi.fn();
const insertAudit = vi.fn();
function sendParticipation(captchaToken?: string) {
  const request = new NextRequest('https://dashboard.example.invalid/api/competitors/profile/fixture-token/send-participation', {
    method: 'POST',
    headers: { Cookie: 'sb-fixture-auth-token=fixture-student' },
    body: JSON.stringify({ captchaToken, email_personal: 'participant@example.invalid' }),
  })
  return POST(request, { params: Promise.resolve({ token: 'fixture-token' }) })
}

describe('POST send-participation', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    readApproval.mockResolvedValue({ data: { is_approved: true }, error: null });
    insertAudit.mockResolvedValue({ error: null });
    vi.stubGlobal('fetch', mocks.fetch)
    mocks.requestHostnames.mockReturnValue(['dashboard.example.invalid'])
    mocks.scopedClient.mockResolvedValue({
      from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: null, error: null }) }) }) }),
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it.each([undefined, 'fixture-wrong-action'])('requires the participation challenge before any database or provider call (%s)', async (captchaToken) => {
    mocks.verifyTurnstile.mockResolvedValue(false)

    const response = await sendParticipation(captchaToken)

    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Verification failed. Please try again." } })
    expect(mocks.serviceClient).not.toHaveBeenCalled()
    expect(mocks.getZohoAccessToken).not.toHaveBeenCalled()
    expect(mocks.fetch).not.toHaveBeenCalled()
    if (captchaToken) {
      expect(mocks.verifyTurnstile).toHaveBeenCalledExactlyOnceWith(captchaToken, {
        hostnames: ['dashboard.example.invalid'], action: 'send-participation',
      })
    } else {
      expect(mocks.verifyTurnstile).not.toHaveBeenCalled()
    }
  })

  it('returns 503 on credential unavailability', async () => {

    mocks.verifyTurnstile.mockRejectedValue(new CredentialUnavailableError());

    const response = await sendParticipation('fixture-participation-captcha');

    expect(response.status).toBe(503);
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('looks up the existing profile link after a valid participation challenge', async () => {
    mocks.verifyTurnstile.mockResolvedValue(true)

    const response = await sendParticipation('fixture-participation-captcha')

    expect(response.status).toBe(404)
    expect(mocks.verifyTurnstile).toHaveBeenCalledBefore(mocks.scopedClient)
    expect(mocks.scopedClient).toHaveBeenCalledExactlyOnceWith('coach_app')
    expect(mocks.serviceClient).not.toHaveBeenCalled()
    expect(mocks.getZohoAccessToken).not.toHaveBeenCalled()
  })
  it('returns 401 and audits when the coach is unapproved', async () => {
    mocks.verifyTurnstile.mockResolvedValue(true);
    readApproval.mockResolvedValue({ data: { is_approved: false, email: 'coach@example.invalid' } });
    mocks.scopedClient.mockResolvedValue({
      from: (table: string) => ({
        insert: insertAudit,
        select: () => ({ eq: () => ({
          single: async () => ({ data: { id: 'fixture', coach_id: 'fixture-coach', is_18_or_over: true } }),
          maybeSingle: table === 'profiles' ? readApproval : async () => ({ data: { coach_id: 'fixture-coach' } }),
        }) }),
      }),
    });
    const response = await sendParticipation('fixture-participation-captcha');
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ data: null, error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } });
    expect(insertAudit).toHaveBeenCalledExactlyOnceWith({
      action: 'student_access_blocked',
      entity_type: 'competitor',
      entity_id: 'fixture',
      metadata: { surface: 'send_participation' },
    });
    expect(captureMessage).toHaveBeenCalledExactlyOnceWith('Student access blocked', {
      level: 'warning', tags: { surface: 'send_participation' },
    });
    expect(mocks.getZohoAccessToken).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('refuses a participant whose signed agreement is already on file before any provider call', async () => {
    mocks.verifyTurnstile.mockResolvedValue(true)
    mocks.scopedClient.mockResolvedValue({
      from: (table: string) => ({
        insert: insertAudit,
        select: () => ({ eq: () => ({
          single: async () => ({ data: {
            id: 'fixture', coach_id: 'fixture-coach', grade: '12', is_18_or_over: true,
            participation_agreement_date: '2026-12-01T00:00:00Z',
          }, error: null }),
          maybeSingle: table === 'profiles' ? readApproval : async () => ({ data: { coach_id: 'fixture-coach' } }),
        }) }),
      }),
    })

    const response = await sendParticipation('fixture-participation-captcha')

    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ data: null, error: { code: 'CONFLICT', message: 'A participation agreement is already on file.' } })
    expect(mocks.getZohoAccessToken).not.toHaveBeenCalled()
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('records a Zoho Sign disclosure for the participant once the agreement is created', async () => {
    mocks.verifyTurnstile.mockResolvedValue(true)
    mocks.getZohoAccessToken.mockResolvedValue('fixture-provider-token')
    vi.stubEnv('ZOHO_SIGN_BASE_URL', 'https://zoho.example.invalid')
    vi.stubEnv('ZOHO_SIGN_TEMPLATE_ID_ADULT', 'fixture-template')
    const inserts: Array<[string, unknown]> = []
    mocks.scopedClient.mockResolvedValue({
      from: (table: string) => ({
        insert: async (row: unknown) => { inserts.push([table, row]); return { error: null } },
        select: () => ({
          eq: () => ({
            single: async () => ({
              data: table === 'competitors'
                ? { id: 'fixture', coach_id: 'fixture-coach', first_name: 'Fixture', last_name: 'Participant', grade: '12', is_18_or_over: true }
                : { school_name: 'Fixture School' },
              error: null,
            }),
            maybeSingle: table === 'profiles' ? readApproval : async () => ({ data: { coach_id: 'fixture-coach' } }),
            order: () => ({ limit: async () => ({ data: [] }) }),
          }),
        }),
      }),
    })
    mocks.fetch
      .mockResolvedValueOnce(Response.json({ templates: { actions: [{ action_id: 'fixture-action' }] } }))
      .mockResolvedValueOnce(Response.json({ status: 'success', requests: { request_id: 'fixture-request' } }))

    const response = await sendParticipation('fixture-participation-captcha')

    expect(response.status).toBe(200)
    expect(inserts.map(([table]) => table)).toEqual(['activity_logs', 'agreements'])
    expect(inserts[0][1]).toMatchObject({
      user_id: null,
      action: 'data_disclosed_zoho',
      entity_type: 'competitor',
      entity_id: 'fixture',
      metadata: {
        disclosed_to: 'Zoho Sign',
        purpose: 'Electronic signature of the participation agreement (profile link)',
        data_fields: ['first_name', 'last_name', 'grade', 'school_name', 'email_personal'],
        request_id: 'fixture-request',
      },
    })
  })

  it('does not expose private provider details after a valid challenge', async () => {
    mocks.verifyTurnstile.mockResolvedValue(true)
    mocks.getZohoAccessToken.mockResolvedValue('fixture-provider-token')
    vi.stubEnv('ZOHO_SIGN_BASE_URL', 'https://zoho.example.invalid')
    vi.stubEnv('ZOHO_SIGN_TEMPLATE_ID_ADULT', 'fixture-template')
    mocks.scopedClient.mockResolvedValue({
      from: (table: string) => ({
        select: () => ({
          eq: () => ({
            single: async () => ({
              data: table === 'competitors'
                ? { id: 'fixture', coach_id: 'fixture-coach', grade: '12', is_18_or_over: true }
                : { school_name: 'Fixture School' },
              error: null,
            }),
            maybeSingle: table === 'profiles' ? readApproval : async () => ({ data: { coach_id: 'fixture-coach' } }),
            order: () => ({ limit: async () => ({ data: [] }) }),
          }),
        }),
      }),
    })
    mocks.fetch.mockResolvedValueOnce(Response.json({ recipient: 'private-fixture@example.invalid' }, { status: 400 }))

    const response = await sendParticipation('fixture-participation-captcha')

    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Failed to load template" } })
  })

})
