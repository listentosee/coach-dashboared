import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SchoolGeoAdminPage from './page'

const mocks = vi.hoisted(() => ({
  createServerClient: vi.fn(),
  getServiceRoleSupabaseClient: vi.fn(),
  redirect: vi.fn(),
  schoolGeoManager: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: mocks.createServerClient,
}))

vi.mock('@/lib/jobs/supabase', () => ({
  getServiceRoleSupabaseClient: mocks.getServiceRoleSupabaseClient,
}))

vi.mock('next/navigation', () => ({ redirect: mocks.redirect }))

vi.mock('@/components/dashboard/admin/school-geo-manager', () => ({
  SchoolGeoManager: mocks.schoolGeoManager,
}))

const coachA = {
  id: 'fixture-coach-a',
  full_name: 'Fixture Coach A',
  email: 'coach-a@example.invalid',
  school_name: 'Fixture School A',
  monday_coach_id: 'fixture-monday',
  school_geo: {
    lat: '12.5',
    lon: -45.5,
    street_address: ' 1 Fixture Lane ',
    city: ' Fixture City ',
    state: 'FX',
    county: ' Fixture County ',
    zip: '00000',
  },
}
const coachB = {
  id: 'fixture-coach-b',
  full_name: 'Fixture Coach B',
  email: 'coach-b@example.invalid',
  school_name: 'Fixture School B',
  monday_coach_id: null,
  school_geo: null,
}

describe('SchoolGeoAdminPage', () => {
  const getUser = vi.fn()
  const profile = vi.fn()
  const order = vi.fn()
  const eq = vi.fn()
  const is = vi.fn()
  const select = vi.fn()
  const from = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('React', React)
    getUser.mockResolvedValue({ data: { user: { id: 'fixture-admin' } }, error: null })
    profile.mockResolvedValue({ data: { role: 'admin' }, error: null })
    order.mockResolvedValue({ data: [coachA, coachB], error: null })
    eq.mockReturnValue({ is })
    is.mockReturnValue({ order })
    select.mockImplementation((columns: string) => {
      if (columns === 'role') return { eq: () => ({ single: profile }) }
      return { eq }
    })
    from.mockReturnValue({ select })
    mocks.createServerClient.mockReturnValue({ auth: { getUser }, from })
    mocks.getServiceRoleSupabaseClient.mockImplementation(() => {
      throw new Error('Unexpected service-role client')
    })
    mocks.redirect.mockImplementation((path: string) => {
      throw new Error(`Redirect: ${path}`)
    })
    mocks.schoolGeoManager.mockReturnValue(React.createElement('div', null, 'Geo fixture'))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('redirects a signed-out user before querying profiles', async () => {
    getUser.mockResolvedValue({ data: { user: null }, error: null })

    await expect(SchoolGeoAdminPage()).rejects.toThrow('Redirect: /auth/login')
    expect(from).not.toHaveBeenCalled()
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })

  it('redirects an ordinary coach before reading another coach’s geography', async () => {
    profile.mockResolvedValue({ data: { role: 'coach' }, error: null })

    await expect(SchoolGeoAdminPage()).rejects.toThrow('Redirect: /dashboard')
    expect(select).toHaveBeenCalledExactlyOnceWith('role')
    expect(order).not.toHaveBeenCalled()
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })

  it('renders geo settings with the verified admin session', async () => {
    const html = renderToStaticMarkup(await SchoolGeoAdminPage())

    expect(html).toContain('School Geo')
    expect(html).toContain('Geo fixture')
    expect(mocks.schoolGeoManager.mock.calls[0][0].rows).toEqual([
      {
        ...coachA,
        school_geo: {
          lat: 12.5,
          lon: -45.5,
          street_address: '1 Fixture Lane',
          city: 'Fixture City',
          state: 'FX',
          county: 'Fixture County',
          zip: '00000',
        },
      },
      {
        ...coachB,
        school_geo: {
          lat: null,
          lon: null,
          street_address: null,
          city: null,
          state: null,
          county: null,
          zip: null,
        },
      },
    ])
    expect(from.mock.calls).toEqual([['profiles'], ['profiles']])
    expect(select).toHaveBeenCalledWith('id, full_name, email, school_name, monday_coach_id, school_geo')
    expect(eq).toHaveBeenCalledExactlyOnceWith('role', 'coach')
    expect(is).toHaveBeenCalledExactlyOnceWith('disabled_at', null)
    expect(order).toHaveBeenCalledExactlyOnceWith('full_name')
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })

  it('uses a generic error for a failed geography query', async () => {
    order.mockResolvedValue({ data: null, error: { message: 'Synthetic upstream detail' } })

    await expect(SchoolGeoAdminPage()).rejects.toThrow('Failed to load school geography')
    expect(mocks.schoolGeoManager).not.toHaveBeenCalled()
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })
})
