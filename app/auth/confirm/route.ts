import { createServerClient, type SetAllCookies } from '@supabase/ssr'
import type { NextRequest } from 'next/server'
import { authReturnResponse, isEmailOtpType, resolveAuthReturn, type AuthReturnResult } from '@/lib/auth/auth-return'

export async function GET(request: NextRequest) {
  const { origin, searchParams } = new URL(request.url)
  const tokenHash = searchParams.get('token_hash')
  const type = searchParams.get('type')
  const otpType = isEmailOtpType(type) ? type : 'unknown'

  if (!tokenHash || otpType === 'unknown') {
    return authReturnResponse(request, otpType, { outcome: 'malformed' })
  }

  const cookiesToApply: Parameters<SetAllCookies>[0] = []
  const responseHeaders = new Headers()
  let result: AuthReturnResult

  try {
    const { auth } = createServerClient(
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

    const authResult = await auth.verifyOtp({ type: otpType, token_hash: tokenHash })
    result = await resolveAuthReturn(auth, authResult, {
      origin, next: searchParams.get('next'), type: otpType, verifiedRecovery: otpType === 'recovery',
    })
  } catch {
    result = { outcome: 'rejected' }
  }

  if (result.outcome === 'verified') {
    for (const parameter of ['token_hash', 'type', 'next']) result.destination.searchParams.delete(parameter)
  }

  const response = authReturnResponse(request, otpType, result)
  responseHeaders.forEach((value, name) => response.headers.set(name, value))
  for (const { name, value, options } of cookiesToApply) {
    // A failed recovery can clear cookies from local sign-out.
    if (result.outcome === 'verified' || options.maxAge === 0) response.cookies.set(name, value, options)
  }
  return response
}
