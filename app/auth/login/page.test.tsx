// @vitest-environment happy-dom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LoginPage from './page';

const mocks = vi.hoisted(() => ({
  router: { push: vi.fn() },
  signInWithPassword: vi.fn(),
  readProfile: vi.fn(),
  resetCaptcha: vi.fn(),
  callbackError: null as string | null,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => mocks.router,
  useSearchParams: () => new URLSearchParams(mocks.callbackError ? { error: mocks.callbackError } : undefined),
}));
vi.mock('@/lib/supabase/client', () => ({
  supabase: {
    auth: { signInWithPassword: mocks.signInWithPassword },
    from: () => ({ select: () => ({ eq: () => ({ single: mocks.readProfile }) }) }),
  },
}));
vi.mock('@/components/auth/turnstile-widget', async () => {
  const { forwardRef, useImperativeHandle } = await import('react');
  return {
    TurnstileWidget: forwardRef<{ reset: () => void }, {
      onSuccess: (token: string) => void;
      onExpire?: () => void;
    }>(function TestTurnstile({ onSuccess, onExpire }, ref) {
      useImperativeHandle(ref, () => ({ reset: mocks.resetCaptcha }));
      return (
        <>
          <button type="button" onClick={() => onSuccess('fixture-captcha')}>Solve CAPTCHA</button>
          <button type="button" onClick={onExpire}>Expire CAPTCHA</button>
        </>
      );
    }),
  };
});


describe('login after coach password setup', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.callbackError = null;
    window.history.replaceState({}, '', '/auth/login');
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('prefills a game handle from the fragment and preserves the query when clearing it', () => {
    window.history.replaceState({}, '', '/auth/login?finishRegistration=1#handle=cg-ab2cd3');
    render(<LoginPage />);

    expect((screen.getByLabelText('Email or game handle') as HTMLInputElement).value).toBe('cg-ab2cd3');
    expect(window.location.hash).toBe('');
    expect(window.location.search).toBe('?finishRegistration=1');
  });

  it('links to account registration and password recovery', () => {
    render(<LoginPage />);

    expect(screen.getByRole('link', { name: 'create a new account' }).getAttribute('href')).toBe('/auth/register');
    expect(screen.getByRole('link', { name: 'Forgot password?' }).getAttribute('href')).toBe('/auth/forgot-password');
  });

  it('shows the link error and a password recovery action', () => {
    mocks.callbackError = 'auth_callback_failed';
    render(<LoginPage />);

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('That link expired or was already used. Request a new one.');
    expect(screen.getByRole('link', { name: 'Request a new one.' }).getAttribute('href')).toBe('/auth/forgot-password');
  });

  it('omits the link error for other query values', () => {
    mocks.callbackError = 'other';
    render(<LoginPage />);

    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('requires a fresh token after a failed sign-in and clears an expired token', async () => {
    mocks.signInWithPassword.mockResolvedValue({ error: new Error('Fixture wrong password') });
    render(<LoginPage />);

    const button = screen.getByRole('button', { name: 'Sign in' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Solve CAPTCHA' }));
    expect(button.disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Expire CAPTCHA' }));
    expect(button.disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Solve CAPTCHA' }));
    fireEvent.change(screen.getByLabelText('Email or game handle'), { target: { value: 'fixture@example.invalid' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'fixture-password' } });
    const form = button.closest('form')!;
    await act(async () => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });

    expect(mocks.signInWithPassword).toHaveBeenCalledExactlyOnceWith({
      email: 'fixture@example.invalid', password: 'fixture-password', options: { captchaToken: 'fixture-captcha' },
    });
    expect(mocks.resetCaptcha).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(true);
  });

  it.each([
    { query: '?finishRegistration=1', pending: true, calls: 1 },
    { query: '?finishRegistration=1', pending: false, calls: 0 },
    { query: '', pending: true, calls: 0 },
  ])('only resumes a requested, pending registration ($query, $pending)', async ({ query, pending, calls }) => {
    window.history.replaceState({}, '', `/auth/login${query}`);
    mocks.signInWithPassword.mockResolvedValue({
      error: null,
      data: { user: { id: "fixture-user" } },
    });
    mocks.readProfile.mockResolvedValue({ data: { coach_registration_pending: pending, must_change_password: false }, error: null });
    const requests = vi.fn().mockResolvedValue(Response.json({ success: true }));
    vi.stubGlobal('fetch', requests);
    render(<LoginPage />);

    fireEvent.click(screen.getByRole('button', { name: 'Solve CAPTCHA' }));
    fireEvent.change(screen.getByLabelText('Email or game handle'), { target: { value: 'fixture@example.invalid' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'fixture-password' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    });

    expect(requests).toHaveBeenCalledTimes(calls);
    if (calls) expect(requests).toHaveBeenCalledWith('/api/coaches/register', expect.objectContaining({ method: 'POST' }));
    expect(mocks.router.push).toHaveBeenCalledWith('/dashboard');
  });

  it.each(['CG-AB2CD3', 'cg-ab2cd3 ', 'cg-ab2cd3@cyber-guild.org', 'CG-AB2CD3@CYBER-GUILD.ORG'])(
    'signs a student in using a handle identity (%s)',
    async (input) => {
      window.history.replaceState({}, '', '/auth/login?finishRegistration=1');
      mocks.signInWithPassword.mockResolvedValue({
        error: null,
        data: { user: { id: 'student-fixture', app_metadata: { account_type: 'student' } } },
      });
      render(<LoginPage />);

      fireEvent.click(screen.getByRole('button', { name: 'Solve CAPTCHA' }));
      fireEvent.change(screen.getByLabelText('Email or game handle'), { target: { value: input } });
      fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'fixture-password' } });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
      });

      expect(mocks.signInWithPassword).toHaveBeenCalledExactlyOnceWith({
        email: 'cg-ab2cd3@cyber-guild.org', password: 'fixture-password', options: { captchaToken: 'fixture-captcha' },
      });
      expect(mocks.router.push).toHaveBeenCalledWith('/student');
      expect(mocks.readProfile).not.toHaveBeenCalled();
      expect(mocks.resetCaptcha).toHaveBeenCalledTimes(1);
    },
  );
});
