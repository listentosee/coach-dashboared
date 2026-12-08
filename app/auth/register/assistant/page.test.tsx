// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AssistantRegisterPage from './page'

const reset = vi.hoisted(() => vi.fn())
vi.mock('@/components/auth/turnstile-widget', () => ({
  TurnstileWidget: React.forwardRef(function MockWidget({
    onSuccess,
  }: { onSuccess: (token: string) => void }, ref) {
    React.useImperativeHandle(ref, () => ({ reset }))
    return <button type="button" onClick={() => onSuccess('fixture-captcha')}>Solve verification</button>
  }),
}))

const email = 'fixture+assistant@example.invalid'
const fetchMock = vi.fn()

async function send() {
  fireEvent.click(screen.getByRole('button', { name: 'Solve verification' }))
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send verification link' }))
  })
}

describe('assistant coach registration page', () => {
  beforeEach(() => {
    fetchMock.mockReset().mockResolvedValue(new Response(null, { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    window.location.hash = new URLSearchParams({ email }).toString()
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    window.location.hash = ''
  })

  it('asks only for names, phone and the safeguard answers, with the invited email filled in and locked', () => {
    render(<AssistantRegisterPage />)

    const emailField = screen.getByLabelText<HTMLInputElement>(/email/i)
    expect(emailField.value).toBe(email)
    expect(emailField.readOnly).toBe(true)
    expect(screen.getByLabelText(/first name/i)).toBeTruthy()
    expect(screen.getByLabelText(/last name/i)).toBeTruthy()
    expect(screen.getByLabelText(/mobile number/i)).toBeTruthy()
    expect(screen.getByLabelText(/over 18/i)).toBeTruthy()
    expect(screen.getByLabelText(/completed a Live Scan/i)).toBeTruthy()
    expect(screen.getByLabelText(/Mandated Reporter training/i)).toBeTruthy()
    for (const absent of [/organization type/i, /school name/i, /registration fee/i, /experience/i, /comments/i]) {
      expect(screen.queryByText(absent)).toBeNull()
    }
  })

  it('posts the short answers to the shared sign-up route', async () => {
    render(<AssistantRegisterPage />)
    fireEvent.change(screen.getByLabelText(/first name/i), { target: { value: 'Fixture' } })
    fireEvent.change(screen.getByLabelText(/last name/i), { target: { value: 'Assistant' } })
    fireEvent.click(screen.getByLabelText(/completed a Live Scan/i))
    fireEvent.click(screen.getByLabelText(/Mandated Reporter training/i))
    await send()

    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/auth/register')
    expect(JSON.parse(init.body)).toEqual({
      assistant: true, firstName: 'Fixture', lastName: 'Assistant', email, mobileNumber: '',
      allStudentsOver18: false, liveScanCompleted: true, mandatedReporterCompleted: true,
      captchaToken: 'fixture-captcha',
    })
    expect(screen.getByText('Check your email')).toBeTruthy()
  })

  it('blocks sending until the safeguards are answered', async () => {
    render(<AssistantRegisterPage />)
    fireEvent.change(screen.getByLabelText(/first name/i), { target: { value: 'Fixture' } })
    fireEvent.change(screen.getByLabelText(/last name/i), { target: { value: 'Assistant' } })
    await send()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.getAllByRole('alert').length).toBe(2)
  })

  it('tells the assistant to ask for a new invitation when it is closed', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 410 }))
    render(<AssistantRegisterPage />)
    fireEvent.change(screen.getByLabelText(/first name/i), { target: { value: 'Fixture' } })
    fireEvent.change(screen.getByLabelText(/last name/i), { target: { value: 'Assistant' } })
    fireEvent.click(screen.getByLabelText(/over 18/i))
    await send()

    expect(screen.getByRole('alert').textContent).toBe('This invitation is no longer open. Ask your head coach to send it again.')
  })

  it('leaves the email editable when the link carries no address', () => {
    window.location.hash = ''
    render(<AssistantRegisterPage />)

    const emailField = screen.getByLabelText<HTMLInputElement>(/email/i)
    expect(emailField.value).toBe('')
    expect(emailField.readOnly).toBe(false)
  })
})
