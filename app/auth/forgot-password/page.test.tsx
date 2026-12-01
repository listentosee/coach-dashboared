// @vitest-environment happy-dom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ForgotPasswordPage from './page';

const email = 'fixture@example.invalid';
const confirmation = "If an account exists for that email, we've sent a reset link.";

async function submitEmail(value: string) {
  fireEvent.change(screen.getByLabelText('Email address'), { target: { value } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }));
  });
}

describe('forgot password', () => {
  afterEach(() => {
    cleanup();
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
      body: JSON.stringify({ email }),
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

  it('checks email format before requesting a reset', async () => {
    const fetchReset = vi.fn();
    vi.stubGlobal('fetch', fetchReset);
    render(<ForgotPasswordPage />);

    await submitEmail('invalid');

    expect(screen.getByText('Enter a valid email address.')).toBeTruthy();
    expect(fetchReset).not.toHaveBeenCalled();
  });
});
