// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ProfilePage from './page'

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), reset: vi.fn(), alert: vi.fn(), replace: vi.fn() }))

vi.mock('next/navigation', () => ({
  useParams: () => ({ token: 'fixture-link' }),
  useRouter: () => ({ replace: mocks.replace }),
}))
vi.mock('@/components/auth/turnstile-widget', () => ({
  TurnstileWidget: React.forwardRef(function FixtureWidget(
    { action, onSuccess, onError }: { action: string, onSuccess: (token: string) => void, onError: () => void },
    ref,
  ) {
    const challengeNumber = React.useRef(0)
    React.useImperativeHandle(ref, () => ({ reset: () => mocks.reset(action) }))
    return <>
      <button type="button" onClick={() => onSuccess(`fixture-${action}-${++challengeNumber.current}`)}>Complete {action}</button>
      <button type="button" onClick={onError}>Fail {action}</button>
    </>
  }),
}))

describe('/update-profile Turnstile', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubGlobal('fetch', mocks.fetch)
    vi.stubGlobal('alert', mocks.alert)
    mocks.fetch.mockResolvedValueOnce(Response.json({
      data: { profile: {
        id: 'fixture', first_name: 'Fixture', last_name: 'Competitor', grade: '12',
        gender: 'prefer_not_to_say', race: 'other', ethnicity: 'not_hispanic', years_competing: 1,
        level_of_technology: 'pc', is_18_or_over: true, email_personal: 'participant@example.invalid',
      } },
      error: null,
    }))
  })
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('sends participation before save and requires a fresh token when a save validation error leaves the link active', async () => {
    render(<ProfilePage />)
    const save = await screen.findByRole('button', { name: 'Update Profile' }) as HTMLButtonElement
    const send = screen.getByRole('button', { name: 'Send for Signature' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    expect(send.disabled).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Complete send-participation' }))
    expect(send.disabled).toBe(false)
    expect(save.disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Fail send-participation' }))
    expect(send.disabled).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Complete send-participation' }))
    let finishRequest!: (response: Response) => void
    mocks.fetch.mockReturnValueOnce(new Promise<Response>(resolve => { finishRequest = resolve }))
    act(() => {
      fireEvent.click(send)
      fireEvent.click(send)
    })
    expect(mocks.fetch).toHaveBeenCalledTimes(2)
    expect(mocks.fetch.mock.calls[1][0]).toBe('/api/competitors/profile/fixture-link/send-participation')
    expect(JSON.parse(mocks.fetch.mock.calls[1][1].body)).toMatchObject({ captchaToken: 'fixture-send-participation-2' })
    await act(async () => finishRequest(Response.json({ data: { ok: true }, error: null })))
    expect(mocks.alert).toHaveBeenCalledOnce()
    expect(mocks.reset).toHaveBeenCalledExactlyOnceWith('send-participation')
    expect(send.disabled).toBe(true)
    expect(save.disabled).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Complete profile-update' }))
    expect(save.disabled).toBe(false)
    expect(send.disabled).toBe(true)
    mocks.fetch.mockResolvedValueOnce(Response.json({ data: null, error: { code: 'EMAIL_CONFLICT', message: 'Email already in use', details: { field: 'email_personal' } } }, { status: 409 }))
    fireEvent.submit(save.form!)
    await waitFor(() => expect(mocks.reset).toHaveBeenLastCalledWith('profile-update'))
    expect(mocks.fetch.mock.calls[2][0]).toBe('/api/competitors/profile/fixture-link/update')
    expect(JSON.parse(mocks.fetch.mock.calls[2][1].body)).toMatchObject({ captchaToken: 'fixture-profile-update-1' })
    expect(screen.getByRole('alert').textContent).toBe('This email is already associated with another account.')
    expect(save.disabled).toBe(true)
    await act(async () => fireEvent.submit(save.form!))
    expect(mocks.fetch).toHaveBeenCalledTimes(3)

    fireEvent.change(screen.getByDisplayValue('participant@example.invalid'), {
      target: { value: 'new-participant@example.invalid' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Complete profile-update' }))
    expect(save.disabled).toBe(false)
    mocks.fetch.mockResolvedValueOnce(Response.json({ data: { ok: true }, error: null }))
    fireEvent.submit(save.form!)
    expect(await screen.findByText('Your profile is saved')).toBeTruthy()
    expect(screen.queryByText('Set your password')).toBeNull()
    expect(mocks.replace).not.toHaveBeenCalled()
    expect(mocks.fetch.mock.calls[3][0]).toBe('/api/competitors/profile/fixture-link/update')
    expect(JSON.parse(mocks.fetch.mock.calls[3][1].body)).toMatchObject({
      captchaToken: 'fixture-profile-update-2',
      email_personal: 'new-participant@example.invalid',
    })
    expect(mocks.reset.mock.calls).toEqual([['send-participation'], ['profile-update'], ['profile-update']])
  })
})
