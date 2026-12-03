import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'

// List conversations visible to the current user (RLS enforced)
// Supports ?archived=true to get archived conversations
export const GET = apiHandler(async (req: NextRequest) => {
  try {
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError("NOT_AUTHENTICATED")

    const url = new URL(req.url)
    const showArchived = url.searchParams.get('archived') === 'true'

    // Use original function for backward compatibility
    let conversations: any[] | null = null
    let error: any = null

    const enriched = await supabase.rpc('list_conversations_enriched', { p_user_id: user.id })
    if (!enriched.error) {
      conversations = enriched.data as any[]
    } else {
      const legacy = await supabase.rpc('list_conversations_with_unread', { p_user_id: user.id })
      error = legacy.error
      conversations = legacy.data as any[]
    }

    if (error && !conversations) return apiError("INVALID_REQUEST", "Could not complete the messaging request", 400)

    // Filter by all_archived (derived from message-level archive state)
    // A conversation is archived when ALL its messages have archived_at set
    const filtered = (conversations || []).filter((c: any) => {
      const isArchived = c.all_archived === true
      return showArchived ? isArchived : !isArchived
    })

    const normalized = filtered.map((c: any) => ({
      ...c,
      unread_count: c.last_message_at ? Math.max(0, Number(c.unread_count ?? 0)) : 0,
    }))

    return NextResponse.json(success({ conversations: normalized }))
  } catch (e) {
    if (e instanceof ApiException) throw e;
    logger.error('List conversations error')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});
