import { NextRequest, NextResponse } from 'next/server'
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server'

export async function POST(request: NextRequest) {
  try {
    const authed = createServerClient()
    const { data: { user }, error: authError } = await authed.auth.getUser()
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const contentType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    if (contentType !== 'application/json') {
      return NextResponse.json({ error: 'Expected a JSON request' }, { status: 400 })
    }

    const body = await request.json().catch(() => null) as { password?: unknown, captchaToken?: unknown } | null
    if (typeof body?.password !== 'string' || body.password.length < 6) {
      return NextResponse.json({ error: 'Password must be at least 6 characters' }, { status: 400 })
    }
    const { password, captchaToken } = body

    const { admin } = getServiceRoleSupabaseClient().auth
    const { data: existing, error: lookupError } = await admin.getUserById(user.id)
    if (lookupError || !existing.user) {
      return NextResponse.json({ error: 'Could not update your password' }, { status: 400 })
    }
    const appMetadata = existing.user.app_metadata
    if (appMetadata?.must_change_password !== true) {
      return NextResponse.json({ error: 'Password setup is not pending' }, { status: 403 })
    }

    const { error: updateError } = await admin.updateUserById(user.id, {
      password,
      app_metadata: { ...appMetadata, must_change_password: false },
    })
    if (updateError) {
      return NextResponse.json({ error: 'Could not update your password' }, { status: 400 })
    }

    const refreshed = await authed.auth.refreshSession().catch(() => null)
    if (!refreshed?.error && refreshed?.data.session) {
      return NextResponse.json({ success: true })
    }

    // The Auth admin password update can revoke the old session.
    if (user.email && typeof captchaToken === 'string' && captchaToken.trim()) {
      const signedIn = await authed.auth.signInWithPassword({
        email: user.email,
        password,
        options: { captchaToken },
      }).catch(() => null)
      if (!signedIn?.error && signedIn?.data.session) {
        return NextResponse.json({ success: true })
      }
    }

    return NextResponse.json({ success: true, requiresSignIn: true })
  } catch {
    return NextResponse.json({ error: 'Could not complete password setup' }, { status: 500 })
  }
}
