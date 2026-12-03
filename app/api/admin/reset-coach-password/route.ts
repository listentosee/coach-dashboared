import { NextRequest, NextResponse } from 'next/server'
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server'
import { getUserById, updateUserById } from '@/lib/supabase/auth-admin'
import crypto from 'crypto'

export async function POST(request: NextRequest) {
  try {
    const { coachId } = await request.json()
    if (!coachId) {
      return NextResponse.json({ error: 'coachId is required' }, { status: 400 })
    }

    // Verify caller is an authenticated admin using cookie-bound client
    const authed = createServerClient()
    const { data: { user } } = await authed.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { data: profile } = await authed
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single()
    if (profile?.role !== 'admin') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    // Create service-role client to update auth user
    const service = getServiceRoleSupabaseClient()

    // Generate a strong temporary password (url-safe)
    const tempPassword = crypto.randomBytes(24).toString('base64url')

    // Preserve existing app_metadata and set an admin-enforced flag there
    const { data: existing, error: getErr } = await getUserById(coachId)
    if (getErr) {
      return NextResponse.json({ error: getErr.message }, { status: 400 })
    }
    const currentAppMeta = (existing?.user?.app_metadata as any) || {}

    // Set temp password and require change on next login via app_metadata (user cannot modify this)
    const { error: updateError } = await updateUserById(coachId, {
      password: tempPassword,
      app_metadata: { ...currentAppMeta, must_change_password: true }
    })
    if (updateError) {
      return NextResponse.json({ error: updateError.message }, { status: 400 })
    }

    // Log the admin action (best-effort)
    await service.from('activity_logs').insert({
      user_id: user.id,
      action: 'admin_reset_coach_password',
      entity_type: 'profiles',
      metadata: { coach_id: coachId }
    })

    return NextResponse.json({ success: true, tempPassword })
  } catch (e: any) {
    console.error('Reset coach password error', e)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
