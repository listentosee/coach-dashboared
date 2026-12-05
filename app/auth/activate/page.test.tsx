// @vitest-environment happy-dom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ActivateStudentPage from './page';

const mocks = vi.hoisted(() => ({ replace: vi.fn(), reset: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: mocks.replace }) }));
vi.mock('@/components/auth/turnstile-widget', async () => {
  const { forwardRef, useImperativeHandle } = await import('react');
  return {
    TurnstileWidget: forwardRef<{ reset: () => void }, { onSuccess: (token: string) => void }>(
      function TestTurnstile({ onSuccess }, ref) {
        useImperativeHandle(ref, () => ({ reset: mocks.reset }));
        return <button type="button" onClick={() => onSuccess('fixture-captcha')}>Solve CAPTCHA</button>;
      },
    ),
  };
});

const token = 'a'.repeat(43);
const handle = 'cg-ab2cd3';
const password = 'example password';

beforeEach(() => vi.resetAllMocks());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function setPassword() {
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: 'Solve CAPTCHA' }));
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Set password' })));
}

it('shows a fragment handle and sends the activation token only in the request body', async () => {
  window.history.replaceState({}, '', `/auth/activate#t=${token}&h=${handle}`);
  const requests = vi.fn().mockResolvedValue(Response.json({ data: { handle }, error: null }));
  vi.stubGlobal('fetch', requests);

  render(<ActivateStudentPage />);
  expect(screen.getByText(handle)).toBeTruthy();
  expect(window.location.search).toBe('');
  await setPassword();

  expect(requests).toHaveBeenCalledExactlyOnceWith('/api/student/activate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, password, captchaToken: 'fixture-captcha' }),
  });
  expect(mocks.replace).toHaveBeenCalledExactlyOnceWith(`/auth/login#handle=${handle}`);
});

it('shows the verified handle after setting the password for a link with no handle', async () => {
  window.history.replaceState({}, '', `/auth/activate#t=${token}`);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ data: { handle }, error: null })));

  render(<ActivateStudentPage />);
  expect(screen.queryByText(handle)).toBeNull();
  await setPassword();

  expect(screen.getByText(handle)).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe(`/auth/login#handle=${handle}`);
});
