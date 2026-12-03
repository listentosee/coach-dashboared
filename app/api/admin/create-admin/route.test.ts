import { createHash } from 'node:crypto'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CredentialUnavailableError } from '@/lib/secrets';
import { POST } from './route'

const mocks = vi.hoisted(() => ({
  readCredential: vi.fn(),
  getServiceRoleSupabaseClient: vi.fn(),
  verifyTurnstile: vi.fn(),
  requestHostnames: vi.fn(),
  assertEmailsUnique: vi.fn(),
  listUsers: vi.fn(),
  createUser: vi.fn(),
  deleteUser: vi.fn(),
  from: vi.fn(),
  insertProfile: vi.fn(),
  upsertProfile: vi.fn(),
}))

vi.mock('@/lib/secrets', () => ({
  readCredential: mocks.readCredential,
  CredentialUnavailableError: class CredentialUnavailableError extends Error {},
}));

vi.mock('@/lib/auth/turnstile', () => ({ verifyTurnstile: mocks.verifyTurnstile, requestHostnames: mocks.requestHostnames }))

vi.mock('@/lib/supabase/server', () => ({
  getServiceRoleSupabaseClient: mocks.getServiceRoleSupabaseClient,
}))

vi.mock('@/lib/supabase/auth-admin', () => ({
  listUsers: mocks.listUsers,
  createUser: mocks.createUser,
  deleteUser: mocks.deleteUser,
}))

vi.mock('@/lib/validation/email-uniqueness', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/validation/email-uniqueness')>(),
  assertEmailsUnique: mocks.assertEmailsUnique,
}))

const adminId = 'fixture-admin-id'
const adminKey = 'fixture-only-admin-key'
const body = {
  email: 'admin-fixture@example.invalid',
  password: 'fixture-only-password',
  fullName: 'Fixture Admin',
  firstName: 'Fixture',
  lastName: 'Admin',
  schoolName: 'Fixture School',
  adminKey,
  captchaToken: 'fixture-admin-captcha',
}

function makeRequest(payload: Omit<typeof body, 'captchaToken'> & { captchaToken?: string } = body) {
  return new NextRequest('http://localhost/api/admin/create-admin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

describe('POST /api/admin/create-admin', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.requestHostnames.mockReturnValue(['localhost'])
    mocks.verifyTurnstile.mockResolvedValue(true)
    mocks.readCredential.mockResolvedValue(createHash('sha256').update(adminKey).digest('hex'))
    mocks.getServiceRoleSupabaseClient.mockReturnValue({
      from: mocks.from,
    })
    mocks.from.mockReturnValue({ insert: mocks.insertProfile, upsert: mocks.upsertProfile })
    mocks.assertEmailsUnique.mockResolvedValue(undefined)
    mocks.listUsers.mockResolvedValue({ data: { users: [] } })
    mocks.createUser.mockResolvedValue({ data: { user: { id: adminId, email: body.email } }, error: null })
    mocks.deleteUser.mockResolvedValue({ error: null })
    mocks.insertProfile.mockResolvedValue({ error: { code: '23505', message: 'Profile ID already exists' } })
    mocks.upsertProfile.mockResolvedValue({ error: null })
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  it.each([undefined, 'fixture-wrong-action'])('requires the admin setup challenge before checking the admin key (%s)', async (captchaToken) => {
    mocks.verifyTurnstile.mockResolvedValue(false)
    const request = makeRequest({ ...body, adminKey: 'invalid', captchaToken })

    const response = await POST(request, {})

    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Verification failed. Please try again." } })
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
    expect(mocks.assertEmailsUnique).not.toHaveBeenCalled()
    expect(mocks.readCredential).not.toHaveBeenCalled()
    if (captchaToken) {
      expect(mocks.requestHostnames).toHaveBeenCalledExactlyOnceWith(request)
      expect(mocks.verifyTurnstile).toHaveBeenCalledExactlyOnceWith(captchaToken, {
        hostnames: ['localhost'], action: 'admin-setup',
      })
    } else {
      expect(mocks.verifyTurnstile).not.toHaveBeenCalled()
    }
  })

  it('upserts the trigger-created profile with the admin role', async () => {
    const response = await POST(makeRequest(), {})

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ data: {
      success: true,
      user: { id: adminId, email: body.email, role: 'admin' },
    }, error: null })
    expect(mocks.readCredential).toHaveBeenCalledExactlyOnceWith('adminCreationHash', 'coach_ingress')
    expect(mocks.from).toHaveBeenCalledExactlyOnceWith('profiles')
    expect(mocks.upsertProfile).toHaveBeenCalledExactlyOnceWith({
      id: adminId,
      email: body.email,
      role: 'admin',
      full_name: body.fullName,
      first_name: body.firstName,
      last_name: body.lastName,
      school_name: body.schoolName,
      is_approved: true,
      live_scan_completed: true,
      mandated_reporter_completed: true,
    }, { onConflict: 'id' })
    expect(mocks.insertProfile).not.toHaveBeenCalled()
    expect(mocks.deleteUser).not.toHaveBeenCalled()
  })

  it('rejects an invalid admin key before creating a client', async () => {
    const response = await POST(makeRequest({ ...body, adminKey: 'invalid' }), {})

    expect(response.status).toBe(401)
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })

  it('reports unavailable key configuration before creating a client', async () => {
    vi.stubEnv('ADMIN_CREATION_KEY_HASH', createHash('sha256').update(adminKey).digest('hex'))
    mocks.readCredential.mockRejectedValueOnce(new CredentialUnavailableError())

    const response = await POST(makeRequest(), {})

    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Service temporarily unavailable" } })
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })

  it('returns a fixed 503 when the Turnstile verifier is unavailable', async () => {
    mocks.verifyTurnstile.mockRejectedValueOnce(new CredentialUnavailableError())

    const response = await POST(makeRequest(), {})

    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Service temporarily unavailable" } })
    expect(mocks.readCredential).not.toHaveBeenCalled()
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })

  it('deletes the new auth user if the profile upsert fails', async () => {
    mocks.upsertProfile.mockResolvedValueOnce({ error: { message: 'fixture write error' } })

    const response = await POST(makeRequest(), {})

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Failed to create profile" } })
    expect(mocks.upsertProfile).toHaveBeenCalledOnce()
    expect(mocks.deleteUser).toHaveBeenCalledExactlyOnceWith(adminId)
  })
})
