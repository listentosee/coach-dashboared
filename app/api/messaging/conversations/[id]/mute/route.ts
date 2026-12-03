import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'

// POST /api/messaging/conversations/[id]/mute - Mute a conversation
// Accepts optional JSON body: { until?: string } where until is an ISO timestamp.
// If no body or until is omitted, mutes indefinitely (far future).
const muteSchema = z.object({
  until: z.string().datetime({ offset: true }).nullish(),
})

const conversationParamSchema = z.object({ id: z.string().uuid() })

export const POST = apiHandler(async (
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) => {
  try {
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError("NOT_AUTHENTICATED")

    const { id } = conversationParamSchema.parse(await context.params)

    const { until: requestedEnd } = muteSchema.parse(await req.json().catch(() => req.body ? null : {}))
    const until = requestedEnd || new Date(Date.now() + 100 * 365 * 24 * 60 * 60 * 1000).toISOString()

    const { error } = await supabase
      .from('conversation_members')
      .update({ muted_until: until })
      .eq('conversation_id', id)
      .eq('user_id', user.id)

    if (error) {
      return apiError("INVALID_REQUEST", "Could not complete the messaging request", 400)
    }

    return NextResponse.json(success({ success: true, muted_until: until }))
  } catch (e) {
    if (e instanceof ApiException || e instanceof z.ZodError) throw e;
    logger.error('Mute conversation error')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});

// DELETE /api/messaging/conversations/[id]/mute - Unmute a conversation
export const DELETE = apiHandler(async (
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) => {
  try {
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError("NOT_AUTHENTICATED")

    const { id } = conversationParamSchema.parse(await context.params)

    const { error } = await supabase
      .from('conversation_members')
      .update({ muted_until: null })
      .eq('conversation_id', id)
      .eq('user_id', user.id)

    if (error) {
      return apiError("INVALID_REQUEST", "Could not complete the messaging request", 400)
    }

    return NextResponse.json(success({ success: true }))
  } catch (e) {
    if (e instanceof ApiException || e instanceof z.ZodError) throw e;
    logger.error('Unmute conversation error')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});
