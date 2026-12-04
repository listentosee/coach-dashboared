import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'

// GET /api/messaging/conversations/[id]/threads
export const GET = apiHandler(async (
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) => {
  try {
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError("NOT_AUTHENTICATED")

    const { id } = await context.params

    const url = new URL(req.url)
    const limit = parseInt(url.searchParams.get('limit') || '200', 10)

    const { data, error } = await supabase.rpc('list_threads', { p_conversation_id: id, p_limit: limit })
    if (!error) {
      const threads = (data || []).map((thread: any) => ({
        ...thread,
        root_id: `${thread.root_id}`,
      }))
      return NextResponse.json(success({ threads }))
    }

    // Fallback path if RPC is missing (schema cache or migration not applied)
    logger.warn('list_threads RPC unavailable, falling back to direct query:')
    // Fetch root messages (parent_message_id is null) for the conversation
    const { data: roots, error: rootsErr } = await supabase
      .from('messages')
      .select('id, sender_id, created_at, body, thread_reply_count, thread_last_reply_at')
      .eq('conversation_id', id)
      .is('parent_message_id', null)
      .order('created_at', { ascending: false })
      .limit(Math.min(Math.max(limit || 50, 1), 200))

    if (rootsErr) return apiError("INVALID_REQUEST", "Could not load conversation threads", 400)

    const threads = (roots || []).map((m: any) => ({
      root_id: `${m.id}`,
      sender_id: m.sender_id,
      created_at: m.created_at,
      snippet: String(m.body || '').replace(/\n+/g, ' ').slice(0, 160),
      reply_count: Number(m.thread_reply_count ?? 0),
      last_reply_at: m.thread_last_reply_at || null,
      read_count: 0,
    }))
    return NextResponse.json(success({ threads }))
  } catch (e) {
    if (e instanceof ApiException) throw e;
    logger.error('List threads error')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});
