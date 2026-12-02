'use client';

import { Turnstile, type TurnstileInstance } from '@marsidev/react-turnstile';
import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { TurnstileAction } from '@/lib/auth/turnstile-actions';

const HANG_TIMEOUT_MS = 20_000;

export type TurnstileWidgetHandle = { reset: () => void };

type Props = {
  siteKey: string;
  action: TurnstileAction;
  onSuccess: (token: string) => void;
  onExpire?: () => void;
  onError?: () => void;
  theme?: 'light' | 'dark' | 'auto';
  size?: 'normal' | 'compact' | 'invisible';
};

export const TurnstileWidget = forwardRef<TurnstileWidgetHandle, Props>(
  function TurnstileWidget(
    { siteKey, action, onSuccess, onExpire, onError, theme = 'dark', size = 'normal' },
    ref,
  ) {
    const widgetRef = useRef<TurnstileInstance>(null);
    const [status, setStatus] = useState<'pending' | 'ok' | 'hung' | 'error'>('pending');

    useEffect(() => {
      if (!siteKey || status !== 'pending') return;
      const timer = window.setTimeout(() => setStatus('hung'), HANG_TIMEOUT_MS);
      return () => window.clearTimeout(timer);
    }, [siteKey, status]);

    const reset = () => {
      widgetRef.current?.reset();
      setStatus('pending');
    };

    useImperativeHandle(ref, () => ({ reset }), []);

    if (!siteKey) {
      return <p role="status" className="rounded-md bg-slate-900 px-3 py-2 text-center text-sm text-amber-300">Verification unavailable.</p>;
    }

    return (
      <div className="flex flex-col items-center gap-2">
        <Turnstile
          ref={widgetRef}
          siteKey={siteKey}
          onSuccess={(token) => {
            setStatus('ok');
            onSuccess(token);
          }}
          onExpire={() => {
            setStatus('pending');
            onExpire?.();
          }}
          onError={() => {
            setStatus('error');
            onError?.();
          }}
          options={{ theme, size, action, retry: 'auto', refreshExpired: 'auto' }}
        />
        {(status === 'hung' || status === 'error') && (
          <div className="rounded-md bg-slate-900 px-3 py-2 text-center">
            <p role="status" className="mb-2 text-xs text-slate-300">
              {status === 'hung'
                ? 'Verification is taking longer than expected.'
                : 'Verification failed to load.'}
            </p>
            <button
              type="button"
              onClick={reset}
              className="text-xs font-semibold text-sky-300 hover:underline"
            >
              Retry verification
            </button>
          </div>
        )}
      </div>
    );
  },
);
