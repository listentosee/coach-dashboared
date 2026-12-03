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
    const limit = Number(url.searchParams.get('limit') || 500)

    const { data, error } = await supabase.rpc('list_threads_for_user', {
      p_user_id: user.id,
      p_limit: limit,
    })

    if (error) return apiError("INVALID_REQUEST", "Could not complete the messaging request", 400)

    const normalized = (data || []).map((row: any) => ({
      ...row,
      root_id: `${row.root_id}`,
    }))

    return NextResponse.json(success({ threads: normalized }))
  } catch (e) {
    if (e instanceof ApiException) throw e;
    logger.error('Thread summary error')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});
