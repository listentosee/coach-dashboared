import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server'
import { isUserAdmin } from '@/lib/utils/admin-check'

function formatDisplayName(profile: any) {
  const fullName = typeof profile?.full_name === 'string' ? profile.full_name.trim() : ''
  if (fullName) return fullName
  const first = typeof profile?.first_name === 'string' ? profile.first_name.trim() : ''
  const last = typeof profile?.last_name === 'string' ? profile.last_name.trim() : ''
  const combined = [first, last].filter(Boolean).join(' ').trim()
  if (combined) return combined
  return profile?.email ?? 'Unknown'
}

// GET /api/messaging/read-status?messageId=123
export const GET = apiHandler(async (req: NextRequest) => {
  try {
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError("NOT_AUTHENTICATED")

    const messageId = req.nextUrl.searchParams.get('messageId')?.trim()
    if (!messageId) {
      return apiError("INVALID_REQUEST", "messageId required", 400)
    }

    const { data: message, error: messageError } = await supabase
      .from('messages')
      .select('id, conversation_id')
      .eq('id', messageId)
      .maybeSingle()

    if (messageError || !message) {
      return apiError("NOT_FOUND", "Message not found", 404)
    }

    const isAdmin = await isUserAdmin(supabase, user.id)
    if (!isAdmin) {
      const { data: membership, error: membershipError } = await supabase
        .from('conversation_members')
        .select('user_id')
        .eq('conversation_id', message.conversation_id)
        .eq('user_id', user.id)
        .maybeSingle()

      if (membershipError || !membership) {
        throw new AuthError("INSUFFICIENT_ROLE")
      }
    }
    const readerClient = isAdmin ? getServiceRoleSupabaseClient() : supabase

    const { data: receipts, error: receiptsError } = await readerClient
      .from('message_read_receipts')
      .select('user_id, read_at')
      .eq('message_id', messageId)
      .order('read_at', { ascending: false })

    if (receiptsError) {
      return apiError("INVALID_REQUEST", "Could not load read receipts", 400)
    }

    const userIds = Array.from(new Set((receipts || []).map((row: any) => row.user_id).filter(Boolean)))
    if (userIds.length === 0) {
      return NextResponse.json(success({ seen: [] }))
    }

    const { data: profiles, error: profileError } = await readerClient
      .from('profiles')
      .select('id, first_name, last_name, full_name, email')
      .in('id', userIds as any)

    if (profileError) {
      return apiError("INVALID_REQUEST", "Could not load participant profiles", 400)
    }

    const profileMap = new Map((profiles || []).map((profile: any) => [profile.id, profile]))
    const seen = (receipts || [])
      .map((row: any) => formatDisplayName(profileMap.get(row.user_id)))
      .filter((name: string) => !!name)

    return NextResponse.json(success({ seen }))
  } catch (e) {
    if (e instanceof ApiException) throw e;
    logger.error('Read status GET error')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});
