// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SetPasswordPage from './page'

const mocks = vi.hoisted(() => ({
  router: { replace: vi.fn() },
  getUser: vi.fn(),
  refreshSession: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => mocks.router,
}))

vi.mock('@/lib/supabase/client', () => ({
  supabase: {
    auth: {
      getUser: mocks.getUser,
      refreshSession: mocks.refreshSession,
    },
  },
}))

const password = 'fixture-password'
const passwordRequest = {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ password }),
}

async function submitPassword() {
  fireEvent.change(await screen.findByLabelText('New password'), { target: { value: password } })
  fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: password } })
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Set password' }))
  })
}

describe('SetPasswordPage', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-user' } }, error: null })
    mocks.refreshSession.mockResolvedValue({ data: { session: { access_token: 'fixture' } }, error: null })
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('redirects a visitor without a session to login', async () => {
    mocks.getUser.mockResolvedValueOnce({ data: { user: null }, error: null })
    render(<SetPasswordPage />)

    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith('/auth/login'))
    expect(screen.queryByLabelText('New password')).toBeNull()
  })

  it('posts the password to the atomic route, refreshes, and opens the dashboard', async () => {
    const savePassword = vi.fn().mockResolvedValue(Response.json({ success: true }))
    vi.stubGlobal('fetch', savePassword)
    render(<SetPasswordPage />)

    await submitPassword()

    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith('/dashboard'))
    expect(savePassword).toHaveBeenCalledExactlyOnceWith('/api/auth/set-password', passwordRequest)
    expect(savePassword).toHaveBeenCalledBefore(mocks.refreshSession)
  })

  it('retries a failed save with the password still in the form', async () => {
    const savePassword = vi.fn()
      .mockResolvedValueOnce(Response.json({ error: 'Fixture' }, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ success: true }))
    vi.stubGlobal('fetch', savePassword)
    render(<SetPasswordPage />)

    await submitPassword()
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(mocks.router.replace).not.toHaveBeenCalled()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Set password' }))
    })

    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith('/dashboard'))
    expect(savePassword).toHaveBeenCalledTimes(2)
    expect(savePassword).toHaveBeenNthCalledWith(2, '/api/auth/set-password', passwordRequest)
  })

  it('opens login when the password was saved but the session must be recreated', async () => {
    const savePassword = vi.fn().mockResolvedValue(Response.json({ success: true, requiresSignIn: true }))
    vi.stubGlobal('fetch', savePassword)
    render(<SetPasswordPage />)

    await submitPassword()

    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith('/auth/login'))
    expect(mocks.refreshSession).not.toHaveBeenCalled()
  })
})
