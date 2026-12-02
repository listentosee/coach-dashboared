// @vitest-environment happy-dom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ForgotPasswordPage from './page';

const resetCaptcha = vi.hoisted(() => vi.fn());
vi.mock('@/components/auth/turnstile-widget', async () => {
  const { forwardRef, useImperativeHandle } = await import('react');
  return {
    TurnstileWidget: forwardRef<{ reset: () => void }, {
      onSuccess: (token: string) => void;
      onExpire?: () => void;
    }>(function TestTurnstile({ onSuccess, onExpire }, ref) {
      useImperativeHandle(ref, () => ({ reset: resetCaptcha }));
      return (
        <>
          <button type="button" onClick={() => onSuccess('fixture-captcha')}>Solve CAPTCHA</button>
          <button type="button" onClick={onExpire}>Expire CAPTCHA</button>
        </>
      );
    }),
  };
});

const email = 'fixture@example.invalid';
const confirmation = "If an account exists for that email, we've sent a reset link.";

async function submitEmail(value: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Solve CAPTCHA' }));
  fireEvent.change(screen.getByLabelText('Email address'), { target: { value } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }));
  });
}

describe('forgot password', () => {
  afterEach(() => {
    cleanup();
    resetCaptcha.mockClear();
    vi.unstubAllGlobals();
  });

  it('requests an email through the app and shows a generic confirmation', async () => {
    const fetchReset = vi.fn().mockResolvedValue(Response.json({ ok: true }, { status: 202 }));
    vi.stubGlobal('fetch', fetchReset);
    render(<ForgotPasswordPage />);

    await submitEmail(email);

    expect(fetchReset).toHaveBeenCalledExactlyOnceWith('/api/auth/forgot-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, captchaToken: 'fixture-captcha' }),
    });
    expect(screen.getByText(confirmation)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to sign in' }).getAttribute('href')).toBe('/auth/login');
  });

  it('shows the same confirmation when the request fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Fixture provider failure')));
    render(<ForgotPasswordPage />);

    await submitEmail(email);

    expect(screen.getByText(confirmation)).toBeTruthy();
    expect(screen.queryByText('Fixture provider failure')).toBeNull();
  });

  it('keeps the form open and clears the token after a CAPTCHA rejection', async () => {
    const fetchReset = vi.fn().mockResolvedValue(Response.json({ error: 'Fixture detail' }, { status: 403 }));
    vi.stubGlobal('fetch', fetchReset);
    render(<ForgotPasswordPage />);

    const button = screen.getByRole('button', { name: 'Send reset link' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    await submitEmail(email);

    expect(resetCaptcha).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).toBe('Verification failed. Please try again.');
    expect(screen.queryByText(confirmation)).toBeNull();
    expect(screen.queryByText('Fixture detail')).toBeNull();
  });

  it('checks email format before requesting a reset', async () => {
    const fetchReset = vi.fn();
    vi.stubGlobal('fetch', fetchReset);
    render(<ForgotPasswordPage />);

    await submitEmail('invalid');

    expect(screen.getByText('Enter a valid email address.')).toBeTruthy();
    expect(fetchReset).not.toHaveBeenCalled();
  });
});
