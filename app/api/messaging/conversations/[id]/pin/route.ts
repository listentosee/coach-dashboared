import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'

// POST /api/messaging/conversations/[id]/pin - Pin a conversation or message
const pinSchema = z.object({
  messageId: z.union([z.string().regex(/^\d+$/), z.number().int().positive()]).nullish(),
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
    const { messageId } = pinSchema.parse(await req.json().catch(() => null))

    // If messageId is provided, pin the message; otherwise pin the conversation
    const functionName = messageId ? 'pin_message' : 'pin_conversation_v2'
    const params = messageId
      ? { p_conversation_id: id, p_message_id: messageId }
      : { p_conversation_id: id }

    const { error } = await supabase.rpc(functionName, params)

    if (error) {
      return apiError("INVALID_REQUEST", "Could not complete the messaging request", 400)
    }

    return NextResponse.json(success({ success: true }))
  } catch (e) {
    if (e instanceof ApiException || e instanceof z.ZodError) throw e;
    logger.error('Pin error')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});

// DELETE /api/messaging/conversations/[id]/pin - Unpin a conversation or message
export const DELETE = apiHandler(async (
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) => {
  try {
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError("NOT_AUTHENTICATED")

    const { id } = conversationParamSchema.parse(await context.params)
    const { messageId } = pinSchema.parse(await req.json().catch(() => null))

    // If messageId is provided, unpin the message; otherwise unpin the conversation
    const functionName = messageId ? 'unpin_message' : 'unpin_conversation_v2'
    const params = messageId
      ? { p_conversation_id: id, p_message_id: messageId }
      : { p_conversation_id: id }

    const { error } = await supabase.rpc(functionName, params)

    if (error) {
      return apiError("INVALID_REQUEST", "Could not complete the messaging request", 400)
    }

    return NextResponse.json(success({ success: true }))
  } catch (e) {
    if (e instanceof ApiException || e instanceof z.ZodError) throw e;
    logger.error('Unpin error')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});
