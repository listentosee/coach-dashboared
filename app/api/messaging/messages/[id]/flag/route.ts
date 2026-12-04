import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'

// POST /api/messaging/messages/[id]/flag - Flag a message
const messageParamSchema = z.object({ id: z.string().regex(/^\d+$/) })

export const POST = apiHandler(async (
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) => {
  try {
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError("NOT_AUTHENTICATED")

    const { id } = messageParamSchema.parse(await context.params)

    const { error } = await supabase.rpc('toggle_message_flag', {
      p_message_id: id,
      p_flagged: true
    })

    if (error) {
      return apiError("INVALID_REQUEST", "Could not complete the messaging request", 400)
    }

    return NextResponse.json(success({ success: true }))
  } catch (e) {
    if (e instanceof ApiException || e instanceof z.ZodError) throw e;
    logger.error('Flag message error')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});

// DELETE /api/messaging/messages/[id]/flag - Unflag a message
export const DELETE = apiHandler(async (
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) => {
  try {
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError("NOT_AUTHENTICATED")

    const { id } = messageParamSchema.parse(await context.params)

    const { error } = await supabase.rpc('toggle_message_flag', {
      p_message_id: id,
      p_flagged: false
    })

    if (error) {
      return apiError("INVALID_REQUEST", "Could not complete the messaging request", 400)
    }

    return NextResponse.json(success({ success: true }))
  } catch (e) {
    if (e instanceof ApiException || e instanceof z.ZodError) throw e;
    logger.error('Unflag message error')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});
