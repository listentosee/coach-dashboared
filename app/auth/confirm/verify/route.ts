import { z } from 'zod'
import { createServerClient, type SetAllCookies } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { authReturnResponse, isEmailOtpType, logAuthConfirm, resolveAuthReturn, type AuthReturnResult } from '@/lib/auth/auth-return'
import { requestHostnames, verifyTurnstile } from '@/lib/auth/turnstile'
import { TURNSTILE_ACTIONS } from '@/lib/auth/turnstile-actions'
import { CredentialUnavailableError } from '@/lib/secrets/errors'

function formText(form: FormData | null, name: string): string | null {
  const value = form?.get(name)
  return typeof value === 'string' ? value : null
}

const confirmationSchema = z.object({
  tokenHash: z.string().refine((value) => Boolean(value.trim())),
  otpType: z.string().refine(isEmailOtpType),
  next: z.string().nullable(),
  captchaToken: z.string().nullable(),
})

function confirmedOtpType(value: string | null) {
  return isEmailOtpType(value) ? value : 'unknown'
}

export async function POST(request: NextRequest) {
  const form = await request.formData().catch(() => null)
  const requestedType = confirmedOtpType(formText(form, 'type'))
  let fields: z.infer<typeof confirmationSchema>
  try {
    fields = confirmationSchema.parse({
      tokenHash: formText(form, 'token_hash'),
      otpType: requestedType,
      next: formText(form, 'next'),
      captchaToken: formText(form, 'captchaToken'),
    })
  } catch (error) {
    if (!(error instanceof z.ZodError)) throw error
    return authReturnResponse(request, requestedType, { outcome: 'malformed' }, 303)
  }
  const { tokenHash, otpType, next, captchaToken } = fields
  const { origin } = new URL(request.url)
  let challengeAccepted = false
  try {
    challengeAccepted = !!captchaToken && await verifyTurnstile(captchaToken, {
      hostnames: requestHostnames(request),
      action: TURNSTILE_ACTIONS.confirmEmail,
    })
  } catch (error) {
    if (!(error instanceof CredentialUnavailableError)) throw error
    return NextResponse.json({ error: 'Service temporarily unavailable' }, {
      status: 503,
      headers: { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' },
    })
  }

  if (!challengeAccepted) {
    const retry = new URL('/auth/confirm', origin)
    retry.searchParams.set('token_hash', tokenHash)
    retry.searchParams.set('type', otpType)
    if (next) retry.searchParams.set('next', next)
    retry.searchParams.set('retry', '1')
    logAuthConfirm(request.headers, otpType, 'challenge_failed')
    return NextResponse.redirect(retry, {
      status: 303,
      headers: { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' },
    })
  }

  const cookiesToApply: Parameters<SetAllCookies>[0] = []
  const responseHeaders = new Headers()
  let result: AuthReturnResult

  try {
    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_DB_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_DB_SUPABASE_ANON_KEY!,
      {
        cookieOptions: { secure: request.nextUrl.protocol === 'https:' },
        cookies: {
          getAll: () => request.cookies.getAll(),
          setAll(cookies, headers) {
            cookiesToApply.push(...cookies)
            for (const { name, value } of cookies) request.cookies.set(name, value)
            for (const [name, value] of Object.entries(headers)) responseHeaders.set(name, value)
          },
        },
      },
    )

    const authResult = await supabase.auth.verifyOtp({ type: otpType, token_hash: tokenHash })
    result = await resolveAuthReturn(supabase, authResult, {
      origin, next, type: otpType, verifiedRecovery: otpType === 'recovery',
    })
  } catch {
    result = { outcome: 'rejected' }
  }

  if (result.outcome === 'verified') {
    for (const parameter of ['token_hash', 'type', 'next']) result.destination.searchParams.delete(parameter)
  }

  const response = authReturnResponse(request, otpType, result, 303)
  responseHeaders.forEach((value, name) => response.headers.set(name, value))
  for (const { name, value, options } of cookiesToApply) {
    // A failed recovery can clear cookies from local sign-out.
    if (result.outcome === 'verified' || options.maxAge === 0) response.cookies.set(name, value, options)
  }
  return response
}
