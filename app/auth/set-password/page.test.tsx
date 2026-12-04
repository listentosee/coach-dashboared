// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SetPasswordPage from './page'

const mocks = vi.hoisted(() => ({
  router: { replace: vi.fn() },
  documentReplace: vi.fn(),
  getUser: vi.fn(),
  readProfile: vi.fn(),
  refreshSession: vi.fn(),
  resetCaptcha: vi.fn(),
  nextToken: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => mocks.router,
}))

vi.mock('@/lib/supabase/client', () => ({
  supabase: {
    from: () => ({ select: () => ({ eq: () => ({ single: mocks.readProfile }) }) }),
    auth: {
      getUser: mocks.getUser,
      refreshSession: mocks.refreshSession,
    },
  },
}))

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
        <button type="button" onClick={() => onSuccess(mocks.nextToken(action))}>Verify browser</button>
        <button type="button" onClick={onExpire}>Expire verification</button>
        <button type="button" onClick={onError}>Fail verification</button>
      </>
    )
  }),
}))

const password = 'fixture-password'
const captchaToken = 'captcha-set-password'
const passwordRequest = {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ password, captchaToken }),
}

async function submitPassword() {
  fireEvent.change(await screen.findByLabelText('New password'), { target: { value: password } })
  fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: password } })
  fireEvent.click(screen.getByRole('button', { name: 'Verify browser' }))
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Set password' }))
  })
}

describe('SetPasswordPage', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.nextToken.mockImplementation((action: string) => 'captcha-' + action)
    window.history.replaceState({}, '', '/auth/set-password')
    vi.spyOn(window.location, 'replace').mockImplementation(mocks.documentReplace)
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-user' } }, error: null })
    mocks.readProfile.mockResolvedValue({ data: { coach_registration_pending: false, must_change_password: true }, error: null })
    mocks.refreshSession.mockResolvedValue({ data: { session: { access_token: 'fixture' } }, error: null })
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('redirects a visitor without a session to login', async () => {
    mocks.getUser.mockResolvedValueOnce({ data: { user: null }, error: null })
    render(<SetPasswordPage />)

    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith('/auth/login'))
    expect(screen.queryByLabelText('New password')).toBeNull()
  })

  it('returns to the dashboard when the profile password flag is clear', async () => {
    mocks.readProfile.mockResolvedValueOnce({ data: { must_change_password: false }, error: null })
    render(<SetPasswordPage />)

    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith('/dashboard'))
    expect(screen.queryByLabelText('New password')).toBeNull()
  })

  it('blocks password writes without a token, including after expiry or error', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    render(<SetPasswordPage />)
    const submit = await screen.findByRole('button', { name: 'Set password' }) as HTMLButtonElement
    const form = submit.form!
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: password } })
    fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: password } })
    expect(submit.disabled).toBe(true)
    for (const event of ['Expire verification', 'Fail verification']) {
      fireEvent.click(screen.getByRole('button', { name: 'Verify browser' }))
      expect(submit.disabled).toBe(false)
      fireEvent.click(screen.getByRole('button', { name: event }))
      expect(submit.disabled).toBe(true)
      fireEvent.submit(form)
    }
    expect(fetch).not.toHaveBeenCalled()
  })

  it('uses a single token only once for simultaneous form submissions', async () => {
    let finish: (response: Response) => void = () => {}
    const save = vi.fn(() => new Promise<Response>(resolve => { finish = resolve }))
    vi.stubGlobal('fetch', save)
    render(<SetPasswordPage />)
    fireEvent.change(await screen.findByLabelText('New password'), { target: { value: password } })
    fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: password } })
    fireEvent.click(screen.getByRole('button', { name: 'Verify browser' }))
    const form = (screen.getByRole('button', { name: 'Set password' }) as HTMLButtonElement).form!
    act(() => {
      fireEvent.submit(form)
      fireEvent.submit(form)
    })
    expect(save).toHaveBeenCalledExactlyOnceWith('/api/auth/set-password', passwordRequest)
    await act(async () => finish(Response.json({ data: { success: true }, error: null })))
    expect(mocks.resetCaptcha).toHaveBeenCalledOnce()
  })

  it('posts the password to the server, refreshes, and opens the dashboard', async () => {
    const savePassword = vi.fn().mockResolvedValue(Response.json({ data: { success: true }, error: null }))
    vi.stubGlobal('fetch', savePassword)
    render(<SetPasswordPage />)

    await submitPassword()

    await waitFor(() => expect(mocks.documentReplace).toHaveBeenCalledWith('/dashboard'))
    expect(savePassword).toHaveBeenCalledExactlyOnceWith('/api/auth/set-password', passwordRequest)
    expect(savePassword).toHaveBeenCalledBefore(mocks.refreshSession)
  })

  it('starts a fresh dashboard request after refreshing the session', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ data: { success: true }, error: null })))
    render(<SetPasswordPage />)

    await submitPassword()

    expect(mocks.documentReplace).toHaveBeenCalledExactlyOnceWith('/dashboard')
    expect(mocks.refreshSession).toHaveBeenCalledBefore(mocks.documentReplace)
    expect(mocks.router.replace).not.toHaveBeenCalled()
  })

  it('resets the widget after the password succeeds and an asynchronous refresh completes', async () => {
    let finishRefresh: (value: { data: { session: object }; error: null }) => void = () => {}
    mocks.refreshSession.mockImplementationOnce(() => new Promise(resolve => { finishRefresh = resolve }))
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ data: { success: true }, error: null })))
    render(<SetPasswordPage />)

    await submitPassword()
    expect(mocks.refreshSession).toHaveBeenCalledOnce()
    await act(async () => finishRefresh({ data: { session: {} }, error: null }))

    expect(mocks.resetCaptcha).toHaveBeenCalledOnce()
    expect(mocks.documentReplace).toHaveBeenCalledWith('/dashboard')
  })

  it('finalizes a new coach after refreshing and proceeds if finalize fails', async () => {
    window.history.replaceState({}, '', '/auth/set-password?new=1')
    mocks.readProfile.mockResolvedValueOnce({ data: { coach_registration_pending: true, must_change_password: true }, error: null })
    const requests = vi.fn()
      .mockResolvedValueOnce(Response.json({ data: { success: true }, error: null }))
      .mockResolvedValueOnce(Response.json({ data: null, error: { code: 'FIXTURE_ERROR', message: 'Fixture' } }, { status: 500 }))
    vi.stubGlobal('fetch', requests)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      render(<SetPasswordPage />)
      await submitPassword()

      expect(requests).toHaveBeenNthCalledWith(2, '/api/coaches/register', expect.objectContaining({ method: 'POST' }))
      expect(mocks.refreshSession.mock.invocationCallOrder[0]).toBeLessThan(requests.mock.invocationCallOrder[1])
      expect(requests).toHaveBeenCalledBefore(mocks.documentReplace)
      expect(warn).toHaveBeenCalledWith('Could not finalize coach registration')
      expect(mocks.documentReplace).toHaveBeenCalledWith('/dashboard')
    } finally {
      warn.mockRestore()
    }
  })

  it('retries a failed save with the password still in the form', async () => {
    const savePassword = vi.fn()
      .mockResolvedValueOnce(Response.json({ data: null, error: { code: 'FIXTURE_ERROR', message: 'Fixture' } }, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ data: { success: true }, error: null }))
    vi.stubGlobal('fetch', savePassword)
    render(<SetPasswordPage />)

    await submitPassword()
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(mocks.router.replace).not.toHaveBeenCalled()
    expect(mocks.resetCaptcha).toHaveBeenCalledOnce()
    expect((screen.getByRole('button', { name: 'Set password' }) as HTMLButtonElement).disabled).toBe(true)
    mocks.nextToken.mockReturnValueOnce('captcha-set-password-retry')
    fireEvent.click(screen.getByRole('button', { name: 'Verify browser' }))

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Set password' }))
    })

    await waitFor(() => expect(mocks.documentReplace).toHaveBeenCalledWith('/dashboard'))
    expect(savePassword).toHaveBeenCalledTimes(2)
    expect(savePassword).toHaveBeenNthCalledWith(2, '/api/auth/set-password', {
      ...passwordRequest,
      body: JSON.stringify({ password, captchaToken: 'captcha-set-password-retry' }),
    })
  })

  it('opens login when the password was saved but the session must be recreated', async () => {
    const savePassword = vi.fn().mockResolvedValue(Response.json({ data: { success: true, requiresSignIn: true }, error: null }))
    vi.stubGlobal('fetch', savePassword)
    render(<SetPasswordPage />)

    await submitPassword()

    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith('/auth/login'))
    expect(mocks.refreshSession).not.toHaveBeenCalled()
  })

  it('carries a new registration into the manual sign-in fallback', async () => {
    window.history.replaceState({}, '', '/auth/set-password?new=1')
    mocks.readProfile.mockResolvedValueOnce({ data: { coach_registration_pending: true, must_change_password: true }, error: null })
    const savePassword = vi.fn().mockResolvedValue(Response.json({ data: { success: true, requiresSignIn: true }, error: null }))
    vi.stubGlobal('fetch', savePassword)
    render(<SetPasswordPage />)

    await submitPassword()

    expect(mocks.router.replace).toHaveBeenCalledWith('/auth/login?finishRegistration=1')
    expect(savePassword).toHaveBeenCalledExactlyOnceWith('/api/auth/set-password', passwordRequest)
  })
})
