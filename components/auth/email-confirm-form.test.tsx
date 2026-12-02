// @vitest-environment happy-dom
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EmailConfirmForm } from './email-confirm-form'

vi.mock('@marsidev/react-turnstile', async () => {
  const { forwardRef } = await import('react')
  return {
    Turnstile: forwardRef<unknown, {
      options: { action: string };
      onSuccess: (token: string) => void;
      onExpire: () => void;
      onError: () => void;
    }>(function MockTurnstile({ options, onSuccess, onExpire, onError }, _ref) {
      return (
        <div aria-label={options.action}>
          <input type="hidden" name="cf-turnstile-response" value="fixture-provider-field" readOnly />
          <button type="button" onClick={() => onSuccess('fixture-captcha')}>Solve challenge</button>
          <button type="button" onClick={onExpire}>Expire challenge</button>
          <button type="button" onClick={onError}>Fail challenge</button>
        </div>
      )
    }),
  }
})

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_TURNSTILE_SITE_KEY', 'fixture-site-key')
})

afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
})

function renderForm(retry = false) {
  render(<EmailConfirmForm tokenHash="fixture-email-token" type="email" next="/auth/set-password?new=1" retry={retry} />)
  const submit = screen.getByRole<HTMLButtonElement>('button', { name: 'Confirm email' })
  return { submit, form: submit.form! }
}

function solveChallenge() {
  fireEvent.click(screen.getByRole('button', { name: 'Solve challenge' }))
}

describe('email confirmation form', () => {
  it('requires a challenge result and includes exactly the four native POST fields', () => {
    const { submit, form } = renderForm()

    expect(submit.disabled).toBe(true)
    expect(fireEvent.submit(form)).toBe(false)
    expect(screen.getByLabelText('confirm-email')).toBeTruthy()

    solveChallenge()

    expect(submit.disabled).toBe(false)
    expect(form.getAttribute('action')).toBe('/auth/confirm/verify')
    expect(form.method).toBe('post')
    expect(Object.fromEntries(new FormData(form))).toEqual({
      token_hash: 'fixture-email-token',
      type: 'email',
      next: '/auth/set-password?new=1',
      captchaToken: 'fixture-captcha',
    })
  })

  it('blocks another submit synchronously and keeps the token successful for serialization', () => {
    const { submit, form } = renderForm()
    solveChallenge()

    act(() => {
      expect(fireEvent.submit(form)).toBe(true)
      expect(fireEvent.submit(form)).toBe(false)
    })

    expect(submit.disabled).toBe(true)
    expect(new FormData(form).get('captchaToken')).toBe('fixture-captcha')
  })

  it.each(['Expire challenge', 'Fail challenge'])('clears a token after %s', (callback) => {
    const { submit, form } = renderForm()
    solveChallenge()

    fireEvent.click(screen.getByRole('button', { name: callback }))

    expect(submit.disabled).toBe(true)
    expect(new FormData(form).get('captchaToken')).toBe('')
    expect(fireEvent.submit(form)).toBe(false)
  })

  it('shows the retry and no-JavaScript instructions with a fresh unsolved challenge', () => {
    const { submit, form } = renderForm(true)

    expect(screen.getByRole('alert').textContent).toBe('Verification failed. Try again.')
    const html = renderToStaticMarkup(<EmailConfirmForm tokenHash="fixture-email-token" type="email" next="" retry />)
    expect(html).toMatch(/<noscript>.*JavaScript is required to complete this verification\..*<\/noscript>/)
    expect(submit.disabled).toBe(true)
    expect(new FormData(form).get('captchaToken')).toBe('')
  })
})
