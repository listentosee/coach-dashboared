'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { TurnstileWidget, type TurnstileWidgetHandle } from '@/components/auth/turnstile-widget';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { TURNSTILE_ACTIONS } from '@/lib/auth/turnstile-actions';
import { GAME_HANDLE_PATTERN } from '@/lib/identity/game-handle-format';

const expiredLink = 'This link has expired or was already used. Ask your coach for a new link.';
const unavailable = 'Student activation is temporarily unavailable.';

export default function ActivateStudentPage() {
  const router = useRouter();
  const [link, setLink] = useState<{ token: string; handle: string | null } | null>();
  const [activatedHandle, setActivatedHandle] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [captchaReady, setCaptchaReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pendingCaptcha = useRef<string | null>(null);
  const submitting = useRef(false);
  const widget = useRef<TurnstileWidgetHandle>(null);

  useEffect(() => {
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const token = fragment.get('t') ?? '';
    const handle = fragment.get('h') ?? '';
    setLink(/^[A-Za-z0-9_-]{43}$/.test(token)
      ? { token, handle: GAME_HANDLE_PATTERN.test(handle) ? handle : null }
      : null);
  }, []);

  function setCaptchaToken(token: string | null) {
    pendingCaptcha.current = token;
    setCaptchaReady(Boolean(token));
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const captchaToken = pendingCaptcha.current;
    if (!link || !captchaToken || submitting.current) return;
    if (password.length < 12) {
      setError('Enter a password of at least 12 characters.');
      return;
    }

    submitting.current = true;
    setBusy(true);
    setError('');
    setCaptchaToken(null);

    try {
      const response = await fetch('/api/student/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: link.token, password, captchaToken }),
      });
      if (response.status === 410) {
        setLink(null);
        return;
      }
      if (response.status === 403) {
        setError('Verification failed. Please try again.');
        return;
      }
      if (!response.ok) {
        setError(response.status === 400 ? 'Could not set your password. Ask your coach for a new link.' : unavailable);
        return;
      }

      const result = await response.json();
      const handle: unknown = result.data?.handle;
      if (typeof handle !== 'string' || !GAME_HANDLE_PATTERN.test(handle)) {
        setError(unavailable);
        return;
      }

      setPassword('');
      if (link.handle) {
        router.replace(`/auth/login#handle=${encodeURIComponent(handle)}`);
      } else {
        window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
        setActivatedHandle(handle);
      }
    } catch {
      setError(unavailable);
    } finally {
      setCaptchaToken(null);
      widget.current?.reset();
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-meta-dark px-4 py-12">
      <div className="w-full max-w-md space-y-6">
        <h1 className="text-center text-3xl font-extrabold text-meta-light">Activate your student account</h1>
        {activatedHandle ? (
          <div className="space-y-4 text-center text-sm text-meta-light">
            <p role="status">Your password is set. Your game handle is <strong>{activatedHandle}</strong>.</p>
            <Link className="font-medium text-meta-accent hover:text-blue-400" href={`/auth/login#handle=${encodeURIComponent(activatedHandle)}`}>
              Sign in
            </Link>
          </div>
        ) : link === null ? (
          <p role="alert" className="text-center text-sm text-meta-light">{expiredLink}</p>
        ) : link && (
          <form noValidate onSubmit={submit} className="space-y-4" aria-busy={busy}>
            {link.handle && <p className="text-sm text-meta-light">Your game handle is <strong>{link.handle}</strong>.</p>}
            <div className="space-y-2">
              <Label htmlFor="activation-password" className="text-meta-light">Password</Label>
              <Input
                id="activation-password"
                type="password"
                autoComplete="new-password"
                className="border-meta-border bg-meta-card text-meta-light"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                minLength={12}
                required
                disabled={busy}
                aria-describedby="activation-password-requirement"
              />
              <p id="activation-password-requirement" className="text-sm text-meta-muted">Use at least 12 characters.</p>
            </div>
            <TurnstileWidget
              ref={widget}
              siteKey={process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || ''}
              action={TURNSTILE_ACTIONS.studentActivate}
              onSuccess={setCaptchaToken}
              onExpire={() => setCaptchaToken(null)}
              onError={() => setCaptchaToken(null)}
            />
            {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
            <Button type="submit" disabled={busy || !captchaReady} className="w-full bg-meta-accent text-white hover:bg-blue-600">
              {busy ? 'Setting password…' : 'Set password'}
            </Button>
          </form>
        )}
      </div>
    </main>
  );
}
