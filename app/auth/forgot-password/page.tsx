'use client';

import React, { useRef, useState } from 'react';
import Link from 'next/link';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { TurnstileWidget, type TurnstileWidgetHandle } from '@/components/auth/turnstile-widget';
import { TURNSTILE_ACTIONS } from '@/lib/auth/turnstile-actions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

const schema = z.object({ email: z.string().trim().email('Enter a valid email address.').max(254) });

export default function ForgotPasswordPage() {
  const [captchaReady, setCaptchaReady] = useState(false);
  const pendingToken = useRef<string | null>(null);
  const widgetRef = useRef<TurnstileWidgetHandle>(null);
  const submitting = useRef(false);

  function setCaptchaToken(token: string | null) {
    pendingToken.current = token;
    setCaptchaReady(Boolean(token));
  }
  const [verificationError, setVerificationError] = useState(false);
  const [sent, setSent] = useState(false);
  const { handleSubmit, register, formState: { errors, isSubmitting } } = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { email: '' },
  });

  async function submit({ email }: z.infer<typeof schema>) {
    const captchaToken = pendingToken.current;
    if (!captchaToken || submitting.current) return;
    submitting.current = true;
    setCaptchaToken(null);
    setVerificationError(false);
    try {
      const response = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, captchaToken }),
      });
      if (response.status === 403) {
        setVerificationError(true);
        return;
      }
    } catch {
      // Keep the confirmation independent of the mail request outcome.
    } finally {
      setCaptchaToken(null);
      widgetRef.current?.reset();
      submitting.current = false;
    }
    setSent(true);
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-meta-dark px-4 py-12 sm:px-6 lg:px-8">
      <div className="w-full max-w-md space-y-8">
        <h1 className="text-center text-3xl font-extrabold text-meta-light">Reset your password</h1>
        {sent ? (
          <p role="status" className="text-center text-sm text-meta-muted">
            If an account exists for that email, we&apos;ve sent a reset link.
          </p>
        ) : (
          <form noValidate onSubmit={handleSubmit(submit)} className="space-y-4" aria-busy={isSubmitting}>
            <div className="space-y-2">
              <Label htmlFor="recovery-email" className="text-meta-light">Email address</Label>
              <Input
                id="recovery-email"
                type="email"
                autoComplete="email"
                className="border-meta-border bg-meta-card text-meta-light placeholder:text-meta-muted"
                aria-invalid={Boolean(errors.email)}
                aria-describedby={errors.email ? 'recovery-email-error' : undefined}
                disabled={isSubmitting}
                required
                {...register('email')}
              />
              {errors.email && <p id="recovery-email-error" role="alert" className="text-sm text-red-400">{errors.email.message}</p>}
            </div>
            <TurnstileWidget
              ref={widgetRef}
              siteKey={process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || ''}
              action={TURNSTILE_ACTIONS.forgotPassword}
              onSuccess={setCaptchaToken}
              onExpire={() => setCaptchaToken(null)}
              onError={() => setCaptchaToken(null)}
            />
            {verificationError && (
              <p role="alert" className="text-sm text-red-400">Verification failed. Please try again.</p>
            )}
            <Button type="submit" disabled={isSubmitting || !captchaReady} className="w-full bg-meta-accent text-white hover:bg-blue-600">
              {isSubmitting ? 'Sending…' : 'Send reset link'}
            </Button>
          </form>
        )}
        <p className="text-center text-sm">
          <Link href="/auth/login" className="font-medium text-meta-accent hover:text-blue-400">Back to sign in</Link>
        </p>
      </div>
    </main>
  );
}
