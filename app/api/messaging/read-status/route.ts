import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createScopedServerClient } from '@/lib/supabase/scoped-server'
import { createServerClient } from '@/lib/supabase/server'
import { isUserAdmin } from '@/lib/utils/admin-check'

const messageIdSchema = z.string().uuid()
const displayProfile = z.object({
  full_name: z.string().nullable(),
  first_name: z.string().nullable(),
  last_name: z.string().nullable(),
  email: z.string().nullable(),
})
const adminReadStatuses = z.array(displayProfile.extend({
  user_id: z.string().uuid(),
  read_at: z.string(),
}).strict())
type DisplayProfile = z.infer<typeof displayProfile>

function formatDisplayName(profile?: DisplayProfile) {
  const fullName = typeof profile?.full_name === 'string' ? profile.full_name.trim() : ''
  if (fullName) return fullName
  const first = typeof profile?.first_name === 'string' ? profile.first_name.trim() : ''
  const last = typeof profile?.last_name === 'string' ? profile.last_name.trim() : ''
  const combined = [first, last].filter(Boolean).join(' ').trim()
  if (combined) return combined
  return profile?.email ?? 'Unknown'
}

function readStatusFailure() {
  return NextResponse.json({ error: 'Failed to load read status' }, { status: 400 })
}

export async function GET(req: NextRequest) {
  try {
    const supabase = createServerClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const messageId = req.nextUrl.searchParams.get('messageId')?.trim()
    if (!messageId) return NextResponse.json({ error: 'messageId required' }, { status: 400 })
    if (!messageIdSchema.safeParse(messageId).success) {
      return NextResponse.json({ error: 'Message not found' }, { status: 404 })
    }

    const { data: message, error: messageError } = await supabase
      .from('messages')
      .select('id, conversation_id')
      .eq('id', messageId)
      .maybeSingle()
    if (messageError || !message) {
      return NextResponse.json({ error: 'Message not found' }, { status: 404 })
    }

    if (await isUserAdmin(supabase, user.id)) {
      const admin = await createScopedServerClient('coach_admin')
      const { data, error } = await admin
        .rpc('admin_message_read_status', { p_actor: user.id, p_message: message.id })
        .order('read_at', { ascending: false })
      if (error?.code === 'P0002') return NextResponse.json({ error: 'Message not found' }, { status: 404 })
      if (error) return readStatusFailure()

      const statuses = adminReadStatuses.safeParse(data)
      if (!statuses.success) return readStatusFailure()
      return NextResponse.json({ seen: statuses.data.map(formatDisplayName).filter(Boolean) })
    }

    const { data: membership, error: membershipError } = await supabase
      .from('conversation_members')
      .select('user_id')
      .eq('conversation_id', message.conversation_id)
      .eq('user_id', user.id)
      .maybeSingle()
    if (membershipError || !membership) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const { data: receipts, error: receiptsError } = await supabase
      .from('message_read_receipts')
      .select('user_id, read_at')
      .eq('message_id', message.id)
      .order('read_at', { ascending: false })
    if (receiptsError) return readStatusFailure()

    const readReceipts = receipts ?? []
    const userIds = [...new Set(readReceipts.map(row => row.user_id).filter(Boolean))]
    if (userIds.length === 0) return NextResponse.json({ seen: [] })

    const { data: profiles, error: profileError } = await supabase
      .from('profiles')
      .select('id, first_name, last_name, full_name, email')
      .in('id', userIds)
    if (profileError) return readStatusFailure()

    const profileMap = new Map<string, DisplayProfile>((profiles ?? []).map(profile => [profile.id, profile]))
    const seen = readReceipts.map(row => formatDisplayName(profileMap.get(row.user_id))).filter(Boolean)
    return NextResponse.json({ seen })
  } catch {
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
