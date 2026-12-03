import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'

// Returns total unread message count for the current user across all conversations
export const GET = apiHandler(async (req: NextRequest) => {
  try {
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError("NOT_AUTHENTICATED")

    // Prefer receipts-based unread counter; fallback to legacy last_read_at
    let data: any = null
    let error: any = null
    const v2 = await supabase.rpc('count_unread_by_receipts', { p_user_id: user.id })
    if (!v2.error) {
      data = v2.data
    } else {
      const v1 = await supabase.rpc('count_unread_messages', { p_user_id: user.id })
      data = v1.data
      error = v1.error
    }

    if (error) {
      // Fallback: compute in-app if function not present
      const { data: rows, error: qErr } = await supabase
        .from('conversation_members')
        .select('conversation_id, last_read_at')
        .eq('user_id', user.id)
      if (qErr) return apiError("INVALID_REQUEST", "Could not load the unread count", 400)
      // Receipts-based fallback: count messages without a receipt per convo
      let total = 0
      for (const row of rows || []) {
        const { data: ids } = await supabase
          .from('messages')
          .select('id, sender_id')
          .eq('conversation_id', row.conversation_id)
        const mine = new Set<number>()
        for (const m of ids || []) {
          if (m.sender_id === user.id) continue
          const { count } = await supabase
            .from('message_read_receipts')
            .select('*', { count: 'exact', head: true })
            .eq('message_id', (m as any).id)
            .eq('user_id', user.id)
          if ((count || 0) === 0) total += 1
        }
      }
      return NextResponse.json(success({ count: total }))
    }

    return NextResponse.json(success({ count: data as number }))
  } catch (e) {
    if (e instanceof ApiException) throw e;
    logger.error('Unread count error')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});
