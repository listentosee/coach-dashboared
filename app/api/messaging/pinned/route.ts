import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'

// GET /api/messaging/pinned - Get all pinned items (messages and conversations)
export const GET = apiHandler(async (req: NextRequest) => {
  try {
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError("NOT_AUTHENTICATED")

    const { data: pinnedItems, error } = await supabase.rpc('get_pinned_items')

    if (error) {
      return apiError("INVALID_REQUEST", "Could not complete the messaging request", 400)
    }

    return NextResponse.json(success({ pinnedItems: pinnedItems || [] }))
  } catch (e) {
    if (e instanceof ApiException) throw e;
    logger.error('Get pinned items error')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});
