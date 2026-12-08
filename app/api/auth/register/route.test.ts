import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from './route'
import { CredentialUnavailableError } from '@/lib/secrets/errors'

const mocks = vi.hoisted(() => ({
  createServerClient: vi.fn(),
  getServiceRoleSupabaseClient: vi.fn(),
  findEmailConflicts: vi.fn(),
  getUserById: vi.fn(),
  readProfile: vi.fn(),
  signInWithOtp: vi.fn(),
  verifyTurnstile: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: mocks.createServerClient,
  getServiceRoleSupabaseClient: mocks.getServiceRoleSupabaseClient,
}))
vi.mock('@/lib/supabase/auth-admin', () => ({ getUserById: mocks.getUserById }))
vi.mock('@/lib/secrets', () => ({ readCredential: vi.fn() }))
vi.mock('@/lib/validation/email-uniqueness', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/validation/email-uniqueness')>()),
  findEmailConflicts: mocks.findEmailConflicts,
}))
vi.mock('@/lib/auth/turnstile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/turnstile')>()),
  verifyTurnstile: mocks.verifyTurnstile,
}))

const origin = 'https://coach.example.invalid'
const email = 'coach@example.invalid'
const captchaToken = 'fixture-captcha'
const recordId = '6affea17-3fde-4973-bb3d-de4bf4cdce73'
const school = {
  name: '  Fixture School  ',
  street: 'Fixture Street',
  city: 'Fixture City',
  state: 'CA',
  zip: '00001',
  district: 'Fixture District',
}
const registration = {
  firstName: ' Fixture ',
  lastName: 'Coach',
  email: 'COACH@EXAMPLE.INVALID',
  mobileNumber: '',
  school,
  organizationType: 'CA Education Institution (In IE Region)',
  shipping: 'Organization Address',
  alternateAddress: '',
  participated: 'No',
  experience: ['Cyber Coach'],
  feeOption: 'K-12 public school in Inland Empire (fee waived)',
  comments: '',
  allStudentsOver18: false,
  liveScanCompleted: true,
  mandatedReporterCompleted: true,
  captchaToken,
}

let fixtureIpOctet = 0

function register(overrides: object = {}) {
  return POST(new NextRequest(`${origin}/api/auth/register`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      host: 'coach.example.invalid',
      'x-vercel-forwarded-for': `192.0.2.${fixtureIpOctet}`,
    },
    body: JSON.stringify({ ...registration, ...overrides }),
  }), {})
}

describe('POST /api/auth/register', () => {
  const service = { from: () => ({ select: () => ({ eq: () => ({ single: mocks.readProfile }) }) }) }

  beforeEach(() => {
    fixtureIpOctet += 1
    vi.resetAllMocks()
    mocks.createServerClient.mockReturnValue({ auth: { signInWithOtp: mocks.signInWithOtp } })
    mocks.getServiceRoleSupabaseClient.mockReturnValue(service)
    mocks.readProfile.mockResolvedValue({ data: { coach_registration_pending: true }, error: null })
    mocks.findEmailConflicts.mockResolvedValue({ normalizedEmails: [email], conflicts: [] })
    mocks.signInWithOtp.mockResolvedValue({ data: { user: null, session: null }, error: null })
  })

  it('forwards one token to publishable-key Auth with the same callback and signup metadata', async () => {
    const response = await register({ redirectTo: 'https://other.example.invalid', profileRole: 'admin' })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: { ok: true }, error: null })
    expect(mocks.findEmailConflicts).toHaveBeenCalledExactlyOnceWith({ emails: [email], supabase: service })
    expect(mocks.createServerClient).toHaveBeenCalledOnce()
    expect(mocks.verifyTurnstile).not.toHaveBeenCalled()
    expect(mocks.signInWithOtp).toHaveBeenCalledExactlyOnceWith({
      email,
      options: {
        captchaToken,
        shouldCreateUser: true,
        emailRedirectTo: `${origin}/auth/callback?next=%2Fauth%2Fset-password%3Fnew%3D1`,
        data: {
          first_name: 'Fixture',
          last_name: 'Coach',
          mobile_number: '',
          school_name: 'Fixture School',
          organization_type: registration.organizationType,
          live_scan_completed: true,
          mandated_reporter_completed: true,
          registration_meta: {
            version: 2,
            school: { ...school, name: 'Fixture School' },
            experience: ['Cyber Coach'],
            participated_before: false,
            fee_option: registration.feeOption,
            shipping_address_choice: 'Organization Address',
            comments: '',
            all_students_over_18: false,
          },
        },
      },
    })
  })

  it('sends v2 meta and the derived school_name for the Other branch', async () => {
    const otherOrganization = { name: ' Fixture Organization ', street: 'Fixture Street', city: 'Fixture City', zip: '00002' }
    const response = await register({
      organizationType: 'Other',
      school: undefined,
      organization: otherOrganization,
      allStudentsOver18: true,
      liveScanCompleted: true,
      mandatedReporterCompleted: true,
    })

    expect(response.status).toBe(200)
    expect(mocks.signInWithOtp).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      options: expect.objectContaining({
        data: expect.objectContaining({
          school_name: 'Fixture Organization',
          live_scan_completed: false,
          mandated_reporter_completed: false,
          registration_meta: {
            version: 2,
            organization: { ...otherOrganization, name: 'Fixture Organization' },
            shipping_address_choice: 'Organization Address',
            participated_before: false,
            experience: ['Cyber Coach'],
            all_students_over_18: true,
            fee_option: registration.feeOption,
            comments: '',
          },
        }),
      }),
    }))
  })

  it('rejects a hidden branch without returning registration answers', async () => {
    const hidden = { name: 'Hidden Fixture Name', street: 'Hidden Fixture Street', city: 'Fixture City', zip: '00002' }
    const response = await register({ organization: hidden })

    expect(response.status).toBe(422)
    expect(await response.json()).toEqual({
      data: null,
      error: { code: 'VALIDATION_ERROR', message: 'Invalid request data', details: ['custom'] },
    })
    expect(mocks.findEmailConflicts).not.toHaveBeenCalled()
    expect(mocks.signInWithOtp).not.toHaveBeenCalled()
  })

  it('rejects invalid fields or missing token before any service call', async () => {
    expect((await register({ shipping: 'Other' })).status).toBe(422)
    expect((await register({ captchaToken: undefined })).status).toBe(422)
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
    expect(mocks.verifyTurnstile).not.toHaveBeenCalled()
    expect(mocks.signInWithOtp).not.toHaveBeenCalled()
  })

  it.each([undefined, '', '   '])('refuses a missing or empty school name (%j) before any service call', async schoolName => {
    expect((await register({ school: { ...school, name: schoolName } })).status).toBe(422)
    expect(mocks.findEmailConflicts).not.toHaveBeenCalled()
    expect(mocks.signInWithOtp).not.toHaveBeenCalled()
  })

  it('preserves OTP resending for a matching pending profile with unconfirmed Auth email', async () => {
    mocks.findEmailConflicts.mockResolvedValue({ conflicts: [{ source: 'profile', email, recordId }] })
    mocks.getUserById.mockResolvedValue({
      data: { user: { email } }, error: null,
    })

    expect((await register()).status).toBe(200)
    expect(mocks.getUserById).toHaveBeenCalledExactlyOnceWith(recordId)
    expect(mocks.signInWithOtp).toHaveBeenCalledOnce()
    expect(mocks.verifyTurnstile).not.toHaveBeenCalled()
  })

  it('verifies a competitor conflict once after checking it and never starts OTP', async () => {
    mocks.findEmailConflicts.mockResolvedValue({ conflicts: [{ source: 'competitor_school', email, recordId }] })
    mocks.verifyTurnstile.mockResolvedValue(true)

    const response = await register()

    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Email already in use" } })
    expect(mocks.verifyTurnstile).toHaveBeenCalledExactlyOnceWith(captchaToken, {
      hostnames: ['coach.example.invalid'], action: 'register',
    })
    expect(mocks.findEmailConflicts.mock.invocationCallOrder[0]).toBeLessThan(mocks.verifyTurnstile.mock.invocationCallOrder[0])
    expect(mocks.getUserById).not.toHaveBeenCalled()
    expect(mocks.createServerClient).not.toHaveBeenCalled()
    expect(mocks.signInWithOtp).not.toHaveBeenCalled()
  })

  it('gives the same 403 for a wrong-action conflict token and a Supabase CAPTCHA failure', async () => {
    mocks.findEmailConflicts.mockResolvedValueOnce({ conflicts: [{ source: 'profile', email, recordId }] })
    mocks.getUserById.mockResolvedValue({
      data: { user: { email, email_confirmed_at: '2026-12-01', app_metadata: { coach_registration_pending: true } } },
      error: null,
    })
    mocks.verifyTurnstile.mockResolvedValue(false)
    mocks.signInWithOtp.mockResolvedValue({ error: { code: 'captcha_failed', message: 'Fixture Auth detail' } })

    const conflict = await register()
    expect(conflict.status).toBe(403)
    expect(mocks.verifyTurnstile).toHaveBeenCalledOnce()
    expect(mocks.signInWithOtp).not.toHaveBeenCalled()

    const noConflict = await register()
    expect(noConflict.status).toBe(403)
    expect(await conflict.json()).toEqual(await noConflict.json())
    expect(mocks.verifyTurnstile).toHaveBeenCalledOnce()
    expect(mocks.signInWithOtp).toHaveBeenCalledOnce()
  })

  it('returns a fixed 503 when the conflict challenge credential is unavailable', async () => {
    mocks.findEmailConflicts.mockResolvedValue({ conflicts: [{ source: 'competitor_school', email, recordId }] })
    mocks.verifyTurnstile.mockRejectedValueOnce(new CredentialUnavailableError())

    const result = await register()

    expect(result.status).toBe(503)
    expect(await result.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Service temporarily unavailable" } })
    expect(mocks.signInWithOtp).not.toHaveBeenCalled()
  })

  it('returns a fixed error when Auth fails for another reason', async () => {
    mocks.signInWithOtp.mockResolvedValue({ error: { code: 'unexpected_failure', message: 'Fixture Auth detail' } })

    const response = await register()

    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Could not send the verification link. Try again." } })
  })

  describe('assistant form', () => {
    const headCoachId = 'd3f1b6f4-6b0f-4a55-9f0e-3f6f3f0d2c11'
    const assistantEmail = 'assistant@example.invalid'
    const answers = {
      assistant: true, firstName: 'Fixture', lastName: 'Assistant', email: 'ASSISTANT@EXAMPLE.INVALID',
      mobileNumber: '555-0100', allStudentsOver18: false, liveScanCompleted: true, mandatedReporterCompleted: true,
      captchaToken,
    }
    const readLink = vi.fn()
    const readHead = vi.fn()
    const linkFilters: [string, string][] = []
    const assistantService = {
      from: (table: string) => table === 'coach_assistants'
        ? { select: (columns: string) => {
          expect(columns).toBe('head_coach_id')
          const filters = {
            eq(column: string, value: string) { linkFilters.push([column, value]); return filters },
            maybeSingle: readLink,
          }
          return filters
        } }
        : { select: (columns: string) => {
          expect(columns).toBe('school_name, organization_type')
          return { eq: (column: string, value: string) => {
            expect([column, value]).toEqual(['id', headCoachId])
            return { single: readHead }
          } }
        } },
    }
    const submit = (overrides: object = {}) => POST(new NextRequest(`${origin}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        host: 'coach.example.invalid',
        'x-vercel-forwarded-for': `192.0.2.${fixtureIpOctet}`,
      },
      body: JSON.stringify({ ...answers, ...overrides }),
    }), {})

    beforeEach(() => {
      linkFilters.length = 0
      readLink.mockReset().mockResolvedValue({ data: { head_coach_id: headCoachId }, error: null })
      readHead.mockReset().mockResolvedValue({
        data: { school_name: 'Head Coach School', organization_type: registration.organizationType }, error: null,
      })
      mocks.getServiceRoleSupabaseClient.mockReturnValue(assistantService)
      mocks.findEmailConflicts.mockResolvedValue({ normalizedEmails: [assistantEmail], conflicts: [] })
    })

    it('starts sign-up with the head coach school and the short stored record', async () => {
      const response = await submit()

      expect(response.status).toBe(200)
      expect(linkFilters).toEqual([['invited_email', assistantEmail], ['status', 'invited']])
      expect(mocks.verifyTurnstile).not.toHaveBeenCalled()
      expect(mocks.signInWithOtp).toHaveBeenCalledExactlyOnceWith({
        email: assistantEmail,
        options: {
          captchaToken,
          shouldCreateUser: true,
          emailRedirectTo: `${origin}/auth/callback?next=%2Fauth%2Fset-password%3Fnew%3D1`,
          data: {
            first_name: 'Fixture',
            last_name: 'Assistant',
            mobile_number: '555-0100',
            school_name: 'Head Coach School',
            organization_type: registration.organizationType,
            live_scan_completed: true,
            mandated_reporter_completed: true,
            registration_meta: { version: 2, assistant: true, all_students_over_18: false },
          },
        },
      })
    })

    it('uses the education type when the head coach has no stored type', async () => {
      readHead.mockResolvedValue({ data: { school_name: null, organization_type: null }, error: null })

      expect((await submit()).status).toBe(200)
      expect(mocks.signInWithOtp.mock.calls[0][0].options.data).toMatchObject({
        school_name: '', organization_type: 'CA Education Institution (In IE Region)',
      })
    })

    it('refuses an address without an open invitation after one challenge check and never starts sign-up', async () => {
      readLink.mockResolvedValue({ data: null, error: null })
      mocks.verifyTurnstile.mockResolvedValue(true)

      const response = await submit()

      expect(response.status).toBe(410)
      expect(await response.json()).toEqual({
        data: null, error: { code: 'INVITATION_CLOSED', message: 'This invitation is no longer open' },
      })
      expect(mocks.verifyTurnstile).toHaveBeenCalledOnce()
      expect(readHead).not.toHaveBeenCalled()
      expect(mocks.signInWithOtp).not.toHaveBeenCalled()
    })

    it('gives the challenge failure when the token fails for an address without an invitation', async () => {
      readLink.mockResolvedValue({ data: null, error: null })
      mocks.verifyTurnstile.mockResolvedValue(false)

      expect((await submit()).status).toBe(403)
      expect(mocks.signInWithOtp).not.toHaveBeenCalled()
    })

    it('rejects full-form answers on the assistant form before any service call', async () => {
      expect((await submit({ feeOption: registration.feeOption })).status).toBe(422)
      expect(mocks.findEmailConflicts).not.toHaveBeenCalled()
      expect(readLink).not.toHaveBeenCalled()
    })
  })
})
