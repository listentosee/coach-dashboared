import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'

type RouteContext = { params: Promise<{ id: string }> }

export const DELETE = apiHandler(async (_req: NextRequest, context: RouteContext) => {
  try {
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError("NOT_AUTHENTICATED")

    const { id } = await context.params

    const { error } = await supabase
      .from('message_drafts')
      .delete()
      .eq('id', id)

    if (error) return apiError("INVALID_REQUEST", "Could not complete the messaging request", 400)

    return NextResponse.json(success({ ok: true }))
  } catch (e) {
    if (e instanceof ApiException) throw e;
    logger.error('Delete draft error')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});
