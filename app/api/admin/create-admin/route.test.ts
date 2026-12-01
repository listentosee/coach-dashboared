import { createHash } from 'node:crypto'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from './route'

const mocks = vi.hoisted(() => ({
  getServiceRoleSupabaseClient: vi.fn(),
  assertEmailsUnique: vi.fn(),
  listUsers: vi.fn(),
  createUser: vi.fn(),
  deleteUser: vi.fn(),
  from: vi.fn(),
  insertProfile: vi.fn(),
  upsertProfile: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({
  getServiceRoleSupabaseClient: mocks.getServiceRoleSupabaseClient,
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
}

function makeRequest(payload = body) {
  return new NextRequest('http://localhost/api/admin/create-admin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

describe('POST /api/admin/create-admin', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubEnv('ADMIN_CREATION_KEY_HASH', createHash('sha256').update(adminKey).digest('hex'))
    mocks.getServiceRoleSupabaseClient.mockReturnValue({
      auth: {
        admin: {
          listUsers: mocks.listUsers,
          createUser: mocks.createUser,
          deleteUser: mocks.deleteUser,
        },
      },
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

  it('upserts the trigger-created profile with the admin role', async () => {
    const response = await POST(makeRequest())

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      success: true,
      user: { id: adminId, email: body.email, role: 'admin' },
    })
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
    const response = await POST(makeRequest({ ...body, adminKey: 'invalid' }))

    expect(response.status).toBe(401)
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })

  it('reports missing key configuration before creating a client', async () => {
    vi.stubEnv('ADMIN_CREATION_KEY_HASH', undefined)

    const response = await POST(makeRequest())

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'Admin creation not configured' })
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })

  it('deletes the new auth user if the profile upsert fails', async () => {
    mocks.upsertProfile.mockResolvedValueOnce({ error: { message: 'fixture write error' } })

    const response = await POST(makeRequest())

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'Failed to create profile' })
    expect(mocks.upsertProfile).toHaveBeenCalledOnce()
    expect(mocks.deleteUser).toHaveBeenCalledExactlyOnceWith(adminId)
  })
})
