// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SetPasswordPage from './page'

const mocks = vi.hoisted(() => ({
  router: { replace: vi.fn() },
  getUser: vi.fn(),
  updateUser: vi.fn(),
  refreshSession: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => mocks.router,
}))

vi.mock('@/lib/supabase/client', () => ({
  supabase: {
    auth: {
      getUser: mocks.getUser,
      updateUser: mocks.updateUser,
      refreshSession: mocks.refreshSession,
    },
  },
}))

const password = 'fixture-password'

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
    mocks.updateUser.mockResolvedValue({ error: null })
    mocks.refreshSession.mockResolvedValue({ error: null })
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

  it('updates the password, clears the flag, refreshes, and opens the dashboard', async () => {
    const clearFlag = vi.fn().mockResolvedValue({ ok: true })
    vi.stubGlobal('fetch', clearFlag)
    render(<SetPasswordPage />)

    await submitPassword()

    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith('/dashboard'))
    expect(mocks.updateUser).toHaveBeenCalledExactlyOnceWith({ password })
    expect(clearFlag).toHaveBeenCalledExactlyOnceWith('/api/auth/clear-must-change', { method: 'POST' })
    expect(mocks.updateUser).toHaveBeenCalledBefore(clearFlag)
    expect(clearFlag).toHaveBeenCalledBefore(mocks.refreshSession)
  })

  it('retries completion without resubmitting an already updated password', async () => {
    const clearFlag = vi.fn()
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce({ ok: true })
    vi.stubGlobal('fetch', clearFlag)
    render(<SetPasswordPage />)

    await submitPassword()
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(mocks.router.replace).not.toHaveBeenCalled()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    })

    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith('/dashboard'))
    expect(mocks.updateUser).toHaveBeenCalledOnce()
    expect(clearFlag).toHaveBeenCalledTimes(2)
  })
})
