import type { EmailOtpType } from '@supabase/supabase-js'
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'

const emailOtpTypes = new Set<string>([
  'signup', 'invite', 'magiclink', 'recovery', 'email_change', 'email',
] satisfies EmailOtpType[])

function isEmailOtpType(value: string | null): value is EmailOtpType {
  return value !== null && emailOtpTypes.has(value)
}

function internalDestination(next: string | null, origin: string): URL {
  const fallback = new URL('/dashboard', origin)
  if (!next?.startsWith('/') || next.startsWith('//')) return fallback

  try {
    const destination = new URL(next, origin)
    return destination.origin === origin ? destination : fallback
  } catch {
    return fallback
  }
}

export async function GET(request: NextRequest) {
  const { origin, searchParams } = new URL(request.url)
  const login = new URL('/auth/login', origin)
  const code = searchParams.get('code')
  const tokenHash = searchParams.get('token_hash')
  const type = searchParams.get('type')
  const accessToken = searchParams.get('access_token')
  const refreshToken = searchParams.get('refresh_token')

  try {
    const { auth } = createServerClient()
    let authResult

    if (code) {
      authResult = await auth.exchangeCodeForSession(code)
    } else if (tokenHash && isEmailOtpType(type)) {
      authResult = await auth.verifyOtp({ type, token_hash: tokenHash })
    } else if (accessToken && refreshToken) {
      authResult = await auth.setSession({ access_token: accessToken, refresh_token: refreshToken })
    } else {
      return NextResponse.redirect(login)
    }

    if (authResult.error || !authResult.data.session) {
      return NextResponse.redirect(login)
    }

    const destination = type === 'recovery'
      ? new URL('/auth/set-password', origin)
      : internalDestination(searchParams.get('next'), origin)
    return NextResponse.redirect(destination)
  } catch {
    return NextResponse.redirect(login)
  }
}
