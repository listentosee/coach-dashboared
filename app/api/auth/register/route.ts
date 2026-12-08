import { rejectPublicRateLimit } from '@/lib/api/public-rate-limit';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException } from '@/lib/errors';
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requestHostnames, verifyTurnstile } from '@/lib/auth/turnstile'
import { CredentialUnavailableError } from '@/lib/secrets/errors'
import { TURNSTILE_ACTIONS } from '@/lib/auth/turnstile-actions'
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server'
import { getUserById } from '@/lib/supabase/auth-admin'
import {
  assistantRegistrationSchema, buildRegistrationMeta, coachRegistrationSchema, organizationOptions,
  registrationSchoolName, type RegistrationMetaAssistant,
} from '@/lib/validation/coach-registration'
import { findEmailConflicts, normalizeEmail } from '@/lib/validation/email-uniqueness'

const tokenSchema = z.string().trim().min(1).max(2048)

function verificationFailed() {
  return apiError("FORBIDDEN", "Verification failed. Please try again.", 403)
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
  if (!user || user.email_confirmed_at || user.confirmed_at || normalizeEmail(user.email) !== conflict.email) {
    return true
  }
  const { data: profile, error: profileError } = await supabase.from('profiles')
    .select('coach_registration_pending')
    .eq('id', conflict.recordId)
    .single()
  if (profileError) throw profileError
  return profile?.coach_registration_pending !== true
}

// The head coach's school for an open invitation to this address, or null.
// The signed-out form never receives it: it goes only into the new account.
async function invitingSchool(email: string) {
  const supabase = getServiceRoleSupabaseClient()
  const { data: link, error } = await supabase.from('coach_assistants')
    .select('head_coach_id')
    .eq('invited_email', normalizeEmail(email))
    .eq('status', 'invited')
    .maybeSingle()
  if (error) throw error
  if (!link) return null
  const { data: head, error: headError } = await supabase.from('profiles')
    .select('school_name, organization_type')
    .eq('id', link.head_coach_id)
    .single()
  if (headError) throw headError
  return {
    school_name: head.school_name ?? '',
    // Coaches registered before the current form have no stored type.
    organization_type: head.organization_type ?? organizationOptions[0],
  }
}

export const POST = apiHandler(async (request: NextRequest) => {
  const limited = rejectPublicRateLimit(request, 'coach-register');
  if (limited) return limited;

  const body = await request.json().catch(() => null)
  const { captchaToken, ...answers } = body && typeof body === 'object' ? body : {} as Record<string, unknown>
  const assistant = answers.assistant === true ? assistantRegistrationSchema.parse(answers) : null
  const values = assistant ?? coachRegistrationSchema.parse(answers)
  const token = tokenSchema.parse(captchaToken)
  let school: Awaited<ReturnType<typeof invitingSchool>> = null

  try {
    if (await hasRegistrationConflict(values.email)) {
      const verified = await verifyTurnstile(token, {
        hostnames: requestHostnames(request),
        action: TURNSTILE_ACTIONS.register,
      })
      return verified
        ? apiError("EMAIL_CONFLICT", "Email already in use", 409)
        : verificationFailed()
    }
    if (assistant) {
      school = await invitingSchool(assistant.email)
      if (!school) {
        const verified = await verifyTurnstile(token, {
          hostnames: requestHostnames(request),
          action: TURNSTILE_ACTIONS.register,
        })
        return verified
          ? apiError("INVITATION_CLOSED", "This invitation is no longer open", 410)
          : verificationFailed()
      }
    }
  } catch (error) {
    if (error instanceof ApiException) throw error;
    if (error instanceof CredentialUnavailableError) {
      return apiError("CREDENTIAL_UNAVAILABLE", "Service temporarily unavailable", 503)
    }
    return apiError("INTERNAL_ERROR", "Failed to validate email uniqueness", 500)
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
        captchaToken: token,
        data: {
          first_name: values.firstName,
          last_name: values.lastName,
          mobile_number: values.mobileNumber,
          ...(assistant && school
            ? {
              ...school,
              registration_meta: {
                version: 2, assistant: true, all_students_over_18: assistant.allStudentsOver18,
              } satisfies RegistrationMetaAssistant,
            }
            : 'organizationType' in values && {
              school_name: registrationSchoolName(values),
              organization_type: values.organizationType,
              registration_meta: buildRegistrationMeta(values),
            }),
          live_scan_completed: values.liveScanCompleted,
          mandated_reporter_completed: values.mandatedReporterCompleted,
        },
      },
    })
    if (!error) return NextResponse.json(success({ ok: true }))
    if (error.code === 'captcha_failed') return verificationFailed()
  } catch (error) {
    if (error instanceof ApiException) throw error
    // Return the same fixed error for SDK or transport failures.
  }

  return apiError("DELIVERY_FAILED", "Could not send the verification link. Try again.", 502)
});
