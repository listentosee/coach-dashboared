'use client'

import React, { useState } from 'react'
import Link from 'next/link'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { supabase } from '@/lib/supabase/client'

const organizationOptions = ['CA Education Institution (In IE Region)', 'Other'] as const
const shippingOptions = ['Organization Address', 'Other'] as const
const experienceOptions = [
  'Cyber Coach',
  'New to coaching',
  'Participated in CyberPatriot',
  "Participated in CTF's",
  'Teach cybersecurity classes',
  'Participated in NCL',
  'Participated in Mayors Cup',
  'Teach computer science classes',
  'Participated in College Cyber Competitions',
] as const
const feeOptions = [
  'K-12 public school in Inland Empire (fee waived)',
  'K-12 school outside IE region ($500 fee per coach required)',
  'Charter or Private School ($500 fee per coach required)',
  'Community College ($500 fee per coach required)',
] as const
const addressFields = [
  { key: 'address', label: 'Address', autoComplete: 'street-address', error: 'Enter an address.' },
  { key: 'city', label: 'City', autoComplete: 'address-level2', error: 'Enter a city.' },
  { key: 'state', label: 'State/Province', autoComplete: 'address-level1', error: 'Enter a state or province.' },
  { key: 'zip', label: 'ZIP/Postal code', autoComplete: 'postal-code', error: 'Enter a ZIP or postal code.' },
] as const

const registration = z.object({
  firstName: z.string().trim().min(1, 'Enter your first name.'),
  lastName: z.string().trim().min(1, 'Enter your last name.'),
  email: z.string().trim().email('Enter a valid email address.').toLowerCase(),
  mobileNumber: z.string().trim(),
  organizationType: z.enum(organizationOptions, { message: 'Select an organization type.' }),
  shipping: z.enum(shippingOptions, { message: 'Select a shipping address.' }),
  alternateAddress: z.object({
    address: z.string().trim(),
    city: z.string().trim(),
    state: z.string().trim(),
    zip: z.string().trim(),
  }),
  participated: z.enum(['Yes', 'No'], { message: 'Select Yes or No.' }),
  experience: z.array(z.enum(experienceOptions)).min(1, 'Select at least one experience option.'),
  feeOption: z.enum(feeOptions, { message: 'Select a registration fee option.' }),
  comments: z.string().trim(),
  allStudentsOver18: z.boolean(),
  liveScanCompleted: z.boolean(),
  mandatedReporterCompleted: z.boolean(),
}).superRefine((value, context) => {
  if (value.shipping === 'Other') {
    for (const field of addressFields) {
      if (!value.alternateAddress[field.key]) {
        context.addIssue({ code: 'custom', path: ['alternateAddress', field.key], message: field.error })
      }
    }
  }
})

type Registration = z.infer<typeof registration>

function FieldError({ message }: { message?: string }) {
  return message ? <p className="text-sm text-red-700" role="alert">{message}</p> : null
}

export default function RegisterPage() {
  const [error, setError] = useState<string>()
  const [sent, setSent] = useState(false)
  const { register, handleSubmit, watch, formState: { errors, isSubmitting } } = useForm<Registration>({
    resolver: zodResolver(registration),
    defaultValues: {
      firstName: '', lastName: '', email: '', mobileNumber: '',
      alternateAddress: { address: '', city: '', state: '', zip: '' },
      experience: [], comments: '',
      allStudentsOver18: false, liveScanCompleted: false, mandatedReporterCompleted: false,
    },
  })
  const shipping = watch('shipping')

  async function submit(values: Registration) {
    setError(undefined)

    try {
      const validation = await fetch('/api/validation/email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ emails: [values.email], purpose: 'coach_registration' }),
      })
      if (validation.status === 409) {
        setError('That email cannot be used for a new registration. Sign in or use another email.')
        return
      }
      if (!validation.ok) {
        setError('Could not verify the email address. Try again.')
        return
      }

      const redirect = `${window.location.origin}/auth/callback?next=${encodeURIComponent('/auth/set-password?new=1')}`
      const { error: otpError } = await supabase.auth.signInWithOtp({
        email: values.email,
        options: {
          shouldCreateUser: true,
          emailRedirectTo: redirect,
          data: {
            first_name: values.firstName,
            last_name: values.lastName,
            mobile_number: values.mobileNumber,
            organization_type: values.organizationType,
            live_scan_completed: values.liveScanCompleted,
            mandated_reporter_completed: values.mandatedReporterCompleted,
            registration_meta: {
              experience: values.experience,
              participated_before: values.participated === 'Yes',
              fee_option: values.feeOption,
              shipping_address_choice: values.shipping,
              ...(values.shipping === 'Other' ? { alternate_address: values.alternateAddress } : {}),
              comments: values.comments,
              all_students_over_18: values.allStudentsOver18,
            },
          },
        },
      })
      if (otpError) {
        setError('Could not send the verification link. Try again.')
        return
      }

      setSent(true)
    } catch {
      setError('Registration could not be submitted. Try again.')
    }
  }

  if (sent) {
    return (
      <main className="min-h-screen bg-slate-50 px-4 py-12">
        <Card className="mx-auto max-w-lg">
          <CardHeader>
            <CardTitle>Check your email</CardTitle>
            <CardDescription>Open your verification link to set a password and finish registration.</CardDescription>
          </CardHeader>
          <CardContent><Link href="/auth/login" className="text-sm underline">Back to sign in</Link></CardContent>
        </Card>
      </main>
    )
  }

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-8 sm:py-12">
      <Card className="mx-auto max-w-3xl border-slate-200 text-slate-900">
        <CardHeader className="border-b border-slate-100">
          <CardTitle>Coach registration</CardTitle>
          <CardDescription>Complete the form to receive a verification link by email.</CardDescription>
        </CardHeader>
        <CardContent className="pt-6">
          <form noValidate onSubmit={handleSubmit(submit)} className="space-y-6">
            <fieldset disabled={isSubmitting} className="grid gap-4 sm:grid-cols-2">
              <legend className="mb-3 text-base font-semibold">Coach information</legend>
              <div className="space-y-2">
                <Label htmlFor="first-name">First Name *</Label>
                <Input id="first-name" autoComplete="given-name" required {...register('firstName')} />
                <FieldError message={errors.firstName?.message} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="last-name">Last Name *</Label>
                <Input id="last-name" autoComplete="family-name" required {...register('lastName')} />
                <FieldError message={errors.lastName?.message} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="coach-email">Coach Email *</Label>
                <Input id="coach-email" type="email" autoComplete="email" required {...register('email')} />
                <FieldError message={errors.email?.message} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="coach-mobile">Coach Mobile Number</Label>
                <Input id="coach-mobile" type="tel" autoComplete="tel" {...register('mobileNumber')} />
              </div>
            </fieldset>

            <fieldset disabled={isSubmitting} className="space-y-2 border-t border-slate-100 pt-3">
              <legend className="text-base font-semibold">Organization type *</legend>
              {organizationOptions.map(option => (
                <label className="flex items-start gap-2 text-sm" key={option}>
                  <input type="radio" value={option} {...register('organizationType')} />
                  {option}
                </label>
              ))}
              <FieldError message={errors.organizationType?.message} />
            </fieldset>

            <fieldset disabled={isSubmitting} className="space-y-2">
              <legend className="text-base font-semibold">Ship coins/awards to? *</legend>
              {shippingOptions.map(option => (
                <label className="flex items-start gap-2 text-sm" key={option}>
                  <input type="radio" value={option} {...register('shipping')} />
                  {option}
                </label>
              ))}
              <FieldError message={errors.shipping?.message} />
              {shipping === 'Other' && (
                <div className="grid gap-4 rounded-md bg-slate-50 p-4 sm:grid-cols-2">
                  {addressFields.map(field => (
                    <div className="space-y-2" key={field.key}>
                      <Label htmlFor={`alternate-${field.key}`}>{field.label}</Label>
                      <Input
                        id={`alternate-${field.key}`}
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
                  <input type="radio" value={option} {...register('participated')} />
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
                    <input type="checkbox" value={option} {...register('experience')} />
                    {option}
                  </label>
                ))}
              </div>
              <FieldError message={errors.experience?.message} />
            </fieldset>

            <fieldset disabled={isSubmitting} className="space-y-2">
              <legend className="text-base font-semibold">Verification</legend>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" {...register('allStudentsOver18')} />
                All Students are Over 18 Years Old
              </label>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" {...register('liveScanCompleted')} />
                I have completed a Live Scan.
              </label>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" {...register('mandatedReporterCompleted')} />
                I have completed Mandated Reporter training.
              </label>
            </fieldset>

            <div className="space-y-2">
              <Label htmlFor="registration-fee">Registration Fee Option *</Label>
              <select
                id="registration-fee"
                className="min-h-10 w-full rounded-md border border-input bg-white px-3 py-2 text-sm"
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
              <Textarea id="registration-comments" disabled={isSubmitting} {...register('comments')} />
            </div>

            <FieldError message={error} />
            <div className="flex flex-wrap items-center gap-4">
              <Button type="submit" disabled={isSubmitting}>
                {isSubmitting ? 'Sending…' : 'Send verification link'}
              </Button>
              <Link href="/auth/login" className="text-sm underline">Back to sign in</Link>
            </div>
          </form>
        </CardContent>
      </Card>
    </main>
  )
}
