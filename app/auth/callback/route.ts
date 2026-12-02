import type { NextRequest } from 'next/server'
import { authReturnResponse, isEmailOtpType, resolveAuthReturn, type AuthReturnResult } from '@/lib/auth/auth-return'
import { createServerClient } from '@/lib/supabase/server'

export async function GET(request: NextRequest) {
  const { origin, searchParams } = new URL(request.url)
  const code = searchParams.get('code')
  const tokenHash = searchParams.get('token_hash')
  const type = searchParams.get('type')
  const accessToken = searchParams.get('access_token')
  const refreshToken = searchParams.get('refresh_token')
  const otpType = isEmailOtpType(type) ? type : null
  const returnType = code ? 'pkce'
    : tokenHash && otpType ? otpType
    : accessToken && refreshToken ? 'session'
    : otpType ?? 'unknown'

  let result: AuthReturnResult
  try {
    const { auth } = createServerClient()
    let authResult
    let verifiedRecovery = false

    if (code) {
      authResult = await auth.exchangeCodeForSession(code)
    } else if (tokenHash && otpType) {
      authResult = await auth.verifyOtp({ type: otpType, token_hash: tokenHash })
      verifiedRecovery = otpType === 'recovery'
    } else if (accessToken && refreshToken) {
      authResult = await auth.setSession({ access_token: accessToken, refresh_token: refreshToken })
    } else {
      return authReturnResponse(request, returnType, { outcome: 'malformed' })
    }

    result = await resolveAuthReturn(auth, authResult, {
      origin, next: searchParams.get('next'), type, verifiedRecovery,
    })
  } catch {
    result = { outcome: 'rejected' }
  }
  return authReturnResponse(request, returnType, result)
}
