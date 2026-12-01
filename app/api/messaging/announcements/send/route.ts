import { NextRequest, NextResponse } from 'next/server'
import { logMessagingFailure } from '@/lib/coach-messaging/log-operation-failure'
import { createServerClient } from '@/lib/supabase/server'
import { isUserAdmin } from '@/lib/utils/admin-check'

// Admin-only: post a message to the global Announcements conversation
// Ensures the announcements conversation exists and all coaches are members.
export async function POST(req: NextRequest) {
  try {
    const supabase = createServerClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError) logMessagingFailure('announcement authentication', authError)
    if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const isAdmin = await isUserAdmin(supabase, user.id)
    if (!isAdmin) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    const { title, body } = await req.json() as { title?: string, body?: string }
    if (!body || body.trim().length === 0) {
      return NextResponse.json({ error: 'Message body required' }, { status: 400 })
    }

    // The RPC creates members and posts the message before attachment binding commits.
    const { data: newId, error: rpcErr } = await supabase
      .rpc('create_announcement_and_broadcast', { p_title: title || 'Announcement', p_body: body })
    if (rpcErr) {
      logMessagingFailure('announcement send', rpcErr)
      return NextResponse.json({ error: 'Failed to send announcement' }, { status: 400 })
    }

    return NextResponse.json({ ok: true, conversationId: newId })
  } catch (error) {
    logMessagingFailure('announcement unexpected', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
