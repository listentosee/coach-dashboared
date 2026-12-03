import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requestHostnames, verifyTurnstile } from '@/lib/auth/turnstile'
import { CredentialUnavailableError } from '@/lib/secrets/errors'
import { TURNSTILE_ACTIONS } from '@/lib/auth/turnstile-actions'
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server'
import { getUserById } from '@/lib/supabase/auth-admin'
import { coachRegistrationSchema } from '@/lib/validation/coach-registration'
import { findEmailConflicts, normalizeEmail } from '@/lib/validation/email-uniqueness'

const tokenSchema = z.string().trim().min(1).max(2048)

function verificationFailed() {
  return NextResponse.json({ error: 'Verification failed. Please try again.' }, { status: 403 })
}

async function hasRegistrationConflict(email: string) {
  const supabase = getServiceRoleSupabaseClient()
  const { conflicts } = await findEmailConflicts({ supabase, emails: [email] })
  if (conflicts.length === 0) return false

  const [conflict] = conflicts
  if (conflicts.length !== 1 || conflict.source !== 'profile') return true

  // Keep resending available for an unconfirmed self-registration on this address.
  const { data, error } = await getUserById(conflict.recordId)
  if (error && error.status !== 404) throw error
  const user = data?.user
  return !(user && !user.email_confirmed_at && !user.confirmed_at &&
    normalizeEmail(user.email) === conflict.email && user.app_metadata.coach_registration_pending === true)
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null)
  const registration = coachRegistrationSchema.safeParse(body)
  if (!registration.success) {
    return NextResponse.json({ error: 'Invalid registration details.' }, { status: 400 })
  }

  const token = tokenSchema.safeParse(body?.captchaToken)
  if (!token.success) return verificationFailed()

  const values = registration.data
  try {
    if (await hasRegistrationConflict(values.email)) {
      const verified = await verifyTurnstile(token.data, {
        hostnames: requestHostnames(request),
        action: TURNSTILE_ACTIONS.register,
      })
      return verified
        ? NextResponse.json({ error: 'Email already in use' }, { status: 409 })
        : verificationFailed()
    }
  } catch (error) {
    if (error instanceof CredentialUnavailableError) {
      return NextResponse.json({ error: 'Service temporarily unavailable' }, { status: 503 })
    }
    return NextResponse.json({ error: 'Failed to validate email uniqueness' }, { status: 500 })
  }

  const redirect = new URL('/auth/callback', request.url)
  redirect.searchParams.set('next', '/auth/set-password?new=1')
  try {
    const { auth } = createServerClient()
    const { error } = await auth.signInWithOtp({
      email: values.email,
      options: {
        shouldCreateUser: true,
        emailRedirectTo: redirect.href,
        captchaToken: token.data,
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
    if (!error) return NextResponse.json({ ok: true })
    if (error.code === 'captcha_failed') return verificationFailed()
  } catch {
    // Return the same fixed error for SDK or transport failures.
  }

  return NextResponse.json({ error: 'Could not send the verification link. Try again.' }, { status: 502 })
}
