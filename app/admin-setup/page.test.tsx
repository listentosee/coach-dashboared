// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AdminSetupPage from './page'

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), reset: vi.fn() }))

vi.mock('next/navigation', () => {
  const params = new URLSearchParams({ hash: 'fixture-hash' })
  return { useSearchParams: () => params }
})
vi.mock('@/components/auth/turnstile-widget', () => ({
  TurnstileWidget: React.forwardRef(function FixtureWidget(
    { action, onSuccess, onExpire }: { action: string, onSuccess: (token: string) => void, onExpire: () => void },
    ref,
  ) {
    React.useImperativeHandle(ref, () => ({ reset: mocks.reset }))
    return <>
      <button type="button" onClick={() => onSuccess('fixture-admin-captcha')}>Complete {action}</button>
      <button type="button" onClick={onExpire}>Expire {action}</button>
    </>
  }),
}))

describe('/admin-setup Turnstile', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubGlobal('fetch', mocks.fetch)
    mocks.fetch.mockResolvedValueOnce(Response.json({ ok: true }))
  })
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('requires a fresh token and resets after a failed request', async () => {
    render(<AdminSetupPage />)
    const submit = await screen.findByRole('button', { name: 'Create System Administrator' }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Complete admin-setup' }))
    expect(submit.disabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Expire admin-setup' }))
    expect(submit.disabled).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Complete admin-setup' }))
    let finishRequest!: (response: Response) => void
    mocks.fetch.mockReturnValueOnce(new Promise<Response>(resolve => { finishRequest = resolve }))
    const form = submit.form!
    act(() => {
      fireEvent.submit(form)
      fireEvent.submit(form)
    })
    expect(mocks.fetch).toHaveBeenCalledTimes(2)
    expect(mocks.fetch.mock.calls[1][0]).toBe('/api/admin/create-admin')
    expect(JSON.parse(mocks.fetch.mock.calls[1][1].body)).toMatchObject({ captchaToken: 'fixture-admin-captcha' })

    await act(async () => finishRequest(Response.json({ data: null, error: { code: 'VERIFICATION_FAILED', message: 'Fixture rejected' } }, { status: 403 })))
    await waitFor(() => expect(mocks.reset).toHaveBeenCalledOnce())
    expect(screen.getByText('Fixture rejected')).toBeTruthy()
    expect(submit.disabled).toBe(true)
  })
})
