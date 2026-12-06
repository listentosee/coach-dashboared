'use client'

import React, { type FormEvent, useRef, useState } from 'react'
import Link from 'next/link'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { TurnstileWidget, type TurnstileWidgetHandle } from '@/components/auth/turnstile-widget'
import { TURNSTILE_ACTIONS } from '@/lib/auth/turnstile-actions'
import {
  addressFields, legacyCoachRegistrationSchema as coachRegistrationSchema, experienceOptions, feeOptions, organizationOptions,
  shippingOptions, type LegacyCoachRegistration as CoachRegistration,
} from '@/lib/validation/coach-registration'

// The site's dark theme in Tailwind's slate palette (globals.css meta colors).
const fieldClass = 'border-slate-600 bg-slate-900 text-slate-50 placeholder:text-slate-400 ring-offset-slate-800 focus-visible:ring-blue-500'
const choiceClass = 'mt-0.5 h-4 w-4 shrink-0 accent-blue-500'
const linkClass = 'text-sm font-medium text-blue-400 underline-offset-4 hover:text-blue-300 hover:underline'

function FieldError({ message }: { message?: string }) {
  return message ? <p className="text-sm text-red-400" role="alert">{message}</p> : null
}

export default function RegisterPage() {
  const [error, setError] = useState<string>()
  const [sent, setSent] = useState(false)
  const [captchaToken, setCaptchaToken] = useState<string | null>(null)
  const captchaTokenRef = useRef<string | null>(null)
  const widgetRef = useRef<TurnstileWidgetHandle>(null)
  const submittingRef = useRef(false)
  const { register, handleSubmit, watch, formState: { errors, isSubmitting } } = useForm<CoachRegistration>({
    resolver: zodResolver(coachRegistrationSchema),
    defaultValues: {
      firstName: '', lastName: '', email: '', mobileNumber: '', schoolName: '',
      alternateAddress: { address: '', city: '', state: '', zip: '' },
      experience: [], comments: '',
      allStudentsOver18: false, liveScanCompleted: false, mandatedReporterCompleted: false,
    },
  })
  const shipping = watch('shipping')

  function updateCaptchaToken(token: string | null) {
    captchaTokenRef.current = token
    setCaptchaToken(token)
  }

  async function submit(values: CoachRegistration) {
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
      <Card className="mx-auto max-w-3xl border-slate-700 bg-slate-800 text-slate-50">
        <CardHeader className="border-b border-slate-700">
          <CardTitle>Coach registration</CardTitle>
          <CardDescription className="text-slate-400">Complete the form to receive a verification link by email.</CardDescription>
        </CardHeader>
        <CardContent className="pt-6">
          <form noValidate onSubmit={onSubmit} className="space-y-6 [color-scheme:dark]">
            <fieldset disabled={isSubmitting} className="grid gap-4 sm:grid-cols-2">
              <legend className="mb-3 text-base font-semibold">Coach information</legend>
              <div className="space-y-2">
                <Label htmlFor="first-name">First Name *</Label>
                <Input id="first-name" className={fieldClass} autoComplete="given-name" required {...register('firstName')} />
                <FieldError message={errors.firstName?.message} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="last-name">Last Name *</Label>
                <Input id="last-name" className={fieldClass} autoComplete="family-name" required {...register('lastName')} />
                <FieldError message={errors.lastName?.message} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="coach-email">Coach Email *</Label>
                <Input id="coach-email" className={fieldClass} type="email" autoComplete="email" required {...register('email')} />
                <FieldError message={errors.email?.message} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="coach-mobile">Coach Mobile Number</Label>
                <Input id="coach-mobile" className={fieldClass} type="tel" autoComplete="tel" {...register('mobileNumber')} />
              </div>
              <div className="space-y-2 sm:col-span-2">
                <Label htmlFor="school-name">School or organization name *</Label>
                <Input id="school-name" className={fieldClass} autoComplete="organization" required {...register('schoolName')} />
                <FieldError message={errors.schoolName?.message} />
              </div>
            </fieldset>

            <fieldset disabled={isSubmitting} className="space-y-2">
              <legend className="text-base font-semibold">Organization type *</legend>
              {organizationOptions.map(option => (
                <label className="flex items-start gap-2 text-sm" key={option}>
                  <input type="radio" className={choiceClass} value={option} {...register('organizationType')} />
                  {option}
                </label>
              ))}
              <FieldError message={errors.organizationType?.message} />
            </fieldset>

            <fieldset disabled={isSubmitting} className="space-y-2">
              <legend className="text-base font-semibold">Ship coins/awards to? *</legend>
              {shippingOptions.map(option => (
                <label className="flex items-start gap-2 text-sm" key={option}>
                  <input type="radio" className={choiceClass} value={option} {...register('shipping')} />
                  {option}
                </label>
              ))}
              <FieldError message={errors.shipping?.message} />
              {shipping === 'Other' && (
                <div className="grid gap-4 rounded-md border border-slate-700 bg-slate-900/40 p-4 sm:grid-cols-2">
                  {addressFields.map(field => (
                    <div className="space-y-2" key={field.key}>
                      <Label htmlFor={`alternate-${field.key}`}>{field.label}</Label>
                      <Input
                        id={`alternate-${field.key}`}
                        className={fieldClass}
                        autoComplete={field.autoComplete}
                        required
                        {...register(`alternateAddress.${field.key}`)}
                      />
                      <FieldError message={errors.alternateAddress?.[field.key]?.message} />
                    </div>
                  ))}
                </div>
              )}
            </fieldset>

            <fieldset disabled={isSubmitting} className="space-y-2">
              <legend className="text-base font-semibold">Participated in a Mayors Cyber Cup before? *</legend>
              {(['Yes', 'No'] as const).map(option => (
                <label className="flex items-start gap-2 text-sm" key={option}>
                  <input type="radio" className={choiceClass} value={option} {...register('participated')} />
                  {option}
                </label>
              ))}
              <FieldError message={errors.participated?.message} />
            </fieldset>

            <fieldset disabled={isSubmitting} className="space-y-2">
              <legend className="text-base font-semibold">Experience *</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {experienceOptions.map(option => (
                  <label className="flex items-start gap-2 text-sm" key={option}>
                    <input type="checkbox" className={choiceClass} value={option} {...register('experience')} />
                    {option}
                  </label>
                ))}
              </div>
              <FieldError message={errors.experience?.message} />
            </fieldset>

            <fieldset disabled={isSubmitting} className="space-y-2">
              <legend className="text-base font-semibold">Verification</legend>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className={choiceClass} {...register('allStudentsOver18')} />
                All Students are Over 18 Years Old
              </label>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className={choiceClass} {...register('liveScanCompleted')} />
                I have completed a Live Scan.
              </label>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className={choiceClass} {...register('mandatedReporterCompleted')} />
                I have completed Mandated Reporter training.
              </label>
            </fieldset>

            <div className="space-y-2">
              <Label htmlFor="registration-fee">Registration Fee Option *</Label>
              <select
                id="registration-fee"
                className="min-h-10 w-full rounded-md border border-slate-600 bg-slate-900 px-3 py-2 text-sm text-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
                defaultValue=""
                disabled={isSubmitting}
                required
                {...register('feeOption')}
              >
                <option value="" disabled>Select a fee option</option>
                {feeOptions.map(option => <option value={option} key={option}>{option}</option>)}
              </select>
              <FieldError message={errors.feeOption?.message} />
            </div>

            <div className="space-y-2">
              <Label htmlFor="registration-comments">Comments</Label>
              <Textarea id="registration-comments" className={fieldClass} disabled={isSubmitting} {...register('comments')} />
            </div>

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
