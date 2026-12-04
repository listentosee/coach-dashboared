// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import RegisterPage from './page'

const reset = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase/client', () => ({ supabase: { auth: { signInWithOtp: vi.fn() } } }))
vi.mock('@/components/auth/turnstile-widget', () => ({
  TurnstileWidget: React.forwardRef(function MockWidget({
    onSuccess, onExpire, onError,
  }: { onSuccess: (token: string) => void; onExpire: () => void; onError: () => void }, ref) {
    React.useImperativeHandle(ref, () => ({ reset }))
    return <>
      <button type="button" onClick={() => onSuccess('fixture-captcha')}>Solve verification</button>
      <button type="button" onClick={onExpire}>Expire verification</button>
      <button type="button" onClick={onError}>Fail verification</button>
    </>
  }),
}))

const email = 'fixture-coach@example.invalid'
const fee = 'K-12 public school in Inland Empire (fee waived)'
const organization = 'CA Education Institution (In IE Region)'
const schoolName = 'Fixture School'
const fetchMock = vi.fn()

function fillRegistration(shipping = 'Organization Address', experience = true) {
  fireEvent.change(screen.getByLabelText(/first name/i), { target: { value: 'Fixture' } })
  fireEvent.change(screen.getByLabelText(/last name/i), { target: { value: 'Coach' } })
  fireEvent.change(screen.getByLabelText(/coach email/i), { target: { value: email } })
  fireEvent.change(screen.getByLabelText(/school or organization name/i), { target: { value: `  ${schoolName}  ` } })
  fireEvent.click(screen.getByLabelText(organization))
  fireEvent.click(within(screen.getByRole('group', { name: /ship coins/i })).getByLabelText(shipping))
  fireEvent.click(screen.getByLabelText('No'))
  if (experience) fireEvent.click(screen.getByLabelText('Cyber Coach'))
  fireEvent.change(screen.getByLabelText(/registration fee option/i), { target: { value: fee } })
}

function submitButton() {
  return screen.getByRole<HTMLButtonElement>('button', { name: 'Send verification link' })
}

function solveVerification() {
  fireEvent.click(screen.getByRole('button', { name: 'Solve verification' }))
}

async function submit() {
  await act(async () => {
    fireEvent.click(submitButton())
  })
}

describe('coach registration form', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockResolvedValue(Response.json({ ok: true }))
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('disables submission until solved and after expiry or widget error', async () => {
    render(<RegisterPage />)
    fillRegistration()

    expect(submitButton().disabled).toBe(true)
    solveVerification()
    expect(submitButton().disabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Expire verification' }))
    expect(submitButton().disabled).toBe(true)
    solveVerification()
    fireEvent.click(screen.getByRole('button', { name: 'Fail verification' }))
    expect(submitButton().disabled).toBe(true)
    await submit()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('posts the registration data and one token and shows the existing success screen', async () => {
    render(<RegisterPage />)
    fillRegistration()
    solveVerification()

    await submit()

    expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: expect.any(String),
    })
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      firstName: 'Fixture',
      lastName: 'Coach',
      email,
      mobileNumber: '',
      schoolName,
      organizationType: organization,
      shipping: 'Organization Address',
      alternateAddress: { address: '', city: '', state: '', zip: '' },
      participated: 'No',
      experience: ['Cyber Coach'],
      feeOption: fee,
      comments: '',
      allStudentsOver18: false,
      liveScanCompleted: false,
      mandatedReporterCompleted: false,
      captchaToken: 'fixture-captcha',
    })
    expect(screen.getByText('Check your email')).toBeTruthy()
    expect(reset).toHaveBeenCalledOnce()
  })

  it.each(['', '   '])('refuses a school name of %j before sending the form', async value => {
    render(<RegisterPage />)
    fillRegistration()
    fireEvent.change(screen.getByLabelText(/school or organization name/i), { target: { value } })
    solveVerification()

    await submit()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toBe('Enter the school or organization name.')
  })

  it('clears and resets a failed attempt without losing the registration data', async () => {
    fetchMock.mockResolvedValue(Response.json({ error: 'fixture server detail' }, { status: 403 }))
    render(<RegisterPage />)
    fillRegistration()
    solveVerification()

    await submit()

    expect(screen.getByText(/verification failed/i)).toBeTruthy()
    expect(submitButton().disabled).toBe(true)
    expect(screen.getByLabelText<HTMLInputElement>(/coach email/i).value).toBe(email)
    expect(reset).toHaveBeenCalledOnce()
  })

  it('does not reuse the token on concurrent form submissions', async () => {
    let finish!: (value: Response) => void
    fetchMock.mockReturnValue(new Promise<Response>((resolve) => { finish = resolve }))
    render(<RegisterPage />)
    fillRegistration()
    solveVerification()
    const form = submitButton().form!

    await act(async () => {
      fireEvent.submit(form)
      fireEvent.submit(form)
    })

    expect(fetchMock).toHaveBeenCalledOnce()
    await act(async () => finish(Response.json({ ok: true })))
  })

  it('requires and includes an alternate address only for Other shipping', async () => {
    render(<RegisterPage />)
    fillRegistration('Other')
    solveVerification()

    await submit()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.getByText('Enter an address.')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('Address'), { target: { value: 'Fixture address' } })
    fireEvent.change(screen.getByLabelText('City'), { target: { value: 'Fixture city' } })
    fireEvent.change(screen.getByLabelText('State/Province'), { target: { value: 'CA' } })
    fireEvent.change(screen.getByLabelText('ZIP/Postal code'), { target: { value: '00001' } })

    await submit()
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).alternateAddress).toEqual({
      address: 'Fixture address', city: 'Fixture city', state: 'CA', zip: '00001',
    })
  })

  it('requires at least one experience option', async () => {
    render(<RegisterPage />)
    fillRegistration('Organization Address', false)
    solveVerification()

    await submit()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.getByText('Select at least one experience option.')).toBeTruthy()
  })
})
