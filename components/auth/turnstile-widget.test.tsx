// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import React, { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TurnstileWidget, type TurnstileWidgetHandle } from './turnstile-widget';

const reset = vi.hoisted(() => vi.fn());

vi.mock('@marsidev/react-turnstile', async () => {
  const { forwardRef, useImperativeHandle } = await import('react');
  return {
    Turnstile: forwardRef<{ reset: () => void }, {
      options: { action: string };
      onSuccess: (token: string) => void;
      onExpire: () => void;
      onError: () => void;
    }>(function MockTurnstile({ options, onSuccess, onExpire, onError }, ref) {
      useImperativeHandle(ref, () => ({ reset }), []);
      return (
        <div aria-label={options.action}>
          <button onClick={() => onSuccess('fixture-token')}>Solve</button>
          <button onClick={onExpire}>Expire</button>
          <button onClick={onError}>Fail</button>
        </div>
      );
    }),
  };
});

describe('TurnstileWidget', () => {
  afterEach(() => {
    cleanup();
    reset.mockClear();
    vi.useRealTimers();
  });

  it('reports unavailable verification without mounting a challenge for an unset site key', () => {
    render(<TurnstileWidget siteKey="" action="login" onSuccess={vi.fn()} />);

    expect(screen.getByRole('status').textContent).toBe('Verification unavailable.');
    expect(screen.queryByLabelText('login')).toBeNull();
  });

  it('shows a retry after twenty seconds and rearms it after the widget resets', () => {
    vi.useFakeTimers();
    render(<TurnstileWidget siteKey="fixture-key" action="login" onSuccess={vi.fn()} />);

    act(() => vi.advanceTimersByTime(19_999));
    expect(screen.queryByRole('button', { name: 'Retry verification' })).toBeNull();

    act(() => vi.advanceTimersByTime(1));
    fireEvent.click(screen.getByRole('button', { name: 'Retry verification' }));
    expect(reset).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Retry verification' })).toBeNull();

    act(() => vi.advanceTimersByTime(20_000));
    expect(screen.getByRole('button', { name: 'Retry verification' })).toBeTruthy();
  });

  it('forwards the action, token, expiry, error, and imperative reset', () => {
    const onSuccess = vi.fn();
    const onExpire = vi.fn();
    const onError = vi.fn();
    const ref = createRef<TurnstileWidgetHandle>();
    render(<TurnstileWidget siteKey="fixture-key" action="profile-update" {...{ ref, onSuccess, onExpire, onError }} />);

    expect(screen.getByLabelText('profile-update')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Solve' }));
    fireEvent.click(screen.getByRole('button', { name: 'Expire' }));
    fireEvent.click(screen.getByRole('button', { name: 'Fail' }));
    expect(onSuccess).toHaveBeenCalledExactlyOnceWith('fixture-token');
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Retry verification' })).toBeTruthy();

    act(() => ref.current?.reset());
    expect(reset).toHaveBeenCalledTimes(1);
  });
});
