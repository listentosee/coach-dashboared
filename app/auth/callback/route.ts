// Admission: Uses the Supabase Auth code or legacy session credentials. Email OTP links hand off to the confirmation challenge.
import { NextResponse, type NextRequest } from 'next/server'
import {
  authReturnResponse, isEmailOtpType, resolveAuthReturn, safeInternalDestination, type AuthReturnResult,
} from '@/lib/auth/auth-return'
import { createServerClient } from '@/lib/supabase/server'

export async function GET(request: NextRequest) {
  const { origin, searchParams } = new URL(request.url)
  const tokenHash = searchParams.get('token_hash')
  const type = searchParams.get('type')
  if (tokenHash !== null) {
    const confirmUrl = new URL('/auth/confirm', origin)
    confirmUrl.searchParams.set('token_hash', tokenHash)
    if (type !== null) confirmUrl.searchParams.set('type', type)

    const next = safeInternalDestination(searchParams.get('next'), origin)
    // A normalized on-origin URL can still have a scheme-relative pathname.
    if (next && !next.pathname.startsWith('//')) {
      confirmUrl.searchParams.set('next', next.pathname + next.search + next.hash)
    }

    return NextResponse.redirect(confirmUrl, {
      status: 307,
      headers: { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' },
    })
  }

  const code = searchParams.get('code')
  const accessToken = searchParams.get('access_token')
  const refreshToken = searchParams.get('refresh_token')
  const otpType = isEmailOtpType(type) ? type : null
  const returnType = code ? 'pkce'
    : accessToken && refreshToken ? 'session'
    : otpType ?? 'unknown'

  let result: AuthReturnResult
  try {
    const supabase = createServerClient()
    const { auth } = supabase
    let authResult

    if (code) {
      authResult = await auth.exchangeCodeForSession(code)
    } else if (accessToken && refreshToken) {
      authResult = await auth.setSession({ access_token: accessToken, refresh_token: refreshToken })
    } else {
      return authReturnResponse(request, returnType, { outcome: 'malformed' })
    }

    result = await resolveAuthReturn(supabase, authResult, {
      origin, next: searchParams.get('next'), type, verifiedRecovery: false,
    })
  } catch {
    result = { outcome: 'rejected' }
  }
  return authReturnResponse(request, returnType, result)
}
