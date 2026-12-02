// @vitest-environment happy-dom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LoginPage from './page';

const mocks = vi.hoisted(() => ({
  router: { push: vi.fn() },
  signInWithPassword: vi.fn(),
  callbackError: null as string | null,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => mocks.router,
  useSearchParams: () => new URLSearchParams(mocks.callbackError ? { error: mocks.callbackError } : undefined),
}));
vi.mock('@/lib/supabase/client', () => ({ supabase: { auth: { signInWithPassword: mocks.signInWithPassword } } }));

describe('login after coach password setup', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.callbackError = null;
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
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

  it.each([
    { query: '?finishRegistration=1', pending: true, calls: 1 },
    { query: '?finishRegistration=1', pending: false, calls: 0 },
    { query: '', pending: true, calls: 0 },
  ])('only resumes a requested, pending registration ($query, $pending)', async ({ query, pending, calls }) => {
    window.history.replaceState({}, '', `/auth/login${query}`);
    mocks.signInWithPassword.mockResolvedValue({
      error: null,
      data: { user: { app_metadata: { coach_registration_pending: pending, must_change_password: false } } },
    });
    const requests = vi.fn().mockResolvedValue(Response.json({ success: true }));
    vi.stubGlobal('fetch', requests);
    render(<LoginPage />);

    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'fixture@example.invalid' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'fixture-password' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    });

    expect(requests).toHaveBeenCalledTimes(calls);
    if (calls) expect(requests).toHaveBeenCalledWith('/api/coaches/register', expect.objectContaining({ method: 'POST' }));
    expect(mocks.router.push).toHaveBeenCalledWith('/dashboard');
  });
});
