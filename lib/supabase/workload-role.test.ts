import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveWorkloadRole } from './workload-role'

const mocks = vi.hoisted(() => ({ cookies: vi.fn(), getUser: vi.fn(), from: vi.fn(), getProfile: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: mocks.cookies }))

const project = 'https://fixture.supabase.co'
const cookieName = 'sb-fixture-auth-token'
let session = 0
const getClient = () => ({ auth: { getUser: mocks.getUser }, from: mocks.from })

function setCookie(value = 'fixture-session-' + ++session) {
  mocks.cookies.mockResolvedValue({ getAll: () => [{ name: cookieName, value }] })
}

beforeEach(() => {
  vi.resetAllMocks()
  setCookie()
  mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-user' } }, error: null })
  mocks.from.mockReturnValue({ select: () => ({ eq: () => ({ maybeSingle: mocks.getProfile }) }) })
})
afterEach(() => vi.useRealTimers())

describe('resolveWorkloadRole', () => {
  it('uses coach_app outside a request and with no session cookie', async () => {
    mocks.cookies.mockRejectedValueOnce(new Error('No request'))
    expect(await resolveWorkloadRole(project, getClient)).toBe('coach_app')
    mocks.cookies.mockResolvedValue({ getAll: () => [{ name: 'sb-wrong-auth-token', value: 'fixture' }] })
    expect(await resolveWorkloadRole(project, getClient)).toBe('coach_app')
    expect(mocks.getUser).not.toHaveBeenCalled()
  })

  it('uses coach_app for a verified coach session', async () => {
    mocks.getProfile.mockResolvedValue({ data: { role: 'coach' }, error: null })
    expect(await resolveWorkloadRole(project, getClient)).toBe('coach_app')
    expect(mocks.getUser).toHaveBeenCalledOnce()
    expect(mocks.from).toHaveBeenCalledExactlyOnceWith('profiles')
  })

  it('resolves and caches a verified student without reading profiles', async () => {
    mocks.getUser.mockResolvedValue({
      data: { user: { id: 'fixture-student', app_metadata: { account_type: 'student' } } },
      error: null,
    })

    expect(await resolveWorkloadRole(project, getClient)).toBe('coach_student')
    expect(await resolveWorkloadRole(project, getClient)).toBe('coach_student')
    expect(mocks.getUser).toHaveBeenCalledOnce()
    expect(mocks.from).not.toHaveBeenCalled()
  })

  it('does not classify caller-writable user metadata as a student account', async () => {
    mocks.getUser.mockResolvedValue({
      data: { user: { id: 'fixture-coach', user_metadata: { account_type: 'student' } } },
      error: null,
    })
    mocks.getProfile.mockResolvedValue({ data: { role: 'coach' }, error: null })

    expect(await resolveWorkloadRole(project, getClient)).toBe('coach_app')
    expect(mocks.from).toHaveBeenCalledExactlyOnceWith('profiles')
  })

  it('isolates a cached student role from a coach session and re-verifies it after expiry', async () => {
    vi.useFakeTimers()
    const studentCookie = 'fixture-student-' + session
    setCookie(studentCookie)
    mocks.getUser.mockResolvedValueOnce({
      data: { user: { id: 'fixture-student', app_metadata: { account_type: 'student' } } },
      error: null,
    })
    mocks.getProfile.mockResolvedValue({ data: { role: 'coach' }, error: null })

    expect(await resolveWorkloadRole(project, getClient)).toBe('coach_student')
    setCookie()
    expect(await resolveWorkloadRole(project, getClient)).toBe('coach_app')
    setCookie(studentCookie)
    expect(await resolveWorkloadRole(project, getClient)).toBe('coach_student')
    expect(mocks.from).toHaveBeenCalledOnce()

    vi.advanceTimersByTime(60_001)
    expect(await resolveWorkloadRole(project, getClient)).toBe('coach_app')
    expect(mocks.getUser).toHaveBeenCalledTimes(3)
  })

  it('verifies and hashes a chunked admin session', async () => {
    mocks.cookies.mockResolvedValue({ getAll: () => [
      { name: cookieName + '.1', value: 'fixture-second-' + session },
      { name: cookieName + '.0', value: 'fixture-first-' + session },
    ] })
    mocks.getProfile.mockResolvedValue({ data: { role: 'admin' }, error: null })
    expect(await resolveWorkloadRole(project, getClient)).toBe('coach_admin')
    expect(await resolveWorkloadRole(project, getClient)).toBe('coach_admin')
    expect(mocks.getUser).toHaveBeenCalledOnce()
  })

  it('never elevates an unverified session or a failed role lookup', async () => {
    mocks.getUser.mockResolvedValueOnce({ data: { user: { id: 'fixture-user' } }, error: new Error('Verification failed') })
    expect(await resolveWorkloadRole(project, getClient)).toBe('coach_app')
    expect(mocks.from).not.toHaveBeenCalled()
    mocks.getProfile.mockRejectedValueOnce(new Error('Failed role lookup'))
    expect(await resolveWorkloadRole(project, getClient)).toBe('coach_app')
  })

  it('isolates two sessions and re-verifies the first after the cache window', async () => {
    vi.useFakeTimers()
    const adminCookie = 'fixture-admin-' + session
    setCookie(adminCookie)
    mocks.getProfile.mockResolvedValueOnce({ data: { role: 'admin' }, error: null })
      .mockResolvedValue({ data: { role: 'coach' }, error: null })
    expect(await resolveWorkloadRole(project, getClient)).toBe('coach_admin')
    setCookie()
    expect(await resolveWorkloadRole(project, getClient)).toBe('coach_app')
    setCookie(adminCookie)
    expect(await resolveWorkloadRole(project, getClient)).toBe('coach_admin')
    vi.advanceTimersByTime(60_001)
    expect(await resolveWorkloadRole(project, getClient)).toBe('coach_app')
    expect(mocks.getUser).toHaveBeenCalledTimes(3)
  })
})
