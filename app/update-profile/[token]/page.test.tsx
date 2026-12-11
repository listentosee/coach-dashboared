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

  it('loads the agreement challenge only after Send, sends once it passes, and requires a fresh save token after a save validation error', async () => {
    render(<ProfilePage />)
    const save = await screen.findByRole('button', { name: 'Update Profile' }) as HTMLButtonElement
    const send = screen.getByRole('button', { name: 'Send for Signature' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    expect(send.disabled).toBe(false)
    expect(screen.queryByRole('button', { name: 'Complete send-participation' })).toBeNull()

    fireEvent.click(send)
    expect(send.textContent).toBe('Verifying…')
    expect(send.disabled).toBe(true)
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Fail send-participation' }))
    expect(mocks.fetch).toHaveBeenCalledTimes(1)

    let finishRequest!: (response: Response) => void
    mocks.fetch.mockReturnValueOnce(new Promise<Response>(resolve => { finishRequest = resolve }))
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Complete send-participation' }))
      fireEvent.click(screen.getByRole('button', { name: 'Complete send-participation' }))
    })
    expect(mocks.fetch).toHaveBeenCalledTimes(2)
    expect(mocks.fetch.mock.calls[1][0]).toBe('/api/competitors/profile/fixture-link/send-participation')
    expect(JSON.parse(mocks.fetch.mock.calls[1][1].body)).toMatchObject({ captchaToken: 'fixture-send-participation-1' })
    await act(async () => finishRequest(Response.json({ data: { ok: true }, error: null })))
    expect(mocks.alert).toHaveBeenCalledOnce()
    expect(screen.queryByRole('button', { name: 'Complete send-participation' })).toBeNull()
    expect(send.textContent).toBe('Send for Signature')
    expect(send.disabled).toBe(false)
    expect(save.disabled).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Complete profile-update' }))
    expect(save.disabled).toBe(false)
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
    expect(mocks.reset.mock.calls).toEqual([['profile-update'], ['profile-update']])
  })

  it.each([
    ['a signed agreement is on file', { is_18_or_over: true, participation_agreement_date: '2026-12-01T00:00:00Z' }],
    ['the participant is under 18', { is_18_or_over: false, parent_name: 'Fixture Parent', parent_email: 'parent@example.invalid' }],
  ])('offers no agreement send or challenge when %s', async (_label, overrides) => {
    mocks.fetch.mockReset()
    mocks.fetch.mockResolvedValueOnce(Response.json({
      data: { profile: {
        id: 'fixture', first_name: 'Fixture', last_name: 'Competitor', grade: '12',
        gender: 'prefer_not_to_say', race: 'other', ethnicity: 'not_hispanic', years_competing: 1,
        level_of_technology: 'pc', email_personal: 'participant@example.invalid', ...overrides,
      } },
      error: null,
    }))
    render(<ProfilePage />)
    await screen.findByRole('button', { name: 'Update Profile' })
    expect(screen.queryByRole('button', { name: 'Send for Signature' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Complete send-participation' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Complete profile-update' })).toBeTruthy()
  })
})
