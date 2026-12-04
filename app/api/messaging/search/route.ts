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
    const scope = (url.searchParams.get('scope') || 'messages').toLowerCase()
    const query = (url.searchParams.get('q') || '').trim()
    if (!query) return NextResponse.json(success({ results: [] }))

    if (scope === 'drafts') {
      const { data, error } = await supabase.rpc('search_drafts_for_user', {
        p_user_id: user.id,
        p_query: query,
      })
      if (error) return apiError("INVALID_REQUEST", "Could not complete the messaging request", 400)
      return NextResponse.json(success({ results: data || [] }))
    }

    const archived = scope === 'archived'

    const { data, error } = await supabase.rpc('search_message_items', {
      p_user_id: user.id,
      p_query: query,
      p_archived: archived,
    })
    if (error) return apiError("INVALID_REQUEST", "Could not complete the messaging request", 400)

    return NextResponse.json(success({ results: data || [] }))
  } catch (e) {
    if (e instanceof ApiException) throw e;
    logger.error('Search error')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});
