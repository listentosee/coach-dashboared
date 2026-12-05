'use client';

import React, { Suspense, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import * as z from 'zod';
import Link from 'next/link';
import { TurnstileWidget, type TurnstileWidgetHandle } from '@/components/auth/turnstile-widget';
import { TURNSTILE_ACTIONS } from '@/lib/auth/turnstile-actions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { supabase } from '@/lib/supabase/client';
import { finalizeCoachRegistration } from '@/lib/coach-registration/finalize';
import { GAME_HANDLE_PATTERN } from '@/lib/identity/game-handle-format';
import { normalizeSignInName } from '@/lib/identity/sign-in-name';

const loginSchema = z.object({
  email: z.string().trim().min(1, 'Email or game handle is required'),
  password: z.string().min(1, 'Password is required'),
});

export default function LoginPage() {
  const [captchaReady, setCaptchaReady] = useState(false);
  const pendingToken = useRef<string | null>(null);
  const widgetRef = useRef<TurnstileWidgetHandle>(null);
  const submitting = useRef(false);

  function setCaptchaToken(token: string | null) {
    pendingToken.current = token;
    setCaptchaReady(Boolean(token));
  }
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');
  const router = useRouter();

  const form = useForm<z.infer<typeof loginSchema>>({
    resolver: zodResolver(loginSchema),
    defaultValues: {
      email: '',
      password: '',
    },
  });

  const { setValue } = form;
  useEffect(() => {
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const handle = fragment.get('handle');
    if (handle === null) return;
    if (GAME_HANDLE_PATTERN.test(handle)) setValue('email', handle);
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
  }, [setValue]);

  const onSubmit = async (values: z.infer<typeof loginSchema>) => {
    const captchaToken = pendingToken.current;
    if (!captchaToken || submitting.current) return;
    submitting.current = true;
    setCaptchaToken(null);
    setIsLoading(true);
    setError('');

    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: normalizeSignInName(values.email),
        password: values.password,
        options: { captchaToken },
      });
      if (error) throw error;
      if (data.user?.app_metadata?.account_type === 'student') {
        router.push('/student');
        return;
      }
      if (data.user && new URLSearchParams(window.location.search).get('finishRegistration') === '1') {
        const { data: profile } = await supabase.from('profiles')
          .select('coach_registration_pending, must_change_password')
          .eq('id', data.user.id)
          .single();
        if (profile?.coach_registration_pending && profile.must_change_password === false) {
          await finalizeCoachRegistration();
        }
      }
      router.push('/dashboard');
    } catch (error) {
      setError(
        error && typeof error === 'object' && 'code' in error && error.code === 'captcha_failed'
          ? 'Verification failed. Please try again.'
          : 'Invalid email, game handle, or password. Please try again.',
      );
    } finally {
      setCaptchaToken(null);
      widgetRef.current?.reset();
      submitting.current = false;
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-meta-dark flex items-center justify-center py-12 px-4 sm:px-6 lg:px-8">
      <div className="max-w-md w-full space-y-8">
        <div>
          <h2 className="mt-6 text-center text-3xl font-extrabold text-meta-light">
            Sign in to your account
          </h2>
          <p className="mt-2 text-center text-sm text-meta-muted">
            Or{' '}
            <Link href="/auth/register" className="font-medium text-meta-accent hover:text-blue-400">
              create a new account
            </Link>
          </p>
        </div>
        <Suspense fallback={null}>
          <CallbackError />
        </Suspense>
        <Form {...form}>
          <form className="mt-8 space-y-6" onSubmit={form.handleSubmit(onSubmit)}>
            <div className="rounded-md shadow-sm space-y-4">
              <FormField
                control={form.control}
                name="email"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="sr-only">Email or game handle</FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        type="text"
                        autoComplete="username"
                        autoCapitalize="none"
                        className="appearance-none relative block w-full px-3 py-2 border border-meta-border placeholder-meta-muted text-meta-light bg-meta-card rounded-md focus:outline-none focus:ring-meta-accent focus:border-meta-accent focus:z-10 sm:text-sm"
                        placeholder="Email or game handle"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              
              <FormField
                control={form.control}
                name="password"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="sr-only">Password</FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        type="password"
                        autoComplete="current-password"
                        className="appearance-none relative block w-full px-3 py-2 border border-meta-border placeholder-meta-muted text-meta-light bg-meta-card rounded-md focus:outline-none focus:ring-meta-accent focus:border-meta-accent focus:z-10 sm:text-sm"
                        placeholder="Password"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            <p className="text-right text-sm">
              <Link href="/auth/forgot-password" className="font-medium text-meta-accent hover:text-blue-400">
                Forgot password?
              </Link>
            </p>

            {error && (
              <div className="text-red-400 text-sm text-center">{error}</div>
            )}

            <TurnstileWidget
              ref={widgetRef}
              siteKey={process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || ''}
              action={TURNSTILE_ACTIONS.login}
              onSuccess={setCaptchaToken}
              onExpire={() => setCaptchaToken(null)}
              onError={() => setCaptchaToken(null)}
            />
            <div>
              <Button
                type="submit"
                className="group relative w-full flex justify-center py-2 px-4 border border-transparent text-sm font-medium rounded-md text-white bg-meta-accent hover:bg-blue-600 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-meta-accent"
                disabled={isLoading || !captchaReady}
              >
                {isLoading ? 'Signing in...' : 'Sign in'}
              </Button>
            </div>
          </form>
        </Form>
      </div>
    </div>
  );
}

function CallbackError() {
  const searchParams = useSearchParams();
  if (searchParams.get('error') !== 'auth_callback_failed') return null;

  return (
    <p role="alert" className="rounded-md border border-red-400/30 bg-red-400/10 px-4 py-3 text-sm text-red-200">
      That link expired or was already used.{' '}
      <Link href="/auth/forgot-password" className="font-medium underline hover:text-white">
        Request a new one.
      </Link>
    </p>
  );
}
