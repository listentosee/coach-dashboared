import type { EmailOtpType, SupabaseClient } from '@supabase/supabase-js'
import { NextResponse, type NextRequest } from 'next/server'
import { logger } from '@/lib/logging/safe-logger'
import { getServiceRoleSupabaseClient } from '@/lib/supabase/server'

const emailOtpTypes = new Set<string>([
  'signup', 'invite', 'magiclink', 'recovery', 'email_change', 'email',
] satisfies EmailOtpType[])

export function isEmailOtpType(value: string | null): value is EmailOtpType {
  return value !== null && emailOtpTypes.has(value)
}

type AuthReturnType = EmailOtpType | 'pkce' | 'session' | 'unknown'
export type AuthReturnResult =
  | { outcome: 'verified'; destination: URL }
  | { outcome: 'rejected' | 'malformed' | 'flag_failed' }

type AuthConfirmOutcome = AuthReturnResult['outcome'] | 'presented' | 'challenge_failed'

export function safeInternalDestination(next: string | null, origin: string): URL | null {
  if (!next?.startsWith('/') || next.startsWith('//')) return null

  try {
    const destination = new URL(next, origin)
    return destination.origin === origin ? destination : null
  } catch {
    return null
  }
}

export async function resolveAuthReturn(
  supabase: Pick<SupabaseClient, 'auth' | 'from'>,
  result: Awaited<ReturnType<SupabaseClient['auth']['verifyOtp']>>,
  { origin, next, type, verifiedRecovery }: {
    origin: string
    next: string | null
    type: string | null
    verifiedRecovery: boolean
  },
): Promise<AuthReturnResult> {
  if (result.error || !result.data.session) return { outcome: 'rejected' }

  const user = result.data.user ?? result.data.session.user
  if (!user) return { outcome: 'rejected' }

  if (verifiedRecovery) {
    try {
      const { error } = await getServiceRoleSupabaseClient().from('profiles')
        .update({ must_change_password: true })
        .eq('id', user.id)
        .select('id')
        .single()
      if (error) throw error
    } catch {
      try {
        await supabase.auth.signOut({ scope: 'local' })
      } catch {
        // Report the flag failure even if the local session cannot be revoked.
      }
      return { outcome: 'flag_failed' }
    }
    return { outcome: 'verified', destination: new URL('/auth/set-password', origin) }
  }

  if (user.email_confirmed_at) {
    const { data: profile, error } = await supabase.from('profiles')
      .select('coach_registration_pending, must_change_password')
      .eq('id', user.id)
      .single()
    if (error || !profile) return { outcome: 'rejected' }
    if (profile.coach_registration_pending && profile.must_change_password) {
      return { outcome: 'verified', destination: new URL('/auth/set-password?new=1', origin) }
    }
  }

  const destination = type === 'recovery'
    ? new URL('/auth/set-password', origin)
    : safeInternalDestination(next, origin) ?? new URL('/dashboard', origin)
  return { outcome: 'verified', destination }
}

export function logAuthConfirm(headers: Pick<Headers, 'get'>, type: AuthReturnType, outcome: AuthConfirmOutcome) {
  const country = headers.get('x-vercel-ip-country')
  const region = headers.get('x-vercel-ip-country-region')
  logger.info('auth_confirm', {
    type,
    outcome,
    country: country && /^[A-Z]{2}$/.test(country) ? country : null,
    region: region && /^[A-Z0-9]{1,3}$/.test(region) ? region : null,
  })
}

export function authReturnResponse(request: NextRequest, type: AuthReturnType, result: AuthReturnResult, status = 307) {
  logAuthConfirm(request.headers, type, result.outcome)
  const destination = result.outcome === 'verified'
    ? result.destination
    : new URL('/auth/login?error=auth_callback_failed', request.url)
  return NextResponse.redirect(destination, {
    status,
    headers: { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' },
  })
}
