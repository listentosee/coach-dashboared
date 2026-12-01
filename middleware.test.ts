import { NextRequest, NextResponse } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { config, middleware } from './middleware'

const getUser = vi.hoisted(() => vi.fn())

vi.mock('@/lib/supabase/middleware', () => ({
  createMiddlewareSupabase: () => ({
    supabase: { auth: { getUser } },
    redirect: (url: URL) => NextResponse.redirect(url),
    response: () => NextResponse.next(),
  }),
}))

const request = new NextRequest('https://coach.test/dashboard')

describe('dashboard middleware', () => {
  beforeEach(() => {
    getUser.mockReset()
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('redirects a flagged user to the set-password page outside the matcher', async () => {
    getUser.mockResolvedValue({
      data: { user: { id: 'fixture-user', app_metadata: { must_change_password: true } } },
    })

    const response = await middleware(request)

    expect(response.headers.get('location')).toBe('https://coach.test/auth/set-password')
    expect(config.matcher).toEqual(['/dashboard/:path*'])
  })

  it('redirects a visitor without a user to login', async () => {
    getUser.mockResolvedValue({ data: { user: null } })

    const response = await middleware(request)

    expect(response.headers.get('location')).toBe('https://coach.test/auth/login')
  })
})
