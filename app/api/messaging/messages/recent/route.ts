import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'

export const GET = apiHandler(async (req: NextRequest) => {
  try {
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError("NOT_AUTHENTICATED")

    const url = new URL(req.url)
    const limitPerConversation = Number(url.searchParams.get('limitPerConversation') || 50)

    const { data, error } = await supabase.rpc('get_recent_messages_for_user', {
      p_user_id: user.id,
      p_limit_per_conversation: limitPerConversation,
    })

    if (error) return apiError("INVALID_REQUEST", "Could not complete the messaging request", 400)

    const normalized = (data || []).map((row: any) => ({
      ...row,
      id: `${row.id}`,
      parent_message_id: row.parent_message_id != null ? `${row.parent_message_id}` : null,
    }))

    return NextResponse.json(success({ messages: normalized }))
  } catch (e) {
    if (e instanceof ApiException) throw e;
    logger.error('Recent messages error')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});
