import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from './route'

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  readProfile: vi.fn(),
  getUserById: vi.fn(),
  updateUserById: vi.fn(),
  updateProfile: vi.fn(),
  profileFilter: vi.fn(),
  updatedProfile: vi.fn(),
  logAction: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    auth: { getUser: mocks.getUser },
    from: () => ({ select: () => ({ eq: () => ({ single: mocks.readProfile }) }) }),
  }),
  getServiceRoleSupabaseClient: () => ({
    from: (table: string) => table === 'profiles' ? { update: mocks.updateProfile } : { insert: mocks.logAction },
  }),
}))
vi.mock('@/lib/supabase/auth-admin', () => ({
  getUserById: mocks.getUserById,
  updateUserById: mocks.updateUserById,
}))

const adminId = '437ac718-9b5b-4f8f-8fee-1a3f38e05e8a'
const coachId = '3d2b9015-05f3-43c1-84b9-281d4cdce91f'

function resetPassword() {
  return POST(new NextRequest('https://coach.test/api/admin/reset-coach-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ coachId }),
  }), {})
}

describe('POST /api/admin/reset-coach-password', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.getUser.mockResolvedValue({ data: { user: { id: adminId } } })
    mocks.readProfile.mockResolvedValue({ data: { role: 'admin' } })
    mocks.getUserById.mockResolvedValue({ data: { user: { id: coachId } }, error: null })
    mocks.updateUserById.mockResolvedValue({ error: null })
    mocks.updateProfile.mockReturnValue({ eq: mocks.profileFilter })
    mocks.profileFilter.mockReturnValue({ select: () => ({ single: mocks.updatedProfile }) })
    mocks.updatedProfile.mockResolvedValue({ data: { id: coachId }, error: null })
  })

  it('sets the target profile flag before issuing a temporary password', async () => {
    const result = await resetPassword()

    expect(result.status).toBe(200)
    const { data: { tempPassword } } = await result.json()
    expect(mocks.updateProfile).toHaveBeenCalledExactlyOnceWith({ must_change_password: true })
    expect(mocks.profileFilter).toHaveBeenCalledExactlyOnceWith('id', coachId)
    expect(mocks.updatedProfile).toHaveBeenCalledBefore(mocks.updateUserById)
    expect(mocks.updateUserById).toHaveBeenCalledExactlyOnceWith(coachId, { password: tempPassword })
  })

  it('refuses the password update if the profile gate cannot be written', async () => {
    mocks.updatedProfile.mockResolvedValueOnce({ error: new Error('Fixture write failure') })

    expect((await resetPassword()).status).toBe(400)
    expect(mocks.updateUserById).not.toHaveBeenCalled()
  })

  it('refuses a non-admin before setting the flags or changing the password', async () => {
    mocks.readProfile.mockResolvedValueOnce({ data: { role: 'coach' } })

    expect((await resetPassword()).status).toBe(403)
    expect(mocks.updateProfile).not.toHaveBeenCalled()
    expect(mocks.updateUserById).not.toHaveBeenCalled()
  })
})
