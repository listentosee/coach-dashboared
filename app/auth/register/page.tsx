'use client'

import React, { type FormEvent, useRef, useState } from 'react'
import Link from 'next/link'
import { SchoolNameLookup } from './school-name-lookup'
import type { SchoolLookupMatch } from '@/lib/validation/school-lookup'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { TurnstileWidget, type TurnstileWidgetHandle } from '@/components/auth/turnstile-widget'
import { TURNSTILE_ACTIONS } from '@/lib/auth/turnstile-actions'
import { REGISTRATION_SEASON } from '@/lib/constants/registration-season'
import {
  coachRegistrationSchema, experienceOptions, feeOptions, organizationOptions, participationYearOptions,
  paymentChoiceOptions, scholarshipAmountOptions, shippingOptions, type CoachRegistration,
} from '@/lib/validation/coach-registration'

// The site's dark theme in Tailwind's slate palette (globals.css meta colors).
const fieldClass = 'border-slate-600 bg-slate-900 text-slate-50 placeholder:text-slate-400 ring-offset-slate-800 focus-visible:ring-blue-500'
const choiceClass = 'mt-0.5 h-4 w-4 shrink-0 accent-blue-500'
const linkClass = 'text-sm font-medium text-blue-400 underline-offset-4 hover:text-blue-300 hover:underline'
const selectClass = 'min-h-10 w-full rounded-md border border-slate-600 bg-slate-900 px-3 py-2 text-sm text-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-800 disabled:cursor-not-allowed disabled:opacity-50'
const schoolFields = [
  { name: 'school.street', label: 'School Street Address', autoComplete: 'street-address', required: true },
  { name: 'school.city', label: 'School City', autoComplete: 'address-level2', required: true },
  { name: 'school.state', label: 'School State', autoComplete: 'address-level1', required: true },
  { name: 'school.zip', label: 'School ZIP Code', autoComplete: 'postal-code', required: true },
  { name: 'school.district', label: 'District', required: true },
  { name: 'school.region', label: 'Region', required: false },
] as const
const organizationFields = [
  { name: 'organization.name', label: 'Organization', autoComplete: 'organization', required: true },
  { name: 'organization.street', label: 'Organization Mailing Street Address', autoComplete: 'street-address', required: true },
  { name: 'organization.city', label: 'Organization City', autoComplete: 'address-level2', required: true },
  { name: 'organization.zip', label: 'Organization ZIP Code', autoComplete: 'postal-code', required: true },
] as const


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
  const schoolId = useRef<string | undefined>(undefined)
  const { register, handleSubmit, watch, setValue, getFieldState, formState: { errors, isSubmitting } } = useForm<CoachRegistration>({
    resolver: zodResolver(coachRegistrationSchema),
    shouldUnregister: true,
    defaultValues: {
      firstName: '', lastName: '', email: '', mobileNumber: '',
      participationYears: [], experience: [], comments: '',
      allStudentsOver18: false, liveScanCompleted: false, mandatedReporterCompleted: false,
    },
  })
  const organizationType = watch('organizationType')
  const shipping = watch('shipping')
  const participated = watch('participated')
  const allStudentsOver18 = watch('allStudentsOver18')
  const feeOption = watch('feeOption')
  const paymentChoice = watch('paymentChoice')
  const organizationDetails = organizationType === organizationOptions[0] ? schoolFields : organizationFields
  const feeDue = Boolean(feeOption && feeOption !== feeOptions[0])

  function updateCaptchaToken(token: string | null) {
    captchaTokenRef.current = token
    setCaptchaToken(token)
  }

  function clearSchoolSelection() {
    schoolId.current = undefined
  }

  function pickSchool(school: SchoolLookupMatch) {
    schoolId.current = school.id
    const options = { shouldDirty: true, shouldValidate: true }
    setValue('school.name', school.name, options)
    setValue('school.street', school.street, options)
    setValue('school.city', school.city, options)
    setValue('school.state', 'CA', options)
    setValue('school.zip', school.zip, options)
    setValue('school.district', school.district, options)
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
        body: JSON.stringify({
          ...values,
          ...(values.school && schoolId.current && { school: { ...values.school, monday_school_id: schoolId.current } }),
          captchaToken: token,
        }),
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
          <dl className="mt-2 space-y-1 text-sm text-slate-200">
            <div><dt className="inline font-semibold">Date </dt><dd className="inline">{REGISTRATION_SEASON.eventDate}</dd></div>
            <div><dt className="inline font-semibold">Location </dt><dd className="inline">{REGISTRATION_SEASON.location}</dd></div>
            <div><dt className="inline font-semibold">Registration deadline </dt><dd className="inline">{REGISTRATION_SEASON.registrationDeadline}</dd></div>
          </dl>
          <p className="text-sm text-slate-300">{REGISTRATION_SEASON.introText}</p>
        </CardHeader>
        <CardContent className="pt-6">
          <form noValidate onSubmit={onSubmit} className="space-y-6 [color-scheme:dark]">
            <fieldset disabled={isSubmitting} className="grid gap-4 sm:grid-cols-2">
              <legend className="mb-3 text-base font-semibold">Coach information</legend>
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
                <Label htmlFor="coach-email">Coach Email *</Label>
                <Input id="coach-email" className={fieldClass} maxLength={200} type="email" autoComplete="email" required {...register('email')} />
                <FieldError message={errors.email?.message} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="coach-mobile">Coach Mobile Number</Label>
                <Input id="coach-mobile" className={fieldClass} maxLength={200} type="tel" autoComplete="tel" {...register('mobileNumber')} />
              </div>
            </fieldset>

            <fieldset disabled={isSubmitting} className="space-y-2">
              <legend className="text-base font-semibold">Organization type *</legend>
              {organizationOptions.map(option => (
                <label className="flex items-start gap-2 text-sm" key={option}>
                  <input type="radio" className={choiceClass} value={option} {...register('organizationType', { onChange: clearSchoolSelection })} />
                  {option}
                </label>
              ))}
              <FieldError message={errors.organizationType?.message} />
            </fieldset>

            {organizationType && (
              <fieldset disabled={isSubmitting} className="grid gap-4 sm:grid-cols-2" key={organizationType}>
                <legend className="mb-3 text-base font-semibold">
                  {organizationType === organizationOptions[0] ? 'School details' : 'Organization details'}
                </legend>
                {organizationType === organizationOptions[0] && (
                  <div className="space-y-2">
                    <Label htmlFor="school.name">School Name *</Label>
                    <SchoolNameLookup
                      className={fieldClass}
                      field={register('school.name')}
                      onEdit={clearSchoolSelection}
                      onPick={pickSchool}
                    />
                    <FieldError message={errors.school?.name?.message} />
                  </div>
                )}
                {organizationDetails.map(field => (
                  <div className="space-y-2" key={field.name}>
                    <Label htmlFor={field.name}>{field.label}{field.required && ' *'}</Label>
                    <Input
                      id={field.name}
                      className={fieldClass}
                      autoComplete={'autoComplete' in field ? field.autoComplete : undefined}
                      maxLength={200}
                      required={field.required}
                      {...register(field.name)}
                    />
                    <FieldError message={getFieldState(field.name).error?.message} />
                  </div>
                ))}
                <FieldError message={(organizationType === organizationOptions[0] ? errors.school : errors.organization)?.message} />
              </fieldset>
            )}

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
                <div className="space-y-2">
                  <Label htmlFor="alternate-address">Alternate Address for Mailing *</Label>
                  <Textarea id="alternate-address" className={fieldClass} maxLength={1000} required {...register('alternateAddress')} />
                  <FieldError message={errors.alternateAddress?.message} />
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

            {participated === 'Yes' && (
              <fieldset disabled={isSubmitting} className="space-y-2">
                <legend className="text-base font-semibold">Participation Years</legend>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {participationYearOptions.map(year => (
                    <label className="flex items-start gap-2 text-sm" key={year}>
                      <input type="checkbox" className={choiceClass} value={year} {...register('participationYears')} />
                      {year}
                    </label>
                  ))}
                </div>
                <FieldError message={errors.participationYears?.message} />
              </fieldset>
            )}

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
              <p className="text-sm text-slate-300">{REGISTRATION_SEASON.waiverText}</p>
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
                  <label className="flex items-start gap-2 text-sm">
                    <input type="checkbox" className={choiceClass} {...register('mandatedReporterCompleted')} />
                    I have completed Mandated Reporter training within the past 2 years.
                  </label>
                </>
              )}
            </fieldset>

            <fieldset disabled={isSubmitting} className="space-y-4">
              <legend className="text-base font-semibold">Registration fee</legend>
              <p className="text-sm text-slate-300">{REGISTRATION_SEASON.feeText}</p>
              <div className="space-y-2">
                <Label htmlFor="registration-fee">Registration Fee Option *</Label>
                <select id="registration-fee" className={selectClass} defaultValue="" required {...register('feeOption')}>
                  <option value="" disabled>Select a fee option</option>
                  {feeOptions.map(option => <option value={option} key={option}>{option}</option>)}
                </select>
                <FieldError message={errors.feeOption?.message} />
              </div>

              {feeDue && (
                <div className="space-y-2">
                  <Label htmlFor="payment-choice">Payment Choice *</Label>
                  <select id="payment-choice" className={selectClass} defaultValue="" required {...register('paymentChoice')}>
                    <option value="" disabled>Select a payment choice</option>
                    {paymentChoiceOptions.map(option => <option value={option} key={option}>{option}</option>)}
                  </select>
                  <FieldError message={errors.paymentChoice?.message} />
                </div>
              )}

              {feeDue && paymentChoice === paymentChoiceOptions[0] && (
                <fieldset className="space-y-4 rounded-md border border-slate-700 bg-slate-900/40 p-4">
                  <legend className="px-1 text-sm font-semibold">Scholarship request</legend>
                  <div className="space-y-2">
                    <Label htmlFor="scholarship-amount">Scholarship Amount *</Label>
                    <select id="scholarship-amount" className={selectClass} defaultValue="" required {...register('scholarship.amount')}>
                      <option value="" disabled>Select a scholarship amount</option>
                      {scholarshipAmountOptions.map(option => <option value={option} key={option}>{option}</option>)}
                    </select>
                    <FieldError message={errors.scholarship?.amount?.message} />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="scholarship-reason">Reason for needing a scholarship *</Label>
                    <Textarea id="scholarship-reason" className={fieldClass} maxLength={1000} required {...register('scholarship.reason')} />
                    <FieldError message={errors.scholarship?.reason?.message} />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="scholarship-funding">Other funding sources sought *</Label>
                    <Textarea id="scholarship-funding" className={fieldClass} maxLength={1000} required {...register('scholarship.otherFunding')} />
                    <FieldError message={errors.scholarship?.otherFunding?.message} />
                  </div>
                  <FieldError message={errors.scholarship?.message} />
                </fieldset>
              )}

              {feeDue && paymentChoice === paymentChoiceOptions[1] && (
                <div className="space-y-2 rounded-md border border-slate-700 bg-slate-900/40 p-4 text-sm text-slate-300">
                  <a href={REGISTRATION_SEASON.paymentUrl} target="_blank" rel="noopener noreferrer" className={linkClass}>
                    Registration Payment Site
                  </a>
                  <p>{REGISTRATION_SEASON.paymentText.destination}</p>
                  <p>{REGISTRATION_SEASON.paymentText.instructions}</p>
                  <p>{REGISTRATION_SEASON.paymentText.donation}</p>
                  <p>{REGISTRATION_SEASON.paymentText.returnToForm}</p>
                </div>
              )}
            </fieldset>

            <div className="space-y-2">
              <Label htmlFor="registration-comments">Comments</Label>
              <Textarea id="registration-comments" className={fieldClass} maxLength={1000} disabled={isSubmitting} {...register('comments')} />
              <FieldError message={errors.comments?.message} />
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
