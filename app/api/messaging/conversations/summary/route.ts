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

    const { data, error } = await supabase.rpc('list_conversations_summary', { p_user_id: user.id })
    if (error) return apiError("INVALID_REQUEST", "Could not complete the messaging request", 400)

    const showArchived = req.nextUrl.searchParams.get('archived') === 'true'
    const filtered = (data || []).filter((c: any) => {
      const isArchived = c.all_archived === true
      return showArchived ? isArchived : !isArchived
    })

    return NextResponse.json(success({ conversations: filtered }))
  } catch (e) {
    if (e instanceof ApiException) throw e;
    logger.error('List conversation summary error')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});
