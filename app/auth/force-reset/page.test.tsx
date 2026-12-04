// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ForceResetPage from './page'

const mocks = vi.hoisted(() => ({
  router: { replace: vi.fn() },
  getUser: vi.fn(),
  refreshSession: vi.fn(),
  resetCaptcha: vi.fn(),
}))

vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }))
vi.mock('@/lib/supabase/client', () => ({ supabase: { auth: mocks } }))

vi.mock('@/components/auth/turnstile-widget', () => ({
  TurnstileWidget: React.forwardRef<unknown, {
    action: string
    onSuccess: (token: string) => void
    onExpire: () => void
    onError: () => void
  }>(function MockTurnstile({ action, onSuccess, onExpire, onError }, ref) {
    React.useImperativeHandle(ref, () => ({ reset: mocks.resetCaptcha }))
    return (
      <>
        <button type="button" onClick={() => onSuccess('captcha-' + action)}>Verify browser</button>
        <button type="button" onClick={onExpire}>Expire verification</button>
        <button type="button" onClick={onError}>Fail verification</button>
      </>
    )
  }),
}))

describe('ForceResetPage verification', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.getUser.mockResolvedValue({ data: { user: { email: 'coach@example.invalid' } } })
    mocks.refreshSession.mockResolvedValue({ data: { session: {} }, error: null })
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('keeps the update disabled without a current token', async () => {
    const save = vi.fn()
    vi.stubGlobal('fetch', save)
    render(<ForceResetPage />)
    const button = await screen.findByRole('button', { name: 'Update Password' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Verify browser' }))
    expect(button.disabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Expire verification' }))
    expect(button.disabled).toBe(true)
    fireEvent.click(button)
    expect(save).not.toHaveBeenCalled()
  })

  it('forwards one token and resets verification after a failed update', async () => {
    const save = vi.fn().mockResolvedValue(Response.json({ data: null, error: { code: 'FIXTURE_ERROR', message: 'Fixture' } }, { status: 400 }))
    vi.stubGlobal('fetch', save)
    render(<ForceResetPage />)
    fireEvent.change(await screen.findByPlaceholderText('New password'), { target: { value: 'fixture-password' } })
    fireEvent.change(screen.getByPlaceholderText('Confirm new password'), { target: { value: 'fixture-password' } })
    fireEvent.click(screen.getByRole('button', { name: 'Verify browser' }))
    const button = (screen.getByRole('button', { name: 'Update Password' }) as HTMLButtonElement)
    await act(async () => {
      fireEvent.click(button)
      fireEvent.click(button)
    })
    expect(save).toHaveBeenCalledExactlyOnceWith('/api/auth/set-password', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'fixture-password', captchaToken: 'captcha-set-password' }),
    })
    expect(mocks.resetCaptcha).toHaveBeenCalledOnce()
    expect(button.disabled).toBe(true)
  })
})
