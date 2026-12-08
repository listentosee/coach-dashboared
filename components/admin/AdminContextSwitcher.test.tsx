// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import AdminContextSwitcher from './AdminContextSwitcher'

const request = vi.fn()
vi.mock('@/lib/supabase/client', () => ({
  supabase: {
    auth: { getUser: async () => ({ data: { user: { id: 'fixture-admin' } } }) },
    from: () => ({
      select: () => ({ eq: () => ({ single: async () => ({ data: { role: 'admin' } }) }) }),
    }),
  },
}))

beforeEach(() => {
  request.mockReset()
  vi.stubGlobal('fetch', request)
  vi.stubGlobal('React', React)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it.each([true, undefined])('refreshes the dashboard if the switcher cleared a stale context: %s', async contextCleared => {
  request.mockResolvedValueOnce(Response.json({
    data: {
      coach_id: null,
      coach_name: null,
      eligible_coaches: [{ id: 'coach', name: 'Fixture Coach', email: null, competitor_count: 4 }],
      context_cleared: contextCleared,
    },
  }))
  const notify = vi.fn()
  window.addEventListener('admin-context-changed', notify)
  try {
    await act(async () => { render(<AdminContextSwitcher />) })

    expect(request).toHaveBeenCalledExactlyOnceWith('/api/admin/context?include=eligible_coaches')
    expect(screen.getByRole('option', { name: 'Fixture Coach (4)' })).toBeTruthy()
    expect(notify).toHaveBeenCalledTimes(contextCleared ? 1 : 0)
  } finally {
    window.removeEventListener('admin-context-changed', notify)
  }
})
