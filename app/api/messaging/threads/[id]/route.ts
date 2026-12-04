import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'

// GET /api/messaging/threads/[id]
export const GET = apiHandler(async (
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) => {
  try {
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError("NOT_AUTHENTICATED")

    const { id } = await context.params
    const threadRootId = id.trim()
    if (threadRootId.length === 0) {
      return apiError("INVALID_REQUEST", "Invalid thread ID", 400)
    }

    const { data, error } = await supabase.rpc('get_thread_messages', { p_thread_root_id: threadRootId as any })
    if (!error) {
      const normalized = (data || []).map((row: any) => ({
        ...row,
        id: `${row.id}`,
        parent_message_id: row.parent_message_id != null ? `${row.parent_message_id}` : null,
      }))
      return NextResponse.json(success({ messages: normalized }))
    }

    // Fallback if RPC missing: fetch root + direct replies using base columns
    logger.warn('get_thread_messages RPC unavailable, falling back:')
    const { data: root, error: rootErr } = await supabase
      .from('messages')
      .select('id, conversation_id, sender_id, body, created_at, parent_message_id')
      .eq('id', threadRootId)
      .maybeSingle()
    if (rootErr || !root) return apiError("INVALID_REQUEST", "Not found", 400)

    // Try to fetch children using parent_message_id
    const { data: children, error: childErr } = await supabase
      .from('messages')
      .select('id, sender_id, body, created_at, parent_message_id')
      .eq('conversation_id', (root as any).conversation_id)
      .or(`id.eq.${threadRootId},parent_message_id.eq.${threadRootId}`)
      .order('created_at', { ascending: true })

    if (childErr) {
      const normalizedRoot = [{
        ...root,
        id: `${root.id}`,
        parent_message_id: root.parent_message_id != null ? `${root.parent_message_id}` : null,
      }]
      return NextResponse.json(success({ messages: normalizedRoot }))
    }

    const normalizedFallback = (children || [root]).map((row: any) => ({
      ...row,
      id: `${row.id}`,
      parent_message_id: row.parent_message_id != null ? `${row.parent_message_id}` : null,
    }))
    return NextResponse.json(success({ messages: normalizedFallback }))
  } catch (e) {
    if (e instanceof ApiException) throw e;
    logger.error('Thread fetch error')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});
