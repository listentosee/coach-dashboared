// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SettingsPage from './page'
import { TooltipProvider } from '@/components/ui/tooltip'

const mocks = vi.hoisted(() => ({
  router: { replace: vi.fn() },
  getUser: vi.fn(),
  from: vi.fn(),
  signInWithPassword: vi.fn(),
  updateUser: vi.fn(),
  resetCaptcha: vi.fn(),
}))

vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }))
vi.mock('@/lib/supabase/client', () => ({ supabase: { auth: mocks, from: mocks.from } }))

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

describe('SettingsPage password verification', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-user' } } })
    mocks.from.mockReturnValue({
      select: () => ({ eq: () => ({ single: async () => ({ data: { email: 'coach@example.invalid' } }) }) }),
    })
    vi.stubGlobal('alert', vi.fn())
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('requires a current token and clears it when the widget reports an error', async () => {
    await act(async () => { render(<TooltipProvider><SettingsPage /></TooltipProvider>) })
    const button = (screen.getByRole('button', { name: 'Change Password' }) as HTMLButtonElement)
    expect(button.disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Verify browser' }))
    expect(button.disabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Fail verification' }))
    expect(button.disabled).toBe(true)
    fireEvent.click(button)
    expect(mocks.signInWithPassword).not.toHaveBeenCalled()
    expect(mocks.updateUser).not.toHaveBeenCalled()
  })

  it('spends the token once for current-password verification and resets when it fails', async () => {
    mocks.signInWithPassword.mockResolvedValue({ error: new Error('wrong password fixture') })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await act(async () => { render(<TooltipProvider><SettingsPage /></TooltipProvider>) })
    fireEvent.change(screen.getByLabelText('Current Password'), { target: { value: 'old-password' } })
    fireEvent.change(screen.getByLabelText(/^New Password/), { target: { value: 'new-password' } })
    fireEvent.change(screen.getByLabelText('Confirm New Password'), { target: { value: 'new-password' } })
    fireEvent.click(screen.getByRole('button', { name: 'Verify browser' }))
    const button = (screen.getByRole('button', { name: 'Change Password' }) as HTMLButtonElement)
    await act(async () => {
      fireEvent.click(button)
      fireEvent.click(button)
    })

    expect(mocks.signInWithPassword).toHaveBeenCalledExactlyOnceWith({
      email: 'coach@example.invalid', password: 'old-password', options: { captchaToken: 'captcha-change-password' },
    })
    expect(mocks.updateUser).not.toHaveBeenCalled()
    expect(mocks.resetCaptcha).toHaveBeenCalledOnce()
    expect(button.disabled).toBe(true)
  })
})
