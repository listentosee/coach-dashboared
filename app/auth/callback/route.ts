import type { EmailOtpType } from '@supabase/supabase-js'
import { NextRequest, NextResponse } from 'next/server'
import { verifyRecoveryPurpose } from '@/lib/coach-registration/recovery-purpose'
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server'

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
  const purpose = searchParams.get('purpose')
  const accessToken = searchParams.get('access_token')
  const refreshToken = searchParams.get('refresh_token')

  try {
    const { auth } = createServerClient()
    let authResult
    let verifiedRecovery = false

    if (code) {
      authResult = await auth.exchangeCodeForSession(code)
    } else if (tokenHash && isEmailOtpType(type)) {
      if (type === 'recovery' && !purpose) return NextResponse.redirect(login)
      authResult = await auth.verifyOtp({ type, token_hash: tokenHash })
      verifiedRecovery = type === 'recovery'
    } else if (accessToken && refreshToken) {
      authResult = await auth.setSession({ access_token: accessToken, refresh_token: refreshToken })
    } else {
      return NextResponse.redirect(login)
    }

    if (authResult.error || !authResult.data.session) {
      return NextResponse.redirect(login)
    }

    const user = authResult.data.user ?? authResult.data.session.user
    if (!user) return NextResponse.redirect(login)

    if (verifiedRecovery) {
      try {
        // Supabase uses the same token class for recovery and magic-link sign-in.
        if (!verifyRecoveryPurpose(purpose, user.email, origin)) throw new Error('Invalid recovery purpose')
        const { error } = await getServiceRoleSupabaseClient().auth.admin.updateUserById(user.id, {
          app_metadata: { must_change_password: true },
        })
        if (error) throw error
      } catch {
        await auth.signOut({ scope: 'local' })
        return NextResponse.redirect(login)
      }
      return NextResponse.redirect(new URL('/auth/set-password', origin))
    }

    // Auth sets both fields on insert, before any verification path can issue a session.
    if (user.email_confirmed_at && user.app_metadata.coach_registration_pending === true &&
        user.app_metadata.must_change_password === true) {
      return NextResponse.redirect(new URL('/auth/set-password?new=1', origin))
    }

    const destination = type === 'recovery'
      ? new URL('/auth/set-password', origin)
      : internalDestination(searchParams.get('next'), origin)
    return NextResponse.redirect(destination)
  } catch {
    return NextResponse.redirect(login)
  }
}
