'use client'

import React, { type FormEvent, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { TurnstileWidget, type TurnstileWidgetHandle } from '@/components/auth/turnstile-widget'
import { TURNSTILE_ACTIONS } from '@/lib/auth/turnstile-actions'
import { assistantRegistrationSchema, type AssistantRegistration } from '@/lib/validation/coach-registration'

// The site's dark theme in Tailwind's slate palette (globals.css meta colors).
const fieldClass = 'border-slate-600 bg-slate-900 text-slate-50 placeholder:text-slate-400 ring-offset-slate-800 focus-visible:ring-blue-500'
const choiceClass = 'mt-0.5 h-4 w-4 shrink-0 accent-blue-500'
const linkClass = 'text-sm font-medium text-blue-400 underline-offset-4 hover:text-blue-300 hover:underline'

function FieldError({ message }: { message?: string }) {
  return message ? <p className="text-sm text-red-400" role="alert">{message}</p> : null
}

// The short registration form for an invited assistant coach. It posts to the
// same sign-up route as the full coach form.
export default function AssistantRegisterPage() {
  const [error, setError] = useState<string>()
  const [sent, setSent] = useState(false)
  const [invitedEmail, setInvitedEmail] = useState(false)
  const [captchaToken, setCaptchaToken] = useState<string | null>(null)
  const captchaTokenRef = useRef<string | null>(null)
  const widgetRef = useRef<TurnstileWidgetHandle>(null)
  const submittingRef = useRef(false)
  const { register, handleSubmit, watch, setValue, formState: { errors, isSubmitting } } = useForm<AssistantRegistration>({
    resolver: zodResolver(assistantRegistrationSchema),
    defaultValues: {
      assistant: true, firstName: '', lastName: '', email: '', mobileNumber: '',
      allStudentsOver18: false, liveScanCompleted: false, mandatedReporterCompleted: false,
    },
  })
  const allStudentsOver18 = watch('allStudentsOver18')

  // The invitation link carries the address after "#", which is never sent to the server.
  useEffect(() => {
    const email = new URLSearchParams(window.location.hash.slice(1)).get('email')?.trim()
    if (!email) return
    setValue('email', email)
    setInvitedEmail(true)
  }, [setValue])

  function updateCaptchaToken(token: string | null) {
    captchaTokenRef.current = token
    setCaptchaToken(token)
  }

  async function submit(values: AssistantRegistration) {
    const token = captchaTokenRef.current
    if (!token) return

    updateCaptchaToken(null)
    setError(undefined)

    try {
      const result = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...values, captchaToken: token }),
      })
      if (result.status === 410) {
        setError('This invitation is no longer open. Ask your head coach to send it again.')
        return
      }
      if (result.status === 409) {
        setError('That email cannot be used for a new registration. Sign in or use another email.')
        return
      }
      if (result.status === 403) {
        setError('Verification failed. Please try again.')
        return
      }
      if (result.status === 502) {
        setError('Could not send the verification link. Try again.')
        return
      }
      if (!result.ok) {
        setError('Could not verify the email address. Try again.')
        return
      }

      setSent(true)
    } catch {
      setError('Registration could not be submitted. Try again.')
    } finally {
      updateCaptchaToken(null)
      widgetRef.current?.reset()
    }
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submittingRef.current || !captchaTokenRef.current) return

    submittingRef.current = true
    try {
      await handleSubmit(submit)(event)
    } finally {
      submittingRef.current = false
    }
  }

  if (sent) {
    return (
      <main className="min-h-screen bg-slate-900 px-4 py-12">
        <Card className="mx-auto max-w-lg border-slate-700 bg-slate-800 text-slate-50">
          <CardHeader>
            <CardTitle>Check your email</CardTitle>
            <CardDescription className="text-slate-400">Open your verification link to set a password and finish registration.</CardDescription>
          </CardHeader>
          <CardContent><Link href="/auth/login" className={linkClass}>Back to sign in</Link></CardContent>
        </Card>
      </main>
    )
  }

  return (
    <main className="min-h-screen bg-slate-900 px-4 py-8 sm:py-12">
      <Card className="mx-auto max-w-2xl border-slate-700 bg-slate-800 text-slate-50">
        <CardHeader className="border-b border-slate-700">
          <CardTitle>Assistant coach registration</CardTitle>
          <CardDescription className="text-slate-400">
            Your head coach invited you. Complete the form to receive a verification link by email.
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-6">
          <form noValidate onSubmit={onSubmit} className="space-y-6 [color-scheme:dark]">
            <fieldset disabled={isSubmitting} className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="first-name">First Name *</Label>
                <Input id="first-name" className={fieldClass} maxLength={200} autoComplete="given-name" required {...register('firstName')} />
                <FieldError message={errors.firstName?.message} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="last-name">Last Name *</Label>
                <Input id="last-name" className={fieldClass} maxLength={200} autoComplete="family-name" required {...register('lastName')} />
                <FieldError message={errors.lastName?.message} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="coach-email">Email *</Label>
                <Input
                  id="coach-email" className={fieldClass} maxLength={200} type="email" autoComplete="email" required
                  readOnly={invitedEmail} aria-describedby={invitedEmail ? 'coach-email-note' : undefined}
                  {...register('email')}
                />
                {invitedEmail && (
                  <p id="coach-email-note" className="text-sm text-slate-400">The address your invitation was sent to.</p>
                )}
                <FieldError message={errors.email?.message} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="coach-mobile">Mobile Number</Label>
                <Input id="coach-mobile" className={fieldClass} maxLength={200} type="tel" autoComplete="tel" {...register('mobileNumber')} />
              </div>
            </fieldset>

            <fieldset disabled={isSubmitting} className="space-y-2">
              <legend className="text-base font-semibold">Verification</legend>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className={choiceClass} {...register('allStudentsOver18')} />
                All Students are Over 18 Years Old
              </label>
              {!allStudentsOver18 && (
                <>
                  <label className="flex items-start gap-2 text-sm">
                    <input type="checkbox" className={choiceClass} {...register('liveScanCompleted')} />
                    I have completed a Live Scan for the organization I coach for.
                  </label>
                  <FieldError message={errors.liveScanCompleted?.message} />
                  <label className="flex items-start gap-2 text-sm">
                    <input type="checkbox" className={choiceClass} {...register('mandatedReporterCompleted')} />
                    I have completed Mandated Reporter training within the past 2 years.
                  </label>
                  <FieldError message={errors.mandatedReporterCompleted?.message} />
                </>
              )}
            </fieldset>

            <FieldError message={error} />
            <TurnstileWidget
              ref={widgetRef}
              siteKey={process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || ''}
              action={TURNSTILE_ACTIONS.register}
              onSuccess={updateCaptchaToken}
              onExpire={() => updateCaptchaToken(null)}
              onError={() => updateCaptchaToken(null)}
            />
            <div className="flex flex-wrap items-center gap-4">
              <Button type="submit" disabled={isSubmitting || !captchaToken} className="bg-blue-500 text-white hover:bg-blue-600">
                {isSubmitting ? 'Sending…' : 'Send verification link'}
              </Button>
              <Link href="/auth/login" className={linkClass}>Back to sign in</Link>
            </div>
          </form>
        </CardContent>
      </Card>
    </main>
  )
}
