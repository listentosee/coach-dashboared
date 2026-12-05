import { NextRequest, NextResponse } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { config, middleware } from './middleware'

const { getUser, readProfile } = vi.hoisted(() => ({ getUser: vi.fn(), readProfile: vi.fn() }))

vi.mock('@/lib/supabase/middleware', () => ({
  createMiddlewareSupabase: () => ({
    supabase: {
      auth: { getUser },
      from: () => ({ select: () => ({ eq: () => ({ single: readProfile }) }) }),
    },
    redirect: (url: URL) => NextResponse.redirect(url),
    response: () => NextResponse.next(),
  }),
}))

const request = new NextRequest('https://coach.test/dashboard')

describe('dashboard middleware', () => {
  beforeEach(() => {
    getUser.mockReset()
    readProfile.mockReset()
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('redirects a flagged user to the set-password page outside the matcher', async () => {
    getUser.mockResolvedValue({ data: { user: { id: 'fixture-user' } } })
    readProfile.mockResolvedValue({ data: { role: 'coach', must_change_password: true }, error: null })

    const response = await middleware(request)

    expect(response.headers.get('location')).toBe('https://coach.test/auth/set-password')
    expect(config.matcher).toEqual(['/dashboard/:path*', '/student/:path*'])
  })

  it('allows a cleared profile even if the retired Auth flag is still true', async () => {
    getUser.mockResolvedValue({
      data: { user: { id: 'fixture-user', app_metadata: { must_change_password: true } } },
    })
    readProfile.mockResolvedValue({ data: { role: 'coach', must_change_password: false }, error: null })

    expect((await middleware(request)).headers.get('location')).toBeNull()
  })

  it('fails closed if profile state cannot be established', async () => {
    getUser.mockResolvedValue({ data: { user: { id: 'fixture-user' } } })
    readProfile.mockResolvedValue({ data: null, error: new Error('fixture') })

    expect((await middleware(request)).headers.get('location')).toBe('https://coach.test/auth/login')
  })

  it('redirects a visitor without a user to login', async () => {
    getUser.mockResolvedValue({ data: { user: null } })

    const response = await middleware(request)

    expect(response.headers.get('location')).toBe('https://coach.test/auth/login')
  })

  it('sends students from dashboard routes to the student dashboard before reading a profile', async () => {
    getUser.mockResolvedValue({ data: { user: { id: 'student-fixture', app_metadata: { account_type: 'student' } } } })

    const response = await middleware(new NextRequest('https://coach.test/dashboard/admin'))

    expect(response.headers.get('location')).toBe('https://coach.test/student')
    expect(readProfile).not.toHaveBeenCalled()
  })

  it('allows a student to continue on a student route without a coach profile', async () => {
    getUser.mockResolvedValue({ data: { user: { id: 'student-fixture', app_metadata: { account_type: 'student' } } } })

    const response = await middleware(new NextRequest('https://coach.test/student/details'))

    expect(response.headers.get('location')).toBeNull()
    expect(readProfile).not.toHaveBeenCalled()
  })

  it('redirects a signed-out visitor from a student route to login', async () => {
    getUser.mockResolvedValue({ data: { user: null } })

    const response = await middleware(new NextRequest('https://coach.test/student/details'))

    expect(response.headers.get('location')).toBe('https://coach.test/auth/login')
    expect(readProfile).not.toHaveBeenCalled()
  })

  it('sends a signed-in non-student to the dashboard from a student route', async () => {
    getUser.mockResolvedValue({
      data: { user: { id: 'coach-fixture', user_metadata: { account_type: 'student' } } },
    })

    const response = await middleware(new NextRequest('https://coach.test/student'))

    expect(response.headers.get('location')).toBe('https://coach.test/dashboard')
    expect(readProfile).not.toHaveBeenCalled()
  })

  it.each([
    { role: 'coach', location: 'https://coach.test/dashboard' },
    { role: 'admin', location: null },
  ])('preserves access to admin routes for a $role profile', async ({ role, location }) => {
    getUser.mockResolvedValue({ data: { user: { id: 'fixture-user' } } })
    readProfile.mockResolvedValue({ data: { role, must_change_password: false }, error: null })

    const response = await middleware(new NextRequest('https://coach.test/dashboard/admin'))

    expect(response.headers.get('location')).toBe(location)
  })
})
